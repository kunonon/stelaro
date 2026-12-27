//! The scope and expiry of cluster changes allowed per tab (connection). Rust holds the values, and
//! the UI only draws the subscribed values. `writable_connection` decides whether to refuse a
//! change, using `check_open` and `check_scope` here. This guards only where the requests the app
//! sends go. Commands in a terminal can change things outside the scope if the Pod's permissions
//! allow it.

use std::time::{Duration, SystemTime, UNIX_EPOCH};

use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Manager, State};

use crate::change::Destination;
use crate::work::StopReason;
use crate::{CONNECTION_NOT_FOUND, Connections, Terminal, Transfer, cluster};

/// Write state. A new connection always starts as ReadOnly.
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub(crate) enum WriteAccess {
    ReadOnly,
    Writable {
        scope: WriteScope,
        /// End time (UNIX time in milliseconds). None means no expiry. It is kept on the wall
        /// clock, which keeps advancing during sleep. So that a forgotten field is not read as no
        /// expiry, reject the value if the field is missing.
        #[serde(deserialize_with = "Option::deserialize")]
        until: Option<u64>,
    },
}

/// The range that can be written to. So that a forgotten field is not read as "everything",
/// distinguish by kind rather than by the presence of a namespace.
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub(crate) enum WriteScope {
    All,
    Namespace { name: String },
}

impl WriteAccess {
    fn until(&self) -> Option<u64> {
        match self {
            Self::ReadOnly => None,
            Self::Writable { until, .. } => *until,
        }
    }

    /// Whether changes are allowed, regardless of destination. Even if cleanup (expire) is late,
    /// changes after the expiry are refused here.
    pub(crate) fn check_open(&self, now: u64) -> Result<(), String> {
        match self {
            Self::ReadOnly => Err("read-only mode is on; turn it off to make changes".to_owned()),
            Self::Writable {
                until: Some(until), ..
            } if now >= *until => Err(ENDED.to_owned()),
            Self::Writable { .. } => Ok(()),
        }
    }

    /// Whether the destination is within the scope. When the scope is a single namespace, changes
    /// to kinds that have no namespace are refused too.
    pub(crate) fn check_scope(&self, to: &Destination) -> Result<(), String> {
        let Self::Writable {
            scope: WriteScope::Namespace { name },
            ..
        } = self
        else {
            return Ok(());
        };
        match to.namespace() {
            Some(namespace) if namespace == name => Ok(()),
            Some(namespace) => Err(format!(
                "this tab can change only namespace {name}, but this change goes to namespace {namespace}"
            )),
            None => Err(format!(
                "this tab can change only namespace {name}, and this resource is not in a namespace"
            )),
        }
    }
}

const ENDED: &str =
    "write access for this tab has ended; make the tab writable again to make changes";

/// Current wall-clock time (UNIX time in milliseconds).
pub(crate) fn now() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_or(0, |elapsed| elapsed.as_millis() as u64)
}

impl Connections {
    /// Changes the write state of the connection. Sends the table to subscribers only when the
    /// value changes. seen is the value the UI was drawing when it issued this operation. To make
    /// it Writable or change the expiry, refuse unless it equals the current value. This prevents
    /// an "extend" that arrives right after the expiry, or right after another operation returned
    /// it to Read-only, from making it Writable again. Making it Read-only is always possible. The
    /// scope cannot be changed while Writable (return to Read-only first).
    pub(crate) fn set_access(
        &self,
        connection_id: &str,
        access: WriteAccess,
        seen: &WriteAccess,
    ) -> Result<(), String> {
        let now = now();
        if let WriteAccess::Writable { scope, until } = &access {
            if let WriteScope::Namespace { name } = scope {
                cluster::path_segment(name)?;
            }
            if until.is_some_and(|until| until <= now) {
                return Err("choose a time that has not passed yet".to_owned());
            }
        }
        // If the expiry has passed and it has not been cleaned up yet, clean it up first.
        self.expire(connection_id, None, now);
        let read_only = access == WriteAccess::ReadOnly;
        // Change the connection table and release the lock before handling the lists of terminals
        // and forwards (a Connections rule).
        {
            let mut table = self.clients.lock().unwrap();
            let connection = table
                .connections
                .get_mut(connection_id)
                .ok_or_else(|| CONNECTION_NOT_FOUND.to_owned())?;
            if !read_only {
                if connection.access != *seen {
                    return Err(match connection.access {
                        WriteAccess::ReadOnly => ENDED,
                        WriteAccess::Writable { .. } => {
                            "write access for this tab changed in the meantime; check it and try again"
                        }
                    }
                    .to_owned());
                }
                if let (
                    WriteAccess::Writable { scope: now, .. },
                    WriteAccess::Writable { scope: next, .. },
                ) = (&connection.access, &access)
                    && now != next
                {
                    return Err(
                        "make this tab read-only first, then choose what it can change".to_owned(),
                    );
                }
            }
            if connection.access != access {
                connection.access = access;
                table.notify();
            }
        }
        if read_only {
            self.lock_down(connection_id, "read-only mode was turned on");
        }
        Ok(())
    }

