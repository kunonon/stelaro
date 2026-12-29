//! The shape of list (list_resources) failures, reading one page at a time to search to the end
//! past the limit, and the watch that receives the continuation of a list that was read.

use std::collections::BTreeMap;
use std::pin::pin;
use std::time::Duration;

use futures::StreamExt;
use kube::Client;
use kube::api::WatchParams;
use kube::core::{Request, Status, WatchEvent};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use tokio::time::Instant;

use crate::Connections;
use crate::cluster::{self, ListCursor, PageForm, ResourceRow, ResourceTable, Table};
use crate::operations::expecting;
use crate::work::Needs;

/// Why the list could not be read. code is the HTTP code the API server returned, None when there
/// was no response. The UI decides by this, not by the message, whether to stop re-reading a
/// rejected (403) kind in the background and whether the continuation key expired (410).
#[derive(Serialize, Debug, PartialEq)]
pub struct ListRefusal {
    pub code: Option<u16>,
    pub error: String,
}

impl From<(Option<u16>, String)> for ListRefusal {
    fn from((code, error): (Option<u16>, String)) -> Self {
        Self { code, error }
    }
}

impl From<String> for ListRefusal {
    fn from(error: String) -> Self {
        Self { code: None, error }
    }
}

/// One page of a list. next is the continuation key, None on the last page.
#[derive(Serialize, Debug, PartialEq)]
pub struct ListPage {
    pub table: ResourceTable,
    pub next: Option<String>,
}

/// Reads just one page of a list. start is the continuation key (None for the first page) and the
/// number of items read up to the previous page. The UI decides whether to keep reading, so no
/// state is held here (canceling just means not asking for the next page).
#[allow(clippy::too_many_arguments)]
pub async fn page(
    client: &Client,
    group: &str,
    version: &str,
    plural: &str,
    namespaced: bool,
    namespace: Option<&str>,
    fields: &[String],
    start: (Option<&str>, usize),
) -> Result<ListPage, ListRefusal> {
    let (table, next) = cluster::list_page(
        client, group, version, plural, namespaced, namespace, fields, start,
    )
    .await?;
    Ok(ListPage { table, next })
}

/// Seconds until the API server is asked to close the watch (the upper limit kube allows is under
/// 295 seconds). When closed, the UI re-reads the list. Values that do not arrive even when they
/// change (such as CRD date columns) are brought up to date at this interval.
const WATCH_SECONDS: u32 = 290;
/// Even if the connection is lost without a close notice arriving, end after this long.
const WATCH_LIMIT: Duration = Duration::from_secs(WATCH_SECONDS as u64 + 30);
const LOST: &str = "the watch did not end in time; the connection may have been lost";
/// How long to wait for further changes after a change arrives before sending to the UI.
const BATCH_DELAY: Duration = Duration::from_millis(300);
/// Interval at which to send to the UI when changes do not pause. This keeps the UI from rebuilding
/// the table nonstop on Event or Lease lists.
const BATCH_INTERVAL: Duration = Duration::from_secs(2);
/// Text kept in the Operation Log when the watch is rejected.
const WATCH_REFUSED: &str = "watching is not allowed; the list is read again instead";

/// Which list's continuation to receive. For fields, pass the same list as when that list was read
/// (to keep the row shape consistent).
#[derive(Deserialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct WatchTarget {
    pub group: String,
    pub version: String,
    pub plural: String,
    pub namespaced: bool,
    pub namespace: Option<String>,
    #[serde(default)]
    pub fields: Vec<String>,
    pub cursor: ListCursor,
}

/// What the watch sends to the UI.
#[derive(Serialize, Debug, PartialEq)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum ListChange {
    /// Rows to add or replace, and rows that disappeared (their contents just before). The row
    /// shape is the same as in the list.
    Changes {
        rows: Vec<ResourceRow>,
        removed: Vec<ResourceRow>,
    },
    /// No changes, but still connected (bookmark).
    Alive,
    /// Ended. Nothing is sent after this.
    End {
        reason: EndReason,
        error: Option<String>,
    },
}

