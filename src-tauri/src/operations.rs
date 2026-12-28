//! Record of the operations the backend performed. Shown in the Operation Log of the UI. Three
//! types are recorded: requests to the Kubernetes API, file reads and writes, and commands run on
//! connecting. Held in memory only, keeping the latest LIMIT entries. Apart from those, it keeps
//! the latest CHANGE_LIMIT change requests and FAILED_READ_LIMIT failed reads, BATCH_LIMIT batched
//! requests (Batch) and FORWARD_LIMIT port-forward requests. Request headers and bodies and
//! response bodies are not recorded (they contain credentials and manifests including Secrets).
//! Only three response headers are recorded: Audit-ID, Date and Warning.

use std::cell::RefCell;
use std::collections::{HashMap, VecDeque};
use std::fmt::Display;
use std::future::Future;
use std::pin::Pin;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex, MutexGuard, PoisonError};
use std::task::{Context, Poll};
use std::time::{Instant, SystemTime, UNIX_EPOCH};

use bytes::Buf;
use http_body::{Body, Frame, SizeHint};
use k8s_openapi::jiff::fmt::rfc2822::DateTimeParser;
use kube::Client;
use serde::{Deserialize, Serialize};
use tower_layer::Layer;
use tower_service::Service;

use crate::change::warnings;
use crate::cluster::auth_message;
use crate::request_info::{ObjectName, RequestInfo};
use crate::sign_in::SignInRequired;

// Number of entries kept. Counted per shelf; when exceeded, the oldest of that shelf are discarded.
// This is so that records of map and list re-reads do not push out records of changes and failures
// that the user wants to check later. The UI (mergeOperations in src/domain/operation.ts) cuts by
// the same rules.
const LIMIT: usize = 1000;
const CHANGE_LIMIT: usize = 200;
const FAILED_READ_LIMIT: usize = 200;
const BATCH_LIMIT: usize = 500;
const FORWARD_LIMIT: usize = 500;
const MCP_LIMIT: usize = 500;

/// Shelf on which a record is kept. It can change from Other to FailedRead when the response
/// arrives.
#[derive(Clone, Copy, Debug, PartialEq)]
enum Shelf {
    /// Change requests, and exec and attach started by the user (Shell, Attach, Debug, Upload,
    /// Download). exec and attach are GET, but they are operations the user wants to check later,
    /// so they are kept on the same shelf as change requests. Checks that change nothing (dry-run
    /// and permission queries) are not included even if sent with a change request method.
    Change,
    /// Reads that ended with 400 or above. Those the caller treated as expected (expecting) are not
    /// included.
    FailedRead,
    /// Requests the UI groups into one row (batch). One operation can produce hundreds of them, so
    /// they are separated so as not to push out the change and failure shelves.
    Batch,
    /// Requests sent within a port forward. They keep increasing with every local TCP connection,
    /// so they are also separated from the shelf of the user's batched changes.
    Forward,
    /// Reads through the MCP server. The client tool sends them one after another, so they are
    /// separated so as not to push out the shelves of user operations.
    Mcp,
    /// Everything else. Files and commands go here too.
    Other,
}

impl Shelf {
    fn limit(self) -> usize {
        match self {
            Shelf::Change => CHANGE_LIMIT,
            Shelf::FailedRead => FAILED_READ_LIMIT,
            Shelf::Batch => BATCH_LIMIT,
            Shelf::Forward => FORWARD_LIMIT,
            Shelf::Mcp => MCP_LIMIT,
            Shelf::Other => LIMIT,
        }
    }
}

/// Decides the shelf on which to keep a record. Same rules as the UI (shelfOf in
/// src/domain/operation.ts).
fn shelf(operation: &Operation) -> Shelf {
    if operation.kind != OperationKind::Api {
        Shelf::Other
    } else if operation.purpose == Some(Purpose::PortForward) {
        Shelf::Forward
    } else if operation.purpose == Some(Purpose::Mcp) {
        Shelf::Mcp
    } else if operation.batch.is_some() {
        Shelf::Batch
    } else if operation.action != "GET"
        || (runs_in_pod(&operation.target) && operation.purpose != Some(Purpose::Browse))
    {
        match operation.purpose {
            Some(Purpose::DryRun | Purpose::Review) => Shelf::Other,
            _ => Shelf::Change,
        }
    } else if operation.status.is_some_and(|status| status >= 400) && operation.expected.is_none() {
        Shelf::FailedRead
    } else {
        Shelf::Other
    }
}

/// Whether it has finished without failing or being canceled. Same rules as the UI (ok of
/// operationState in src/domain/operation.ts).
fn succeeded(operation: &Operation) -> bool {
    operation.duration_ms.is_some()
        && !operation.cancelled
        && operation.error.is_none()
        && (operation.expected.is_some() || operation.status.is_none_or(|status| status < 400))
}

/// What a request is for. The sender puts it into the extensions of http::Request, and
/// Recorded::call takes it out and keeps it in the record. Recording starts in a separate task of
/// kube's Buffer, so it cannot be passed with task_local. Where kube's Api builds the request and
/// it therefore cannot be put into extensions, wrap with acting. If neither is present, it is
/// decided from the method and path (purpose_of).
#[derive(Serialize, Deserialize, Clone, Copy, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub enum Purpose {
    /// Replacement (PUT).
    Save,
    Create,
    /// Only a check; changes nothing.
    DryRun,
    Delete,
    /// Deletion with grace period 0.
    Kill,
    Patch,
    Evict,
    /// Runs a command in a container. One that is none of those below up to Browse (such as the ls
    /// that examines the destination before Upload).
    Exec,
    /// Runs a command the user wrote once. The command may contain secrets, so it is not kept in
    /// the record (without_commands).
    Run,
    Shell,
    Attach,
    /// The PATCH that adds a Debug container, and the attach to that container.
    Debug,
    Upload,
    Download,
    /// Listing a folder in a container (ls). It is exec, but it changes nothing and is sent on
    /// every navigation, so it goes on the same shelf as ordinary reads.
    Browse,
    /// Permission query. It is POST but changes nothing.
    Review,
    /// Requests sent when starting a port forward and every time a TCP connection is accepted. All
    /// only read.
    PortForward,
    /// Reads requested by a tool connected to the MCP server. All are GET.
    Mcp,
}

/// Mark on the several requests sent by one operation. The UI groups requests with the same id into
/// one row titled label. The sender puts it into the extensions of http::Request.
#[derive(Deserialize, Clone, Debug)]
pub struct Batch {
    pub id: String,
    /// Heading of the grouped row (such as "Delete 12 pods").
    pub label: String,
}

/// Batch mark kept in the record. index is the order of sending within it (from 1). Even after
/// discarding at the limit, it shows how many were sent in all.
#[derive(Serialize, Clone, Debug, PartialEq)]
pub struct BatchMark {
    pub id: String,
    pub label: String,
    pub index: u64,
}

/// The type decided from the method and path for a request sent without a purpose (where kube's Api
/// is used). None for an ordinary read.
fn purpose_of(method: &http::Method, target: &str) -> Option<Purpose> {
    match *method {
        http::Method::GET => runs_in_pod(target).then_some(Purpose::Exec),
        http::Method::POST => Some(Purpose::Create),
        http::Method::PUT => Some(Purpose::Save),
        http::Method::PATCH => Some(Purpose::Patch),
        http::Method::DELETE => Some(Purpose::Delete),
        _ => None,
    }
}

/// Whether it is the URL of an exec or attach request: the path before ? ends with
/// /pods/{name}/exec or /pods/{name}/attach. The UI (runsInPod in src/domain/operation.ts) judges
/// by the same rule.
pub(crate) fn runs_in_pod(target: &str) -> bool {
    let path = target.split('?').next().unwrap_or_default();
    let mut segments = path.rsplit('/');
    matches!(segments.next(), Some("exec" | "attach"))
        && segments.next().is_some_and(|name| !name.is_empty())
        && segments.next() == Some("pods")
}

/// error text of a canceled operation. Whether it was canceled is not decided by this text; it is
/// conveyed to the UI by the record's `cancelled` field.
pub(crate) const CANCELLED: &str = "cancelled";

/// Error type returned by the layers of the kube Client (same as tower's BoxError).
pub(crate) type BoxError = Box<dyn std::error::Error + Send + Sync>;

/// Appends to the error message the messages of the source() chain, joined with ": ". A hyper-util
/// error message goes only as far as "client error (Connect)"; whether it is a refused connection,
/// name resolution or a certificate is in source. Messages already contained in the outer message
/// are not appended (thiserror's "{0}" contains the same message as source).
pub(crate) fn error_chain(error: &(dyn std::error::Error + 'static)) -> String {
    let mut text = error.to_string();
    let mut source = error.source();
    while let Some(cause) = source {
        let message = cause.to_string();
        if !text.contains(&message) {
            text = format!("{text}: {message}");
        }
        source = cause.source();
    }
    text
}

#[derive(Serialize, Clone, Copy, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub enum OperationKind {
    Api,
    File,
    Command,
    /// HTTP requests this app sends to a peer that is not the cluster API (route probing).
    Http,
    /// Requests to a peer that is not the cluster (update check).
    Web,
}

#[derive(Serialize, Clone, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Operation {
    pub id: u64,
    pub kind: OperationKind,
    /// Name of the target context. None for operations unrelated to the cluster (the settings file)
    /// and for operations that read or write local files during transfers (the transfer's API
    /// requests do have it).
    pub context: Option<String>,
    /// ID of the connection that sent the request. It tells apart even 2 connections of the same
    /// context. None if not an API request.
    pub connection_id: Option<String>,
    /// What an API request is for. None for ordinary reads and for operations that are not API
    /// requests.
    pub purpose: Option<Purpose>,
    /// Target of an API request. None if not a URL of a kind (/version and so on).
    pub request: Option<RequestInfo>,
    /// Mark of batched requests. None if issued one at a time.
    pub batch: Option<BatchMark>,
    /// For the API, the method (GET and so on), and the same for requests to a peer that is not the
    /// cluster. For a file, read or write; for a command, run. A run record wraps the whole process
    /// of creating the Client, so its error also includes failures of Client preparation performed
    /// after the command (such as loading certificates).
    pub action: String,
    /// For the API the URL, for a file the path, for a command the command line.
    pub target: String,
    /// Start time. UNIX time in milliseconds.
    pub started_at: u64,
    /// Time taken to finish. For the API, until the response body has been read. None if not
    /// finished. Requests switched to WebSocket (101: terminals, port forwards, file transfers) are
    /// finished at the time of the switch. Later communication is not recorded, so even if the
    /// connection continues, this is the time until the switch.
    pub duration_ms: Option<u64>,
    /// Status code of the API response. None before the response arrives.
    pub status: Option<u16>,
    /// Audit-ID of the response. Used to find the same line in the cluster's audit log. None if not
    /// in the response or the response has not arrived.
    pub audit_id: Option<String>,
    /// Time the API server responded (the response's Date; UNIX time in milliseconds, to the
    /// second). Used to compare with log times without depending on the skew from the local clock.
    /// None if absent or unreadable.
    pub answered_at: Option<i64>,
    /// Size of the received response body (bytes). None if not finished. 0 for requests switched to
    /// WebSocket.
    pub bytes: Option<u64>,
    /// Reason for failure. CANCELLED when canceled without waiting for the response. When cut off
    /// by timeout before the response arrived, a message saying so. When cut off while reading the
    /// body, "closed before the end of the response", whether timed out or canceled. Cancellation
    /// and failure are told apart by `cancelled`, not by this text.
    pub error: Option<String>,
    /// Whether it is a canceled operation (such as when the UI was closed). Regardless of the error
    /// text, the UI shows it as canceled rather than failed. A request cut off by timeout is a
    /// failure, not a cancellation.
    pub cancelled: bool,
    /// Whether the request is known to have failed before being sent (failure of the command that
    /// refetches the token). Even for a change request, do not say it may have completed.
    pub unsent: bool,
    /// For a status code the caller treated as expected, a text saying so (such as already gone for
    /// the 404 of a Pod that had disappeared). The UI does not treat it as a failure even with a
    /// status code of 400 or above.
    pub expected: Option<String>,
    /// API server warnings attached to the response (deprecated fields, Pod Security, admission
    /// notices and so on).
    pub warnings: Vec<String>,
    /// Request with no end (log following, watch). It does not finish until stopped. Requests
    /// switched to WebSocket are finished at the time of the switch, so they are not included.
    pub stream: bool,
}