    /// If the expiry has arrived, makes the connection Read-only and cleans up. When until is
    /// passed, acts only if it is the current expiry (so that a watcher for an old expiry, left
    /// over after an extension, does nothing). Returns the remaining time if it has not arrived
    /// yet, and None if there is nothing to watch.
    pub(crate) fn expire(
        &self,
        connection_id: &str,
        until: Option<u64>,
        now: u64,
    ) -> Option<Duration> {
        {
            let mut table = self.clients.lock().unwrap();
            let connection = table.connections.get_mut(connection_id)?;
            let current = connection.access.until()?;
            if until.is_some_and(|until| until != current) {
                return None;
            }
            if now < current {
                return Some(Duration::from_millis(current - now));
            }
            connection.access = WriteAccess::ReadOnly;
            table.notify();
        }
        self.lock_down(
            connection_id,
            "the time limit for changes in this tab was reached",
        );
        None
    }

    /// Cleanup for a connection that became Read-only. Anything can be run inside a terminal, so
    /// close the connection's open terminals. Also stop files the connection is in the middle of
    /// sending (downloads and port forwards continue, because they do not change the cluster). Only
    /// what is still to be sent is stopped. Applies and deletes already sent run to completion, and
    /// commands running in a terminal and Debug containers remain. Nothing belonging to other
    /// connections is touched. Call this after releasing the connection table lock.
    fn lock_down(&self, connection_id: &str, reason: &str) {
        let closing: Vec<Terminal> = self
            .terminals
            .lock()
            .unwrap()
            .extract_if(|_, terminal| terminal.connection_id == connection_id)
            .map(|(_, terminal)| terminal)
            .collect();
        for terminal in closing {
            terminal.stop(Some(reason));
        }
        let stopping: Vec<Transfer> = self
            .transfers
            .lock()
            .unwrap()
            .extract_if(|_, transfer| transfer.writes && transfer.connection_id == connection_id)
            .map(|(_, transfer)| transfer)
            .collect();
        for transfer in stopping {
            transfer.stop(Some(reason));
        }
        self.works.stop(connection_id, StopReason::ReadOnly);
    }
}