#[derive(Serialize, Clone, Copy, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub enum EndReason {
    /// Time ran out and the API server closed it.
    Closed,
    /// The continuation can no longer be received (the version is too old, or the columns changed).
    /// Re-reading the list allows continuing.
    Expired,
    /// This kind cannot be watched (no permission, no verb, or no uid).
    Refused,
    /// Communication failure and the like.
    Failed,
}

type End = (EndReason, Option<String>);

/// Starts receiving the continuation of a list and returns the ID used to stop it (Works::finish).
/// On disconnect, the list of work tied to the connection (work.rs) stops it.
pub(crate) fn start_watch(
    connections: &Connections,
    connection_id: &str,
    target: WatchTarget,
    send: impl Fn(ListChange) -> bool + Send + Sync + 'static,
) -> Result<u64, String> {
    /// Dropping it stops the watch.
    struct Watching(tauri::async_runtime::JoinHandle<()>);
    impl Drop for Watching {
        fn drop(&mut self) {
            self.0.abort();
        }
    }
    let client = connections.client(connection_id)?;
    let works = connections.works.clone();
    connections.register(connection_id, Needs::Connection, |id| {
        let watching = Watching(tauri::async_runtime::spawn(async move {
            watch(&client, &target, send).await;
            works.finish(id);
        }));
        Box::new(move |_| {
            drop(watching);
            Box::pin(async {})
        })
    })
}

/// Sends changes until it ends, then sends End last. If send returns false (the UI closed), stop
/// without sending anything.
async fn watch(client: &Client, target: &WatchTarget, send: impl Fn(ListChange) -> bool) {
    let end = tokio::time::timeout(WATCH_LIMIT, follow(client, target, &send))
        .await
        .unwrap_or_else(|_| Some((EndReason::Failed, Some(LOST.to_owned()))));
    if let Some((reason, error)) = end {
        send(ListChange::End { reason, error });
    }
}

/// Returns why it ended. None if the UI is closed.
async fn follow(
    client: &Client,
    target: &WatchTarget,
    send: &impl Fn(ListChange) -> bool,
) -> Option<End> {
    let request = match watch_request(target) {
        Ok(request) => request,
        Err(error) => return Some((EndReason::Failed, Some(error))),
    };
    let opened = cluster::within_code(client.request_events::<Table<Value>>(request));
    let events = match expecting(403, WATCH_REFUSED, opened).await {
        Ok(events) => events,
        Err((code, error)) => return Some((reason_of(code), Some(error))),
    };
    let mut events = pin!(events);
    let mut batch = Batch::default();
    loop {
        let event = tokio::select! {
            // Even if changes do not pause, send first when the time to send comes.
            biased;
            () = tokio::time::sleep_until(batch.due.unwrap_or_else(Instant::now)), if batch.due.is_some() => {
                if !batch.send(send) {
                    return None;
                }
                continue;
            }
            event = events.next() => event,
        };
        let end = match event {
            Some(Ok(WatchEvent::Added(table) | WatchEvent::Modified(table))) => {
                match target.rows(table) {
                    Ok(rows) => {
                        batch.add(rows, false);
                        continue;
                    }
                    Err(end) => end,
                }
            }
            Some(Ok(WatchEvent::Deleted(table))) => match target.rows(table) {
                Ok(rows) => {
                    batch.add(rows, true);
                    continue;
                }
                Err(end) => end,
            },
            Some(Ok(WatchEvent::Bookmark(_))) => {
                if !send(ListChange::Alive) {
                    return None;
                }
                continue;
            }
            Some(Ok(WatchEvent::Error(status))) => ended_by(*status),
            None => (EndReason::Closed, None),
            Some(Err(kube::Error::Api(status))) => ended_by(*status),
            Some(Err(error)) => (EndReason::Failed, Some(cluster::message_of(error))),
        };
        return batch.send(send).then_some(end);
    }
}

fn reason_of(code: Option<u16>) -> EndReason {
    match code {
        Some(410) => EndReason::Expired,
        // 405 is a kind without the watch verb (some aggregated APIs).
        Some(403 | 405) => EndReason::Refused,
        _ => EndReason::Failed,
    }
}

fn ended_by(status: Status) -> End {
    let reason = reason_of(Some(status.code));
    let error = cluster::message_of(kube::Error::Api(Box::new(status)));
    (reason, Some(error))
}