impl Operation {
    /// An operation just started. OperationLog::begin assigns the ID.
    fn new(
        kind: OperationKind,
        context: Option<&str>,
        action: &str,
        target: String,
        stream: bool,
    ) -> Self {
        Self {
            id: 0,
            kind,
            context: context.map(str::to_owned),
            connection_id: None,
            purpose: None,
            request: None,
            batch: None,
            action: action.to_owned(),
            target,
            started_at: SystemTime::now()
                .duration_since(UNIX_EPOCH)
                .map_or(0, |since| since.as_millis() as u64),
            duration_ms: None,
            status: None,
            audit_id: None,
            answered_at: None,
            bytes: None,
            error: None,
            cancelled: false,
            unsent: false,
            expected: None,
            warnings: Vec::new(),
            stream,
        }
    }
}

/// Function that sends records to the UI. Returns false if it cannot send, and the subscription is
/// dropped. Reloading the UI does not necessarily make sending fail, so an old subscription is
/// replaced and stopped by the next watch.
pub type Watcher = Box<dyn Fn(&[Operation]) -> bool + Send>;

#[derive(Default)]
pub struct OperationLog {
    inner: Mutex<Inner>,
}

#[derive(Default)]
struct Inner {
    next_id: u64,
    // Subscription IDs are counted separately from operation IDs, so as not to leave gaps in
    // operation IDs.
    next_watch_id: u64,
    entries: VecDeque<Operation>,
    // Number sent per batch ID. Counting from the remaining records would return to 1 after all
    // have been pushed out.
    batched: HashMap<String, u64>,
    // There is one UI, so send only to the latest subscriber (do not accumulate old subscriptions
    // on every UI reload).
    watcher: Option<(u64, Watcher)>,
}

impl Inner {
    // Send while holding the lock. Sending outside it could deliver an old record of an operation
    // after a new one, and since the UI replaces with whichever arrives later, a finished operation
    // would go back to running.
    fn notify(&mut self, operations: &[Operation]) {
        if let Some((_, watcher)) = &self.watcher
            && !watcher(operations)
        {
            self.watcher = None;
        }
    }

    /// If the records on the shelf exceed the limit, discard the oldest of the shelf. Called every
    /// time a shelf gains one record. On the batch shelf, discard those finished without failure
    /// first, so that which one failed can be checked later. The forward shelf makes no
    /// distinction: requests continue endlessly, so keeping failures would fill it with only old
    /// failures even after things are fixed.
    fn trim(&mut self, full: Shelf) {
        let same = |entry: &Operation| shelf(entry) == full;
        if self.entries.iter().filter(|entry| same(entry)).count() <= full.limit() {
            return;
        }
        let settled = (full == Shelf::Batch)
            .then(|| {
                self.entries
                    .iter()
                    .position(|entry| same(entry) && succeeded(entry))
            })
            .flatten();
        if let Some(oldest) = settled.or_else(|| self.entries.iter().position(same)) {
            self.entries.remove(oldest);
        }
    }
}

impl OperationLog {
    // Continue even if the lock is poisoned, so that a fault in recording does not stop requests.
    fn lock(&self) -> MutexGuard<'_, Inner> {
        self.inner.lock().unwrap_or_else(PoisonError::into_inner)
    }

    /// Records that an operation started and returns the ID used when finishing it.
    pub fn start(
        &self,
        kind: OperationKind,
        context: Option<&str>,
        action: &str,
        target: String,
        stream: bool,
    ) -> u64 {
        self.begin(Operation::new(kind, context, action, target, stream))
    }

    /// Assigns an ID to a started operation and adds it.
    fn begin(&self, mut operation: Operation) -> u64 {
        let mut inner = self.lock();
        let id = inner.next_id;
        inner.next_id += 1;
        operation.id = id;
        if let Some(batch) = &mut operation.batch {
            let sent = inner.batched.entry(batch.id.clone()).or_default();
            *sent += 1;
            batch.index = *sent;
        }
        inner.entries.push_back(operation.clone());
        inner.trim(shelf(&operation));
        inner.notify(&[operation]);
        id
    }

    /// Rewrites a record and notifies the UI. Does nothing if the record was old and discarded.
    fn update(&self, id: u64, change: impl FnOnce(&mut Operation)) {
        let mut inner = self.lock();
        let Some(operation) = inner.entries.iter_mut().rev().find(|entry| entry.id == id) else {
            return;
        };
        let before = shelf(operation);
        change(operation);
        let operation = operation.clone();
        // If the shelf changed, the new shelf gains one.
        let after = shelf(&operation);
        if after != before {
            inner.trim(after);
        }
        inner.notify(&[operation]);
    }

    /// Records an operation that finishes in one go (file read or write, command execution) while
    /// performing it. Used for operations that cannot be canceled.
    pub fn record<T, E: Display>(
        &self,
        kind: OperationKind,
        context: Option<&str>,
        action: &str,
        target: String,
        run: impl FnOnce() -> Result<T, E>,
    ) -> Result<T, E> {
        self.record_cancellable(kind, context, action, target, &AtomicBool::new(false), run)
    }

    /// Same as record. Used for cancellable operations (transfers): if it ends in failure after the
    /// cancellation flag `cancelled` is set, it is recorded as canceled rather than failed. Whether
    /// it was canceled is decided by this flag, not the error message.
    pub fn record_cancellable<T, E: Display>(
        &self,
        kind: OperationKind,
        context: Option<&str>,
        action: &str,
        target: String,
        cancelled: &AtomicBool,
        run: impl FnOnce() -> Result<T, E>,
    ) -> Result<T, E> {
        let id = self.start(kind, context, action, target, false);
        let started = Instant::now();
        let result = run();
        let error = result.as_ref().err().map(ToString::to_string);
        let stopped = error.is_some() && cancelled.load(Ordering::SeqCst);
        self.update(id, |operation| {
            operation.duration_ms = Some(started.elapsed().as_millis() as u64);
            operation.cancelled = stopped;
            operation.error = error;
        });
        result
    }

    /// Records an asynchronous operation (auth command, request awaiting arrival) while performing
    /// it. If dropped before finishing, it is recorded as canceled. stream is whether the operation
    /// does not finish until stopped.
    pub(crate) async fn record_async<T, E: Display>(
        self: &Arc<Self>,
        kind: OperationKind,
        context: Option<&str>,
        action: &str,
        target: String,
        stream: bool,
        run: impl Future<Output = Result<T, E>>,
    ) -> Result<T, E> {
        self.record_noted(kind, context, action, target, stream, |_| None, run)
            .await
    }

    /// Same as record_async. If there is something to add even on success, attaches the text note
    /// returns to the record.
    #[allow(clippy::too_many_arguments)]
    pub(crate) async fn record_noted<T, E: Display>(
        self: &Arc<Self>,
        kind: OperationKind,
        context: Option<&str>,
        action: &str,
        target: String,
        stream: bool,
        note: impl FnOnce(&T) -> Option<&'static str>,
        run: impl Future<Output = Result<T, E>>,
    ) -> Result<T, E> {
        let mut pending = Pending {
            log: self.clone(),
            id: self.start(kind, context, action, target, stream),
            started: Instant::now(),
            stream,
            responded: false,
            bytes: 0,
            done: false,
        };
        let result = run.await;
        if let Some(note) = result.as_ref().ok().and_then(note) {
            self.update(pending.id, |operation| {
                operation.expected = Some(note.to_owned());
            });
        }
        pending.finish(result.as_ref().err().map(ToString::to_string), false);
        result
    }

    /// Records a GET to a peer that is not the cluster API while sending it. answer extracts the
    /// status code or failure reason from the result. If dropped before finishing, it is recorded
    /// as canceled.
    pub(crate) async fn record_request<T>(
        self: &Arc<Self>,
        context: &str,
        connection_id: &str,
        target: String,
        send: impl Future<Output = T>,
        answer: impl FnOnce(&T) -> Result<u16, String>,
    ) -> T {
        let mut operation =
            Operation::new(OperationKind::Http, Some(context), "GET", target, false);
        operation.connection_id = Some(connection_id.to_owned());
        let mut pending = Pending {
            log: self.clone(),
            id: self.begin(operation),
            started: Instant::now(),
            stream: false,
            responded: false,
            bytes: 0,
            done: false,
        };
        let result = send.await;
        match answer(&result) {
            Ok(status) => {
                self.update(pending.id, |operation| operation.status = Some(status));
                pending.finish(None, false);
            }
            Err(error) => pending.finish(Some(error), false),
        }
        result
    }

    /// Starts a subscription. Sends the remaining records all together and then sends new records
    /// one at a time. The previous subscription is stopped.
    pub fn watch(&self, watcher: Watcher) -> u64 {
        let mut inner = self.lock();
        let id = inner.next_watch_id;
        inner.next_watch_id += 1;
        let history: Vec<Operation> = inner.entries.iter().cloned().collect();
        // The remaining records are also sent while holding the lock, for the same reason as
        // notify.
        inner.watcher = watcher(&history).then_some((id, watcher));
        id
    }

    /// Ends a subscription. Does nothing if it has been replaced by another subscription.
    pub fn unwatch(&self, id: u64) {
        let mut inner = self.lock();
        if inner
            .watcher
            .as_ref()
            .is_some_and(|(current, _)| *current == id)
        {
            inner.watcher = None;
        }
    }

    #[cfg(test)]
    pub fn entries(&self) -> Vec<Operation> {
        self.lock().entries.iter().cloned().collect()
    }
}

