//! Temporary Pods the app creates (such as copies for investigation). The flow of creating, waiting
//! for startup and cleaning up later is kept in one place.
//! The UI builds the body, so what is shown and what is sent are the same. Here only the presence
//! of the required mark and deadline is checked.
//! Connecting is in terminal.rs (TerminalMode::Temporary). When the user deletes one, the same
//! delete_object as for other objects is used.

use std::sync::{Arc, Mutex};

use futures::FutureExt;
use k8s_openapi::api::core::v1::{Event, Pod};
use kube::Client;
use kube::api::{Api, ListParams};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use tauri::State;

use crate::Connections;
use crate::change::{ChangeOutcome, ChangeTarget, clean_up, send};
use crate::cluster::{collection_path, path_segment, strict, with_query, within};
use crate::operations::Purpose;
use crate::terminal::{
    StartState, StartWait, TerminalEvent, container_state, status_of, wait_running,
};
use crate::work::StopReason;

/// The mark of temporary Pods created by the app. The value is the purpose (TemporaryPurpose). Same
/// as domain/temporary-pod.ts in the UI.
pub(crate) const TEMPORARY_LABEL: &str = "stelaro.kunonon.github.io/temporary";

/// The upper limit of activeDeadlineSeconds (24 hours). Same as TEMPORARY_POD_LIMIT_SECONDS in the
/// UI.
pub(crate) const DEADLINE_LIMIT_SECONDS: u64 = 24 * 60 * 60;

/// The purpose it was created for.
#[derive(Deserialize, Debug, Clone, Copy, PartialEq)]
#[serde(rename_all = "kebab-case")]
pub enum TemporaryPurpose {
    /// A copy for investigating a Pod that fails to start.
    DebugCopy,
    /// A temporary Pod for doing work.
    Run,
    /// A Pod for investigating a Node. It touches the Node's files and processes.
    NodeShell,
    /// A trial of a template being edited.
    Trial,
}

impl TemporaryPurpose {
    fn label(self) -> &'static str {
        match self {
            Self::DebugCopy => "debug-copy",
            Self::Run => "run",
            Self::NodeShell => "node-shell",
            Self::Trial => "trial",
        }
    }

    /// Whether to delete the created Pod when stopping for that reason. After switching to
    /// Read-only the rule is to change nothing, with node-shell as the only exception, so that a
    /// Pod that touches the Node is not left in a tab that cannot write. Deletion is limited to
    /// Pods this connection created and whose uid was received in the response.
    /// (writable_client is not relaxed; same rule as stopsOnReadOnly in the UI).
    fn deleted_on(self, reason: StopReason) -> bool {
        reason != StopReason::ReadOnly || self == Self::NodeShell
    }
}

#[derive(Serialize, Debug)]
#[serde(rename_all = "camelCase")]
pub struct TemporaryPodCreation {
    outcome: ChangeOutcome,
    /// The ID of the cleanup registration. Absent although creation succeeded means it became
    /// Read-only while creating. That Pod remains even after disconnecting.
    /// (for node-shell, it has already been deleted).
    /// It is also absent when disconnected, but that Pod has already been deleted.
    hold_id: Option<u64>,
}

/// Creates a temporary Pod and registers it to be deleted on disconnect and exit. Switching to
/// Read-only removes the registration and the Pod remains (only node-shell is deleted).
#[tauri::command]
pub(crate) async fn create_temporary_pod(
    connections: State<'_, Connections>,
    connection_id: String,
    purpose: TemporaryPurpose,
    manifest: Value,
) -> Result<TemporaryPodCreation, String> {
    create_with(&connections, &connection_id, purpose, &manifest).await
}

/// Removes the cleanup registration (deleted already, or decided to keep it). Does not touch the
/// cluster.
#[tauri::command]
pub(crate) fn release_temporary_pod(
    connections: State<'_, Connections>,
    connection_id: String,
    hold_id: u64,
) {
    connections.works.release(&connection_id, hold_id);
}

/// The namespace and name in the body. Rejected if the purpose mark or the deadline is missing.
/// With a deadline, it does not keep running even if the app crashes.
fn checked(manifest: &Value, purpose: TemporaryPurpose) -> Result<(&str, &str), String> {
    let text = |pointer: &str| {
        manifest
            .pointer(pointer)
            .and_then(Value::as_str)
            .filter(|value| !value.is_empty())
    };
    if (text("/apiVersion"), text("/kind")) != (Some("v1"), Some("Pod")) {
        return Err("a temporary pod must be a v1 Pod".to_owned());
    }
    let labelled = manifest
        .pointer("/metadata/labels")
        .and_then(|labels| labels.get(TEMPORARY_LABEL))
        .and_then(Value::as_str)
        == Some(purpose.label());
    if !labelled {
        return Err(format!(
            "this temporary pod must have the label {TEMPORARY_LABEL}={}",
            purpose.label()
        ));
    }
    let deadline = manifest
        .pointer("/spec/activeDeadlineSeconds")
        .and_then(Value::as_u64);
    if deadline.is_none_or(|seconds| !(1..=DEADLINE_LIMIT_SECONDS).contains(&seconds)) {
        return Err(format!(
            "a temporary pod must have activeDeadlineSeconds between 1 and {DEADLINE_LIMIT_SECONDS}"
        ));
    }
    let namespace = text("/metadata/namespace").ok_or("a temporary pod must have a namespace")?;
    let name = text("/metadata/name").ok_or("a temporary pod must have a name")?;
    Ok((path_segment(namespace)?, path_segment(name)?))
}

/// The cleanup slot registered before creating. If stopped while waiting for the response, it is
/// cleaned up according to that reason after the response arrives.
enum Slot {
    /// Waiting for the response.
    Waiting,
    Created(ChangeTarget),
    /// Stopped. If there is a Client, delete the created object with it. If not, leave it without
    /// deleting.
    Stopped(Option<Client>),
}

async fn create_with(
    connections: &Connections,
    connection_id: &str,
    purpose: TemporaryPurpose,
    manifest: &Value,
) -> Result<TemporaryPodCreation, String> {
    let (namespace, name) = checked(manifest, purpose)?;
    let held = Held {
        target: ChangeTarget::pod(namespace, name, ""),
        deleted_on: move |reason| purpose.deleted_on(reason),
    };
    create_held(connections, connection_id, held, manifest).await
}