fn watch_request(target: &WatchTarget) -> Result<http::Request<Vec<u8>>, String> {
    let path = cluster::collection_path(
        &target.group,
        &target.version,
        &target.plural,
        target.namespace.as_deref(),
    )?;
    let mut request = Request::new(path)
        .watch(
            &WatchParams::default().timeout(WATCH_SECONDS),
            &target.cursor.resource_version,
        )
        .map_err(|error| error.to_string())?;
    request.headers_mut().insert(
        http::header::ACCEPT,
        http::HeaderValue::from_static(cluster::TABLE_ACCEPT),
    );
    match cluster::listed_form(&target.group, &target.plural, &target.fields) {
        PageForm::TableWithObjects => cluster::with_query(request, "includeObject=Object"),
        _ => Ok(request),
    }
}

impl WatchTarget {
    /// Turns the table that arrived into rows of the same shape as the list. Secret values are
    /// masked as in the list. If the columns changed, end instead of continuing.
    fn rows(&self, mut table: Table<Value>) -> Result<Vec<ResourceRow>, End> {
        let columns = &self.cursor.columns;
        let changed = table
            .column_definitions
            .as_ref()
            .is_some_and(|sent| !sent.is_empty() && sent != columns)
            || table
                .rows
                .iter()
                .flatten()
                .any(|row| row.cells.len() != columns.len());
        if changed {
            return Err((EndReason::Expired, None));
        }
        table.column_definitions = Some(columns.clone());
        let (page, objects) =
            cluster::split_objects(table).map_err(|error| (EndReason::Failed, Some(error)))?;
        // Which row a change belongs to is told by uid. Without it, it cannot be matched with the
        // list rows.
        let has_uids = objects.iter().all(|object| {
            object
                .as_ref()
                .and_then(|object| object.pointer("/metadata/uid"))
                .is_some_and(Value::is_string)
        });
        if !has_uids {
            let error = "the changed rows have no UID".to_owned();
            return Err((EndReason::Refused, Some(error)));
        }
        let mut table = cluster::to_resource_table(page, self.namespaced, 0);
        if !self.fields.is_empty() {
            cluster::show_objects(&mut table, objects, &self.group, &self.plural, &self.fields);
        }
        Ok(table.rows)
    }
}

/// Changes not yet sent. For changes to the same row, only the last is sent.
#[derive(Default)]
struct Batch {
    /// The key is uid. The second value is whether it disappeared.
    rows: BTreeMap<String, (ResourceRow, bool)>,
    due: Option<Instant>,
    sent: Option<Instant>,
}

impl Batch {
    fn add(&mut self, rows: Vec<ResourceRow>, removed: bool) {
        for row in rows {
            self.rows.insert(row.key.clone(), (row, removed));
        }
        self.due.get_or_insert_with(|| {
            let soon = Instant::now() + BATCH_DELAY;
            self.sent
                .map_or(soon, |sent| soon.max(sent + BATCH_INTERVAL))
        });
    }

    fn send(&mut self, send: &impl Fn(ListChange) -> bool) -> bool {
        self.due = None;
        if self.rows.is_empty() {
            return true;
        }
        self.sent = Some(Instant::now());
        let (removed, rows): (Vec<_>, Vec<_>) = std::mem::take(&mut self.rows)
            .into_values()
            .partition(|(_, removed)| *removed);
        let only = |rows: Vec<(ResourceRow, bool)>| rows.into_iter().map(|(row, _)| row).collect();
        send(ListChange::Changes {
            rows: only(rows),
            removed: only(removed),
        })
    }
}

#[cfg(test)]
mod tests {
    use std::sync::{Arc, Mutex};
    use std::task::{Context, Poll};

    use serde_json::{Value, json};

    use super::*;

    /// An API server that returns page 1 with no continuation key, the last page for "next", and
    /// 410 otherwise.
    struct Pages(Arc<Mutex<Vec<String>>>);

    impl tower_service::Service<http::Request<kube::client::Body>> for Pages {
        type Response = http::Response<kube::client::Body>;
        type Error = std::convert::Infallible;
        type Future = std::future::Ready<Result<Self::Response, Self::Error>>;