/// Function that receives the response status code. Only this layer can see all requests the Client
/// sends, so it is used to learn per connection that the credentials were rejected (401).
pub type StatusFn = Arc<dyn Fn(u16) + Send + Sync>;

/// Layer added to the kube Client. Records every request this Client sends.
#[derive(Clone)]
pub struct Recorder {
    log: Arc<OperationLog>,
    context: Arc<str>,
    /// ID of the connection using this Client. None for a Client not tied to a connection.
    connection_id: Option<String>,
    /// URL of the API server (scheme, host, port, and a path prefix if any). Request URLs arrive
    /// relative to it.
    server: Arc<str>,
    /// Where to pass the status code when a response arrives.
    on_status: Option<StatusFn>,
}

impl Recorder {
    pub fn new(log: Arc<OperationLog>, context: &str, server: &http::Uri) -> Self {
        Self {
            log,
            context: context.into(),
            connection_id: None,
            server: origin(server).into(),
            on_status: None,
        }
    }

    /// Attaches the connection ID to the records of this Client's requests.
    pub fn with_connection(self, connection_id: Option<String>) -> Self {
        Self {
            connection_id,
            ..self
        }
    }

    /// Passes the status code to on_status every time a response arrives. Not called for failures
    /// without a response (cannot connect, cannot refetch the token with exec).
    pub fn with_status(self, on_status: Option<StatusFn>) -> Self {
        Self { on_status, ..self }
    }
}

/// Makes a form of the URL with credentials (user:password@) removed. Also used for the API server
/// URL returned to the UI.
pub(crate) fn origin(uri: &http::Uri) -> String {
    let scheme = uri.scheme_str().map(|scheme| format!("{scheme}://"));
    let host = uri.host().unwrap_or_default();
    let port = uri.port_u16().map(|port| format!(":{port}"));
    format!(
        "{}{host}{}{}",
        scheme.unwrap_or_default(),
        port.unwrap_or_default(),
        uri.path().trim_end_matches('/'),
    )
}

/// Redacts all values of command in the URL.
fn without_commands(target: &str) -> String {
    let Some((path, query)) = target.split_once('?') else {
        return target.to_owned();
    };
    let pairs: Vec<&str> = query
        .split('&')
        .map(|pair| match pair.split_once('=') {
            Some(("command", _)) => "command=***",
            _ => pair,
        })
        .collect();
    format!("{path}?{}", pairs.join("&"))
}

/// Whether it is a request with no end: log following (follow) and watch.
fn is_stream(query: Option<&str>) -> bool {
    query
        .unwrap_or_default()
        .split('&')
        .any(|pair| matches!(pair, "follow=true" | "follow=1" | "watch=true" | "watch=1"))
}

impl<S> Layer<S> for Recorder {
    type Service = Recorded<S>;

    fn layer(&self, inner: S) -> Recorded<S> {
        Recorded {
            inner,
            recorder: self.clone(),
        }
    }
}

#[derive(Clone)]
pub struct Recorded<S> {
    inner: S,
    recorder: Recorder,
}

impl<S, ReqBody, ResBody> Service<http::Request<ReqBody>> for Recorded<S>
where
    S: Service<http::Request<ReqBody>, Response = http::Response<ResBody>>,
    S::Future: Send + 'static,
    S::Error: Into<BoxError>,
    ResBody: Body + Unpin,
    ResBody::Error: Into<BoxError>,
{
    type Response = http::Response<Tracked<ResBody>>;
    type Error = BoxError;
    type Future = Pin<Box<dyn Future<Output = Result<Self::Response, BoxError>> + Send>>;

    fn poll_ready(&mut self, context: &mut Context<'_>) -> Poll<Result<(), BoxError>> {
        self.inner.poll_ready(context).map_err(Into::into)
    }

    fn call(&mut self, request: http::Request<ReqBody>) -> Self::Future {
        let uri = request.uri();
        // Outside the layer, the URL is relative to the API server (/api/v1/pods?limit=500). Handle
        // absolute URLs too, to be safe.
        let path = uri.path_and_query().map_or("/", |path| path.as_str());
        let target = if uri.scheme().is_some() {
            format!(
                "{}{}",
                origin(uri),
                uri.query()
                    .map(|query| format!("?{query}"))
                    .unwrap_or_default()
            )
        } else {
            format!("{}{path}", self.recorder.server)
        };
        let log = self.recorder.log.clone();
        let stream = is_stream(uri.query());
        let extensions = request.extensions();
        let purpose = extensions.get::<Purpose>().copied();
        // Once recording starts it reaches the subscribed UI immediately, so redact before that.
        let target = if purpose == Some(Purpose::Run) {
            without_commands(&target)
        } else {
            target
        };
        let batch = extensions.get::<Batch>().map(|batch| BatchMark {
            id: batch.id.clone(),
            label: batch.label.clone(),
            index: 0,
        });
        let mut info = RequestInfo::of(request.method(), uri.path(), uri.query());
        if let (Some(info), Some(ObjectName(name))) = (&mut info, extensions.get()) {
            info.name = Some(name.clone());
        }
        let proxied = info
            .as_ref()
            .is_some_and(|info| info.subresource.as_deref() == Some("proxy"));
        let id = log.begin(Operation {
            connection_id: self.recorder.connection_id.clone(),
            purpose: purpose.or_else(|| purpose_of(request.method(), &target)),
            request: info,
            batch,
            ..Operation::new(
                OperationKind::Api,
                Some(&self.recorder.context),
                request.method().as_str(),
                target,
                stream,
            )
        });
        let mut pending = Pending {
            log,
            id,
            started: Instant::now(),
            stream,
            responded: false,
            bytes: 0,
            done: false,
        };
        let response = self.inner.call(request);
        let on_status = self.recorder.on_status.clone();
        Box::pin(async move {
            // This future is polled in the sending side's task (same as expecting).
            if let Ok(purpose) = ACTING.try_with(|purpose| *purpose) {
                pending.log.update(pending.id, |operation| {
                    operation.purpose = Some(purpose);
                });
            }
            match response.await {
                Ok(response) => {
                    let status = response.status().as_u16();
                    pending.respond(status, response.headers());
                    let reused = response.extensions().get::<crate::sign_in::Reused>();
                    // A 401 through a relay (services/proxy and the like) may have been answered by
                    // the other app, so it cannot be said that this connection's authentication has
                    // expired.
                    if let Some(on_status) = on_status
                        && reused.is_none()
                        && !(proxied && status == 401)
                    {
                        on_status(status);
                    }
                    let (mut parts, body) = response.into_parts();
                    parts.extensions.insert(Recording {
                        log: pending.log.clone(),
                        id: pending.id,
                    });
                    Ok(http::Response::from_parts(
                        parts,
                        Tracked {
                            inner: body,
                            pending,
                        },
                    ))
                }
                Err(error) => {
                    // Returns it without re-boxing. kube and message_of downcast to the original
                    // type.
                    let error: BoxError = error.into();
                    // The auth layer sits inside this layer. The failure message of an exec that
                    // refreshes a token lists the exec.env values and stdout, which may contain
                    // credentials, so it is reworded just like the message shown in the UI.
                    // The stderr text may also contain secrets, so it is not recorded.
                    let message =
                        if let Some(auth) = error.downcast_ref::<kube::client::AuthError>() {
                            auth_message(auth, None).unwrap_or_else(|| auth.to_string())
                        } else if let Some(stopped) = error.downcast_ref::<SignInRequired>() {
                            stopped.recorded().to_owned()
                        } else {
                            error_chain(&*error)
                        };
                    if error.is::<kube::client::AuthError>() || error.is::<SignInRequired>() {
                        pending.log.update(pending.id, |operation| {
                            operation.unsent = true;
                        });
                    }
                    pending.finish(Some(message), false);
                    Err(error)
                }
            }
        })
    }
}

/// The record of a request, placed in the response extensions. It is used to mark, after reading
/// the body, a request whose expectedness cannot be decided without reading the body (use expecting
/// when the status code alone decides it).
#[derive(Clone)]
pub(crate) struct Recording {
    log: Arc<OperationLog>,
    id: u64,
}

impl Recording {
    /// Treats a status code of 400 or higher as expected rather than a failure, and attaches note
    /// to the record.
    pub(crate) fn expected(&self, note: &str) {
        self.log.update(self.id, |operation| {
            operation.expected = Some(note.to_owned());
        });
    }
}

thread_local! {
    // The reason while abandon is dropping a request. The Drop of Pending records this instead of a
    // cancellation.
    static ABANDON_REASON: RefCell<Option<String>> = const { RefCell::new(None) };
}

/// Drops a request that timed out. A request that ends during the drop without having received a
/// response is recorded as a failure with reason rather than as a cancellation.
/// The Drop of the dropped future happens inside this call, on the same thread.
pub(crate) fn abandon<T>(request: T, reason: &str) {
    struct Reset;
    impl Drop for Reset {
        fn drop(&mut self) {
            ABANDON_REASON.set(None);
        }
    }
    ABANDON_REASON.set(Some(reason.to_owned()));
    let _reset = Reset;
    drop(request);
}