/// An object created with cleanup registered.
pub(crate) struct Held<F> {
    /// The kind and name of the object to create. uid is empty until received in the response.
    pub target: ChangeTarget,
    /// Whether to delete the created object when stopping for that reason.
    pub deleted_on: F,
}

/// Creates one object and registers its cleanup for disconnect, exit and Read-only.
/// The caller checks what the body needs (mark and deadline).
pub(crate) async fn create_held(
    connections: &Connections,
    connection_id: &str,
    Held { target, deleted_on }: Held<impl Fn(StopReason) -> bool + Send + 'static>,
    manifest: &Value,
) -> Result<TemporaryPodCreation, String> {
    let resource = target.resource().clone();
    let request = http::Request::post(collection_path(
        &resource.group,
        &resource.version,
        &resource.plural,
        resource.namespace.as_deref(),
    )?)
    .header(http::header::CONTENT_TYPE, "application/json")
    .body(manifest.to_string().into_bytes())
    .map_err(|error| error.to_string())?;
    let request = strict(with_query(
        request,
        &format!("fieldManager={}", crate::change::FIELD_MANAGER),
    )?)?;
    let to = target.destination();
    let client = connections.writable_client(connection_id, &to)?;
    // Register before sending. Registering after the response would not reveal that it was switched
    // to Read-only and then disconnected while waiting.
    let slot = Arc::new(Mutex::new(Slot::Waiting));
    let stopped = slot.clone();
    let hold_id = connections.register_cleanup(connection_id, to, move |reason, client| {
        let deleting = deleted_on(reason).then_some(client);
        let before = std::mem::replace(
            &mut *stopped.lock().unwrap(),
            Slot::Stopped(deleting.clone()),
        );
        Box::pin(async move {
            if let (Slot::Created(created), Some(client)) = (before, deleting) {
                let _ = clean_up(&client, &created).await;
            }
        })
    })?;
    let outcome = send(&client, request, Purpose::Create).await;
    let Ok(ChangeOutcome::Done { object, .. }) = &outcome else {
        connections.works.release(connection_id, hold_id);
        return Ok(TemporaryPodCreation {
            outcome: outcome?,
            hold_id: None,
        });
    };
    let uid = object
        .pointer("/metadata/uid")
        .and_then(Value::as_str)
        .unwrap_or_default();
    let created = Slot::Created(ChangeTarget::new(resource.clone(), uid));
    let before = std::mem::replace(&mut *slot.lock().unwrap(), created);
    // If disconnected while creating, the UI can no longer show anything, so delete the created
    // object here (node-shell is deleted even on Read-only).
    // For other purposes, if it had become Read-only before that, leave it unchanged, and the UI
    // reports that it remains.
    if let Slot::Stopped(Some(client)) = &before {
        let _ = clean_up(client, &ChangeTarget::new(resource, uid)).await;
    }
    Ok(TemporaryPodCreation {
        outcome: outcome?,
        hold_id: matches!(before, Slot::Waiting).then_some(hold_id),
    })
}

/// What to wait for to start.
#[derive(Clone, Copy)]
pub(crate) struct Waited<'a> {
    pub namespace: &'a str,
    pub pod: &'a str,
    pub container: &'a str,
    pub uid: &'a str,
    /// Whether to attach to the main process. If it has already finished, report that it finished
    /// rather than failed, and point to where the output is.
    pub attach: bool,
}

/// Waits until container of the Pod with that uid starts running. The reason for waiting is passed
/// to report.
pub(crate) async fn wait_started(
    client: &Client,
    Waited {
        namespace,
        pod,
        container,
        uid,
        attach,
    }: Waited<'_>,
    report: &(dyn Fn(TerminalEvent) + Sync),
) -> Result<(), String> {
    let pods: Api<Pod> = Api::namespaced(client.clone(), namespace);
    let events: Api<Event> = Api::namespaced(client.clone(), namespace);
    let warnings = || last_warning(events.clone(), uid.to_owned()).boxed();
    let wait = StartWait {
        subject: "the pod",
        state_of: &|object| match start_state(object, uid, container) {
            StartState::Failed(reason) if attach => {
                finished_early(object, container).unwrap_or(StartState::Failed(reason))
            }
            state => state,
        },
        warnings: Some(&warnings),
    };
    wait_running(&pods, pod, wait, report).await
}

/// The text of that Pod's last warning event. None if unreadable or absent.
async fn last_warning(events: Api<Event>, uid: String) -> Option<String> {
    let of_pod = ListParams::default().fields(&format!("involvedObject.uid={uid},type=Warning"));
    let found = within(events.list(&of_pod)).await.ok()?;
    found
        .items
        .into_iter()
        .max_by_key(|event| {
            let seen = event.last_timestamp.as_ref().map(|time| time.0);
            seen.max(event.event_time.as_ref().map(|time| time.0))
        })?
        .message
}

/// Reads from the created Pod's JSON whether container has started running.
/// The main process of a created Pod does not end by itself (a command that only waits, or the
/// shell to connect to).
/// If it is not running now and has finished at least once, it is considered never to run even if
/// waited for. With restartPolicy Always, the state of a container that failed to start is not
/// terminated but waiting (RunContainerError, CrashLoopBackOff). The real reason remains in
/// lastState.
fn start_state(pod: &Value, uid: &str, container: &str) -> StartState {
    let text = |pointer: &str| {
        pod.pointer(pointer)
            .and_then(Value::as_str)
            .unwrap_or_default()
    };
    if text("/metadata/uid") != uid {
        return StartState::Failed("it was deleted and created again".to_owned());
    }
    if !text("/metadata/deletionTimestamp").is_empty() {
        return StartState::Failed("it is being deleted".to_owned());
    }
    // Sidecar states are in initContainerStatuses.
    let lists = ["containerStatuses", "initContainerStatuses"];
    if let Some(reason) = status_of(pod, &lists, container).and_then(exit_of) {
        return StartState::Failed(reason);
    }
    let init = blocking_init(pod, container);
    if matches!(text("/status/phase"), "Failed" | "Succeeded") {
        let written = [text("/status/reason"), text("/status/message")]
            .into_iter()
            .filter(|part| !part.is_empty())
            .collect::<Vec<_>>()
            .join(": ");
        return StartState::Failed(match (written.is_empty(), init) {
            (false, _) => written,
            (true, Some(init)) => init,
            (true, None) => "it has already finished".to_owned(),
        });
    }
    match container_state(pod, &lists, container) {
        StartState::Waiting(reason) => {
            StartState::Waiting(init.or_else(|| unscheduled(pod)).unwrap_or(reason))
        }
        state => state,
    }
}