        fn poll_ready(&mut self, _: &mut Context<'_>) -> Poll<Result<(), Self::Error>> {
            Poll::Ready(Ok(()))
        }

        fn call(&mut self, request: http::Request<kube::client::Body>) -> Self::Future {
            let uri = request.uri().to_string();
            self.0.lock().unwrap().push(uri.clone());
            let table = |names: [&str; 2], next: &str| {
                json!({
                    "metadata": { "continue": next },
                    "columnDefinitions": [{ "name": "Name", "type": "string", "priority": 0 }],
                    "rows": names.map(|name| json!({
                        "cells": [name],
                        "object": { "metadata": { "name": name, "namespace": "team-a", "labels": { "app": name } }, "data": { "key": "c2VjcmV0" } }
                    }))
                })
            };
            let (code, body): (u16, Value) = if !uri.contains("continue=") {
                (200, table(["a", "b"], "next"))
            } else if uri.contains("continue=next") {
                (200, table(["c", "d"], ""))
            } else {
                (
                    410,
                    json!({ "kind": "Status", "status": "Failure", "message": "the provided continue parameter is too old", "reason": "Expired", "code": 410 }),
                )
            };
            std::future::ready(Ok(http::Response::builder()
                .status(code)
                .body(kube::client::Body::from(body.to_string().into_bytes()))
                .unwrap()))
        }
    }

    fn read(
        token: Option<&str>,
        offset: usize,
        fields: &[&str],
    ) -> (Result<ListPage, ListRefusal>, String) {
        let requests = Arc::new(Mutex::new(Vec::new()));
        let fields: Vec<String> = fields.iter().map(|field| (*field).to_owned()).collect();
        let result = tauri::async_runtime::block_on(async {
            let client = Client::new(Pages(requests.clone()), "default");
            page(
                &client,
                "",
                "v1",
                "secrets",
                true,
                Some("team-a"),
                &fields,
                (token, offset),
            )
            .await
        });
        let requests = requests.lock().unwrap();
        assert_eq!(requests.len(), 1, "{requests:?}");
        (result, requests[0].clone())
    }

    #[test]
    fn reads_just_1_page_returns_the_continuation_key_and_keeps_the_list_row_shape() {
        let (first, uri) = read(None, 0, &[]);
        let first = first.unwrap();
        assert!(
            uri.starts_with("/api/v1/namespaces/team-a/secrets?"),
            "{uri}"
        );
        assert!(uri.contains("limit=500"), "{uri}");
        assert_eq!(first.next.as_deref(), Some("next"));
        assert_eq!(first.table.columns, ["Namespace", "Name"]);
        assert_eq!(first.table.rows[0].cells, ["team-a", "a"]);
        assert!(!first.table.truncated);
        assert!(first.table.rows[0].object.is_none());

        // The last page has no key. The key of a row without uid does not overlap the previous
        // page.
        let (last, uri) = read(Some("next"), 2, &["metadata/labels", "data"]);
        let last = last.unwrap();
        assert!(uri.contains("continue=next"), "{uri}");
        assert_eq!(last.next, None);
        assert_eq!(last.table.rows[0].key, "2");
        // Fields items are kept as in the list, and Secret values are not passed.
        let object = last.table.rows[0].object.as_ref().unwrap();
        assert_eq!(object["metadata"]["labels"]["app"], "c");
        assert!(!object.to_string().contains("c2VjcmV0"), "{object}");
    }

    #[test]
    fn an_expired_continuation_key_is_rejected_with_code_410() {
        let (result, _) = read(Some("old"), 4, &[]);
        assert_eq!(
            result.unwrap_err(),
            ListRefusal {
                code: Some(410),
                error: "the provided continue parameter is too old".to_owned()
            }
        );
    }

    #[test]
    fn the_reason_for_rejection_is_passed_to_the_ui_as_code_and_error() {
        assert_eq!(
            serde_json::to_value(ListRefusal::from((Some(403), "no".to_owned()))).unwrap(),
            json!({ "code": 403, "error": "no" })
        );
        assert_eq!(
            serde_json::to_value(ListRefusal::from("no".to_owned())).unwrap(),
            json!({ "code": null, "error": "no" })
        );
    }