tokio::task_local! {
    // The expected status code of a request sent inside expecting, and the message recorded in that
    // case.
    static EXPECTED: (u16, &'static str);
}

tokio::task_local! {
    // The purpose of a request sent inside acting.
    static ACTING: Purpose;
}

/// Attaches a purpose to the records of requests sent inside request. Used where the kube Api
/// builds the request (exec).
/// It is attached when waiting for the response starts, so requests with no response get it too.
pub(crate) async fn acting<F: Future>(purpose: Purpose, request: F) -> F::Output {
    ACTING.scope(purpose, request).await
}

/// If the response to a request sent inside request is status, treats it as expected rather than a
/// failure and attaches note to the record.
/// The caller knows the intent and therefore decides whether it succeeded, so the caller marks a
/// scope.
/// The future that receives the response is polled on the caller's task (the Buffer in the kube
/// Client returns the future it creates to the caller), so the task_local mark reaches it.
pub(crate) async fn expecting<F: Future>(status: u16, note: &'static str, request: F) -> F::Output {
    EXPECTED.scope((status, note), request).await
}

/// A copy of client. Records of requests sent through it get purpose and batch.
/// Used where the kube Api builds the request and marking it afterwards (acting) would first put it
/// in another bucket and push out the records there.
pub(crate) fn grouped(client: Client, purpose: Purpose, batch: Batch) -> Client {
    let namespace = client.default_namespace().to_owned();
    let service = Grouped {
        client,
        purpose,
        batch,
    };
    Client::new(service, namespace)
}

struct Grouped {
    client: Client,
    purpose: Purpose,
    batch: Batch,
}

impl Service<http::Request<kube::client::Body>> for Grouped {
    type Response = http::Response<kube::client::Body>;
    // Returns the error of the original Client as is. The outer Client::send converts it back to
    // the original type without wrapping it.
    type Error = kube::Error;
    type Future = Pin<Box<dyn Future<Output = Result<Self::Response, kube::Error>> + Send>>;

    fn poll_ready(&mut self, _: &mut Context<'_>) -> Poll<Result<(), kube::Error>> {
        Poll::Ready(Ok(()))
    }

    fn call(&mut self, mut request: http::Request<kube::client::Body>) -> Self::Future {
        request.extensions_mut().insert(self.purpose);
        request.extensions_mut().insert(self.batch.clone());
        let client = self.client.clone();
        Box::pin(async move { client.send(request).await })
    }
}

fn is_secret(request: Option<&RequestInfo>) -> bool {
    request.is_some_and(|request| request.group.is_empty() && request.resource == "secrets")
}

/// The text recorded for warnings attached to a request for a Secret. Admission warnings can quote
/// values, so only the count is kept.
/// The UI editor reads them from the response and shows them with the values masked.
fn without_text(count: usize) -> Vec<String> {
    let text = match count {
        0 => return Vec::new(),
        1 => {
            "1 warning. Its text is not kept, because it can quote values of the Secret.".to_owned()
        }
        _ => format!(
            "{count} warnings. Their text is not kept, because it can quote values of the Secret."
        ),
    };
    vec![text]
}

/// A request that has not finished. If it is dropped before finishing (timeout, follow stopped),
/// that is recorded.
struct Pending {
    log: Arc<OperationLog>,
    id: u64,
    started: Instant,
    stream: bool,
    responded: bool,
    bytes: u64,
    done: bool,
}

impl Pending {
    fn respond(&mut self, status: u16, headers: &http::HeaderMap) {
        self.responded = true;
        let warnings = warnings(headers);
        let text = |name: &str| headers.get(name).and_then(|value| value.to_str().ok());
        let audit_id = text("audit-id").map(str::to_owned);
        let answered_at = text("date")
            .and_then(|date| DateTimeParser::new().parse_timestamp(date).ok())
            .map(|time| time.as_millisecond());
        // This is also called outside an expecting scope, so nothing is attached when there is no
        // mark.
        let expected = EXPECTED
            .try_with(|&(code, note)| (code == status).then_some(note))
            .ok()
            .flatten();
        self.log.update(self.id, |operation| {
            operation.status = Some(status);
            operation.audit_id = audit_id;
            operation.answered_at = answered_at;
            operation.expected = expected.map(str::to_owned);
            operation.warnings = if is_secret(operation.request.as_ref()) {
                without_text(warnings.len())
            } else {
                warnings
            };
        });
        // A 101 (switched to WebSocket for a terminal and so on) is dropped without reading the
        // body, so it is finished here.
        if status == 101 {
            self.finish(None, false);
        }
    }

    fn finish(&mut self, error: Option<String>, cancelled: bool) {
        if self.done {
            return;
        }
        self.done = true;
        let duration = self.started.elapsed().as_millis() as u64;
        let bytes = self.responded.then_some(self.bytes);
        self.log.update(self.id, |operation| {
            operation.duration_ms = Some(duration);
            operation.bytes = bytes;
            operation.error = error;
            operation.cancelled = cancelled;
        });
    }
}

impl Drop for Pending {
    fn drop(&mut self) {
        // A drop outside abandon is a cancellation (the screen was closed, and so on). It is not a
        // failure, whether before the response or in the middle of the body.
        let abandoned = ABANDON_REASON.with_borrow(Clone::clone);
        let cancelled = abandoned.is_none();
        let reason = if self.responded {
            "closed before the end of the response".to_owned()
        } else {
            abandoned.unwrap_or_else(|| CANCELLED.to_owned())
        };
        self.finish(Some(reason), cancelled);
    }
}

/// The response body. Counts the size read, and records the request as finished when reading
/// completes.
pub struct Tracked<B: Body> {
    inner: B,
    pending: Pending,
}

impl<B: Body + Unpin> Body for Tracked<B>
where
    B::Error: Into<BoxError>,
{
    type Data = B::Data;
    type Error = BoxError;

    fn poll_frame(
        mut self: Pin<&mut Self>,
        context: &mut Context<'_>,
    ) -> Poll<Option<Result<Frame<B::Data>, BoxError>>> {
        let this = &mut *self;
        let polled = Pin::new(&mut this.inner)
            .poll_frame(context)
            .map(|frame| frame.map(|result| result.map_err(Into::into)));
        match &polled {
            Poll::Ready(Some(Ok(frame))) => {
                if let Some(data) = frame.data_ref() {
                    this.pending.bytes += data.remaining() as u64;
                }
            }
            Poll::Ready(Some(Err(error))) => {
                this.pending.finish(Some(error_chain(&**error)), false)
            }
            Poll::Ready(None) => this.pending.finish(None, false),
            Poll::Pending => {}
        }
        polled
    }

    fn is_end_stream(&self) -> bool {
        self.inner.is_end_stream()
    }

    fn size_hint(&self) -> SizeHint {
        self.inner.size_hint()
    }
}

impl<B: Body> Drop for Tracked<B> {
    fn drop(&mut self) {
        // A body read to the end and a stopped follow are not failures. Anything else is recorded
        // by Pending as dropped midway.
        if self.inner.is_end_stream() || self.pending.stream {
            self.pending.finish(None, false);
        }
    }
}

#[cfg(test)]
pub(crate) mod tests {
    use std::convert::Infallible;
    use std::sync::atomic::{AtomicUsize, Ordering};

    use bytes::Bytes;
    use futures::FutureExt;
    use futures::future::{BoxFuture, pending, ready};
    use serde_json::json;

    use super::*;

    #[tokio::test]
    async fn async_operations_record_end_and_failure_and_are_cancelled_when_dropped() {
        let log = Arc::new(OperationLog::default());
        let record = |run: BoxFuture<'static, Result<(), &'static str>>| {
            log.record_async(
                OperationKind::Command,
                Some("dev"),
                "run",
                "a".into(),
                false,
                run,
            )
        };
        assert_eq!(record(ready(Ok(())).boxed()).await, Ok(()));
        assert_eq!(record(ready(Err("no")).boxed()).await, Err("no"));
        assert_eq!(record(pending().boxed()).now_or_never(), None);

        let entries = log.entries();
        let ends: Vec<_> = entries
            .iter()
            .map(|entry| (entry.error.as_deref(), entry.cancelled))
            .collect();
        assert_eq!(
            ends,
            [(None, false), (Some("no"), false), (Some(CANCELLED), true)]
        );
        assert!(entries.iter().all(|entry| entry.duration_ms.is_some()));
    }

    #[test]
    fn shape_of_the_operation_record_sent_to_the_ui() {
        let operation = Operation {
            id: 4,
            kind: OperationKind::Api,
            context: Some("dev".into()),
            connection_id: Some("3".into()),
            purpose: Some(Purpose::DryRun),
            request: RequestInfo::of(&http::Method::GET, "/api/v1/nodes/a", None),
            batch: Some(BatchMark {
                id: "b1".into(),
                label: "Delete 2 pods".into(),
                index: 2,
            }),
            action: "GET".into(),
            target: "https://127.0.0.1:6443/version".into(),
            started_at: 1_700_000_000_000,
            duration_ms: Some(12),
            status: Some(200),
            audit_id: Some("a-1".into()),
            answered_at: Some(1_700_000_000_000),
            bytes: Some(345),
            error: None,
            cancelled: false,
            unsent: false,
            expected: Some("already gone".into()),
            warnings: vec!["spec.a is deprecated".into()],
            stream: false,
        };
        assert_eq!(
            serde_json::to_value(&operation).unwrap(),
            json!({
                "id": 4, "kind": "api", "context": "dev", "connectionId": "3",
                "purpose": "dryRun", "action": "GET",
                "request": {
                    "verb": "get", "group": "", "version": "v1", "resource": "nodes",
                    "namespace": null, "name": "a", "subresource": null
                },
                "batch": { "id": "b1", "label": "Delete 2 pods", "index": 2 },
                "auditId": "a-1", "answeredAt": 1_700_000_000_000_i64,
                "target": "https://127.0.0.1:6443/version",
                "startedAt": 1_700_000_000_000_u64, "durationMs": 12, "status": 200,
                "bytes": 345, "error": null, "cancelled": false, "unsent": false,
                "expected": "already gone",
                "warnings": ["spec.a is deprecated"], "stream": false
            })
        );
        for (kind, name) in [
            (OperationKind::File, "file"),
            (OperationKind::Command, "command"),
        ] {
            assert_eq!(serde_json::to_value(kind).unwrap(), json!(name));
        }
    }

    /// A response that returns its body split into two.
    struct Chunks(VecDeque<Bytes>);

    impl Body for Chunks {
        type Data = Bytes;
        type Error = Infallible;

        fn poll_frame(
            mut self: Pin<&mut Self>,
            _: &mut Context<'_>,
        ) -> Poll<Option<Result<Frame<Bytes>, Infallible>>> {
            Poll::Ready(self.0.pop_front().map(|chunk| Ok(Frame::data(chunk))))
        }

        fn is_end_stream(&self) -> bool {
            self.0.is_empty()
        }
    }

    /// Like a hyper-util connection error, the message is only "client error (Connect)", and the
    /// cause is held as source.
    #[derive(Debug)]
    pub(crate) struct ConnectError(pub(crate) std::io::Error);

    impl Display for ConnectError {
        fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
            f.write_str("client error (Connect)")
        }
    }

    impl std::error::Error for ConnectError {
        fn source(&self) -> Option<&(dyn std::error::Error + 'static)> {
            Some(&self.0)
        }
    }

    /// A fake service that returns a fixed response. The response headers are the request headers,
    /// returned as is.
    /// With None, it keeps waiting without returning a response.
    /// With Err, it fails with a connection error that has that text as its cause.
    struct Fake(Option<Result<u16, &'static str>>);

    impl Service<http::Request<()>> for Fake {
        type Response = http::Response<Chunks>;
        type Error = BoxError;
        type Future = BoxFuture<'static, Result<Self::Response, BoxError>>;

        fn poll_ready(&mut self, _: &mut Context<'_>) -> Poll<Result<(), BoxError>> {
            Poll::Ready(Ok(()))
        }

        fn call(&mut self, request: http::Request<()>) -> Self::Future {
            match self.0 {
                None => pending().boxed(),
                Some(Err(cause)) => {
                    let cause = std::io::Error::new(std::io::ErrorKind::ConnectionRefused, cause);
                    ready(Err(ConnectError(cause).into())).boxed()
                }
                Some(Ok(status)) => {
                    let body = Chunks(VecDeque::from([
                        Bytes::from_static(b"{\"items\""),
                        Bytes::from_static(b":[]}"),
                    ]));
                    let mut response = http::Response::builder().status(status).body(body).unwrap();
                    *response.headers_mut() = request.headers().clone();
                    ready(Ok(response)).boxed()
                }
            }
        }
    }

    fn recorded(fake: Fake) -> (Arc<OperationLog>, Recorded<Fake>) {
        let log = Arc::new(OperationLog::default());
        let server = "https://admin:secret@k3s:6443/".parse().unwrap();
        let recorder = Recorder::new(log.clone(), "stelaro-dev", &server);
        (log, recorder.layer(fake))
    }

    fn get(path: &str) -> http::Request<()> {
        http::Request::get(path).body(()).unwrap()
    }

    async fn read_all<B: Body + Unpin>(mut body: B) {
        while let Some(frame) =
            std::future::poll_fn(|context| Pin::new(&mut body).poll_frame(context)).await
        {
            assert!(frame.is_ok());
        }
    }

    #[test]
    fn request_ends_when_the_body_is_read_and_credentials_are_removed_from_the_url() {
        futures::executor::block_on(async {
            let (log, mut service) = recorded(Fake(Some(Ok(200))));
            let response = service.call(get("/api/v1/pods?limit=500")).await.unwrap();

            // At the point the response arrives, only the status code is filled in.
            let [operation] = log.entries().try_into().unwrap();
            assert_eq!(operation.kind, OperationKind::Api);
            assert_eq!(operation.context.as_deref(), Some("stelaro-dev"));
            assert_eq!(operation.action, "GET");
            assert_eq!(operation.target, "https://k3s:6443/api/v1/pods?limit=500");
            assert_eq!(operation.status, Some(200));
            assert_eq!(operation.duration_ms, None);
            assert!(!operation.stream);

            read_all(response.into_body()).await;
            let [operation] = log.entries().try_into().unwrap();
            assert!(operation.duration_ms.is_some());
            assert_eq!(operation.bytes, Some(12));
            assert_eq!(operation.error, None);
        });
    }

    #[test]
    fn keeps_response_warnings_on_success_and_on_failure() {
        futures::executor::block_on(async {
            for status in [200, 422] {
                let (log, mut service) = recorded(Fake(Some(Ok(status))));
                let mut request = get("/api/v1/pods");
                for text in ["spec.a is deprecated", "violates PodSecurity"] {
                    let value = format!("299 - \"{text}\"").parse().unwrap();
                    request.headers_mut().append(http::header::WARNING, value);
                }
                read_all(service.call(request).await.unwrap().into_body()).await;
                read_all(service.call(get("/plain")).await.unwrap().into_body()).await;

                let [warned, plain] = log.entries().try_into().unwrap();
                assert_eq!(
                    warned.warnings,
                    ["spec.a is deprecated", "violates PodSecurity"]
                );
                assert!(plain.warnings.is_empty());
            }
        });
    }

    #[test]
    fn secret_requests_keep_only_the_warning_count_not_the_text() {
        futures::executor::block_on(async {
            for (path, count, kept) in [
                (
                    "/api/v1/namespaces/a/secrets/b",
                    2,
                    "2 warnings. Their text",
                ),
                (
                    "/api/v1/namespaces/a/secrets?dryRun=All",
                    1,
                    "1 warning. Its text",
                ),
                (
                    "/apis/example.com/v1/namespaces/a/secrets/b",
                    1,
                    "bad value hunter2",
                ),
                ("/api/v1/namespaces/a/configmaps/b", 1, "bad value hunter2"),
            ] {
                let (log, mut service) = recorded(Fake(Some(Ok(200))));
                let mut request = get(path);
                for _ in 0..count {
                    let value = "299 - \"bad value hunter2\"".parse().unwrap();
                    request.headers_mut().append(http::header::WARNING, value);
                }
                let response = service.call(request).await.unwrap();
                // Does not touch the response headers.
                assert_eq!(super::warnings(response.headers()).len(), count);
                read_all(response.into_body()).await;

                let [operation] = log.entries().try_into().unwrap();
                let [text] = operation.warnings.try_into().unwrap();
                assert!(text.starts_with(kept), "{path}: {text}");
            }
        });
    }

    #[test]
    fn keeps_the_audit_id_and_time_of_the_response_or_none_when_missing_or_unreadable() {
        futures::executor::block_on(async {
            let (log, mut service) = recorded(Fake(Some(Ok(200))));
            for (id, date) in [
                (Some("0a1b"), Some("Wed, 23 Dec 2026 05:03:12 GMT")),
                (None, Some("yesterday")),
                (None, None),
            ] {
                let mut request = get("/api/v1/nodes/a");
                let headers = request.headers_mut();
                if let Some(id) = id {
                    headers.insert("Audit-Id", id.parse().unwrap());
                }
                if let Some(date) = date {
                    headers.insert(http::header::DATE, date.parse().unwrap());
                }
                read_all(service.call(request).await.unwrap().into_body()).await;
            }
            let found: Vec<_> = log
                .entries()
                .into_iter()
                .map(|entry| (entry.audit_id, entry.answered_at))
                .collect();
            assert_eq!(
                found,
                [
                    (Some("0a1b".to_owned()), Some(1_798_002_192_000)),
                    (None, None),
                    (None, None)
                ]
            );

            // A request that received no response has neither.
            let (log, mut broken) = recorded(Fake(Some(Err("refused"))));
            assert!(broken.call(get("/api/v1/nodes/a")).await.is_err());
            let [failed] = log.entries().try_into().unwrap();
            assert_eq!((failed.audit_id, failed.answered_at), (None, None));
        });
    }

    #[test]
    fn target_comes_from_the_url_and_the_sender_passes_the_name_of_the_created_object() {
        futures::executor::block_on(async {
            let (log, mut service) = recorded(Fake(Some(Ok(201))));
            let path = "/apis/apps/v1/namespaces/shop/deployments?fieldManager=stelaro";
            let mut create = http::Request::post(path).body(()).unwrap();
            create.extensions_mut().insert(ObjectName("web".into()));
            let _ = service.call(create).await;
            let _ = service.call(get("/version")).await;
            let [created, version] = log.entries().try_into().unwrap();
            let request = created.request.unwrap();
            assert_eq!(request.verb, "create");
            assert_eq!(request.resource, "deployments");
            assert_eq!(request.name.as_deref(), Some("web"));
            assert_eq!(version.request, None);
        });
    }

    #[test]
    fn requests_inside_acting_get_the_purpose_through_the_client_even_when_dropped_early() {
        let exec = "/api/v1/namespaces/shop/pods/web/exec?command=tar";
        let [upload, after] = with_client(500, async |client| {
            let _ = acting(Purpose::Upload, client.send(sent("GET", exec, None))).await;
            let _ = client.send(sent("GET", exec, None)).await;
        })
        .try_into()
        .unwrap();
        assert_eq!(upload.purpose, Some(Purpose::Upload));
        // Not attached to requests outside the scope.
        assert_eq!(after.purpose, Some(Purpose::Exec));

        // Also attached to a request cut off before a response arrived.
        futures::executor::block_on(async {
            let (log, mut service) = recorded(Fake(None));
            let waiting = acting(Purpose::Download, service.call(get(exec)));
            assert!(waiting.now_or_never().is_none());
            let [stopped] = log.entries().try_into().unwrap();
            assert_eq!(stopped.purpose, Some(Purpose::Download));
            assert!(stopped.cancelled);
        });
    }

    #[test]
    fn bulk_requests_are_numbered_kept_in_their_own_bucket_and_do_not_drop_failures_first() {
        futures::executor::block_on(async {
            let (log, mut service) = recorded(Fake(Some(Ok(200))));
            let _ = service
                .call(
                    http::Request::delete("/api/v1/nodes/before")
                        .body(())
                        .unwrap(),
                )
                .await;
            let failing = Recorded {
                inner: Fake(Some(Ok(403))),
                recorder: service.recorder.clone(),
            };
            for at in 0..=BATCH_LIMIT {
                let mut request = http::Request::delete(format!("/api/v1/nodes/{at}"))
                    .body(())
                    .unwrap();
                request.extensions_mut().insert(Batch {
                    id: "b1".into(),
                    label: "Delete nodes".into(),
                });
                let mut service = if at == 0 {
                    failing_clone(&failing)
                } else {
                    failing_clone(&service)
                };
                read_all(service.call(request).await.unwrap().into_body()).await;
            }
            let entries = log.entries();
            // The batch does not push entries out of the change bucket (200 entries).
            assert!(entries[0].target.ends_with("/nodes/before"));
            let batch: Vec<_> = entries[1..].iter().collect();
            assert_eq!(batch.len(), BATCH_LIMIT);
            // The oldest is the single failed one, so the second one was discarded.
            assert!(batch[0].target.ends_with("/nodes/0"));
            assert!(batch[1].target.ends_with("/nodes/2"));
            let last = batch.last().unwrap().batch.as_ref().unwrap();
            assert_eq!(last.index, BATCH_LIMIT as u64 + 1);
            assert_eq!(last.label, "Delete nodes");
        });
    }

    fn failing_clone(service: &Recorded<Fake>) -> Recorded<Fake> {
        Recorded {
            inner: Fake(service.inner.0),
            recorder: service.recorder.clone(),
        }
    }

    #[test]
    fn switching_to_websocket_is_not_a_failure_when_dropped_without_reading_the_body() {
        futures::executor::block_on(async {
            let (log, mut service) = recorded(Fake(Some(Ok(101))));
            let response = service
                .call(get("/api/v1/namespaces/shop/pods/web/exec"))
                .await
                .unwrap();
            drop(response);

            let [operation] = log.entries().try_into().unwrap();
            assert_eq!(operation.status, Some(101));
            assert_eq!(operation.error, None);
            assert!(operation.duration_ms.is_some());
        });
    }

    #[test]
    fn records_failed_responses_and_communication_failures() {
        futures::executor::block_on(async {
            let (log, mut service) = recorded(Fake(Some(Ok(403))));
            let response = service.call(get("/api/v1/secrets")).await.unwrap();
            read_all(response.into_body()).await;
            let (_, mut broken) = recorded(Fake(Some(Err("connection refused"))));
            let broken_log = broken.recorder.log.clone();
            assert!(broken.call(get("/version")).await.is_err());

            let [denied] = log.entries().try_into().unwrap();
            assert_eq!((denied.status, denied.error), (Some(403), None));
            let [failed] = broken_log.entries().try_into().unwrap();
            assert_eq!(failed.status, None);
            // The outer message alone does not tell whether it was a refused connection, name
            // resolution or a certificate, so chain down to the cause messages.
            assert_eq!(
                failed.error.as_deref(),
                Some("client error (Connect): connection refused")
            );
            // A communication failure cannot be distinguished from a request that may have arrived.
            assert!(!failed.unsent);
            assert!(failed.duration_ms.is_some());
        });
    }

    #[cfg(unix)]
    #[test]
    fn token_refresh_failure_does_not_record_command_env_or_output() {
        use std::os::unix::process::ExitStatusExt;

        // An auth layer where exec failed while refreshing the token.
        struct Expired;

        impl Service<http::Request<()>> for Expired {
            type Response = http::Response<Chunks>;
            type Error = BoxError;
            type Future = BoxFuture<'static, Result<Self::Response, BoxError>>;

            fn poll_ready(&mut self, _: &mut Context<'_>) -> Poll<Result<(), BoxError>> {
                Poll::Ready(Ok(()))
            }

            fn call(&mut self, _: http::Request<()>) -> Self::Future {
                let run = kube::client::AuthError::AuthExecRun {
                    cmd: "plugin env=SECRET-ENV-VALUE".to_owned(),
                    out: Box::new(std::process::Output {
                        status: std::process::ExitStatus::from_raw(3 << 8),
                        stdout: b"SECRET-STDOUT".to_vec(),
                        stderr: b"session expired\n".to_vec(),
                    }),
                };
                ready(Err(run.into())).boxed()
            }
        }

        futures::executor::block_on(async {
            let log = Arc::new(OperationLog::default());
            let server = "https://k3s:6443".parse().unwrap();
            let recorder = Recorder::new(log.clone(), "stelaro-dev", &server);
            let Err(error) = recorder.layer(Expired).call(get("/version")).await else {
                panic!("should fail with an auth layer error");
            };
            // kube and the UI reword the message by downcasting to the original type.
            assert!(error.is::<kube::client::AuthError>());

            let [failed] = log.entries().try_into().unwrap();
            assert_eq!(
                failed.error.as_deref(),
                Some("auth exec command failed with exit status: 3")
            );
            assert!(failed.unsent);
        });
    }

    #[test]
    fn failure_while_reading_the_body_records_the_cause_messages() {
        struct Broken;

        impl Body for Broken {
            type Data = Bytes;
            type Error = ConnectError;

            fn poll_frame(
                self: Pin<&mut Self>,
                _: &mut Context<'_>,
            ) -> Poll<Option<Result<Frame<Bytes>, ConnectError>>> {
                let cause = std::io::Error::new(std::io::ErrorKind::ConnectionReset, "reset");
                Poll::Ready(Some(Err(ConnectError(cause))))
            }
        }

        let log = Arc::new(OperationLog::default());
        let id = log.start(OperationKind::Api, None, "GET", "/api".into(), false);
        let mut body = Tracked {
            inner: Broken,
            pending: Pending {
                log: log.clone(),
                id,
                started: Instant::now(),
                stream: false,
                responded: true,
                bytes: 0,
                done: false,
            },
        };
        let frame = futures::executor::block_on(std::future::poll_fn(|context| {
            Pin::new(&mut body).poll_frame(context)
        }));

        assert!(matches!(frame, Some(Err(_))));
        let [operation] = log.entries().try_into().unwrap();
        assert_eq!(
            operation.error.as_deref(),
            Some("client error (Connect): reset")
        );
    }

    #[test]
    fn error_message_chains_cause_messages_without_repeating_included_ones() {
        let cause = std::io::Error::new(std::io::ErrorKind::ConnectionRefused, "refused");
        assert_eq!(
            error_chain(&ConnectError(cause)),
            "client error (Connect): refused"
        );

        // The outer message contains the cause message, as in kube's "ServiceError: {0}".
        #[derive(Debug)]
        struct Wrapping(ConnectError);
        impl Display for Wrapping {
            fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
                write!(f, "ServiceError: {}", self.0)
            }
        }
        impl std::error::Error for Wrapping {
            fn source(&self) -> Option<&(dyn std::error::Error + 'static)> {
                Some(&self.0)
            }
        }
        let cause = std::io::Error::new(std::io::ErrorKind::ConnectionRefused, "refused");
        assert_eq!(
            error_chain(&Wrapping(ConnectError(cause))),
            "ServiceError: client error (Connect): refused"
        );
    }

    #[test]
    fn records_requests_cut_off_before_a_response_and_bodies_dropped_midway() {
        futures::executor::block_on(async {
            // When the future waiting for a response is dropped, for example by closing the screen.
            let (log, mut service) = recorded(Fake(None));
            drop(service.call(get("/api/v1/pods")));
            let [cancelled] = log.entries().try_into().unwrap();
            assert_eq!(cancelled.error.as_deref(), Some("cancelled"));
            assert!(cancelled.cancelled);
            assert!(cancelled.duration_ms.is_some());

            // A request dropped on timeout keeps the reason as a failure, not a cancellation. After
            // the drop finishes, handling returns to cancellation.
            let (log, mut service) = recorded(Fake(None));
            abandon(
                service.call(get("/api/v1/pods")),
                "no response within 30 seconds",
            );
            drop(service.call(get("/api/v1/pods")));
            let [timed_out, cancelled] = log.entries().try_into().unwrap();
            assert_eq!(
                timed_out.error.as_deref(),
                Some("no response within 30 seconds")
            );
            assert!(timed_out.duration_ms.is_some());
            assert!(!timed_out.cancelled);
            assert_eq!(cancelled.error.as_deref(), Some(CANCELLED));
            assert!(cancelled.cancelled);

            // A request dropped in the middle of the body is also a cancellation when outside
            // abandon. Inside abandon it is a failure.
            let (log, mut service) = recorded(Fake(Some(Ok(200))));
            drop(service.call(get("/api/v1/pods")).await.unwrap());
            let response = service.call(get("/api/v1/pods")).await.unwrap();
            abandon(response, "no response within 30 seconds");
            let [cut, timed_out] = log.entries().try_into().unwrap();
            assert_eq!(
                cut.error.as_deref(),
                Some("closed before the end of the response")
            );
            assert!(cut.cancelled);
            assert_eq!(
                timed_out.error.as_deref(),
                Some("closed before the end of the response")
            );
            assert!(!timed_out.cancelled);

            // Stopping a follow is not a failure.
            let (log, mut service) = recorded(Fake(Some(Ok(200))));
            let response = service
                .call(get(
                    "/api/v1/namespaces/shop/pods/web/log?follow=true&tailLines=500",
                ))
                .await
                .unwrap();
            assert!(log.entries()[0].stream);
            drop(response);
            let [stopped] = log.entries().try_into().unwrap();
            assert_eq!(stopped.error, None);
            assert!(!stopped.cancelled);
            assert!(stopped.duration_ms.is_some());
        });
    }

    #[test]
    fn recorded_operation_is_cancelled_only_by_failures_after_the_flag_not_by_error_text() {
        let log = OperationLog::default();
        let path = || "/tmp/archive.tar".to_owned();
        let stopped = AtomicBool::new(true);
        let running = AtomicBool::new(false);
        let _ = log.record_cancellable(OperationKind::File, None, "read", path(), &stopped, || {
            Err::<(), _>(CANCELLED)
        });
        // Even if the error message is the same as for a cancellation, it is a failure unless the
        // flag is set.
        let _ = log.record_cancellable(OperationKind::File, None, "read", path(), &running, || {
            Err::<(), _>(CANCELLED)
        });
        let _ = log.record(OperationKind::File, None, "read", path(), || {
            Err::<(), _>(CANCELLED)
        });
        let _ = log.record(OperationKind::File, None, "read", path(), || {
            Err::<(), _>("permission denied")
        });
        // Even with the flag set, a success is not a cancellation.
        let _ = log.record_cancellable(OperationKind::File, None, "read", path(), &stopped, || {
            Ok::<(), &str>(())
        });

        let [cancelled, unmarked, plain, failed, done] = log.entries().try_into().unwrap();
        assert!(cancelled.cancelled);
        assert_eq!(cancelled.error.as_deref(), Some(CANCELLED));
        assert!(!unmarked.cancelled);
        assert!(!plain.cancelled);
        assert!(!failed.cancelled);
        assert!(!done.cancelled);
        assert_eq!(done.error, None);
    }

    #[test]
    fn marks_only_the_expected_status_code_inside_expecting() {
        futures::executor::block_on(async {
            // Mark a 404 inside the scope.
            let (log, mut service) = recorded(Fake(Some(Ok(404))));
            let response = expecting(404, "already gone", service.call(get("/api/v1/pods/web")))
                .await
                .unwrap();
            read_all(response.into_body()).await;
            // Do not mark a 404 outside the scope, or a different status code inside the scope.
            let response = service.call(get("/api/v1/pods/web")).await.unwrap();
            read_all(response.into_body()).await;
            let (other, mut forbidden) = recorded(Fake(Some(Ok(403))));
            let response = expecting(404, "already gone", forbidden.call(get("/api/v1/pods/web")))
                .await
                .unwrap();
            read_all(response.into_body()).await;

            let [gone, outside] = log.entries().try_into().unwrap();
            assert_eq!(
                (gone.status, gone.expected.as_deref(), gone.error),
                (Some(404), Some("already gone"), None)
            );
            assert_eq!((outside.status, outside.expected), (Some(404), None));
            let [denied] = other.entries().try_into().unwrap();
            assert_eq!((denied.status, denied.expected), (Some(403), None));
        });
    }

    #[test]
    fn expecting_mark_reaches_through_the_buffer_of_the_kube_client() {
        let runtime = tokio::runtime::Builder::new_current_thread()
            .enable_time()
            .build()
            .unwrap();
        runtime.block_on(async {
            let log = Arc::new(OperationLog::default());
            let server = "https://k3s:6443".parse().unwrap();
            let recorder = Recorder::new(log.clone(), "stelaro-dev", &server);
            // The Buffer worker calls Recorded::call on another task.
            let client = kube::Client::new(recorder.layer(Answer(404)), "default");
            let request = || {
                http::Request::get("/api/v1/pods/web")
                    .body(Vec::new())
                    .unwrap()
            };
            let _ = expecting(404, "already gone", client.request_text(request())).await;
            let _ = client.request_text(request()).await;

            let [gone, outside] = log.entries().try_into().unwrap();
            assert_eq!(gone.expected.as_deref(), Some("already gone"));
            assert_eq!(outside.expected, None);
        });
    }

    /// A fake service that returns an empty body with a fixed status code (in a form that can back
    /// a kube Client).
    struct Answer(u16);

    impl Service<http::Request<kube::client::Body>> for Answer {
        type Response = http::Response<Chunks>;
        type Error = BoxError;
        type Future = BoxFuture<'static, Result<Self::Response, BoxError>>;

        fn poll_ready(&mut self, _: &mut Context<'_>) -> Poll<Result<(), BoxError>> {
            Poll::Ready(Ok(()))
        }

        fn call(&mut self, _: http::Request<kube::client::Body>) -> Self::Future {
            let body = Chunks(VecDeque::new());
            let response = http::Response::builder().status(self.0).body(body).unwrap();
            ready(Ok(response)).boxed()
        }
    }

    // Verified against the same table as the shelfOf test in the UI
    // (src/domain/tests/operation.test.ts).
    #[test]
    fn exec_and_attach_go_to_the_change_bucket_even_as_get() {
        let server = "https://k3s:6443/api/v1/namespaces/shop";
        for (target, change) in [
            (
                format!("{server}/pods/web/exec?command=sh&stdin=true"),
                true,
            ),
            (
                format!("{server}/pods/web/attach?container=app&tty=true"),
                true,
            ),
            (format!("{server}/pods/web/exec"), true),
            (format!("{server}/pods/web/log?follow=true"), false),
            (format!("{server}/pods/web/portforward?ports=80"), false),
            (format!("{server}/pods/exec"), false),
            (format!("{server}/pods/web"), false),
            (format!("{server}/pods?labelSelector=exec"), false),
        ] {
            let operation = Operation::new(OperationKind::Api, None, "GET", target.clone(), false);
            assert_eq!(shelf(&operation) == Shelf::Change, change, "{target}");
            // Files and commands are not included even when the path has the same shape.
            let file = Operation {
                kind: OperationKind::File,
                ..operation
            };
            assert_eq!(shelf(&file), Shelf::Other, "{target}");
        }
    }

    #[test]
    fn request_dropped_on_timeout_is_kept_as_a_failure_through_the_kube_client() {
        // The kube Client sends requests from a separate Buffer task, but the caller holds the
        // future that waits for the response.
        // So the Drop of Pending happens inside abandon.
        struct Silent;

        impl Service<http::Request<kube::client::Body>> for Silent {
            type Response = http::Response<Chunks>;
            type Error = BoxError;
            type Future = BoxFuture<'static, Result<Self::Response, BoxError>>;

            fn poll_ready(&mut self, _: &mut Context<'_>) -> Poll<Result<(), BoxError>> {
                Poll::Ready(Ok(()))
            }

            fn call(&mut self, _: http::Request<kube::client::Body>) -> Self::Future {
                pending().boxed()
            }
        }

        let runtime = tokio::runtime::Builder::new_current_thread()
            .enable_time()
            .build()
            .unwrap();
        runtime.block_on(async {
            let log = Arc::new(OperationLog::default());
            let server = "https://k3s:6443".parse().unwrap();
            let recorder = Recorder::new(log.clone(), "stelaro-dev", &server);
            let client = kube::Client::new(recorder.layer(Silent), "default");
            let mut request = Box::pin(
                client.request_text(http::Request::get("/version").body(Vec::new()).unwrap()),
            );
            let waited =
                tokio::time::timeout(std::time::Duration::from_millis(50), request.as_mut()).await;
            assert!(waited.is_err());
            abandon(request, "no response within 30 seconds");

            let [timed_out] = log.entries().try_into().unwrap();
            assert_eq!(
                timed_out.error.as_deref(),
                Some("no response within 30 seconds")
            );
        });
    }

    #[test]
    fn records_over_the_limit_drop_the_oldest_and_ignore_updates_to_dropped_ones() {
        let log = OperationLog::default();
        let first = log.start(OperationKind::Api, None, "GET", "/0".into(), false);
        for at in 1..=LIMIT {
            log.start(OperationKind::Api, None, "GET", format!("/{at}"), false);
        }
        log.update(first, |operation| operation.error = Some("late".into()));

        let entries = log.entries();
        assert_eq!(entries.len(), LIMIT);
        assert_eq!(entries[0].target, "/1");
        assert!(entries.iter().all(|entry| entry.error.is_none()));
    }

    // Verified with the same input as the mergeOperations test in the UI
    // (src/domain/tests/operation.test.ts).
    #[test]
    fn change_and_read_requests_have_separate_buckets_that_each_drop_the_oldest() {
        let log = OperationLog::default();
        log.start(OperationKind::Api, None, "DELETE", "/first".into(), false);
        log.start(OperationKind::File, None, "write", "/file".into(), false);
        log.start(OperationKind::Command, None, "run", "aws".into(), false);
        for at in 0..LIMIT {
            log.start(OperationKind::Api, None, "GET", format!("/{at}"), false);
        }
        let entries = log.entries();
        // Change requests are not pushed out even when read requests exceed 1000. Files and
        // commands are discarded from the read bucket.
        assert_eq!(entries.len(), LIMIT + 1);
        assert_eq!(entries[0].target, "/first");
        assert_eq!(entries[1].target, "/0");

        for at in 0..CHANGE_LIMIT {
            let method = if at % 2 == 0 { "PATCH" } else { "POST" };
            log.start(
                OperationKind::Api,
                None,
                method,
                format!("/change/{at}"),
                false,
            );
        }
        let entries = log.entries();
        // When change requests exceed 200, only the oldest change requests are discarded.
        assert_eq!(entries.len(), LIMIT + CHANGE_LIMIT);
        assert!(entries.iter().all(|entry| entry.target != "/first"));
        assert_eq!(entries[0].target, "/0");
        assert_eq!(
            entries
                .iter()
                .filter(|entry| shelf(entry) == Shelf::Change)
                .count(),
            CHANGE_LIMIT
        );
    }

    #[test]
    fn watching_receives_remaining_records_at_once_and_stops_when_sending_fails() {
        let log = OperationLog::default();
        let read = log.record(
            OperationKind::File,
            None,
            "read",
            "/tmp/settings.json".into(),
            || Err::<(), _>("permission denied"),
        );
        assert!(read.is_err());

        let received = Arc::new(Mutex::new(Vec::new()));
        let sink = received.clone();
        let calls = Arc::new(AtomicUsize::new(0));
        let counter = calls.clone();
        let id = log.watch(Box::new(move |operations| {
            sink.lock().unwrap().push(operations.to_vec());
            // Suppose that on the third time the screen has closed and sending is no longer
            // possible.
            counter.fetch_add(1, Ordering::SeqCst) < 2
        }));
        log.start(
            OperationKind::Api,
            Some("dev"),
            "GET",
            "/version".into(),
            false,
        );
        log.start(
            OperationKind::Api,
            Some("dev"),
            "GET",
            "/apis".into(),
            false,
        );
        log.start(OperationKind::Api, Some("dev"), "GET", "/api".into(), false);

        let received = received.lock().unwrap();
        // The first delivery is the remaining records (the failed file read), followed by one at a
        // time.
        assert_eq!(received[0].len(), 1);
        assert_eq!(received[0][0].error.as_deref(), Some("permission denied"));
        assert_eq!(received[0][0].action, "read");
        assert_eq!(received[1][0].target, "/version");
        // Both the remaining records and the individual records are sent to the UI with a field
        // named context.
        let sent = |operation: &Operation| serde_json::to_value(operation).unwrap();
        assert_eq!(sent(&received[0][0]).get("context"), Some(&json!(null)));
        assert_eq!(sent(&received[1][0]).get("context"), Some(&json!("dev")));
        assert!(sent(&received[1][0]).get("cluster").is_none());
        assert_eq!(received.len(), 3);
        assert_eq!(calls.load(Ordering::SeqCst), 3);
        // An unwatch after being replaced by another subscription does not stop the new
        // subscription.
        let latest = log.watch(Box::new(|_| true));
        log.unwatch(id);
        assert!(
            log.lock()
                .watcher
                .as_ref()
                .is_some_and(|(current, _)| *current == latest)
        );
    }

    #[test]
    fn subscription_whose_first_send_fails_gets_no_later_records() {
        let log = OperationLog::default();
        let calls = Arc::new(AtomicUsize::new(0));
        let counter = calls.clone();
        log.watch(Box::new(move |_| {
            counter.fetch_add(1, Ordering::SeqCst);
            false
        }));
        log.start(OperationKind::Api, None, "GET", "/version".into(), false);

        assert_eq!(calls.load(Ordering::SeqCst), 1);
        assert!(log.lock().watcher.is_none());
    }

    #[test]
    fn operation_ids_stay_consecutive_across_subscriptions() {
        let log = OperationLog::default();
        let first = log.start(OperationKind::Api, None, "GET", "/version".into(), false);
        log.watch(Box::new(|_| true));
        let second = log.start(OperationKind::Api, None, "GET", "/api".into(), false);

        assert_eq!(second, first + 1);
    }

    #[test]
    fn subscription_receives_records_in_the_order_they_changed() {
        let log = Arc::new(OperationLog::default());
        let running = log.start(OperationKind::Api, None, "GET", "/version".into(), false);
        // While the remaining records are being sent, another thread finishes the same operation.
        let (signal, wait) = std::sync::mpsc::channel::<()>();
        let finisher = {
            let log = log.clone();
            std::thread::spawn(move || {
                wait.recv().unwrap();
                log.update(running, |operation| operation.duration_ms = Some(1));
            })
        };
        let received = Arc::new(Mutex::new(Vec::new()));
        let sink = received.clone();
        log.watch(Box::new(move |operations| {
            let _ = signal.send(());
            std::thread::sleep(std::time::Duration::from_millis(50));
            sink.lock().unwrap().extend_from_slice(operations);
            true
        }));
        finisher.join().unwrap();

        // As the UI does, replacing the same ID with later entries in arrival order matches the
        // records.
        let mut merged = std::collections::BTreeMap::new();
        for operation in received.lock().unwrap().iter() {
            merged.insert(operation.id, operation.clone());
        }
        assert_eq!(merged.into_values().collect::<Vec<_>>(), log.entries());
        assert_eq!(log.entries()[0].duration_ms, Some(1));
    }

    #[test]
    fn endless_requests_are_identified_by_the_follow_and_watch_parameters() {
        for query in [
            "follow=true",
            "follow=1",
            "watch=true",
            "watch=1",
            "limit=1&watch=true",
        ] {
            assert!(is_stream(Some(query)), "{query}");
        }
        for query in [
            "follow=false",
            "watch=0",
            "allowWatchBookmarks=true",
            "limit=500",
            "",
        ] {
            assert!(!is_stream(Some(query)), "{query}");
        }
        assert!(!is_stream(None));
    }

    #[test]
    fn removes_credentials_and_trailing_slash_from_the_api_server_url() {
        assert_eq!(
            origin(&"https://user:pw@h:6443/p/".parse().unwrap()),
            "https://h:6443/p"
        );
        assert_eq!(origin(&"https://h".parse().unwrap()), "https://h");
    }

    #[test]
    fn records_urls_without_credentials_for_absolute_urls_and_servers_with_a_path_prefix() {
        futures::executor::block_on(async {
            let (log, mut service) = recorded(Fake(Some(Ok(200))));
            drop(
                service
                    .call(get("https://user:password@k3s:6443/api/v1/pods?limit=1"))
                    .await
                    .unwrap(),
            );
            let [absolute] = log.entries().try_into().unwrap();
            assert_eq!(absolute.target, "https://k3s:6443/api/v1/pods?limit=1");

            // An API server with a per-cluster path prefix, as with Rancher.
            for server in [
                "https://rancher.example/k8s/clusters/c-1",
                "https://rancher.example/k8s/clusters/c-1/",
            ] {
                let log = Arc::new(OperationLog::default());
                let recorder = Recorder::new(log.clone(), "c-1", &server.parse().unwrap());
                let mut service = recorder.layer(Fake(Some(Ok(200))));
                drop(service.call(get("/api/v1/pods")).await.unwrap());
                let [prefixed] = log.entries().try_into().unwrap();
                assert_eq!(
                    prefixed.target, "https://rancher.example/k8s/clusters/c-1/api/v1/pods",
                    "{server}"
                );
            }
        });
    }

    /// Runs a kube Client (the form that goes through Buffer) on a single thread.
    fn with_client(code: u16, run: impl AsyncFnOnce(kube::Client)) -> Vec<Operation> {
        let runtime = tokio::runtime::Builder::new_current_thread()
            .enable_time()
            .build()
            .unwrap();
        runtime.block_on(async {
            let log = Arc::new(OperationLog::default());
            let recorder = Recorder::new(
                log.clone(),
                "stelaro-dev",
                &"https://k3s:6443".parse().unwrap(),
            )
            .with_connection(Some("7".into()));
            run(kube::Client::new(recorder.layer(Answer(code)), "default")).await;
            log.entries()
        })
    }

    fn sent(
        method: &str,
        path: &str,
        purpose: Option<Purpose>,
    ) -> http::Request<kube::client::Body> {
        let mut request = http::Request::builder()
            .method(method)
            .uri(path)
            .body(kube::client::Body::empty())
            .unwrap();
        if let Some(purpose) = purpose {
            request.extensions_mut().insert(purpose);
        }
        request
    }

    #[test]
    fn sending_201_check_only_requests_through_a_buffered_client_keeps_change_records() {
        let entries = with_client(200, async |client| {
            for at in 0..CHANGE_LIMIT {
                let _ = client
                    .send(sent("DELETE", &format!("/{at}"), Some(Purpose::Delete)))
                    .await;
            }
            for purpose in [Purpose::DryRun, Purpose::Review] {
                for _ in 0..=CHANGE_LIMIT {
                    let _ = client.send(sent("POST", "/check", Some(purpose))).await;
                }
            }
            // Listing a folder is an exec but changes nothing.
            let folder = "/api/v1/namespaces/shop/pods/web/exec?command=ls";
            for _ in 0..=CHANGE_LIMIT {
                let _ = client
                    .send(sent("GET", folder, Some(Purpose::Browse)))
                    .await;
            }
        });
        let changes: Vec<_> = entries
            .iter()
            .filter(|entry| entry.action == "DELETE")
            .collect();
        assert_eq!(changes.len(), CHANGE_LIMIT);
        assert_eq!(changes[0].target, "https://k3s:6443/0");
        // Check-only requests stay in the other bucket.
        assert_eq!(entries.len(), CHANGE_LIMIT + 3 * (CHANGE_LIMIT + 1));
        assert!(
            entries
                .iter()
                .all(|entry| entry.connection_id.as_deref() == Some("7"))
        );
    }

    #[test]
    fn failed_reads_stay_in_their_own_bucket_however_many_reads_follow() {
        futures::executor::block_on(async {
            let log = Arc::new(OperationLog::default());
            let server = "https://k3s:6443".parse().unwrap();
            let recorder = Recorder::new(log.clone(), "stelaro-dev", &server);
            let mut refusing = recorder.layer(Fake(Some(Ok(403))));
            let mut serving = recorder.layer(Fake(Some(Ok(200))));
            // A failure treated as expected does not go into the bucket for failed reads.
            let mut missing = recorder.layer(Fake(Some(Ok(404))));
            let expected = expecting(404, "already gone", missing.call(get("/gone")))
                .await
                .unwrap();
            read_all(expected.into_body()).await;
            // A failure found to be expected after reading the body also leaves the bucket.
            let late = missing.call(get("/late")).await.unwrap();
            let recording = late.extensions().get::<Recording>().unwrap().clone();
            assert_eq!(log.entries().last().unwrap().expected, None);
            recording.expected("already gone");
            read_all(late.into_body()).await;
            assert_eq!(
                log.entries().last().unwrap().expected.as_deref(),
                Some("already gone")
            );

            for at in 0..=FAILED_READ_LIMIT {
                read_all(
                    refusing
                        .call(get(&format!("/failed-{at}")))
                        .await
                        .unwrap()
                        .into_body(),
                )
                .await;
            }
            for _ in 0..LIMIT {
                read_all(serving.call(get("/read")).await.unwrap().into_body()).await;
            }
            let entries = log.entries();
            assert_eq!(entries.len(), LIMIT + FAILED_READ_LIMIT);
            // Only the oldest failure disappears, and the ID order does not change.
            assert_eq!(entries[0].target, "https://k3s:6443/failed-1");
            assert!(entries.is_sorted_by_key(|entry| entry.id));
            assert!(!entries.iter().any(|entry| entry.expected.is_some()));
        });
    }

    #[test]
    fn late_failure_of_an_old_read_is_dropped_as_the_oldest_when_the_bucket_is_full() {
        // Verified with the same input as the mergeOperations test in the UI.
        let log = OperationLog::default();
        let start = |path: String| log.start(OperationKind::Api, None, "GET", path, false);
        let fail = |id| log.update(id, |operation| operation.status = Some(500));
        let slow = start("/slow".into());
        for at in 0..FAILED_READ_LIMIT {
            fail(start(format!("/{at}")));
        }
        assert_eq!(log.entries().len(), FAILED_READ_LIMIT + 1);
        fail(slow);
        let entries = log.entries();
        assert_eq!(entries.len(), FAILED_READ_LIMIT);
        assert_eq!(entries[0].target, "/0");
    }

    #[test]
    fn request_purpose_uses_the_attached_one_or_is_derived_from_method_and_path() {
        let exec = "/api/v1/namespaces/shop/pods/web/exec?command=sh";
        let entries = with_client(200, async |client| {
            for (method, path, purpose) in [
                ("DELETE", "/api", Some(Purpose::Kill)),
                ("DELETE", "/api", None),
                ("POST", "/api", None),
                ("PUT", "/api", None),
                ("PATCH", "/api", None),
                ("GET", exec, None),
                ("GET", "/api", None),
            ] {
                let _ = client.send(sent(method, path, purpose)).await;
            }
        });
        let purposes: Vec<_> = entries.iter().map(|entry| entry.purpose).collect();
        assert_eq!(
            purposes,
            [
                Some(Purpose::Kill),
                Some(Purpose::Delete),
                Some(Purpose::Create),
                Some(Purpose::Save),
                Some(Purpose::Patch),
                Some(Purpose::Exec),
                None
            ]
        );
    }

    #[test]
    fn forward_requests_do_not_reduce_other_buckets_and_numbering_does_not_restart_at_1() {
        let entries = with_client(403, async |client| {
            let batch = |id: &str| Batch {
                id: id.into(),
                label: format!("Port forward {id}"),
            };
            let read = async |client: &kube::Client, path: &str| {
                let _ = client.send(sent("GET", path, None)).await;
            };
            let _ = client.send(sent("DELETE", "/changed", None)).await;
            let mut deleted = sent("DELETE", "/deleted", None);
            deleted.extensions_mut().insert(batch("delete"));
            let _ = client.send(deleted).await;
            read(&client, "/read").await;
            let first = grouped(client.clone(), Purpose::PortForward, batch("forward-1"));
            let second = grouped(client.clone(), Purpose::PortForward, batch("forward-2"));
            read(&first, "/pods/web").await;
            // Requests from another forward push out all the records of the first.
            for _ in 0..FORWARD_LIMIT {
                read(&second, "/pods/web/portforward").await;
            }
            // The expected mark also gets through the wrapped Client.
            let _ = expecting(403, "pod is gone", read(&first, "/pods/web")).await;
        });
        let targets: Vec<_> = entries[..3].iter().map(|entry| &*entry.target).collect();
        assert_eq!(
            targets,
            [
                "https://k3s:6443/changed",
                "https://k3s:6443/deleted",
                "https://k3s:6443/read"
            ]
        );
        assert_eq!(entries.len(), 3 + FORWARD_LIMIT);
        let last = entries.last().unwrap();
        assert_eq!(last.purpose, Some(Purpose::PortForward));
        assert_eq!(last.batch.as_ref().unwrap().index, 2);
        assert_eq!(last.expected.as_deref(), Some("pod is gone"));
        // Even while failures continue, the oldest are discarded first.
        assert_eq!(entries[3].batch.as_ref().unwrap().index, 2);
        assert_eq!(entries[3].batch.as_ref().unwrap().id, "forward-2");
    }

    #[test]
    fn mcp_reads_do_not_reduce_change_records_or_failed_read_records() {
        let entries = with_client(403, async |client| {
            let _ = client.send(sent("DELETE", "/changed", None)).await;
            let _ = client.send(sent("GET", "/read", None)).await;
            for _ in 0..=MCP_LIMIT {
                let mut read = sent("GET", "/mcp", None);
                read.extensions_mut().insert(Purpose::Mcp);
                let _ = client.send(read).await;
            }
        });
        assert_eq!(entries.len(), 2 + MCP_LIMIT);
        assert!(entries[0].target.ends_with("/changed") && entries[1].target.ends_with("/read"));
        assert_eq!(entries[2].purpose, Some(Purpose::Mcp));
    }

    #[test]
    fn passes_the_response_status_code_and_none_for_failures_without_a_response() {
        futures::executor::block_on(async {
            let statuses = Arc::new(Mutex::new(Vec::new()));
            let collected = statuses.clone();
            let recorder = Recorder::new(
                Arc::new(OperationLog::default()),
                "stelaro-dev",
                &"https://k3s:6443".parse().unwrap(),
            )
            .with_status(Some(Arc::new(move |status| {
                collected.lock().unwrap().push(status)
            })));
            for code in [200, 401, 503] {
                let mut service = recorder.layer(Fake(Some(Ok(code))));
                drop(service.call(get("/api/v1/pods")).await.unwrap());
            }
            let mut service = recorder.layer(Fake(Some(Err("connection refused"))));
            assert!(service.call(get("/api/v1/pods")).await.is_err());
            assert_eq!(*statuses.lock().unwrap(), vec![200, 401, 503]);
        });
    }

    #[test]
    fn empty_body_is_not_a_failure_when_dropped_without_reading() {
        let log = Arc::new(OperationLog::default());
        let id = log.start(OperationKind::Api, None, "DELETE", "/api".into(), false);
        drop(Tracked {
            inner: Chunks(VecDeque::new()),
            pending: Pending {
                log: log.clone(),
                id,
                started: Instant::now(),
                stream: false,
                responded: true,
                bytes: 0,
                done: false,
            },
        });

        let [operation] = log.entries().try_into().unwrap();
        assert_eq!(operation.error, None);
        assert_eq!(operation.bytes, Some(0));
        assert!(operation.duration_ms.is_some());
    }
}