#[tauri::command]
pub(crate) fn set_write_access(
    app: AppHandle,
    connections: State<'_, Connections>,
    connection_id: String,
    access: WriteAccess,
    seen: WriteAccess,
) -> Result<(), String> {
    let until = access.until();
    connections.set_access(&connection_id, access, &seen)?;
    if until.is_some() {
        // Do not wait for the whole remaining time in one go. During sleep the waiting side's clock
        // stops, and it would keep showing Writable after the expiry.
        tauri::async_runtime::spawn(async move {
            while let Some(left) = app
                .state::<Connections>()
                .expire(&connection_id, until, now())
            {
                tokio::time::sleep(left.min(Duration::from_secs(1))).await;
            }
        });
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use std::collections::HashMap;
    use std::sync::{Arc, Mutex};

    use serde_json::{Value, json};
    use tauri::ipc::{Channel, InvokeResponseBody};

    use super::*;
    use crate::change::{ChangeOutcome, change_with, delete_with};
    use crate::cluster::ApplyMode;
    use crate::terminal::TerminalMode;
    use crate::tests::*;
    use crate::transfer::UploadOwner;
    use crate::{
        apply_with, check_upload_with, disconnect, reconnect_with, start_download, start_terminal,
        start_upload, terminal_input_with,
    };

    fn only(namespace: &str, until: Option<u64>) -> WriteAccess {
        WriteAccess::Writable {
            scope: WriteScope::Namespace {
                name: namespace.into(),
            },
            until,
        }
    }

    fn everywhere(until: Option<u64>) -> WriteAccess {
        WriteAccess::Writable {
            scope: WriteScope::All,
            until,
        }
    }

    fn in_minutes(minutes: u64) -> u64 {
        now() + minutes * 60_000
    }

    /// Adds a connection with its write state set directly (a past expiry can be given too).
    fn insert(connections: &Connections, id: &str, client: kube::Client, access: WriteAccess) {
        let mut connection = connection(client, true);
        connection.access = access;
        let mut table = connections.clients.lock().unwrap();
        table.connections.insert(id.into(), connection);
    }

    fn access_of(connections: &Connections, id: &str) -> WriteAccess {
        connections.clients.lock().unwrap().connections[id]
            .access
            .clone()
    }

    /// A fake API server that answers requests asking about a kind and records the requests it
    /// receives (method and path). When asked about a kind, it changes the state of connection "1"
    /// to then.
    #[derive(Clone)]
    struct Server {
        requests: Arc<Mutex<Vec<String>>>,
        then: Option<(Arc<Connections>, WriteAccess)>,
    }

    impl tower_service::Service<http::Request<kube::client::Body>> for Server {
        type Response = http::Response<kube::client::Body>;
        type Error = std::convert::Infallible;
        type Future = std::future::Ready<Result<Self::Response, Self::Error>>;

        fn poll_ready(
            &mut self,
            _: &mut std::task::Context<'_>,
        ) -> std::task::Poll<Result<(), Self::Error>> {
            std::task::Poll::Ready(Ok(()))
        }

        fn call(&mut self, request: http::Request<kube::client::Body>) -> Self::Future {
            let line = format!("{} {}", request.method(), request.uri().path());
            self.requests.lock().unwrap().push(line);
            let group = match request.uri().path() {
                "/api/v1" => Some(("v1", "ConfigMap", "configmaps", true)),
                "/apis/apps/v1" => Some(("apps/v1", "Deployment", "deployments", true)),
                "/apis/rbac.authorization.k8s.io/v1" => Some((
                    "rbac.authorization.k8s.io/v1",
                    "ClusterRole",
                    "clusterroles",
                    false,
                )),
                _ => None,
            };
            let body = match group {
                Some((version, kind, plural, namespaced)) => {
                    if let Some((connections, then)) = &self.then {
                        let mut table = connections.clients.lock().unwrap();
                        table.connections.get_mut("1").unwrap().access = then.clone();
                    }
                    json!({
                        "kind": "APIResourceList", "apiVersion": "v1", "groupVersion": version,
                        "resources": [{
                            "name": plural, "singularName": "", "namespaced": namespaced,
                            "kind": kind, "verbs": ["create", "update", "patch", "delete"]
                        }]
                    })
                }
                None => json!({ "metadata": { "name": "web" } }),
            };
            std::future::ready(Ok(http::Response::new(kube::client::Body::from(
                body.to_string().into_bytes(),
            ))))
        }
    }

    impl Server {
        fn new() -> Self {
            Self {
                requests: Arc::default(),
                then: None,
            }
        }

        /// A Client whose default namespace is team-a.
        fn client(&self) -> kube::Client {
            kube::Client::new(self.clone(), "team-a")
        }

        fn requests(&self) -> Vec<String> {
            self.requests.lock().unwrap().clone()
        }

        fn writes(&self) -> Vec<String> {
            let mut requests = self.requests();
            requests.retain(|line| !line.starts_with("GET "));
            requests
        }
    }

    fn manifest(api_version: &str, kind: &str, namespace: Option<&str>) -> Value {
        let mut manifest =
            json!({ "apiVersion": api_version, "kind": kind, "metadata": { "name": "web" } });
        if let Some(namespace) = namespace {
            manifest["metadata"]["namespace"] = json!(namespace);
        }
        manifest
    }

    async fn create(connections: &Connections, manifest: Value) -> Result<ChangeOutcome, String> {
        apply_with(connections, "1", &manifest, ApplyMode::Create, false, None).await
    }

    fn silent_channel<T: tauri::ipc::IpcResponse>() -> Channel<T> {
        Channel::new(|_| Ok(()))
    }

    /// Every entry point that changes Pod web and Deployment web in namespace. Collects the refusal
    /// messages.
    async fn refusals(connections: &Connections, namespace: &str) -> Vec<String> {
        let target = |namespace: Value| {
            serde_json::from_value(json!({
                "group": "apps", "version": "v1", "plural": "deployments",
                "namespace": namespace, "name": "web", "uid": "uid-1"
            }))
            .unwrap()
        };
        let patch = serde_json::from_value(json!({
            "patch": { "type": "merge", "body": { "spec": { "paused": true } } },
            "purpose": "patch"
        }))
        .unwrap();
        let deletion = serde_json::from_value(json!({ "purpose": "delete" })).unwrap();
        let file = std::env::temp_dir();
        let pod = || (namespace.to_owned(), "web".to_owned(), "app".to_owned());
        vec![
            change_with(connections, "1", &target(json!(namespace)), &patch)
                .await
                .unwrap_err(),
            delete_with(connections, "1", &target(json!(namespace)), &deletion)
                .await
                .unwrap_err(),
            create(connections, manifest("v1", "ConfigMap", Some(namespace)))
                .await
                .unwrap_err(),
            start_terminal(
                connections,
                "1".into(),
                namespace.into(),
                "web".into(),
                "app".into(),
                TerminalMode::Shell,
                (80, 24),
                silent_channel(),
            )
            .unwrap_err(),
            start_upload(
                connections,
                Arc::default(),
                "1".into(),
                pod(),
                Vec::new(),
                "/tmp".into(),
                UploadOwner::Container,
                silent_channel(),
            )
            .unwrap_err(),
            check_upload_with(
                connections,
                "1",
                pod(),
                vec![file.display().to_string()],
                "/tmp".into(),
            )
            .await
            .unwrap_err(),
        ]
    }

    #[test]
    fn read_only_expired_and_out_of_scope_refuse_at_every_entry_point_without_sending_a_change() {
        tauri::async_runtime::block_on(async {
            for (access, reason, asks) in [
                (WriteAccess::ReadOnly, "read-only mode is on", false),
                (everywhere(Some(1)), "has ended", false),
                (only("team-b", Some(1)), "has ended", false),
                (
                    only("team-a", Some(in_minutes(5))),
                    "only namespace team-a, but this change goes to namespace team-b",
                    true,
                ),
            ] {
                let server = Server::new();
                let connections = with_workspace();
                insert(&connections, "1", server.client(), access);
                for refused in refusals(&connections, "team-b").await {
                    assert!(refused.contains(reason), "{reason}: {refused}");
                }
                assert_eq!(server.writes(), Vec::<String>::new());
                // Asking about the kind is only for deciding the destination.
                assert_eq!(server.requests().is_empty(), !asks, "{reason}");
                assert!(connections.terminals.lock().unwrap().is_empty());
                assert!(connections.transfers.lock().unwrap().is_empty());
            }
        });
    }

    #[test]
    fn scope_is_judged_by_the_actual_destination_not_the_namespace_in_the_body() {
        tauri::async_runtime::block_on(async {
            const ROLES: &str = "rbac.authorization.k8s.io/v1";
            let try_create = async |access: WriteAccess, manifest: Value| {
                let server = Server::new();
                let connections = Connections::default();
                insert(&connections, "1", server.client(), access);
                (create(&connections, manifest).await, server.writes())
            };
            // A ClusterRole with a namespace written in it is refused, even if it is the same
            // namespace as the scope.
            let (refused, writes) = try_create(
                only("team-a", None),
                manifest(ROLES, "ClusterRole", Some("team-a")),
            )
            .await;
            let refused = refused.unwrap_err();
            assert!(refused.contains("is not in a namespace"), "{refused}");
            assert!(writes.is_empty());
            // A Deployment with no namespace is sent to the connection's default namespace
            // (team-a).
            let deployment = || manifest("apps/v1", "Deployment", None);
            let (saved, writes) = try_create(only("team-a", None), deployment()).await;
            assert!(matches!(saved, Ok(ChangeOutcome::Done { .. })), "{saved:?}");
            assert_eq!(writes, ["POST /apis/apps/v1/namespaces/team-a/deployments"]);
            let (refused, writes) = try_create(only("team-b", None), deployment()).await;
            let refused = refused.unwrap_err();
            assert!(refused.contains("goes to namespace team-a"), "{refused}");
            assert!(writes.is_empty());
            // With the whole-cluster scope, both are sent.
            let role = manifest(ROLES, "ClusterRole", None);
            let (saved, _) = try_create(everywhere(Some(in_minutes(1))), role).await;
            assert!(matches!(saved, Ok(ChangeOutcome::Done { .. })), "{saved:?}");
        });
    }

    #[test]
    fn refuses_just_before_sending_if_scope_or_expiry_changed_while_asking_about_the_kind() {
        tauri::async_runtime::block_on(async {
            for (then, reason) in [
                (only("team-b", None), "only namespace team-b"),
                (everywhere(Some(1)), "has ended"),
            ] {
                let connections = Arc::new(Connections::default());
                let server = Server {
                    then: Some((connections.clone(), then)),
                    ..Server::new()
                };
                insert(&connections, "1", server.client(), only("team-a", None));
                let refused = create(&connections, manifest("v1", "ConfigMap", None))
                    .await
                    .unwrap_err();
                assert!(refused.contains(reason), "{refused}");
                assert!(!server.requests().is_empty());
                assert!(server.writes().is_empty());
            }
        });
    }

    #[test]
    fn neither_writable_nor_extends_if_the_seen_value_differs_and_read_only_is_always_allowed() {
        tauri::async_runtime::block_on(async {
            let connections = Connections::default();
            let start = WriteAccess::ReadOnly;
            connections.insert("1", client_in("team-a"), true);
            let set = |access: &WriteAccess, seen: &WriteAccess| {
                connections.set_access("1", access.clone(), seen)
            };
            let first = only("team-a", Some(in_minutes(5)));
            let longer = only("team-a", Some(in_minutes(35)));
            assert_eq!(set(&first, &start), Ok(()));
            // Extend. It can also be made to never expire.
            assert_eq!(set(&longer, &first), Ok(()));
            assert_eq!(access_of(&connections, "1"), longer);
            assert!(set(&first, &first).unwrap_err().contains("meantime"));
            assert_eq!(set(&only("team-a", None), &longer), Ok(()));
            // The scope cannot be changed while Writable.
            for other in [everywhere(None), only("team-b", None)] {
                let refused = set(&other, &only("team-a", None)).unwrap_err();
                assert!(refused.contains("read-only first"), "{refused}");
            }
            // An "extend" that arrives right after a manual return does not make it Writable.
            assert_eq!(set(&start, &first), Ok(()));
            assert!(set(&longer, &first).unwrap_err().contains("has ended"));
            assert_eq!(access_of(&connections, "1"), start);
            // A past time, an empty namespace, a connection that does not exist.
            assert!(set(&everywhere(Some(1)), &start).is_err());
            assert!(set(&only("", None), &start).is_err());
            assert!(connections.set_access("9", start.clone(), &start).is_err());
            assert_eq!(access_of(&connections, "1"), start);

            // An "extend" that arrives right after the expiry, before cleanup, is refused too, and
            // the connection is cleaned up on the spot.
            insert(&connections, "1", client_in("team-a"), everywhere(Some(1)));
            let refused = set(&everywhere(Some(in_minutes(30))), &everywhere(Some(1)));
            assert!(refused.unwrap_err().contains("has ended"));
            assert_eq!(access_of(&connections, "1"), start);
        });
    }

    #[test]
    fn expiry_watcher_ignores_an_old_expiry_and_sets_read_only_and_sends_the_table_when_due() {
        tauri::async_runtime::block_on(async {
            let connections = Connections::default();
            insert(&connections, "1", client_in("a"), everywhere(Some(5_000)));
            let received = Arc::new(Mutex::new(Vec::<HashMap<String, WriteAccess>>::new()));
            let collected = received.clone();
            connections.watch_access(
                1,
                Box::new(move |states| {
                    collected.lock().unwrap().push(states.clone());
                    true
                }),
            );
            let expire = |until, now| connections.expire("1", Some(until), now);
            assert_eq!(expire(5_000, 4_000), Some(Duration::from_secs(1)));
            assert_eq!(expire(4_000, 9_000), None);
            assert_eq!(access_of(&connections, "1"), everywhere(Some(5_000)));
            assert_eq!(expire(5_000, 5_000), None);
            assert_eq!(expire(5_000, 6_000), None);
            assert_eq!(connections.expire("9", Some(1), 2), None);
            let state = |access| HashMap::from([("1".to_owned(), access)]);
            assert_eq!(
                *received.lock().unwrap(),
                [state(everywhere(Some(5_000))), state(WriteAccess::ReadOnly)]
            );
        });
    }

    #[test]
    fn expiry_stops_terminals_and_uploading_files_with_a_reason_and_downloads_continue() {
        tauri::async_runtime::block_on(async {
            let (connections, mut sending, _closed) = connections_to_upload_server();
            let until = in_minutes(5);
            connections
                .set_access("1", only("default", Some(until)), &WriteAccess::ReadOnly)
                .unwrap();
            let directory = scratch_dir("expired-upload");
            std::fs::write(directory.join("data.txt"), "data").unwrap();
            let (terminal_events, terminal) = collecting::<InvokeResponseBody>();
            let session = start_terminal(
                &connections,
                "1".into(),
                "default".into(),
                "web".into(),
                "app".into(),
                TerminalMode::Shell,
                (80, 24),
                terminal_events,
            )
            .unwrap();
            let (upload_events, uploaded) = collecting();
            start_upload(
                &connections,
                Arc::default(),
                "1".into(),
                pod("web"),
                entries_of(&directory.join("data.txt")),
                "/tmp".into(),
                UploadOwner::Container,
                upload_events,
            )
            .unwrap();
            let (download_events, downloaded) = collecting();
            start_download(
                &connections,
                Arc::default(),
                "1".into(),
                pod("web"),
                "/var/log".into(),
                directory.display().to_string(),
                download_events,
            )
            .unwrap();
            notified(&mut sending, "the upload under test").await;

            // Characters typed after the expiry, before cleanup, are not sent.
            let (input, mut inputs) = tokio::sync::mpsc::unbounded_channel();
            connections
                .terminals
                .lock()
                .unwrap()
                .get_mut(&session)
                .unwrap()
                .input = input;
            terminal_input_with(&connections, session, "a".into());
            assert!(inputs.try_recv().is_ok());
            let set_until = |until| {
                let mut table = connections.clients.lock().unwrap();
                table.connections.get_mut("1").unwrap().access = only("default", Some(until));
            };
            set_until(1);
            terminal_input_with(&connections, session, "b".into());
            assert!(inputs.try_recv().is_err());
            set_until(until);

            assert_eq!(connections.expire("1", Some(until), until), None);
            let reason = "the time limit for changes in this tab was reached";
            assert_eq!(
                ends(&terminal),
                vec![json!({ "kind": "end", "error": reason, "exited": false })]
            );
            assert_eq!(
                ends(&uploaded),
                vec![json!({ "kind": "end", "error": reason, "path": null, "warning": null })]
            );
            assert!(ends(&downloaded).is_empty());
            assert_eq!(connections.transfers.lock().unwrap().len(), 1);
            disconnect(&connections, "1");
            wait_until(|| std::fs::read_dir(&directory).unwrap().count() == 1).await;
            std::fs::remove_dir_all(&directory).unwrap();
        });
    }

    #[test]
    fn scope_and_expiry_survive_a_reconnect() {
        tauri::async_runtime::block_on(async {
            let connections = Connections::default();
            let access = only("team-a", Some(in_minutes(5)));
            insert(&connections, "1", client_in("old"), access.clone());
            reconnect_with(&connections, "1", |_, _| async { Ok(client_in("new")) })
                .await
                .unwrap();
            assert_eq!(access_of(&connections, "1"), access);
        });
    }

    #[test]
    fn wire_format_with_the_ui_rejects_values_that_omit_scope_or_expiry() {
        for (access, shape) in [
            (WriteAccess::ReadOnly, json!({ "kind": "readOnly" })),
            (
                everywhere(None),
                json!({ "kind": "writable", "scope": { "kind": "all" }, "until": null }),
            ),
            (
                only("team-a", Some(5)),
                json!({
                    "kind": "writable", "until": 5,
                    "scope": { "kind": "namespace", "name": "team-a" }
                }),
            ),
        ] {
            assert_eq!(serde_json::to_value(&access).unwrap(), shape);
            assert_eq!(
                serde_json::from_value::<WriteAccess>(shape).unwrap(),
                access
            );
        }
        for missing in [
            json!({ "kind": "writable", "until": null }),
            json!({ "kind": "writable", "scope": { "kind": "all" } }),
            json!({ "kind": "writable", "scope": { "kind": "namespace" }, "until": null }),
            json!({ "kind": "writable", "namespace": "team-a", "until": null }),
        ] {
            assert!(serde_json::from_value::<WriteAccess>(missing).is_err());
        }
    }
}