    /// Streams the response body line by line from the test. Dropping the sender ends the body.
    struct Lines {
        lines: tokio::sync::mpsc::UnboundedReceiver<String>,
        dropped: Arc<Mutex<bool>>,
    }

    impl Drop for Lines {
        fn drop(&mut self) {
            *self.dropped.lock().unwrap() = true;
        }
    }

    impl http_body::Body for Lines {
        type Data = bytes::Bytes;
        type Error = std::convert::Infallible;

        fn poll_frame(
            mut self: std::pin::Pin<&mut Self>,
            context: &mut Context<'_>,
        ) -> Poll<Option<Result<http_body::Frame<Self::Data>, Self::Error>>> {
            self.lines.poll_recv(context).map(|line| {
                line.map(|line| Ok(http_body::Frame::data(bytes::Bytes::from(line + "\n"))))
            })
        }
    }

    /// An API server that returns a given code and body to the watch request just once.
    #[derive(Clone)]
    struct Watched {
        reply: Arc<Mutex<Option<(u16, Lines)>>>,
        requests: Arc<Mutex<Vec<http::Request<()>>>>,
    }

    impl tower_service::Service<http::Request<kube::client::Body>> for Watched {
        type Response = http::Response<Lines>;
        type Error = std::convert::Infallible;
        type Future = std::future::Ready<Result<Self::Response, Self::Error>>;

        fn poll_ready(&mut self, _: &mut Context<'_>) -> Poll<Result<(), Self::Error>> {
            Poll::Ready(Ok(()))
        }

        fn call(&mut self, request: http::Request<kube::client::Body>) -> Self::Future {
            self.requests.lock().unwrap().push(request.map(|_| ()));
            let (code, body) = self
                .reply
                .lock()
                .unwrap()
                .take()
                .expect("the request is made only once");
            std::future::ready(Ok(http::Response::builder()
                .status(code)
                .body(body)
                .unwrap()))
        }
    }

    type Sent = Arc<Mutex<Vec<(u64, ListChange)>>>;

    struct Watch {
        lines: Option<tokio::sync::mpsc::UnboundedSender<String>>,
        client: Client,
        requests: Arc<Mutex<Vec<http::Request<()>>>>,
        dropped: Arc<Mutex<bool>>,
    }

    fn watched(failure: Option<u16>) -> Watch {
        let (lines, receiver) = tokio::sync::mpsc::unbounded_channel();
        let dropped = Arc::new(Mutex::new(false));
        let body = Lines {
            lines: receiver,
            dropped: dropped.clone(),
        };
        let requests = Arc::new(Mutex::new(Vec::new()));
        let service = Watched {
            reply: Arc::new(Mutex::new(Some((failure.unwrap_or(200), body)))),
            requests: requests.clone(),
        };
        // A failure response ends with the reason body.
        let lines = match failure {
            Some(code) => {
                let status = json!({ "kind": "Status", "status": "Failure", "message": "no", "reason": "No", "code": code });
                lines.send(status.to_string()).unwrap();
                None
            }
            None => Some(lines),
        };
        Watch {
            lines,
            client: Client::new(service, "default"),
            requests,
            dropped,
        }
    }

    impl Watch {
        fn send(&self, line: Value) {
            self.lines.as_ref().unwrap().send(line.to_string()).unwrap();
        }
    }

    fn target(plural: &str, fields: &[&str]) -> WatchTarget {
        serde_json::from_value(json!({
            "group": "",
            "version": "v1",
            "plural": plural,
            "namespaced": true,
            "namespace": "team-a",
            "fields": fields,
            "cursor": { "resourceVersion": "7", "columns": [{ "name": "Name", "priority": 0 }] },
        }))
        .unwrap()
    }

    fn event(kind: &str, uid: &str, cell: &str) -> Value {
        json!({ "type": kind, "object": {
            "kind": "Table", "apiVersion": "meta.k8s.io/v1", "metadata": { "resourceVersion": "8" },
            "columnDefinitions": null,
            "rows": [{ "cells": [cell], "object": {
                "metadata": {
                    "name": uid, "namespace": "team-a", "uid": uid, "creationTimestamp": "2026-12-01T00:00:00Z",
                    "annotations": { "kubectl.kubernetes.io/last-applied-configuration": "c2VjcmV0" }
                },
                "data": { "key": "c2VjcmV0" },
                "spec": { "containers": [{ "name": "app", "resources": { "requests": { "cpu": "1" } } }] }
            } }]
        } })
    }