/// That the container ran and finished before connecting. None if it could not start (StartError
/// and so on) or has not finished.
fn finished_early(pod: &Value, container: &str) -> Option<StartState> {
    let ended = status_of(pod, &["containerStatuses"], container)?.pointer("/state/terminated")?;
    let code = ended.get("exitCode")?.as_i64()?;
    let reason = ended.get("reason").and_then(Value::as_str);
    if matches!(reason, Some("StartError" | "ContainerCannotRun")) {
        return None;
    }
    Some(StartState::Finished(format!(
        "the pod finished before the terminal could attach (exit code {code}). Its output is in Logs"
    )))
}

/// The reason the container finished. None if it has not finished even once, or restarted after
/// finishing and is running now.
fn exit_of(status: &Value) -> Option<String> {
    if status.pointer("/state/running").is_some() {
        return None;
    }
    let text = |pointer: &str| {
        status
            .pointer(pointer)
            .and_then(Value::as_str)
            .filter(|text| !text.is_empty())
    };
    let failing = matches!(
        text("/state/waiting/reason"),
        Some("RunContainerError" | "CrashLoopBackOff")
    );
    let ended = ["/state/terminated", "/lastState/terminated"]
        .into_iter()
        .find_map(|pointer| status.pointer(pointer));
    if ended.is_none() && !failing {
        return None;
    }
    let reason = ended
        .and_then(|ended| ended.get("message")?.as_str())
        .filter(|message| !message.is_empty())
        .or_else(|| text("/state/waiting/message"))
        .map_or_else(
            || {
                let code = ended.and_then(|ended| ended.get("exitCode")?.as_i64());
                code.map_or_else(
                    || "it exited".to_owned(),
                    |code| format!("it exited with code {code}"),
                )
            },
            |message| message.trim().to_owned(),
        );
    let no_shell = reason.contains("exec: \"sh\"") && reason.contains("not found");
    Some(if no_shell {
        format!(
            "{reason}. The image has no shell. Use an image that has one, or add a debug container to a running pod"
        )
    } else {
        reason
    })
}

/// The name and state of the init container being waited on to finish first. None if none.
fn blocking_init(pod: &Value, container: &str) -> Option<String> {
    let status = pod
        .pointer("/status/initContainerStatuses")?
        .as_array()?
        .iter()
        .find(|status| {
            let finished = status.pointer("/state/terminated/exitCode") == Some(&0.into());
            // A sidecar lets the next one proceed once it starts.
            let started = status.get("started") == Some(&true.into());
            !finished && !started
        })?;
    let name = status.get("name")?.as_str()?;
    if name == container {
        return None;
    }
    let described = exit_of(status).unwrap_or_else(|| {
        if status.pointer("/state/running").is_some() {
            return "running".to_owned();
        }
        let waiting = status.pointer("/state/waiting/reason");
        waiting
            .and_then(Value::as_str)
            .unwrap_or("waiting")
            .to_owned()
    });
    Some(format!("init container {name}: {described}"))
}

/// The reason it cannot be placed on a Node. None if placed.
fn unscheduled(pod: &Value) -> Option<String> {
    let condition = pod
        .pointer("/status/conditions")?
        .as_array()?
        .iter()
        .find(|condition| {
            condition.get("type") == Some(&"PodScheduled".into())
                && condition.get("status") == Some(&"False".into())
        })?;
    let message = condition.get("message")?.as_str()?;
    Some(format!("not scheduled yet: {message}"))
}

#[cfg(test)]
pub(crate) mod tests {
    use std::sync::{Arc, Mutex};
    use std::task::{Context, Poll};
    use std::time::Duration;

    use futures::future::BoxFuture;
    use serde_json::json;
    use tauri::ipc::InvokeResponseBody;

    use super::TemporaryPurpose::{DebugCopy, NodeShell, Run, Trial};
    use super::*;
    use crate::access::{WriteAccess, WriteScope};
    use crate::change::Destination;
    use crate::terminal::TerminalMode;
    use crate::tests::collecting;
    use crate::{disconnect, reconnect_with, start_terminal};

    type Answer = Arc<dyn Fn(&str) -> BoxFuture<'static, (u16, Value)> + Send + Sync>;

    /// A fake API server. Keeps the received requests (method and path, body) and returns the
    /// response of answer.
    #[derive(Clone)]
    pub(crate) struct Server {
        answer: Answer,
        received: Arc<Mutex<Vec<(String, Value)>>>,
    }

    impl tower_service::Service<http::Request<kube::client::Body>> for Server {
        type Response = http::Response<String>;
        type Error = std::convert::Infallible;
        type Future = BoxFuture<'static, Result<Self::Response, Self::Error>>;

        fn poll_ready(&mut self, _: &mut Context<'_>) -> Poll<Result<(), Self::Error>> {
            Poll::Ready(Ok(()))
        }

        fn call(&mut self, request: http::Request<kube::client::Body>) -> Self::Future {
            let server = self.clone();
            Box::pin(async move {
                let line = format!("{} {}", request.method(), request.uri().path());
                let body = request.into_body().collect_bytes().await.unwrap();
                let body = serde_json::from_slice(&body).unwrap_or_default();
                server.received.lock().unwrap().push((line.clone(), body));
                let (code, body) = (server.answer)(&line).await;
                Ok(http::Response::builder()
                    .status(code)
                    .body(body.to_string())
                    .unwrap())
            })
        }
    }

    impl Server {
        pub(crate) fn new(
            answer: impl Fn(&str) -> BoxFuture<'static, (u16, Value)> + Send + Sync + 'static,
        ) -> Self {
            Self {
                answer: Arc::new(answer),
                received: Arc::default(),
            }
        }