    fn bookmark() -> Value {
        json!({ "type": "BOOKMARK", "object": { "kind": "Table", "apiVersion": "meta.k8s.io/v1", "metadata": { "resourceVersion": "9" }, "columnDefinitions": null, "rows": [] } })
    }

    /// Runs the watch and keeps what was sent, with the milliseconds since the start.
    fn run(watch: &Watch, target: WatchTarget) -> (Sent, tokio::task::JoinHandle<()>) {
        let sent = Sent::default();
        let (log, client, started) = (sent.clone(), watch.client.clone(), Instant::now());
        let task = tokio::spawn(async move {
            super::watch(&client, &target, |change| {
                let at = started.elapsed().as_millis() as u64;
                log.lock().unwrap().push((at, change));
                true
            })
            .await;
        });
        (sent, task)
    }

    /// Turns a sent change into the form (values of rows added or replaced, values of rows that
    /// disappeared).
    fn cells(change: &ListChange) -> (Vec<&str>, Vec<&str>) {
        fn named(rows: &[ResourceRow]) -> Vec<&str> {
            rows.iter().map(|row| row.cells[1].as_str()).collect()
        }
        let ListChange::Changes { rows, removed } = change else {
            panic!("{change:?}")
        };
        (named(rows), named(removed))
    }

    #[tokio::test(start_paused = true)]
    async fn batches_successive_changes_for_300_ms_and_sends_only_the_last_for_each_row() {
        let watch = watched(None);
        let (sent, _task) = run(&watch, target("pods", &["metadata/creationTimestamp"]));
        watch.send(event("ADDED", "a", "one"));
        watch.send(event("MODIFIED", "a", "two"));
        watch.send(event("ADDED", "b", "short"));
        watch.send(event("DELETED", "b", "last"));
        tokio::time::sleep(Duration::from_secs(1)).await;

        let sent = sent.lock().unwrap();
        assert_eq!(sent.len(), 1, "{sent:?}");
        assert_eq!(sent[0].0, 300);
        assert_eq!(cells(&sent[0].1), (vec!["two"], vec!["last"]));
        let ListChange::Changes { rows, .. } = &sent[0].1 else {
            panic!()
        };
        // The row shape is the same as in the list. The requested items and the Pod requests
        // remain.
        assert_eq!(rows[0].cells, ["team-a", "two"]);
        assert_eq!(
            rows[0].object,
            Some(json!({ "metadata": { "creationTimestamp": "2026-12-01T00:00:00Z" } }))
        );
        assert_eq!(
            rows[0].resources.as_ref().unwrap().cpu_request,
            Some(1000.0)
        );

        let requests = watch.requests.lock().unwrap();
        let uri = requests[0].uri().to_string();
        assert!(uri.starts_with("/api/v1/namespaces/team-a/pods?"), "{uri}");
        for part in [
            "watch=true",
            "resourceVersion=7",
            "allowWatchBookmarks=true",
            "timeoutSeconds=290",
            "includeObject=Object",
        ] {
            assert!(uri.contains(part), "{uri}");
        }
        assert_eq!(
            requests[0].headers()[http::header::ACCEPT],
            cluster::TABLE_ACCEPT
        );
    }

    #[tokio::test(start_paused = true)]
    async fn when_changes_do_not_pause_sends_every_2_seconds() {
        let watch = watched(None);
        let (sent, _task) = run(&watch, target("pods", &[]));
        for at in 0..100 {
            watch.send(event("MODIFIED", "a", &at.to_string()));
            tokio::time::sleep(Duration::from_millis(100)).await;
        }
        let at: Vec<u64> = sent.lock().unwrap().iter().map(|(at, _)| *at).collect();
        assert_eq!(at, [300, 2300, 4300, 6300, 8300]);
    }

    #[tokio::test(start_paused = true)]
    async fn secret_values_and_annotation_copies_are_not_passed_to_the_ui_by_watch_either() {
        let watch = watched(None);
        let (sent, _task) = run(
            &watch,
            target(
                "secrets",
                &["data", "metadata/annotations", "metadata/name"],
            ),
        );
        watch.send(event("MODIFIED", "a", "x"));
        watch.send(event("DELETED", "b", "x"));
        tokio::time::sleep(Duration::from_secs(1)).await;
        let sent = serde_json::to_string(&sent.lock().unwrap()[0].1).unwrap();
        assert!(sent.contains(r#""data":{"key":null}"#), "{sent}");
        assert!(!sent.contains("c2VjcmV0"), "{sent}");
    }

    #[tokio::test(start_paused = true)]
    async fn sends_a_reason_for_each_way_of_ending_after_the_changes_not_yet_sent() {
        let gone = json!({ "type": "ERROR", "object": { "kind": "Status", "apiVersion": "v1", "metadata": {}, "status": "Failure", "message": "too old", "reason": "Expired", "code": 410 } });
        let mut renamed = event("ADDED", "a", "x");
        renamed["object"]["columnDefinitions"] = json!([{ "name": "Other", "priority": 0 }]);
        let mut wider = event("ADDED", "a", "x");
        wider["object"]["rows"][0]["cells"] = json!(["x", "y"]);
        let mut anonymous = event("ADDED", "a", "x");
        anonymous["object"]["rows"][0]["object"]["metadata"]["uid"] = Value::Null;
        for (last, reason, error) in [
            (Some(gone), EndReason::Expired, Some("too old")),
            (Some(renamed), EndReason::Expired, None),
            (Some(wider), EndReason::Expired, None),
            (
                Some(anonymous),
                EndReason::Refused,
                Some("the changed rows have no UID"),
            ),
            (None, EndReason::Closed, None),
        ] {
            let mut watch = watched(None);
            let (sent, task) = run(&watch, target("pods", &[]));
            watch.send(bookmark());
            watch.send(event("MODIFIED", "a", "seen"));
            if let Some(last) = last {
                watch.send(last);
            }
            watch.lines = None;
            task.await.unwrap();
            let sent = sent.lock().unwrap();
            assert_eq!(sent.len(), 3, "{reason:?} {sent:?}");
            assert_eq!(sent[0].1, ListChange::Alive);
            assert_eq!(cells(&sent[1].1).0, ["seen"]);
            assert_eq!(
                sent[2].1,
                ListChange::End {
                    reason,
                    error: error.map(str::to_owned)
                }
            );
        }
    }

    #[tokio::test(start_paused = true)]
    async fn when_starting_is_refused_the_code_decides_the_way_of_ending() {
        for (code, reason) in [
            (403, EndReason::Refused),
            (405, EndReason::Refused),
            (410, EndReason::Expired),
            (401, EndReason::Failed),
            (500, EndReason::Failed),
        ] {
            let watch = watched(Some(code));
            let (sent, task) = run(&watch, target("pods", &[]));
            task.await.unwrap();
            let sent = sent.lock().unwrap();
            assert_eq!(sent.len(), 1);
            let error = Some("no".to_owned());
            assert_eq!(sent[0].1, ListChange::End { reason, error }, "{code}");
        }
    }

    #[tokio::test(start_paused = true)]
    async fn ends_when_time_is_up_even_without_a_close_notice() {
        let watch = watched(None);
        let (sent, task) = run(&watch, target("pods", &[]));
        task.await.unwrap();
        assert_eq!(
            *sent.lock().unwrap(),
            [(
                320_000,
                ListChange::End {
                    reason: EndReason::Failed,
                    error: Some(LOST.to_owned())
                }
            )]
        );
    }

    #[test]
    fn shape_of_changes_sent_to_the_ui() {
        assert_eq!(
            serde_json::to_value(ListChange::End {
                reason: EndReason::Refused,
                error: Some("no".into())
            })
            .unwrap(),
            json!({ "kind": "end", "reason": "refused", "error": "no" })
        );
        assert_eq!(
            serde_json::to_value(ListChange::Alive).unwrap(),
            json!({ "kind": "alive" })
        );
        assert_eq!(
            serde_json::to_value(ListChange::Changes {
                rows: vec![],
                removed: vec![]
            })
            .unwrap(),
            json!({ "kind": "changes", "rows": [], "removed": [] })
        );
    }

    #[test]
    fn stopping_or_disconnecting_discards_the_watch_connection() {
        tauri::async_runtime::block_on(async {
            for stops in [
                (|connections: &Connections, id: u64| connections.works.finish(id))
                    as fn(&Connections, u64),
                |connections, _| crate::disconnect(connections, "1"),
            ] {
                let watch = watched(None);
                let connections = Connections::default();
                connections.insert("1", watch.client.clone(), true);
                let sent = Sent::default();
                let log = sent.clone();
                let id = start_watch(&connections, "1", target("pods", &[]), move |change| {
                    log.lock().unwrap().push((0, change));
                    true
                })
                .unwrap();
                watch.send(bookmark());
                let wait = async |done: &dyn Fn() -> bool| {
                    for _ in 0..500 {
                        if done() {
                            return;
                        }
                        tokio::time::sleep(Duration::from_millis(10)).await;
                    }
                    panic!("does not end");
                };
                wait(&|| !sent.lock().unwrap().is_empty()).await;
                assert!(!*watch.dropped.lock().unwrap());
                stops(&connections, id);
                wait(&|| *watch.dropped.lock().unwrap()).await;
                assert_eq!(sent.lock().unwrap().len(), 1);
            }
            let connections = Connections::default();
            assert!(start_watch(&connections, "1", target("pods", &[]), |_| true).is_err());
        });
    }

    #[test]
    #[ignore = "requires the development cluster"]
    fn receives_the_continuation_of_a_development_cluster_list_by_watch() {
        tauri::async_runtime::block_on(async {
            let (client, _) = cluster::connect(
                &cluster::KubeconfigSource::Default,
                cluster::DEV_CONTEXT,
                &Arc::default(),
            )
            .await
            .unwrap();
            // Waits for a change and a bookmark on the Lease that k3s keeps rewriting.
            let fields = vec!["metadata/creationTimestamp".to_owned()];
            let group = "coordination.k8s.io";
            let list = cluster::list(
                &client,
                group,
                "v1",
                "leases",
                true,
                None,
                None,
                None,
                cluster::listed_form(group, "leases", &fields),
                &fields,
            )
            .await
            .unwrap();
            let target = WatchTarget {
                group: group.to_owned(),
                version: "v1".to_owned(),
                plural: "leases".to_owned(),
                namespaced: true,
                namespace: None,
                fields,
                cursor: list.cursor.clone().expect("the list version"),
            };
            let (sender, mut receiver) = tokio::sync::mpsc::unbounded_channel();
            let task = {
                let (client, target) = (client.clone(), target.clone());
                tokio::spawn(async move {
                    watch(&client, &target, |change| sender.send(change).is_ok()).await;
                })
            };
            let (mut changed, mut alive) = (false, false);
            // Bookmarks come about every 1 minute.
            tokio::time::timeout(Duration::from_secs(100), async {
                while !(changed && alive) {
                    match receiver.recv().await.expect("does not end") {
                        ListChange::Changes { rows, .. } => {
                            let row = &rows[0];
                            let before = list.rows.iter().find(|before| before.key == row.key);
                            assert_eq!(before.expect("a row with the same uid").name, row.name);
                            assert_eq!(row.cells.len(), list.columns.len());
                            let object = row.object.as_ref().unwrap();
                            assert!(object["metadata"]["creationTimestamp"].is_string());
                            changed = true;
                        }
                        ListChange::Alive => alive = true,
                        end => panic!("{end:?}"),
                    }
                }
            })
            .await
            .expect("a change and a bookmark");
            task.abort();

            // It cannot start from a version that is too old.
            let mut old = target;
            old.cursor.resource_version = "1".to_owned();
            let ends = Mutex::new(Vec::new());
            watch(&client, &old, |change| {
                ends.lock().unwrap().push(change);
                true
            })
            .await;
            let ends = ends.into_inner().unwrap();
            assert!(
                matches!(
                    ends[..],
                    [ListChange::End {
                        reason: EndReason::Expired,
                        ..
                    }]
                ),
                "{ends:?}"
            );
        });
    }
}