        /// Returns the uid-1 Pod for creation and an empty body otherwise.
        fn creating() -> Self {
            Self::new(|line| {
                let created = line.starts_with("POST");
                async move { (200, if created { copy("uid-1") } else { json!({}) }) }.boxed()
            })
        }

        fn client(&self) -> Client {
            Client::new(self.clone(), "default")
        }

        fn lines(&self) -> Vec<String> {
            let received = self.received.lock().unwrap();
            received.iter().map(|(line, _)| line.clone()).collect()
        }

        /// The body of that request.
        pub(crate) fn bodies(&self, wanted: &str) -> Vec<Value> {
            let received = self.received.lock().unwrap();
            received
                .iter()
                .filter(|(line, _)| line == wanted)
                .map(|(_, body)| body.clone())
                .collect()
        }

        /// The uid of the deleted target.
        fn deleted(&self) -> Vec<Value> {
            self.bodies("DELETE /api/v1/namespaces/shop/pods/web-copy")
                .iter()
                .map(|body| body["preconditions"]["uid"].clone())
                .collect()
        }
    }

    fn copy(uid: &str) -> Value {
        json!({
            "apiVersion": "v1", "kind": "Pod",
            "metadata": {
                "name": "web-copy", "namespace": "shop", "uid": uid,
                "labels": { TEMPORARY_LABEL: "debug-copy" },
            },
            "spec": { "activeDeadlineSeconds": 60, "containers": [{ "name": "app" }] },
        })
    }

    /// A Pod with the purpose mark.
    fn made_for(purpose: TemporaryPurpose) -> Value {
        let mut pod = copy("");
        pod["metadata"]["labels"][TEMPORARY_LABEL] = json!(purpose.label());
        pod
    }

    pub(crate) fn writable(server: &Server) -> Connections {
        let connections = Connections::default();
        connections.insert("1", server.client(), false);
        connections
    }

    fn waited<'a>(namespace: &'a str, pod: &'a str, uid: &'a str) -> Waited<'a> {
        Waited {
            namespace,
            pod,
            container: "app",
            uid,
            attach: false,
        }
    }

    /// Leave time for spawned cleanup to run.
    pub(crate) async fn settle() {
        tokio::time::sleep(Duration::from_millis(100)).await;
    }

    #[test]
    fn rejects_bodies_missing_mark_deadline_or_name_and_non_pod_bodies_without_sending() {
        let without = |parent: &str, key: &str| {
            let mut manifest = copy("");
            manifest
                .pointer_mut(parent)
                .unwrap()
                .as_object_mut()
                .unwrap()
                .remove(key);
            checked(&manifest, DebugCopy).map(|_| ()).unwrap_err()
        };
        assert!(without("/metadata", "labels").contains(TEMPORARY_LABEL));
        assert!(without("/spec", "activeDeadlineSeconds").contains("activeDeadlineSeconds"));
        assert!(without("/metadata", "name").contains("name"));
        assert!(without("/metadata", "namespace").contains("namespace"));
        assert!(without("", "kind").contains("v1 Pod"));
        let mut endless = copy("");
        endless["spec"]["activeDeadlineSeconds"] = json!(0);
        assert!(checked(&endless, DebugCopy).is_err());
        // Too long a deadline is rejected too.
        endless["spec"]["activeDeadlineSeconds"] = json!(DEADLINE_LIMIT_SECONDS + 1);
        assert!(checked(&endless, DebugCopy).is_err());
        endless["spec"]["activeDeadlineSeconds"] = json!(DEADLINE_LIMIT_SECONDS);
        assert!(checked(&endless, DebugCopy).is_ok());
        let mut elsewhere = copy("");
        elsewhere["metadata"]["name"] = json!("../secrets/x");
        assert!(checked(&elsewhere, DebugCopy).is_err());
        assert_eq!(checked(&copy(""), DebugCopy), Ok(("shop", "web-copy")));
        // The mark differs from the requested purpose, so that whether to delete on Read-only
        // cannot be changed by rewriting the mark.
        for purpose in [Run, NodeShell, Trial] {
            assert!(
                checked(&copy(""), purpose)
                    .unwrap_err()
                    .contains(purpose.label())
            );
        }
    }

    #[test]
    fn does_not_create_on_a_read_only_connection_or_in_a_namespace_outside_the_writable_scope() {
        tauri::async_runtime::block_on(async {
            let server = Server::creating();
            let connections = writable(&server);
            connections.set_read_only("1", true).unwrap();
            let refused = create_with(&connections, "1", DebugCopy, &copy(""))
                .await
                .unwrap_err();
            assert!(refused.contains("read-only"), "{refused}");
            assert!(server.lines().is_empty());
        });
    }

    #[test]
    fn deletes_the_created_pod_once_by_the_response_uid_on_disconnect_and_exit() {
        for exit in [false, true] {
            let server = Server::creating();
            let connections = tauri::async_runtime::block_on(async {
                let connections = writable(&server);
                let created = create_with(&connections, "1", DebugCopy, &copy(""))
                    .await
                    .unwrap();
                assert!(created.hold_id.is_some());
                assert!(matches!(created.outcome, ChangeOutcome::Done { .. }));
                assert!(server.deleted().is_empty());
                connections
            });
            if exit {
                connections.shutdown();
            } else {
                tauri::async_runtime::block_on(async {
                    disconnect(&connections, "1");
                    disconnect(&connections, "1");
                    settle().await;
                });
            }
            assert_eq!(server.deleted(), [json!("uid-1")], "exit: {exit}");
        }
    }

    #[test]
    fn read_only_removes_the_registration_without_deleting_and_later_disconnect_keeps_it() {
        tauri::async_runtime::block_on(async {
            let server = Server::creating();
            let connections = writable(&server);
            create_with(&connections, "1", DebugCopy, &copy(""))
                .await
                .unwrap();
            connections.set_read_only("1", true).unwrap();
            connections.set_read_only("1", false).unwrap();
            disconnect(&connections, "1");
            settle().await;
            assert!(server.deleted().is_empty());
        });
    }

    #[test]
    fn does_not_delete_past_the_deadline_even_on_disconnect_or_exit_before_the_watcher_cleans_up() {
        for exit in [false, true] {
            let server = Server::creating();
            let connections = tauri::async_runtime::block_on(async {
                let connections = writable(&server);
                create_with(&connections, "1", DebugCopy, &copy(""))
                    .await
                    .unwrap();
                let mut table = connections.clients.lock().unwrap();
                table.connections.get_mut("1").unwrap().access = WriteAccess::Writable {
                    scope: WriteScope::All,
                    until: Some(1),
                };
                drop(table);
                connections
            });
            if exit {
                connections.shutdown();
            } else {
                disconnect(&connections, "1");
            }
            tauri::async_runtime::block_on(settle());
            assert!(server.deleted().is_empty(), "exit: {exit}");
        }
    }

    #[test]
    fn keeps_a_pod_decided_to_be_kept_and_does_not_unregister_for_a_wrong_id_or_connection() {
        tauri::async_runtime::block_on(async {
            let server = Server::creating();
            let connections = writable(&server);
            let created = create_with(&connections, "1", DebugCopy, &copy(""))
                .await
                .unwrap();
            let id = created.hold_id.unwrap();
            // Other work (watch and so on) cannot be removed through this path.
            let watch = connections
                .register("1", crate::work::Needs::Connection, |_| {
                    Box::new(|_| Box::pin(async {}))
                })
                .unwrap();
            connections.works.release("1", watch);
            connections.works.release("2", id);
            assert_eq!(connections.works.stop_all().len(), 2);

            let created = create_with(&connections, "1", DebugCopy, &copy(""))
                .await
                .unwrap();
            connections.works.release("1", created.hold_id.unwrap());
            disconnect(&connections, "1");
            settle().await;
            assert!(server.deleted().is_empty());
        });
    }

    #[test]
    fn reconnected_connection_deletes_once_with_the_new_client() {
        tauri::async_runtime::block_on(async {
            let (before, after) = (Server::creating(), Server::creating());
            let connections = writable(&before);
            create_with(&connections, "1", DebugCopy, &copy(""))
                .await
                .unwrap();
            let client = after.client();
            reconnect_with(&connections, "1", |_, _| async { Ok(client) })
                .await
                .unwrap();
            disconnect(&connections, "1");
            settle().await;
            assert!(before.deleted().is_empty());
            assert_eq!(after.deleted(), [json!("uid-1")]);
        });
    }

    #[test]
    fn disconnect_while_creating_deletes_the_object_and_read_only_keeps_it_even_if_cut_later() {
        // Switching to Read-only, or disconnecting.
        for (lock, cut) in [(false, true), (true, false), (true, true)] {
            tauri::async_runtime::block_on(async {
                let connections = Arc::new(Connections::default());
                let changing = connections.clone();
                let server = Server::new(move |line| {
                    if line.starts_with("POST") {
                        if lock {
                            changing.set_read_only("1", true).unwrap();
                        }
                        if cut {
                            disconnect(&changing, "1");
                        }
                    }
                    async { (201, copy("uid-1")) }.boxed()
                });
                connections.insert("1", server.client(), false);
                let created = create_with(&connections, "1", DebugCopy, &copy(""))
                    .await
                    .unwrap();
                assert_eq!(created.hold_id, None);
                settle().await;
                let deleted = server.deleted().len();
                assert_eq!(deleted, usize::from(!lock), "lock: {lock}, cut: {cut}");
                assert!(connections.works.stop_all().is_empty());
            });
        }
    }

    #[test]
    fn read_only_deletes_only_node_shell_once_by_response_uid_and_keeps_rejecting_writes() {
        for purpose in [DebugCopy, Run, NodeShell, Trial] {
            tauri::async_runtime::block_on(async {
                let server = Server::creating();
                let connections = writable(&server);
                // Pods created by another connection are not touched.
                let other = Server::creating();
                connections.insert("2", other.client(), false);
                create_with(&connections, "2", purpose, &made_for(purpose))
                    .await
                    .unwrap();
                create_with(&connections, "1", purpose, &made_for(purpose))
                    .await
                    .unwrap();
                connections.set_read_only("1", true).unwrap();
                settle().await;
                let deletes = usize::from(purpose == NodeShell);
                assert_eq!(server.deleted(), vec![json!("uid-1"); deletes]);
                // Only the creation and deletion of the created Pod were sent.
                assert_eq!(server.lines().len(), 1 + deletes, "{purpose:?}");
                assert!(other.deleted().is_empty());
                let to = Destination::Namespace("shop".to_owned());
                assert!(connections.writable_client("1", &to).is_err());
                disconnect(&connections, "1");
                settle().await;
                assert_eq!(server.deleted().len(), deletes);
            });
        }
    }

    #[test]
    fn node_shell_deletes_the_response_uid_when_expired_or_read_only_while_awaiting_creation() {
        tauri::async_runtime::block_on(async {
            let server = Server::creating();
            let connections = writable(&server);
            create_with(&connections, "1", NodeShell, &made_for(NodeShell))
                .await
                .unwrap();
            connections
                .clients
                .lock()
                .unwrap()
                .connections
                .get_mut("1")
                .unwrap()
                .access = WriteAccess::Writable {
                scope: WriteScope::All,
                until: Some(1),
            };
            connections.expire("1", Some(1), 2);
            settle().await;
            assert_eq!(server.deleted(), [json!("uid-1")]);

            let connections = Arc::new(Connections::default());
            let changing = connections.clone();
            let server = Server::new(move |line| {
                if line.starts_with("POST") {
                    changing.set_read_only("1", true).unwrap();
                }
                async { (201, copy("uid-9")) }.boxed()
            });
            connections.insert("1", server.client(), false);
            let created = create_with(&connections, "1", NodeShell, &made_for(NodeShell))
                .await
                .unwrap();
            assert_eq!(created.hold_id, None);
            settle().await;
            assert_eq!(server.deleted(), [json!("uid-9")]);
        });
    }

    /// For a Pod recreated with the same name, the API server tells by uid and returns 409.
    #[test]
    fn sends_the_created_uid_for_another_pod_of_the_same_name_and_does_nothing_when_rejected() {
        tauri::async_runtime::block_on(async {
            let server = Server::new(|line| {
                let created = line.starts_with("POST");
                async move {
                    if created {
                        return (201, copy("uid-1"));
                    }
                    let refused = json!({
                        "kind": "Status", "apiVersion": "v1", "status": "Failure",
                        "message": "the UID in the precondition does not match", "code": 409,
                    });
                    (409, refused)
                }
                .boxed()
            });
            let connections = writable(&server);
            create_with(&connections, "1", NodeShell, &made_for(NodeShell))
                .await
                .unwrap();
            connections.set_read_only("1", true).unwrap();
            settle().await;
            assert_eq!(server.deleted(), [json!("uid-1")]);
            let deletes = server
                .lines()
                .iter()
                .filter(|line| line.starts_with("DELETE"))
                .count();
            assert_eq!(deletes, 1);
        });
    }

    #[test]
    fn exiting_right_after_expiry_or_read_only_waits_until_node_shell_is_deleted() {
        for expired in [false, true] {
            let server = Server::new(|line| {
                let created = line.starts_with("POST");
                async move {
                    if !created {
                        tokio::time::sleep(Duration::from_millis(200)).await;
                    }
                    (200, if created { copy("uid-1") } else { json!({}) })
                }
                .boxed()
            });
            let connections = tauri::async_runtime::block_on(async {
                let connections = writable(&server);
                create_with(&connections, "1", NodeShell, &made_for(NodeShell))
                    .await
                    .unwrap();
                connections
            });
            if expired {
                let mut table = connections.clients.lock().unwrap();
                table.connections.get_mut("1").unwrap().access = WriteAccess::Writable {
                    scope: WriteScope::All,
                    until: Some(1),
                };
            } else {
                connections.set_read_only("1", true).unwrap();
            }
            let started = std::time::Instant::now();
            connections.shutdown();
            assert!(started.elapsed() >= Duration::from_millis(150), "{expired}");
            assert_eq!(server.deleted(), [json!("uid-1")]);
        }
    }

    #[test]
    fn attaching_to_the_main_process_reports_that_it_finished_early_and_where_the_output_is() {
        let ended = |terminated: Value| {
            let mut pod = copy("uid-1");
            pod["status"] = json!({
                "phase": "Succeeded",
                "containerStatuses": [{ "name": "app", "state": { "terminated": terminated } }],
            });
            finished_early(&pod, "app")
        };
        let Some(StartState::Finished(message)) = ended(json!({ "exitCode": 3 })) else {
            panic!("should report that it finished");
        };
        assert!(message.contains("exit code 3"), "{message}");
        assert!(message.contains("Logs"), "{message}");
        // For what could not start, report that reason.
        assert_eq!(
            ended(json!({ "exitCode": 128, "reason": "StartError" })),
            None
        );
        assert_eq!(finished_early(&copy("uid-1"), "app"), None);
    }

    #[test]
    fn rejected_creation_is_not_registered() {
        tauri::async_runtime::block_on(async {
            let server = Server::new(|_| {
                async {
                    let refused = json!({
                        "kind": "Status", "apiVersion": "v1", "status": "Failure",
                        "message": "exceeded quota", "code": 403,
                    });
                    (403, refused)
                }
                .boxed()
            });
            let connections = writable(&server);
            let created = create_with(&connections, "1", DebugCopy, &copy(""))
                .await
                .unwrap();
            assert!(matches!(
                created.outcome,
                ChangeOutcome::Rejected { code: 403, .. }
            ));
            assert_eq!(created.hold_id, None);
            assert!(connections.works.stop_all().is_empty());
        });
    }

    #[test]
    fn container_that_failed_to_start_counts_as_failed_even_when_waiting_with_the_real_reason() {
        let shell = "exec: \"sh\": executable file not found in $PATH";
        let state = |status: Value| {
            let mut pod = copy("uid-1");
            let mut status = status;
            status["name"] = json!("app");
            pod["status"] = json!({ "phase": "Running", "containerStatuses": [status] });
            start_state(&pod, "uid-1", "app")
        };
        // The two shapes of a Pod with restartPolicy Always observed on the development cluster.
        let first = state(json!({
            "state": { "waiting": { "reason": "RunContainerError", "message": shell } },
            "lastState": {},
        }));
        let later = state(json!({
            "state": { "waiting": { "reason": "CrashLoopBackOff", "message": "back-off 10s restarting failed container" } },
            "lastState": { "terminated": { "exitCode": 128, "reason": "StartError", "message": shell } },
        }));
        for failed in [first, later] {
            let StartState::Failed(reason) = failed else {
                panic!("should be a failure");
            };
            assert!(reason.starts_with(shell), "{reason}");
            assert!(reason.contains("The image has no shell"), "{reason}");
        }
        assert_eq!(
            state(json!({ "state": { "terminated": { "exitCode": 3 } } })),
            StartState::Failed("it exited with code 3".into())
        );
        assert_eq!(
            state(json!({ "state": { "waiting": { "reason": "ContainerCreating" } } })),
            StartState::Waiting("ContainerCreating".into())
        );
        assert_eq!(
            state(json!({ "state": { "running": {} } })),
            StartState::Running
        );
        // Restarted after exceeding the memory limit and is running now.
        assert_eq!(
            state(json!({
                "restartCount": 1,
                "state": { "running": {} },
                "lastState": { "terminated": { "exitCode": 137, "reason": "OOMKilled" } },
            })),
            StartState::Running
        );
    }

    #[test]
    fn reports_unschedulable_reason_blocking_init_container_and_replacement_by_another_pod() {
        let with = |status: Value| {
            let mut pod = copy("uid-1");
            pod["status"] = status;
            pod
        };
        let unscheduled = with(json!({
            "phase": "Pending",
            "conditions": [{ "type": "PodScheduled", "status": "False", "message": "0/1 nodes are available" }],
        }));
        assert_eq!(
            start_state(&unscheduled, "uid-1", "app"),
            StartState::Waiting("not scheduled yet: 0/1 nodes are available".into())
        );
        let init = |phase: &str| {
            with(json!({
                "phase": phase,
                "initContainerStatuses": [
                    { "name": "proxy", "started": true, "state": { "running": {} } },
                    { "name": "done", "state": { "terminated": { "exitCode": 0 } } },
                    { "name": "migrate", "state": { "terminated": { "exitCode": 1 } } },
                ],
                "containerStatuses": [
                    { "name": "app", "state": { "waiting": { "reason": "PodInitializing" } } },
                ],
            }))
        };
        // Wait while it may be retried, and fail once the Pod finishes.
        let reason = "init container migrate: it exited with code 1";
        assert_eq!(
            start_state(&init("Pending"), "uid-1", "app"),
            StartState::Waiting(reason.into())
        );
        assert_eq!(
            start_state(&init("Failed"), "uid-1", "app"),
            StartState::Failed(reason.into())
        );
        assert_eq!(
            start_state(&copy("uid-2"), "uid-1", "app"),
            StartState::Failed("it was deleted and created again".into())
        );
        let mut deleting = copy("uid-1");
        deleting["metadata"]["deletionTimestamp"] = json!("2026-12-23T00:00:00Z");
        assert_eq!(
            start_state(&deleting, "uid-1", "app"),
            StartState::Failed("it is being deleted".into())
        );
    }

    #[tokio::test(start_paused = true)]
    async fn adds_a_warning_event_when_the_wait_reason_is_unchanged_and_reports_the_last_on_timeout()
     {
        let server = Server::new(|line| {
            let events = line.ends_with("/events");
            async move {
                let mut pod = copy("uid-1");
                pod["status"] = json!({
                    "phase": "Pending",
                    "containerStatuses": [
                        { "name": "app", "image": "", "imageID": "", "ready": false, "restartCount": 0,
                          "state": { "waiting": { "reason": "ContainerCreating" } } },
                    ],
                });
                let event = |message: &str, at: &str| {
                    json!({ "metadata": {}, "involvedObject": {}, "message": message, "lastTimestamp": at })
                };
                let list = json!({
                    "kind": "EventList", "apiVersion": "v1", "metadata": {},
                    "items": [
                        event("Multi-Attach error for volume", "2026-12-23T00:01:00Z"),
                        event("older", "2026-12-23T00:00:00Z"),
                    ],
                });
                (200, if events { list } else { pod })
            }
            .boxed()
        });
        let messages = Mutex::new(Vec::new());
        let report = |event: TerminalEvent| {
            if let TerminalEvent::Status { message } = event {
                messages.lock().unwrap().push(message);
            }
        };
        let client = server.client();
        let ended = wait_started(&client, waited("shop", "web-copy", "uid-1"), &report).await;
        assert_eq!(
            messages.into_inner().unwrap(),
            [
                "Waiting for the pod: ContainerCreating",
                "Waiting for the pod: ContainerCreating (Multi-Attach error for volume)",
            ]
        );
        assert_eq!(
            ended.unwrap_err(),
            "the pod did not start within 180 seconds: ContainerCreating (Multi-Attach error for volume)"
        );
    }

    /// On Read-only, a terminal waiting for startup is aborted without sending exec, and a terminal
    /// that has started connecting is closed after a grace period.
    #[test]
    fn read_only_while_waiting_for_startup_aborts_without_connecting_and_gives_grace_after_connecting()
     {
        for started in [false, true] {
            tauri::async_runtime::block_on(async {
                let server = Server::new(move |line| {
                    let exec = line.ends_with("/exec");
                    async move {
                        // The exec response is not returned. It stays stuck while connecting.
                        if exec {
                            return std::future::pending().await;
                        }
                        let mut pod = copy("uid-1");
                        let state = if started { "running" } else { "waiting" };
                        pod["status"] = json!({
                            "phase": "Running",
                            "containerStatuses": [
                                { "name": "app", "image": "", "imageID": "", "ready": false,
                                  "restartCount": 0, "state": { state: {} } },
                            ],
                        });
                        (200, pod)
                    }
                    .boxed()
                });
                let connections = writable(&server);
                let (channel, received) = collecting::<InvokeResponseBody>();
                let id = start_terminal(
                    &connections,
                    "1".into(),
                    "shop".into(),
                    "web-copy".into(),
                    "app".into(),
                    TerminalMode::Temporary {
                        uid: "uid-1".into(),
                        attach: false,
                    },
                    (80, 24),
                    channel,
                )
                .unwrap();
                let events = Arc::downgrade(&connections.terminals.lock().unwrap()[&id].events);
                settle().await;
                connections.set_read_only("1", true).unwrap();
                settle().await;
                // An aborted task releases the notification sender it held. During the grace period
                // it still holds it.
                assert_eq!(events.upgrade().is_some(), started);
                let execs = server
                    .lines()
                    .iter()
                    .filter(|line| line.contains("/exec"))
                    .count();
                assert_eq!(execs, usize::from(started));
                assert_eq!(
                    received.lock().unwrap().last(),
                    Some(
                        &json!({ "kind": "end", "error": "read-only mode was turned on", "exited": false })
                    ),
                );
            });
        }
    }

    // Run with cargo test -- --ignored. Creates its own namespace and deletes it at the end.
    #[test]
    #[ignore = "requires the development cluster"]
    fn on_the_dev_cluster_enters_a_copy_deletes_it_on_disconnect_and_reports_missing_shell() {
        use k8s_openapi::api::core::v1::Namespace;
        use kube::api::{DeleteParams, PostParams};

        tauri::async_runtime::block_on(async {
            let (client, _) = crate::cluster::connect(
                &crate::cluster::KubeconfigSource::Default,
                crate::cluster::DEV_CONTEXT,
                &Arc::default(),
            )
            .await
            .unwrap();
            let namespaces: Api<Namespace> = Api::all(client.clone());
            let name = format!("idea-f-temporary-{}", std::process::id());
            let namespace =
                serde_json::from_value(json!({ "metadata": { "name": name } })).unwrap();
            namespaces
                .create(&PostParams::default(), &namespace)
                .await
                .unwrap();
            let checked = std::panic::AssertUnwindSafe(check_copies(&client, &name))
                .catch_unwind()
                .await;
            namespaces
                .delete(&name, &DeleteParams::default())
                .await
                .unwrap();
            if let Err(panic) = checked {
                std::panic::resume_unwind(panic);
            }
        });
    }

    async fn check_copies(client: &Client, namespace: &str) {
        let connections = Connections::default();
        connections.insert("1", client.clone(), false);
        let manifest = |name: &str, image: &str| {
            let script = "trap 'exit 0' TERM INT; while :; do sleep 3600 & wait $!; done";
            json!({
                "apiVersion": "v1", "kind": "Pod",
                "metadata": {
                    "name": name, "namespace": namespace,
                    "labels": { TEMPORARY_LABEL: "debug-copy" },
                },
                "spec": {
                    "activeDeadlineSeconds": 600,
                    "automountServiceAccountToken": false,
                    "containers": [{
                        "name": "app", "image": image, "imagePullPolicy": "IfNotPresent",
                        "command": ["sh", "-c", script],
                    }],
                },
            })
        };
        let create = async |name: &str, image: &str| {
            let created = create_with(&connections, "1", DebugCopy, &manifest(name, image))
                .await
                .unwrap();
            assert!(created.hold_id.is_some());
            let ChangeOutcome::Done { object, .. } = created.outcome else {
                panic!("creation should succeed: {:?}", created.outcome);
            };
            object["metadata"]["uid"].as_str().unwrap().to_owned()
        };
        let report = |_: TerminalEvent| {};
        // The ServiceAccount is created a little after the namespace is created.
        tokio::time::sleep(Duration::from_secs(3)).await;

        let uid = create("shell", "busybox").await;
        wait_started(client, waited(namespace, "shell", &uid), &report)
            .await
            .unwrap();
        let mode = TerminalMode::Temporary { uid, attach: false };
        let opened = crate::terminal::open(client, namespace, "shell", "app", &mode, &report).await;
        assert!(opened.is_ok());
        drop(opened);

        // An image with no shell that k3s uses for every Pod.
        let node = Api::<k8s_openapi::api::core::v1::Node>::all(client.clone())
            .list(&ListParams::default())
            .await
            .unwrap();
        let pause = node.items[0]
            .status
            .iter()
            .flat_map(|status| status.images.iter().flatten())
            .flat_map(|image| image.names.iter().flatten())
            .find(|name| name.contains("pause:"))
            .cloned()
            .expect("there should be a pause image");
        let uid = create("no-shell", &pause).await;
        let failed = wait_started(client, waited(namespace, "no-shell", &uid), &report)
            .await
            .unwrap_err();
        assert!(failed.contains("The image has no shell"), "{failed}");

        check_attach(&connections, namespace).await;
        disconnect(&connections, "1");
        let pods: Api<Pod> = Api::namespaced(client.clone(), namespace);
        for _ in 0..40 {
            if pods
                .list(&ListParams::default())
                .await
                .unwrap()
                .items
                .is_empty()
            {
                return check_read_only(client, namespace).await;
            }
            tokio::time::sleep(Duration::from_secs(1)).await;
        }
        panic!("the copy remains after disconnecting");
    }

    /// Attaches to the main process shell, and ending it with exit arrives as the end of the
    /// command.
    async fn check_attach(connections: &Connections, namespace: &str) {
        let mut pod = made_for(Run);
        pod["metadata"]["name"] = json!("run");
        pod["metadata"]["namespace"] = json!(namespace);
        pod["metadata"].as_object_mut().unwrap().remove("uid");
        pod["spec"] = json!({
            "activeDeadlineSeconds": 600, "restartPolicy": "Never",
            "containers": [{
                "name": "app", "image": "busybox", "imagePullPolicy": "IfNotPresent",
                "command": ["sh"], "stdin": true, "tty": true,
            }],
        });
        let created = create_with(connections, "1", Run, &pod).await.unwrap();
        let ChangeOutcome::Done { object, .. } = created.outcome else {
            panic!("creation should succeed: {:?}", created.outcome);
        };
        let (channel, received) = collecting::<InvokeResponseBody>();
        let id = start_terminal(
            connections,
            "1".into(),
            namespace.into(),
            "run".into(),
            "app".into(),
            TerminalMode::Temporary {
                uid: object["metadata"]["uid"].as_str().unwrap().to_owned(),
                attach: true,
            },
            (80, 24),
            channel,
        )
        .unwrap();
        let has = async |kind: &str| {
            for _ in 0..300 {
                let found = received
                    .lock()
                    .unwrap()
                    .iter()
                    .rev()
                    .find_map(|event| (event["kind"] == kind).then(|| event.clone()));
                if let Some(event) = found {
                    return event;
                }
                tokio::time::sleep(Duration::from_millis(100)).await;
            }
            panic!("{kind} does not arrive: {:?}", received.lock().unwrap());
        };
        assert_eq!(has("connected").await["input"], true);
        crate::terminal_input_with(connections, id, "exit 3\r".into());
        assert_eq!(has("end").await["exited"], true);
    }

    /// Switching to Read-only deletes only the Node investigation Pod, and other Pods remain.
    async fn check_read_only(client: &Client, namespace: &str) {
        let connections = Connections::default();
        connections.insert("1", client.clone(), false);
        for (name, purpose) in [("kept", Run), ("node", NodeShell)] {
            let mut pod = made_for(purpose);
            pod["metadata"]["name"] = json!(name);
            pod["metadata"]["namespace"] = json!(namespace);
            pod["metadata"].as_object_mut().unwrap().remove("uid");
            pod["spec"]["terminationGracePeriodSeconds"] = json!(1);
            pod["spec"]["containers"][0]["image"] = json!("busybox");
            pod["spec"]["containers"][0]["command"] = json!(["sleep", "600"]);
            let created = create_with(&connections, "1", purpose, &pod).await.unwrap();
            assert!(created.hold_id.is_some(), "{:?}", created.outcome);
        }
        connections.set_read_only("1", true).unwrap();
        let pods: Api<Pod> = Api::namespaced(client.clone(), namespace);
        for _ in 0..40 {
            if pods.get_opt("node").await.unwrap().is_none() {
                let kept = pods.get("kept").await.unwrap();
                assert!(kept.metadata.deletion_timestamp.is_none());
                return;
            }
            tokio::time::sleep(Duration::from_secs(1)).await;
        }
        panic!("the Node investigation Pod remains after switching to Read-only");
    }
}
