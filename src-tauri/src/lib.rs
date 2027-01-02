mod about;
mod access;
mod app_metrics;
mod attempts;
mod auth_exec;
mod aws_profile;
mod certificate;
mod change;
mod client_certificate;
mod cluster;
mod cluster_watch;
mod connect_failure;
mod connection_test;
mod data_files;
mod eviction;
mod examples;
mod exposition;
mod folder;
mod helm;
mod kubeconfig_folder;
mod kubeconfig_overlap;
mod kueue;
mod launch;
mod listing;
mod log_range;
mod logs;
mod map;
mod mcp;
mod mcp_tools;
mod notify;
mod openapi;
mod operations;
mod os_terminal;
mod pod_http;
mod portforward;
mod reachability;
mod read;
mod redact;
mod references;
mod relay;
mod request_info;
mod retry;
mod reviews;
mod revisions;
mod route_test;
mod run;
mod save;
mod settings;
mod shell_env;
mod sign_in;
mod subresource;
mod temporary_pod;
mod terminal;
mod transfer;
mod updates;
mod waiting;
mod work;
mod wsl;

use std::collections::HashMap;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Mutex, OnceLock, Weak};

use access::WriteAccess;
use attempts::Attempts;
use change::{ChangeOutcome, Destination};
use client_certificate::ClientCertificate;
use cluster::{
    ApiResourceInfo, ApplyMode, ConnectionOrigin, KindDiscovery, KubeconfigSource, NamespaceList,
    PodUsageList, ResourceRef, ResourceTable,
};
use connect_failure::ConnectFailure;
use listing::ListRefusal;
use logs::LogEvent;
use operations::{Batch, CANCELLED, Operation, OperationKind, OperationLog, StatusFn};
use portforward::{ForwardRequest, PortForward, PortForwards, StartOutcome};
use retry::ThrottleFn;
use serde::Serialize;
use serde_json::Value;
use sign_in::{AuthHooks, SignIn};
use tauri::async_runtime::JoinHandle;
use tauri::ipc::{Channel, InvokeResponseBody, IpcResponse};
use tauri::menu::{
    AboutMetadata, HELP_SUBMENU_ID, Menu, MenuItem, PredefinedMenuItem, Submenu, WINDOW_SUBMENU_ID,
};
use tauri::{AppHandle, Emitter, Manager, State};
use terminal::{TerminalEvent, TerminalInput, TerminalMode};
use tokio::sync::mpsc;
use transfer::{Scratch, TransferEvent, Workspace};
use work::{StopReason, Works};

/// Open cluster connections (including writable scope and expiry) and the state of operations that
/// use them (log follows, terminals, port forwards, file transfers). Credentials live only inside
/// kube::Client, and only the connection ID is returned to the UI.
///
/// Rules for things tied to a connection:
/// - When adding something new tied to a connection, do not add another list; register it in
///   `works` (`Connections::register`). The registering side decides when and how to stop it, and
///   nothing is added to `disconnect`, `Connections::lock_down` or `shutdown`. The 2 rules below
///   are upheld by the 4 lists that predate `works` (logs, terminals, forwards, transfers) and by
///   `works` itself.
/// - When adding, while holding the lock of that list, check that the Client is in the connection
///   table (and, for something that changes the cluster, that `writable_client` allows writing to
///   the destination), then add. The side that disconnects and the side that makes it readonly
///   change the connection table first, release the lock, and then take from the lists and stop.
///   This way, things added in between are not missed.
/// - Do not take another list's lock while holding the connection table lock. That would be the
///   reverse order of the places that take the connection table lock while holding a list lock
///   (`start_terminal`, `start_upload` and so on), causing a deadlock.
struct Connections {
    next_id: AtomicU64,
    /// A number advanced each time the UI is reloaded. Used so that a connection started before the
    /// reload is not added afterwards.
    generation: AtomicU64,
    /// The connection table and the subscribers to write state and auth flags. It is an Arc so that
    /// the function that changes the auth flag from responses the Client receives can reach the
    /// table (the function holds it as Weak).
    clients: Arc<Mutex<ConnectionTable>>,
    /// Logs being followed. The value is which connection it belongs to and the handle for stopping
    /// it.
    log_streams: Mutex<HashMap<u64, (String, JoinHandle<()>)>>,
    /// Open terminals (Shell, Attach, Debug).
    terminals: Mutex<HashMap<u64, Terminal>>,
    /// Running port forwards. They do not change the cluster, so they are not stopped even when
    /// made readonly.
    port_forwards: Arc<PortForwards>,
    /// Files being transferred.
    transfers: Mutex<HashMap<u64, Transfer>>,
    /// Other work tied to connections. It is an Arc so that a task can remove itself.
    works: Arc<Works>,
    /// Working location for transfers. Created under the app's cache location at startup.
    workspace: OnceLock<Workspace>,
    /// Connect and reconnect attempts in progress. They are not yet in the table, so they are held
    /// apart from works.
    attempts: Attempts,
}

/// One connection. The write state is in the same entry as the connection, so that a connection
/// without a value cannot be made.
struct Connection {
    client: kube::Client,
    /// Scope and expiry of allowed cluster changes. connect_cluster always adds with ReadOnly, and
    /// only access.rs changes it.
    access: WriteAccess,
    /// Values from the time of connecting, for retrying the connection (reconnect_cluster).
    origin: ConnectionOrigin,
    /// Whether the API server is rejecting this Client's credentials (the last response was 401).
    /// It is created per Client and replaced along with the Client on reconnect. A previous Client
    /// receiving a 401 does not flag the new connection.
    unauthorized: Arc<AtomicBool>,
    /// Whether this Client's requests are stopped because of an auth command failure. Like
    /// unauthorized, it is replaced along with the Client, so reconnecting also lifts the stop.
    sign_in: Arc<SignIn>,
    /// OpenAPI definitions read (read only once per group/version). Emptied on reconnect.
    schemas: Arc<openapi::Cache>,
}

/// Why a connection's credentials cannot be used. The UI shows it on the tab mark and the
/// connection row.
#[derive(Serialize, Clone, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
struct CredentialProblem {
    connection_id: String,
    #[serde(flatten)]
    kind: ProblemKind,
}

#[derive(Serialize, Clone, Debug, PartialEq)]
#[serde(tag = "kind", rename_all = "camelCase")]
enum ProblemKind {
    /// The API server is rejecting the credentials (the last response was 401).
    Rejected,
    /// Requests are refused without being sent because the auth command failed or does not finish.
    /// reason is the reason shown in the UI.
    SignInRequired { reason: String },
}

impl Connection {
    /// Why the credentials cannot be used. When both apply, requests are no longer being sent, so
    /// report the reason for stopping.
    fn problem(&self) -> Option<ProblemKind> {
        if let Some(reason) = self.sign_in.reason() {
            let reason = reason.to_string();
            return Some(ProblemKind::SignInRequired { reason });
        }
        self.unauthorized
            .load(Ordering::SeqCst)
            .then_some(ProblemKind::Rejected)
    }
}

/// A function that sends the table of per-connection write states to the UI. Returns false if it
/// cannot send, and the subscription ends.
type AccessWatcher = Box<dyn Fn(&HashMap<String, WriteAccess>) -> bool + Send>;

/// A function that sends to the UI the ID of a connection the API server refused because it is busy
/// (429). Returns false if it cannot send, and the subscription ends.
type ThrottleWatcher = Box<dyn Fn(&str) -> bool + Send>;

/// A function that sends to the UI the list of connections whose credentials cannot be used.
/// Returns false if it cannot send, and the subscription ends.
type UnauthorizedWatcher = Box<dyn Fn(&[CredentialProblem]) -> bool + Send>;

#[derive(Default)]
struct ConnectionTable {
    connections: HashMap<String, Connection>,
    access_watchers: HashMap<u64, AccessWatcher>,
    unauthorized_watchers: HashMap<u64, UnauthorizedWatcher>,
    throttle_watchers: HashMap<u64, ThrottleWatcher>,
    /// The last sent list of connections whose credentials cannot be used. Compared including the
    /// reason, and not sent if unchanged.
    unauthorized_sent: Vec<CredentialProblem>,
}

impl ConnectionTable {
    /// Table from connection ID to write state.
    fn access_states(&self) -> HashMap<String, WriteAccess> {
        self.connections
            .iter()
            .map(|(id, connection)| (id.clone(), connection.access.clone()))
            .collect()
    }

    /// Sends the current table to subscribers and removes those it could not send to.
    fn notify(&mut self) {
        let states = self.access_states();
        self.access_watchers.retain(|_, watcher| watcher(&states));
    }

    /// Connections whose credentials cannot be used. It is compared with the previously sent list,
    /// so it is ordered by ID.
    fn credential_problems(&self) -> Vec<CredentialProblem> {
        let mut problems: Vec<CredentialProblem> = self
            .connections
            .iter()
            .filter_map(|(id, connection)| {
                Some(CredentialProblem {
                    connection_id: id.clone(),
                    kind: connection.problem()?,
                })
            })
            .collect();
        problems.sort_by(|a, b| a.connection_id.cmp(&b.connection_id));
        problems
    }

    /// If the list of connections whose credentials cannot be used differs from the previously sent
    /// one, sends it to subscribers and removes those it could not send to. Called when a flag or
    /// reason changes, when a connection is added or removed, and when a Client is replaced.
    fn notify_unauthorized(&mut self) {
        let problems = self.credential_problems();
        if problems == self.unauthorized_sent {
            return;
        }
        self.unauthorized_watchers
            .retain(|_, watcher| watcher(&problems));
        self.unauthorized_sent = problems;
    }

    /// Sends subscribers that the connection received a 429, and removes those it could not send
    /// to. Not sent for connections not in the table (still connecting, or closed).
    fn notify_throttled(&mut self, connection_id: &str) {
        if self.connections.contains_key(connection_id) {
            self.throttle_watchers
                .retain(|_, watcher| watcher(connection_id));
        }
    }
}

/// Creates a function that sets and clears a Client's auth flag from the status codes of responses
/// the Client receives. It sets it on 401 and clears it on any other value below 500 (403 and 404
/// also show that the credentials were accepted). 500 and above are unrelated to authentication, so
/// they do not change it. The connection table subscribers are notified only when the flag changes.
/// The table is held as Weak so that the Client does not keep it alive.
fn unauthorized_status(table: Weak<Mutex<ConnectionTable>>, flag: Arc<AtomicBool>) -> StatusFn {
    Arc::new(move |status| {
        let changed = match status {
            401 => !flag.swap(true, Ordering::SeqCst),
            status if status < 500 => flag.swap(false, Ordering::SeqCst),
            _ => false,
        };
        if changed && let Some(table) = table.upgrade() {
            table.lock().unwrap().notify_unauthorized();
        }
    })
}

/// A function that notifies the connection table subscribers every time the connection's Client
/// receives a 429. The table is held as Weak, as in unauthorized_status.
fn throttled_notice(table: Weak<Mutex<ConnectionTable>>, connection_id: String) -> ThrottleFn {
    Arc::new(move || {
        if let Some(table) = table.upgrade() {
            table.lock().unwrap().notify_throttled(&connection_id);
        }
    })
}

/// For a new Client, the pair of the auth flag and the function that notifies connection table
/// subscribers of events inside the Client. Until it is added to the connection table (Connection),
/// notifying does not put it in the list.
fn auth_state(
    clients: &Arc<Mutex<ConnectionTable>>,
    connection_id: &str,
) -> (Arc<AtomicBool>, AuthHooks) {
    let unauthorized = Arc::new(AtomicBool::new(false));
    let table = Arc::downgrade(clients);
    let hooks = AuthHooks {
        on_status: unauthorized_status(table.clone(), unauthorized.clone()),
        on_throttled: throttled_notice(table.clone(), connection_id.to_owned()),
        connection_id: connection_id.to_owned(),
        on_output: None,
        sign_in: SignIn::new(move || {
            if let Some(table) = table.upgrade() {
                table.lock().unwrap().notify_unauthorized();
            }
        }),
    };
    (unauthorized, hooks)
}

/// The connection's current Client. The lock is held only while cloning the Client.
fn client_of(
    clients: &Mutex<ConnectionTable>,
    connection_id: &str,
) -> Result<kube::Client, String> {
    clients
        .lock()
        .unwrap()
        .connections
        .get(connection_id)
        .map(|connection| connection.client.clone())
        .ok_or_else(|| CONNECTION_NOT_FOUND.to_owned())
}

/// Message when the connection is not in the table (such as after the tab was closed).
const CONNECTION_NOT_FOUND: &str = "connection not found; reopen the tab";

/// A writable connection. Refused if not in the table, or if it is Read-only or expired. The
/// destination has not been checked, so go through writable_connection before sending a change.
fn unlocked_connection<'a>(
    table: &'a ConnectionTable,
    connection_id: &str,
) -> Result<&'a Connection, String> {
    let connection = table
        .connections
        .get(connection_id)
        .ok_or_else(|| CONNECTION_NOT_FOUND.to_owned())?;
    connection.access.check_open(access::now())?;
    Ok(connection)
}

/// A connection that may change the destination `to`. The Read-only, expiry and scope decisions go
/// only through here.
fn writable_connection<'a>(
    table: &'a ConnectionTable,
    connection_id: &str,
    to: &Destination,
) -> Result<&'a Connection, String> {
    let connection = unlocked_connection(table, connection_id)?;
    if let Some(namespace) = to.namespace() {
        cluster::path_segment(namespace)?;
    }
    connection.access.check_scope(to)?;
    Ok(connection)
}

/// A function that later checks whether the connection's destination may still be changed. It holds
/// the connection table as an Arc so that it can be called from a spawned task.
fn writable_check(
    table: Arc<Mutex<ConnectionTable>>,
    connection_id: String,
    to: Destination,
) -> impl Fn() -> Result<(), String> + Send + Sync + 'static {
    move || writable_connection(&table.lock().unwrap(), &connection_id, &to).map(|_| ())
}

/// A file being transferred (upload_to_pod, download_from_pod).
struct Transfer {
    /// Which connection it belongs to.
    connection_id: String,
    /// Whether it changes the inside of the container (the sending side). Stopped when made
    /// readonly.
    writes: bool,
    /// Notices to the UI. Set to None once the end is sent, so that End is sent only once.
    events: Arc<Mutex<Option<Channel<TransferEvent>>>>,
    /// Tells blocking work that cannot be stopped (creating and extracting archives) that it was
    /// cut off.
    cancelled: Arc<AtomicBool>,
    task: JoinHandle<()>,
}

impl Transfer {
    /// Cuts off. If reason is None it is a cancellation (sends Cancelled), if Some it is sent as a
    /// failure with that reason (same as the terminal's stop). Working files are removed when the
    /// task is dropped (or, if extraction is in progress, when extraction stops). The download
    /// record also remains until the working directory has been removed. If what was received had
    /// already been moved to the destination, the end (where it was placed) has already been sent,
    /// so nothing is sent (place_download).
    fn stop(self, reason: Option<&str>) {
        {
            // Set the cut-off flag while holding the notice lock. This keeps the end of work that
            // failed after seeing the flag (spawn_transfer) from taking the notice first and
            // sending a cancellation as a failure.
            let mut events = self.events.lock().unwrap();
            self.cancelled.store(true, Ordering::SeqCst);
            if let Some(events) = events.take() {
                let _ = events.send(match reason {
                    None => TransferEvent::Cancelled,
                    Some(reason) => TransferEvent::End {
                        error: Some(reason.to_owned()),
                        path: None,
                        warning: None,
                    },
                });
            }
        }
        self.task.abort();
    }
}

/// An open terminal.
struct Terminal {
    /// Which connection it belongs to.
    connection_id: String,
    /// Passes input and size changes from the UI to the task running the input and output.
    input: mpsc::UnboundedSender<TerminalInput>,
    /// Notices to the UI. Set to None when closed, or when the task has sent End, after which no
    /// one sends. This keeps the End sent when closing with a reason from being overwritten by the
    /// End the task sends later, and keeps closing a finished terminal because of readonly from
    /// sending a second End.
    events: TerminalEvents,
    /// Whether, when closing with a reason, to cut off without waiting for the grace period. Debug
    /// adds a container to the Pod while connecting, so it is always true. A terminal waiting for a
    /// Pod the app created to start (Temporary) is true only while waiting, and once it starts
    /// connecting it closes the same way as Shell.
    cut_at_once: Arc<AtomicBool>,
    task: JoinHandle<()>,
}

/// Terminal notices to the UI. Set to None when closed, or when the task has sent End.
type TerminalEvents = Arc<Mutex<Option<Channel>>>;

/// Turns a terminal notice into the form sent to the UI. Output would swell several times as a JSON
/// array of numbers, so send it as raw bytes (it arrives in the UI as an ArrayBuffer).
fn terminal_body(event: TerminalEvent) -> tauri::Result<InvokeResponseBody> {
    match event {
        TerminalEvent::Output { data } => Ok(InvokeResponseBody::Raw(data)),
        event => event.body(),
    }
}

/// Sends a terminal notice to the UI. After closing it is not sent, and true is returned so that
/// the output keeps being read and discarded until the other side ends.
fn send_terminal(events: &TerminalEvents, event: TerminalEvent) -> bool {
    match events.lock().unwrap().as_ref() {
        Some(events) => terminal_body(event)
            .and_then(|body| events.send(body))
            .is_ok(),
        None => true,
    }
}

/// Sends the end of a terminal to the UI. Not sent after closing or if already sent.
fn end_terminal(events: &TerminalEvents, terminal::Ended { error, exited }: terminal::Ended) {
    if let Some(events) = events.lock().unwrap().take() {
        let _ =
            terminal_body(TerminalEvent::End { error, exited }).and_then(|body| events.send(body));
    }
}

/// How long to wait before cutting off the task of a closed terminal. Waits for the shell to
/// receive the end of input and exit.
const TERMINAL_CLOSE_GRACE: std::time::Duration = std::time::Duration::from_secs(2);

impl Terminal {
    /// Closes. With a reason, tells the UI it has ended. Closing the input makes the task send end
    /// of input and wait for the other side to end. A peer that does not end (an attached main
    /// process, a Debug container) or a task still connecting is cut off after a short wait. When
    /// closing with a reason (made readonly), so as not to write to the cluster after the switch,
    /// discard unwritten input and send only end of input. Debug is cut off without waiting, and if
    /// not yet sent, is not allowed to add the container (no end of input is sent, so there is
    /// nothing to gain by waiting). Waiting for a created Pod to start (Temporary) is treated the
    /// same. Shell is not cut off even while connecting. Cutting it off right after connecting
    /// would keep end of input from arriving and leave the shell in the Pod.
    fn stop(self, reason: Option<&str>) {
        let cut = reason.is_some();
        if cut {
            let _ = self.input.send(TerminalInput::Shutdown);
        }
        let cut_at_once = self.cut_at_once.load(Ordering::SeqCst);
        let task = self.close(reason);
        if cut && cut_at_once {
            task.abort();
            return;
        }
        tauri::async_runtime::spawn(async move {
            tokio::time::sleep(TERMINAL_CLOSE_GRACE).await;
            task.abort();
        });
    }

    /// Closes the input and returns the task that runs until the other side ends.
    fn close(self, reason: Option<&str>) -> JoinHandle<()> {
        let Terminal {
            input,
            events,
            task,
            ..
        } = self;
        if let Some(events) = events.lock().unwrap().take()
            && let Some(reason) = reason
        {
            let _ = terminal_body(TerminalEvent::End {
                error: Some(reason.to_owned()),
                exited: false,
            })
            .and_then(|body| events.send(body));
        }
        drop(input);
        task
    }
}

impl Default for Connections {
    fn default() -> Self {
        Self {
            next_id: AtomicU64::new(0),
            generation: AtomicU64::new(0),
            clients: Arc::default(),
            log_streams: Mutex::default(),
            terminals: Mutex::default(),
            port_forwards: Arc::default(),
            transfers: Mutex::default(),
            works: Arc::default(),
            workspace: OnceLock::new(),
            attempts: Attempts::default(),
        }
    }
}

impl Connections {
    /// Values from the time of connecting.
    fn origin(&self, connection_id: &str) -> Result<ConnectionOrigin, String> {
        self.clients
            .lock()
            .unwrap()
            .connections
            .get(connection_id)
            .map(|connection| connection.origin.clone())
            .ok_or_else(|| CONNECTION_NOT_FOUND.to_owned())
    }

    /// A Client for operations that do not change the cluster. Download, which only reads with
    /// exec, and port forwarding use this too. The lock is held only while cloning the Client, not
    /// during communication.
    fn client(&self, connection_id: &str) -> Result<kube::Client, String> {
        client_of(&self.clients, connection_id)
    }

    /// A Client for reading definitions, and the definitions the connection remembers.
    fn schemas(&self, connection_id: &str) -> Result<(kube::Client, Arc<openapi::Cache>), String> {
        let table = self.clients.lock().unwrap();
        let connection = table
            .connections
            .get(connection_id)
            .ok_or_else(|| CONNECTION_NOT_FOUND.to_owned())?;
        Ok((connection.client.clone(), connection.schemas.clone()))
    }

    /// A Client for operations that change the cluster. Not handed out while the connection is
    /// readonly. Commands that change something must always obtain a Client by passing the actual
    /// destination to this. Do not rely only on control on the UI side.
    fn writable_client(
        &self,
        connection_id: &str,
        to: &Destination,
    ) -> Result<kube::Client, String> {
        let table = self.clients.lock().unwrap();
        let connection = writable_connection(&table, connection_id, to)?;
        Ok(connection.client.clone())
    }

    /// A Client used before a change to ask the API server in order to decide the destination. Not
    /// handed out if readonly. The destination has not been checked, so before sending a change,
    /// pass the decided destination to writable to check.
    fn discovery_client(&self, connection_id: &str) -> Result<kube::Client, String> {
        let table = self.clients.lock().unwrap();
        Ok(unlocked_connection(&table, connection_id)?.client.clone())
    }

    /// Ok if the connection exists and may change the destination. Slow changes check with this
    /// once more just before sending the request.
    fn writable(&self, connection_id: &str, to: &Destination) -> Result<(), String> {
        writable_connection(&self.clients.lock().unwrap(), connection_id, to).map(|_| ())
    }

    /// Decides the connection ID first, because creating the Client needs it (the ID attached to
    /// records, and the busy notice). If the connection fails it is left as a gap and not reused.
    fn new_connection_id(&self) -> String {
        self.next_id.fetch_add(1, Ordering::Relaxed).to_string()
    }

    /// Starts a subscription to the table of write states. Sends the current table immediately,
    /// then the whole table when a connection is added or disconnected or a value changes.
    fn watch_access(&self, id: u64, watcher: AccessWatcher) {
        let mut table = self.clients.lock().unwrap();
        if watcher(&table.access_states()) {
            table.access_watchers.insert(id, watcher);
        }
    }

    fn unwatch_access(&self, id: u64) {
        self.clients.lock().unwrap().access_watchers.remove(&id);
    }

    /// Starts a subscription to connections whose credentials cannot be used. Sends the current
    /// list immediately, then the whole list on every change.
    fn watch_unauthorized(&self, id: u64, watcher: UnauthorizedWatcher) {
        let mut table = self.clients.lock().unwrap();
        if watcher(&table.credential_problems()) {
            table.unauthorized_watchers.insert(id, watcher);
        }
    }

    fn unwatch_unauthorized(&self, id: u64) {
        self.clients
            .lock()
            .unwrap()
            .unauthorized_watchers
            .remove(&id);
    }

    /// Starts a subscription to the API server refusing because it is busy (429). The connection ID
    /// is sent every time it is refused.
    fn watch_throttled(&self, id: u64, watcher: ThrottleWatcher) {
        self.clients
            .lock()
            .unwrap()
            .throttle_watchers
            .insert(id, watcher);
    }

    fn unwatch_throttled(&self, id: u64) {
        self.clients.lock().unwrap().throttle_watchers.remove(&id);
    }

    /// Cleanup when the UI starts loading. When the UI is reloaded, the signal to stop what the
    /// previous screen opened never reaches Rust, so leave nothing behind, as when the window is
    /// closed. Disconnects all connections (which also stops their log follows, terminals, port
    /// forwards and transfers) and ends the subscriptions to the forward list and the write state
    /// table. Follows, terminals, transfers and forwards are all added to the lists after checking
    /// that the Client exists, so disconnecting the connections that have a Client misses nothing.
    /// The working location is not removed, because later transfers use it. Working files of
    /// cut-off transfers are removed when the tasks are dropped (cutting off right after a download
    /// starts can leave a partial download.tar; the record remains, so it is removed when the app
    /// exits or at the next startup). On the first load there is nothing, so nothing changes.
    fn disconnect_all(&self) {
        // Advance the number first. A connection still being made sees at admit that the number
        // changed and is not added.
        self.generation.fetch_add(1, Ordering::SeqCst);
        // Running auth commands are ended too.
        self.attempts.cancel_all();
        self.port_forwards.unwatch_all();
        let connection_ids: Vec<String> = {
            let mut table = self.clients.lock().unwrap();
            // Because the previous screen's subscriptions would remain without a signal to end
            // them.
            table.access_watchers.clear();
            table.unauthorized_watchers.clear();
            table.throttle_watchers.clear();
            table.connections.keys().cloned().collect()
        };
        for connection_id in connection_ids {
            disconnect(self, &connection_id);
        }
    }

    /// Adds a made connection under the previously decided ID (new_connection_id) and returns the
    /// ID. If the UI was reloaded after connecting started, returns None without adding (no screen
    /// uses the connection anymore, and it would remain with no one to disconnect it). The number
    /// is compared while holding the list lock. connection.access is the initial write state of the
    /// connection.
    fn admit(&self, generation: u64, id: String, connection: Connection) -> Option<String> {
        let mut table = self.clients.lock().unwrap();
        if self.generation.load(Ordering::SeqCst) != generation {
            return None;
        }
        table.connections.insert(id.clone(), connection);
        table.notify();
        // A flag set before adding was not sent, because the connection was not in the table.
        table.notify_unauthorized();
        Some(id)
    }

    /// Cleanup when the app exits. Exit ends without running tasks or destructors, so do it here.
    /// Close open terminals and wait a little so that end of input reaches the shells of Shell. The
    /// cleanup of other work tied to connections (works) is waited for during the same period. Cut
    /// off transfers and remove working files and directories. What could not be fully removed, for
    /// example during extraction, is removed at the next startup.
    fn shutdown(&self) {
        // As in disconnect, make connections past their expiry Read-only first.
        let connection_ids: Vec<String> = {
            let table = self.clients.lock().unwrap();
            table.connections.keys().cloned().collect()
        };
        for connection_id in connection_ids {
            self.expire(&connection_id, None, access::now());
        }
        let closing: Vec<JoinHandle<()>> = self
            .terminals
            .lock()
            .unwrap()
            .drain()
            .map(|(_, terminal)| terminal.close(None))
            .collect();
        let stopping: Vec<Transfer> = self
            .transfers
            .lock()
            .unwrap()
            .drain()
            .map(|(_, transfer)| transfer)
            .collect();
        for transfer in stopping {
            transfer.stop(None);
        }
        if let Some(workspace) = self.workspace.get() {
            workspace.discard();
        }
        let finishing = self.works.stop_all();
        self.attempts.cancel_all();
        if !(closing.is_empty() && finishing.is_empty() && self.attempts.is_empty()) {
            tauri::async_runtime::block_on(async {
                let _ = tokio::time::timeout(
                    EXIT_GRACE,
                    futures::future::join3(
                        futures::future::join_all(closing),
                        futures::future::join_all(finishing),
                        // Wait until the end signal has been sent to the auth commands.
                        async {
                            while !self.attempts.is_empty() {
                                tokio::time::sleep(std::time::Duration::from_millis(10)).await;
                            }
                        },
                    ),
                )
                .await;
            });
        }
    }
}

/// How long to wait at exit for closed terminals and stopped work to end. If there is a peer that
/// does not end (Attach, Debug), exit is delayed by this much.
const EXIT_GRACE: std::time::Duration = std::time::Duration::from_secs(1);

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct ClusterConnection {
    id: String,
    context: String,
    /// API server URL of the kubeconfig re-read for the connection, with credentials
    /// (user:password@) removed. The UI uses it to tell apart, in the headings, tabs of contexts
    /// with the same name.
    server: String,
    /// The namespace written in the kubeconfig context. null if none. The UI narrows the first list
    /// to this namespace.
    namespace: Option<String>,
    /// API server version.
    version: cluster::ServerVersion,
    /// Expiry of the client certificate used for the connection. null for a user that does not use
    /// one.
    certificate: Option<ClientCertificate>,
}

// Only reads the kubeconfig and does not execute the commands the kubeconfig specifies.
#[tauri::command]
async fn list_contexts(
    log: State<'_, Arc<OperationLog>>,
    restore_key: State<'_, RestoreKeyState>,
    source: KubeconfigSource,
) -> Result<cluster::ContextList, String> {
    // It reads files, so it runs on a thread that does not block the async runtime workers.
    let log = log.inner().clone();
    // The key is not passed to the UI. It is only used to attach verification values to the
    // candidates.
    let key = restore_key.key();
    let list = tauri::async_runtime::spawn_blocking(move || {
        cluster::list_contexts(&source, &log, key.as_ref())
    })
    .await
    .map_err(|error| error.to_string())??;
    Ok(restore_key.mark(list))
}

/// Returns the kubeconfig candidates directly under a folder, per file. seal is the marker saved in
/// the settings file. If it does not match, returns Unsealed without reading the folder. Not sent
/// for a folder the user just chose.
#[tauri::command]
async fn list_folder_contexts(
    log: State<'_, Arc<OperationLog>>,
    restore_key: State<'_, RestoreKeyState>,
    path: String,
    seal: Option<String>,
) -> Result<kubeconfig_folder::FolderListing, String> {
    let log = log.inner().clone();
    let key = restore_key.key();
    tauri::async_runtime::spawn_blocking(move || {
        kubeconfig_folder::list(&path, seal.as_deref(), &log, key.as_ref())
    })
    .await
    .map_err(|error| error.to_string())?
}

/// Names of the profiles in the local AWS configuration.
#[tauri::command]
async fn list_aws_profiles(log: State<'_, Arc<OperationLog>>) -> Result<Vec<String>, String> {
    let log = log.inner().clone();
    tauri::async_runtime::spawn_blocking(move || aws_profile::list(&log))
        .await
        .map_err(|error| error.to_string())?
}

/// Key of the verification value (fingerprint). Read or created in setup. If it cannot be read or
/// created, it stays empty, in which case candidates get no verification value and startup does not
/// connect automatically (the safe side).
#[derive(Default)]
struct RestoreKeyState(OnceLock<LoadedRestoreKey>);

/// The key that was read or created. renewed means it was created in this launch (verification
/// values of the previous launch will not match).
#[derive(Clone, Copy, Debug, PartialEq)]
struct LoadedRestoreKey {
    key: cluster::RestoreKey,
    renewed: bool,
}

impl RestoreKeyState {
    fn key(&self) -> Option<cluster::RestoreKey> {
        self.0.get().map(|loaded| loaded.key)
    }

    /// Marks on the candidates whether the key was created in this launch. The UI uses it to tell
    /// why a saved verification value does not match.
    fn mark(&self, mut list: cluster::ContextList) -> cluster::ContextList {
        list.key_renewed = self.0.get().is_some_and(|loaded| loaded.renewed);
        list
    }
}

/// Name of the key file (other than macOS). It contains only the key and is not a setting.
#[cfg(not(target_os = "macos"))]
const RESTORE_KEY_FILE: &str = "restore.key";

/// Result of reading from where the key is kept.
enum StoredRestoreKey {
    Found(Vec<u8>),
    /// Missing, or unreadable but safe to recreate and replace.
    Missing,
    /// Unreadable and must not be replaced (the Keychain denied permission, it is locked and so
    /// on). Holds the reason.
    #[cfg_attr(not(target_os = "macos"), allow(dead_code))]
    Unavailable(String),
}

/// Decides whether to use the key that was read, recreate it, or start without a key. Independent
/// of where it is kept (file or Keychain). If the length is wrong or it is missing, recreate it
/// from random bytes and place it with write. Recreating it makes all saved verification values and
/// markers stop matching, so that launch does not connect automatically or read saved files (the
/// safe side). With Unavailable it is not recreated (replacing it would lose the previous key while
/// waiting for permission). No key, no automatic connection. In both cases it is only left on
/// standard error (console).
fn load_or_create_restore_key(
    stored: StoredRestoreKey,
    place: &str,
    write: impl FnOnce(&cluster::RestoreKey) -> Result<(), String>,
) -> Option<LoadedRestoreKey> {
    match stored {
        StoredRestoreKey::Found(bytes) => match cluster::RestoreKey::try_from(bytes) {
            Ok(key) => {
                return Some(LoadedRestoreKey {
                    key,
                    renewed: false,
                });
            }
            Err(bytes) => eprintln!(
                "{place} has {} bytes instead of 32; making a new key",
                bytes.len()
            ),
        },
        StoredRestoreKey::Missing => {}
        StoredRestoreKey::Unavailable(reason) => {
            eprintln!(
                "could not read {place} ({reason}); connections will not be restored automatically"
            );
            return None;
        }
    }
    let mut key = [0u8; 32];
    ring::rand::SecureRandom::fill(&ring::rand::SystemRandom::new(), &mut key).ok()?;
    if let Err(error) = write(&key) {
        eprintln!("could not save {place} ({error})");
        return None;
    }
    Some(LoadedRestoreKey { key, renewed: true })
}

/// Reads the key file (other than macOS). If it is missing, has the wrong length or cannot be read,
/// recreates and places it.
#[cfg_attr(target_os = "macos", allow(dead_code))]
fn load_restore_key(path: &std::path::Path) -> Option<LoadedRestoreKey> {
    let stored = match std::fs::read(path) {
        Ok(bytes) => StoredRestoreKey::Found(bytes),
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => StoredRestoreKey::Missing,
        Err(error) => {
            eprintln!(
                "could not read {} ({error}); making a new key",
                path.display()
            );
            StoredRestoreKey::Missing
        }
    };
    load_or_create_restore_key(stored, &path.display().to_string(), |key| {
        write_restore_key(path, key).map_err(|error| error.to_string())
    })
}

/// Account name of the Keychain item (macOS). The service name is the app identifier.
#[cfg(target_os = "macos")]
const RESTORE_KEY_ACCOUNT: &str = "restore-key";

/// Reads the key from a generic password item in the login Keychain (macOS). Creates and places it
/// only when the item does not exist. On macOS, app_local_data_dir and app_config_dir
/// (settings.json) are the same directory, so if placed in a file it would travel with the settings
/// file through sync or backup that copies that directory. In the Keychain it is outside that path
/// (backup or migration that copies the whole Keychain can move the key too). On failures other
/// than a missing item, such as permission denied or locked, the item is not replaced and the app
/// starts without a key.
#[cfg(target_os = "macos")]
fn load_keychain_restore_key(service: &str) -> Option<LoadedRestoreKey> {
    use security_framework::passwords::{get_generic_password, set_generic_password};
    // errSecItemNotFound of security-framework-sys.
    const ITEM_NOT_FOUND: i32 = -25300;
    let stored = match get_generic_password(service, RESTORE_KEY_ACCOUNT) {
        Ok(bytes) => StoredRestoreKey::Found(bytes),
        Err(error) if error.code() == ITEM_NOT_FOUND => StoredRestoreKey::Missing,
        Err(error) => StoredRestoreKey::Unavailable(error.to_string()),
    };
    let place = format!("the keychain item {service} ({RESTORE_KEY_ACCOUNT})");
    load_or_create_restore_key(stored, &place, |key| {
        set_generic_password(service, RESTORE_KEY_ACCOUNT, key).map_err(|error| error.to_string())
    })
}

/// Writes the key to a temporary file in the same directory, fsyncs it, then renames it into place.
/// A crash during writing does not leave a truncated key file. On Unix it is created with
/// permissions readable only by the owner (0600).
fn write_restore_key(path: &std::path::Path, key: &cluster::RestoreKey) -> std::io::Result<()> {
    let directory = path.parent().ok_or(std::io::ErrorKind::InvalidInput)?;
    std::fs::create_dir_all(directory)?;
    let mut name = path
        .file_name()
        .ok_or(std::io::ErrorKind::InvalidInput)?
        .to_owned();
    name.push(".tmp");
    let temporary = directory.join(name);
    // If a temporary file from an earlier crash remains, remove it. With create_new, do not write
    // into a file someone else placed.
    let _ = std::fs::remove_file(&temporary);
    let written = (|| {
        let mut options = std::fs::OpenOptions::new();
        options.write(true).create_new(true);
        #[cfg(unix)]
        std::os::unix::fs::OpenOptionsExt::mode(&mut options, 0o600);
        let mut file = options.open(&temporary)?;
        std::io::Write::write_all(&mut file, key)?;
        file.sync_all()?;
        drop(file);
        std::fs::rename(&temporary, path)
    })();
    if written.is_err() {
        let _ = std::fs::remove_file(&temporary);
    }
    written
}

/// Reads candidates from a file saved in the previous launch. If the saved marker (seal) does not
/// match, returns Unsealed without reading the file.
#[tauri::command]
async fn list_restored_contexts(
    log: State<'_, Arc<OperationLog>>,
    restore_key: State<'_, RestoreKeyState>,
    source: KubeconfigSource,
    seal: String,
) -> Result<cluster::RestoredContexts, String> {
    let log = log.inner().clone();
    let key = restore_key.key();
    let restored = tauri::async_runtime::spawn_blocking(move || {
        cluster::list_restored_contexts(&source, &seal, &log, key.as_ref())
    })
    .await
    .map_err(|error| error.to_string())??;
    Ok(match restored {
        cluster::RestoredContexts::Listed { list } => cluster::RestoredContexts::Listed {
            list: restore_key.mark(list),
        },
        unsealed => unsealed,
    })
}

/// Result of connect_cluster. Changed means the verification value sent (that of the candidate
/// shown in the cluster picker, or the one saved in the previous launch) did not match the re-read
/// kubeconfig (nothing was executed). The UI shows the reason and stays on the cluster picker (for
/// a shown candidate's value, it re-reads the candidates).
#[derive(Serialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
enum ConnectOutcome {
    Connected {
        connection: Box<ClusterConnection>,
        /// Verification value to store for the next launch. Includes the chosen AWS profile.
        fingerprint: Option<String>,
    },
    Changed,
}

// proof is the value compared with the re-read kubeconfig (the candidate shown in the cluster
// picker, or the verification value saved in the previous launch). If it does not match, do not
// execute. A new connection always starts readonly. Only set_write_access (the tab button and menu)
// removes readonly. attempt is the ID passed to cancel_attempt to cancel. on_output receives the
// auth command's standard error.
#[tauri::command]
#[allow(clippy::too_many_arguments)]
async fn connect_cluster(
    connections: State<'_, Connections>,
    log: State<'_, Arc<OperationLog>>,
    restore_key: State<'_, RestoreKeyState>,
    source: KubeconfigSource,
    context: String,
    proof: cluster::ConnectProof,
    aws_profile: Option<String>,
    attempt: String,
    on_output: Channel<String>,
) -> Result<ConnectOutcome, ConnectFailure> {
    let generation = connections.generation.load(Ordering::SeqCst);
    let connection_id = connections.new_connection_id();
    let (unauthorized, mut hooks) = auth_state(&connections.clients, &connection_id);
    hooks.on_output = Some(output_to(on_output));
    let sign_in = hooks.sign_in.clone();
    let key = restore_key.key();
    let connecting = cluster::connect_shown(
        &source,
        &context,
        &proof,
        aws_profile.as_deref(),
        key.as_ref(),
        Some(hooks),
        &log,
    );
    let connected = match connections.attempts.run(&attempt, connecting).await {
        None => return Err(CANCELLED.into()),
        Some(Ok(connected)) => connected,
        Some(Err(cluster::ConnectError::Changed)) => return Ok(ConnectOutcome::Changed),
        Some(Err(cluster::ConnectError::Failed(failure))) => return Err(failure),
    };
    let server = connected.origin.server.clone();
    let connection = Connection {
        client: connected.client,
        access: WriteAccess::ReadOnly,
        origin: connected.origin,
        unauthorized,
        sign_in,
        schemas: Arc::default(),
    };
    let id = connections
        .admit(generation, connection_id, connection)
        .ok_or("the window was reloaded while connecting")?;
    Ok(ConnectOutcome::Connected {
        connection: Box::new(ClusterConnection {
            id,
            context,
            server,
            namespace: connected.namespace,
            version: connected.version,
            certificate: connected.certificate,
        }),
        fingerprint: connected.fingerprint,
    })
}

/// Sends the auth command's standard error to the UI, chunk by chunk as it arrives.
fn output_to(channel: Channel<String>) -> auth_exec::OutputFn {
    Arc::new(move |text| {
        let _ = channel.send(text.to_owned());
    })
}

/// Cancels connecting, reconnecting, or waiting to become reachable. Ends a running auth command
/// and its children.
#[tauri::command]
fn cancel_attempt(connections: State<'_, Connections>, attempt: String) {
    connections.attempts.cancel(&attempt);
}

/// Waits without credentials for the API server to become reachable. With once, checks only once.
#[tauri::command]
#[allow(clippy::too_many_arguments)]
async fn wait_until_reachable(
    connections: State<'_, Connections>,
    log: State<'_, Arc<OperationLog>>,
    restore_key: State<'_, RestoreKeyState>,
    source: KubeconfigSource,
    context: String,
    proof: cluster::ConnectProof,
    aws_profile: Option<String>,
    attempt: String,
    once: bool,
) -> Result<reachability::Reachability, ConnectFailure> {
    let key = restore_key.key();
    let waiting = reachability::wait_until_reachable(
        &source,
        &context,
        &proof,
        aws_profile.as_deref(),
        key.as_ref(),
        once,
        &log,
    );
    let waited = connections.attempts.run(&attempt, waiting).await;
    waited.unwrap_or_else(|| Err(CANCELLED.into()))
}

/// Result of a reconnect. The UI replaces the version and the certificate expiry notice with the
/// newly read ones.
#[derive(Serialize)]
struct Reconnected {
    certificate: Option<ClientCertificate>,
    version: cluster::ServerVersion,
}

/// Reconnects. Re-reads the kubeconfig from the same source and context, executes only if the
/// command is the same as the one shown on connecting and the API server, the proxy and the TLS
/// settings have not changed, and replaces the connection's Client. The connection ID, the write
/// scope and expiry, and the default namespace do not change. Open terminals and transfers continue
/// with the previous Client. Port forwards use the new Client from the next TCP connection, and log
/// follows from the next time they reopen (a follow waiting to reconnect stops waiting and reopens
/// immediately). Returns the re-read API server version.
#[tauri::command]
async fn reconnect_cluster(
    connections: State<'_, Connections>,
    log: State<'_, Arc<OperationLog>>,
    connection_id: String,
    attempt: String,
    on_output: Channel<String>,
) -> Result<Reconnected, ConnectFailure> {
    let log = log.inner().clone();
    let mut read = None;
    let values = &mut read;
    let reconnecting = reconnect_with(&connections, &connection_id, |origin, mut hooks| {
        hooks.on_output = Some(output_to(on_output));
        async move {
            let (client, certificate, version) =
                cluster::reconnect(&origin, Some(hooks), &log).await?;
            *values = Some(Reconnected {
                certificate,
                version,
            });
            Ok(client)
        }
    });
    let done = connections.attempts.run(&attempt, reconnecting).await;
    done.unwrap_or_else(|| Err(CANCELLED.into()))?;
    read.ok_or_else(|| "the API server version was not read".to_owned().into())
}

/// Body of reconnect_cluster. connect creates a new Client from the values from the time of
/// connecting and the sink for authentication state (exec runs here). The connection table lock is
/// not held while creating the Client. If the connection is gone when it is done (tab closed, UI
/// reloaded), the new Client is discarded and it fails. Connection IDs are not reused, so it is
/// never plugged into a different connection with the same ID after closing. Forwards are switched
/// to the table's current Client after the table is updated and the lock released. Even with
/// overlapping reconnects, the table and the forwards end up with the same Client.
async fn reconnect_with<F, Fut>(
    connections: &Connections,
    connection_id: &str,
    connect: F,
) -> Result<(), ConnectFailure>
where
    F: FnOnce(ConnectionOrigin, AuthHooks) -> Fut,
    Fut: Future<Output = Result<kube::Client, ConnectFailure>>,
{
    let origin = connections.origin(connection_id)?;
    let (unauthorized, hooks) = auth_state(&connections.clients, connection_id);
    let sign_in = hooks.sign_in.clone();
    let client = connect(origin, hooks).await?;
    let before = {
        let mut table = connections.clients.lock().unwrap();
        let Some(connection) = table.connections.get_mut(connection_id) else {
            return Err("connection was closed; reopen the tab".into());
        };
        connection.client = client;
        connection.unauthorized = unauthorized;
        connection.schemas = Arc::default();
        let before = std::mem::replace(&mut connection.sign_in, sign_in);
        table.notify_unauthorized();
        before
    };
    // Has log follows that failed with the previous Client and are waiting between retries reopen
    // immediately with the new Client.
    before.renew();
    connections
        .port_forwards
        .refresh_client(connection_id, || connections.client(connection_id).ok());
    connections
        .works
        .refresh_client(connection_id, || connections.client(connection_id).ok());
    Ok(())
}

#[tauri::command]
fn disconnect_cluster(connections: State<'_, Connections>, connection_id: String) {
    disconnect(&connections, &connection_id);
}

fn disconnect(connections: &Connections, connection_id: &str) {
    // If the expiry has passed and it has not been cleaned up yet, make it Read-only first, so that
    // the disconnect cleanup does not send changes after the expiry.
    connections.expire(connection_id, None, access::now());
    // Change the connection table and release the lock before handling the other lists (a
    // Connections rule).
    {
        let mut table = connections.clients.lock().unwrap();
        if table.connections.remove(connection_id).is_some() {
            table.notify();
            table.notify_unauthorized();
        }
    }
    // Also stops the logs being followed on this connection.
    let streams: Vec<JoinHandle<()>> = connections
        .log_streams
        .lock()
        .unwrap()
        .extract_if(|_, (stream_connection_id, _)| stream_connection_id == connection_id)
        .map(|(_, (_, task))| task)
        .collect();
    for task in streams {
        task.abort();
    }
    // Also closes this connection's terminals.
    let closing: Vec<Terminal> = connections
        .terminals
        .lock()
        .unwrap()
        .extract_if(|_, terminal| terminal.connection_id == connection_id)
        .map(|(_, terminal)| terminal)
        .collect();
    for terminal in closing {
        terminal.stop(None);
    }
    // Also stops port forwards and file transfers.
    connections.port_forwards.stop_for_connection(connection_id);
    let stopping: Vec<Transfer> = connections
        .transfers
        .lock()
        .unwrap()
        .extract_if(|_, transfer| transfer.connection_id == connection_id)
        .map(|(_, transfer)| transfer)
        .collect();
    for transfer in stopping {
        transfer.stop(None);
    }
    connections
        .works
        .stop(connection_id, StopReason::Disconnected);
}

/// Starts a subscription to the write scope and expiry per connection. Sends the current table
/// immediately, then the whole table on every change.
#[tauri::command]
fn watch_write_access(
    connections: State<'_, Connections>,
    on_event: Channel<HashMap<String, WriteAccess>>,
) -> u64 {
    let id = connections.next_id.fetch_add(1, Ordering::Relaxed);
    connections.watch_access(
        id,
        Box::new(move |states| on_event.send(states.clone()).is_ok()),
    );
    id
}

#[tauri::command]
fn unwatch_write_access(connections: State<'_, Connections>, watch_id: u64) {
    connections.unwatch_access(watch_id);
}

/// Starts a subscription to connections whose credentials cannot be used (the API server rejected
/// them with 401, or requests were stopped because the auth command failed or does not finish).
/// Sends the current list immediately, then the whole list on every change.
#[tauri::command]
fn watch_unauthorized(
    connections: State<'_, Connections>,
    on_event: Channel<Vec<CredentialProblem>>,
) -> u64 {
    let id = connections.next_id.fetch_add(1, Ordering::Relaxed);
    connections.watch_unauthorized(
        id,
        Box::new(move |problems| on_event.send(problems.to_vec()).is_ok()),
    );
    id
}

#[tauri::command]
fn unwatch_unauthorized(connections: State<'_, Connections>, watch_id: u64) {
    connections.unwatch_unauthorized(watch_id);
}

/// Starts a subscription to the API server refusing because it is busy (429). The connection ID is
/// sent every time it is refused, for writes and reads alike.
#[tauri::command]
fn watch_throttled(connections: State<'_, Connections>, on_event: Channel<String>) -> u64 {
    let id = connections.next_id.fetch_add(1, Ordering::Relaxed);
    connections.watch_throttled(
        id,
        Box::new(move |connection_id| on_event.send(connection_id.to_owned()).is_ok()),
    );
    id
}

#[tauri::command]
fn unwatch_throttled(connections: State<'_, Connections>, watch_id: u64) {
    connections.unwatch_throttled(watch_id);
}

#[tauri::command]
#[allow(clippy::too_many_arguments)]
async fn list_resources(
    connections: State<'_, Connections>,
    connection_id: String,
    group: String,
    version: String,
    plural: String,
    namespaced: bool,
    field_selector: Option<String>,
    label_selector: Option<String>,
    namespace: Option<String>,
    fields: Option<Vec<String>>,
) -> Result<ResourceTable, ListRefusal> {
    let client = connections.client(&connection_id)?;
    let fields = fields.unwrap_or_default();
    cluster::list(
        &client,
        &group,
        &version,
        &plural,
        namespaced,
        field_selector.as_deref(),
        label_selector.as_deref(),
        namespace.as_deref(),
        cluster::listed_form(&group, &plural, &fields),
        &fields,
    )
    .await
    .map_err(ListRefusal::from)
}

/// Reads just one page of a list. next is the continuation key the previous page returned, offset
/// the number of items read up to the previous page. The UI calls it repeatedly to search to the
/// end of a list cut off at the limit. It only reads, so it can be used while readonly.
#[tauri::command]
#[allow(clippy::too_many_arguments)]
async fn list_page(
    connections: State<'_, Connections>,
    connection_id: String,
    group: String,
    version: String,
    plural: String,
    namespaced: bool,
    namespace: Option<String>,
    fields: Option<Vec<String>>,
    next: Option<String>,
    offset: usize,
) -> Result<listing::ListPage, ListRefusal> {
    let client = connections.client(&connection_id)?;
    listing::page(
        &client,
        &group,
        &version,
        &plural,
        namespaced,
        namespace.as_deref(),
        &fields.unwrap_or_default(),
        (next.as_deref(), offset),
    )
    .await
}

/// Starts receiving the continuation of a list that was read and returns the ID used to stop it.
/// Changes are sent to `on_event`. It only reads, so it can be used while readonly.
#[tauri::command]
async fn watch_resources(
    connections: State<'_, Connections>,
    connection_id: String,
    target: listing::WatchTarget,
    on_event: Channel<listing::ListChange>,
) -> Result<u64, String> {
    listing::start_watch(&connections, &connection_id, target, move |change| {
        on_event.send(change).is_ok()
    })
}

#[tauri::command]
fn stop_watch(connections: State<'_, Connections>, watch_id: u64) {
    connections.works.finish(watch_id);
}

/// Reads the kinds a group and version (`v1` or `<group>/<version>`) provides. None if it does not
/// exist. It only reads, so it can be used while readonly.
#[tauri::command]
async fn list_api_resources(
    connections: State<'_, Connections>,
    connection_id: String,
    group_version: String,
) -> Result<Option<Vec<ApiResourceInfo>>, String> {
    let client = connections.client(&connection_id)?;
    cluster::api_resources(&client, &group_version).await
}

/// Reads the listable kinds in the cluster (core and the preferred version of each group). It only
/// reads, so it can be used while readonly.
#[tauri::command]
async fn list_kinds(
    connections: State<'_, Connections>,
    connection_id: String,
) -> Result<KindDiscovery, String> {
    let client = connections.client(&connection_id)?;
    cluster::list_kinds(&client).await
}

/// Reads the list of Namespace names. When the API server rejects, returns it with whether it may
/// be re-read. It only reads, so it can be used while readonly.
#[tauri::command]
async fn list_namespaces(
    connections: State<'_, Connections>,
    connection_id: String,
) -> Result<NamespaceList, String> {
    let client = connections.client(&connection_id)?;
    cluster::namespaces(&client).await
}

/// Reads Pod usage. If a namespace is passed, reads only inside it. It only reads, so it can be
/// used while readonly.
#[tauri::command]
async fn pod_metrics(
    connections: State<'_, Connections>,
    connection_id: String,
    namespace: Option<String>,
) -> Result<PodUsageList, String> {
    let client = connections.client(&connection_id)?;
    cluster::pod_metrics(&client, namespace.as_deref()).await
}

/// Reads the requests, limits and usage of one Pod. It only reads, so it can be used while
/// readonly.
#[tauri::command]
async fn pod_resource_usage(
    connections: State<'_, Connections>,
    connection_id: String,
    namespace: String,
    name: String,
) -> Result<cluster::PodCpuMemoryUsage, String> {
    let client = connections.client(&connection_id)?;
    cluster::pod_resource_usage(&client, &namespace, &name).await
}

/// Reads the resources the map is built from. It only reads, so it can be used while readonly. If
/// `namespace` is passed, reads only with that namespace's URL. `refused` is the kinds that were
/// refused with 403 before and are not requested this time. Loading progress is streamed to
/// `on_progress`. With `staged`, reads in stages and also streams the partial map after each stage.
#[tauri::command]
async fn cluster_map(
    connections: State<'_, Connections>,
    connection_id: String,
    staged: bool,
    namespace: Option<String>,
    refused: Option<Vec<map::KindRefusal>>,
    on_progress: Channel<map::MapEvent>,
) -> Result<map::ClusterMap, String> {
    let client = connections.client(&connection_id)?;
    // Even if the UI is closed and it cannot be sent, loading continues.
    let send_part = |part: &map::ClusterMap| {
        if let Ok(map) = serde_json::to_value(part) {
            let _ = on_progress.send(map::MapEvent::Part { map });
        }
    };
    map::cluster_map(
        &client,
        namespace.as_deref(),
        &refused.unwrap_or_default(),
        &|steps| {
            let _ = on_progress.send(map::MapEvent::Steps {
                steps: steps.to_vec(),
            });
        },
        staged.then_some(&send_part as &(dyn Fn(&map::ClusterMap) + Sync)),
    )
    .await
}

/// Starts a subscription to the Operation Log. Sends the remaining records together, then sends
/// each time a record is added or changed.
#[tauri::command]
fn watch_operations(log: State<'_, Arc<OperationLog>>, on_event: Channel<Vec<Operation>>) -> u64 {
    log.watch(Box::new(move |operations| {
        on_event.send(operations.to_vec()).is_ok()
    }))
}

#[tauri::command]
fn unwatch_operations(log: State<'_, Arc<OperationLog>>, watch_id: u64) {
    log.unwatch(watch_id);
}

#[tauri::command]
async fn get_resource(
    connections: State<'_, Connections>,
    connection_id: String,
    target: ResourceRef,
) -> Result<Value, ListRefusal> {
    let client = connections.client(&connection_id)?;
    read::resource(&client, &target).await
}

/// Reads the last `lines` lines of a Pod container's log just once. With previous, reads the run
/// that ended just before.
#[tauri::command]
#[allow(clippy::too_many_arguments)]
async fn read_log_tail(
    connections: State<'_, Connections>,
    connection_id: String,
    namespace: String,
    pod: String,
    uid: Option<String>,
    container: String,
    lines: i64,
    previous: bool,
) -> Result<String, String> {
    let client = connections.client(&connection_id)?;
    cluster::log_tail(
        &client,
        &namespace,
        &pod,
        uid.as_deref(),
        &container,
        lines,
        previous,
    )
    .await
}

/// Creates or replaces one manifest. With dry_run, only the API server validates and nothing is
/// saved (it is still a request that needs permission to change the cluster, so it is refused while
/// readonly). batch is the batch marker kept in records when creating many in succession.
#[tauri::command]
async fn apply_manifest(
    connections: State<'_, Connections>,
    connection_id: String,
    manifest: Value,
    mode: ApplyMode,
    dry_run: bool,
    batch: Option<Batch>,
) -> Result<ChangeOutcome, String> {
    apply_with(
        &connections,
        &connection_id,
        &manifest,
        mode,
        dry_run,
        batch.as_ref(),
    )
    .await
}

async fn apply_with(
    connections: &Connections,
    connection_id: &str,
    manifest: &Value,
    mode: ApplyMode,
    dry_run: bool,
    batch: Option<&Batch>,
) -> Result<ChangeOutcome, String> {
    let client = connections.discovery_client(connection_id)?;
    // The destination is decided after asking about the kind. If the connection is made readonly or
    // disconnected while asking, do not send the create or replace.
    cluster::apply(&client, manifest, mode, dry_run, batch, |to| {
        connections.writable(connection_id, to)
    })
    .await
}

/// Starts a port forward to a port of a Pod, Service or workload. Listens on the local 127.0.0.1
/// and returns that port. It does not change the cluster, so it can be used while readonly. A
/// reason it cannot start is returned as a result value, not a failure.
#[tauri::command]
async fn start_port_forward(
    connections: State<'_, Connections>,
    connection_id: String,
    request: ForwardRequest,
) -> Result<StartOutcome, String> {
    Ok(forward_with(&connections, connection_id, request).await)
}

async fn forward_with(
    connections: &Connections,
    connection_id: String,
    request: ForwardRequest,
) -> StartOutcome {
    let client = match connections.client(&connection_id) {
        Ok(client) => client,
        Err(error) => return error.into(),
    };
    let id = connections.next_id.fetch_add(1, Ordering::Relaxed);
    // If disconnected while starting, do not register. The disconnecting side removes the Client
    // first and then empties the lists. Pass the table's current Client so that an old Client is
    // not held even if the connection was reconnected while starting.
    let open = || connections.client(&connection_id).ok();
    portforward::start(
        &connections.port_forwards,
        id,
        client,
        connection_id.clone(),
        request,
        open,
    )
    .await
}

#[tauri::command]
fn stop_port_forward(connections: State<'_, Connections>, forward_id: u64) {
    connections.port_forwards.stop(forward_id);
}

/// Starts a subscription to the port forward list. Sends the current list immediately, then the
/// whole list on every change.
#[tauri::command]
fn watch_port_forwards(
    connections: State<'_, Connections>,
    on_event: Channel<Vec<PortForward>>,
) -> u64 {
    let id = connections.next_id.fetch_add(1, Ordering::Relaxed);
    connections.port_forwards.watch(
        id,
        Box::new(move |forwards| on_event.send(forwards.to_vec()).is_ok()),
    );
    id
}

#[tauri::command]
fn unwatch_port_forwards(connections: State<'_, Connections>, watch_id: u64) {
    connections.port_forwards.unwatch(watch_id);
}

/// Sends local files and directories under the container's destination (a directory) (using the
/// container's tar, like kubectl cp). Returns an ID for stopping it, and streams progress and the
/// end to `on_event`. It changes the inside of the container, so it is refused while readonly.
#[tauri::command]
#[allow(clippy::too_many_arguments)]
async fn upload_to_pod(
    connections: State<'_, Connections>,
    log: State<'_, Arc<OperationLog>>,
    connection_id: String,
    namespace: String,
    pod: String,
    container: String,
    sources: Vec<String>,
    destination: String,
    owner: transfer::UploadOwner,
    on_event: Channel<TransferEvent>,
) -> Result<u64, String> {
    // Examining local files blocks on paths in slow locations. Run it on a dedicated thread so as
    // not to tie up async runtime threads. Check first so that the readonly refusal comes back
    // first.
    connections.writable(&connection_id, &Destination::Namespace(namespace.clone()))?;
    let entries = tauri::async_runtime::spawn_blocking(move || transfer::upload_entries(&sources))
        .await
        .map_err(|error| error.to_string())??;
    start_upload(
        &connections,
        log.inner().clone(),
        connection_id,
        (namespace, pod, container),
        entries,
        destination,
        owner,
        on_event,
    )
}

/// Before sending, checks whether the container's destination already has a top-level name
/// identical to what is being sent (using the container's ls). Returns the existing names, or null
/// if it could not check because there is no ls. It is part of Upload, so like upload_to_pod it is
/// refused while readonly.
#[tauri::command]
async fn check_upload(
    connections: State<'_, Connections>,
    connection_id: String,
    namespace: String,
    pod: String,
    container: String,
    sources: Vec<String>,
    destination: String,
) -> Result<Option<Vec<String>>, String> {
    check_upload_with(
        &connections,
        &connection_id,
        (namespace, pod, container),
        sources,
        destination,
    )
    .await
}

async fn check_upload_with(
    connections: &Connections,
    connection_id: &str,
    (namespace, pod, container): (String, String, String),
    sources: Vec<String>,
    destination: String,
) -> Result<Option<Vec<String>>, String> {
    // As in upload_to_pod, return the readonly refusal before examining local files.
    let to = Destination::Namespace(namespace.clone());
    connections.writable(connection_id, &to)?;
    cluster::path_segment(&pod)?;
    if destination.is_empty() {
        return Err("enter a folder in the container to upload to".to_owned());
    }
    // Build the names the same way as the names put into the archive when sending.
    let entries = tauri::async_runtime::spawn_blocking(move || transfer::upload_entries(&sources))
        .await
        .map_err(|error| error.to_string())??;
    let names = entries
        .into_iter()
        .map(|(name, _)| name)
        .collect::<Vec<_>>();
    let client = connections.writable_client(connection_id, &to)?;
    let pods = kube::Api::namespaced(client, &namespace);
    transfer::existing(&pods, &pod, &container, &names, &destination).await
}

/// Reads the contents of a container's folder (using the container's ls). It does not change the
/// cluster, so it can be used while readonly.
#[tauri::command]
async fn list_container_folder(
    connections: State<'_, Connections>,
    connection_id: String,
    namespace: String,
    pod: String,
    container: String,
    path: String,
) -> Result<folder::Folder, String> {
    cluster::path_segment(&namespace)?;
    cluster::path_segment(&pod)?;
    let client = connections.client(&connection_id)?;
    let pods = kube::Api::namespaced(client, &namespace);
    folder::list(&pods, &pod, &container, &path).await
}

/// Receives the container's source (a file or directory) under the local destination (a directory).
/// Returns an ID for stopping it, and streams progress and the end to `on_event`. It does not
/// change the cluster, so it can be used while readonly.
#[tauri::command]
#[allow(clippy::too_many_arguments)]
async fn download_from_pod(
    connections: State<'_, Connections>,
    log: State<'_, Arc<OperationLog>>,
    connection_id: String,
    namespace: String,
    pod: String,
    container: String,
    source: String,
    destination: String,
    on_event: Channel<TransferEvent>,
) -> Result<u64, String> {
    start_download(
        &connections,
        log.inner().clone(),
        connection_id,
        (namespace, pod, container),
        source,
        destination,
        on_event,
    )
}

/// Cuts off a transfer. The end (Cancelled) is sent to the UI only once. If what was received had
/// already been moved to the destination, an End reporting where it was placed, not a cancellation,
/// has already arrived.
#[tauri::command]
fn cancel_transfer(connections: State<'_, Connections>, transfer_id: u64) {
    cancel_transfer_with(&connections, transfer_id);
}

fn cancel_transfer_with(connections: &Connections, transfer_id: u64) {
    let transfer = connections.transfers.lock().unwrap().remove(&transfer_id);
    if let Some(transfer) = transfer {
        transfer.stop(None);
    }
}

/// Transfer notices to the UI. Set to None once the end is sent.
type TransferEvents = Arc<Mutex<Option<Channel<TransferEvent>>>>;

/// Sends progress to the UI. Not sent after the end was sent or after cutting off.
fn send_progress(events: &TransferEvents, event: TransferEvent) {
    if let Some(events) = events.lock().unwrap().as_ref() {
        let _ = events.send(event);
    }
}

/// Moves what was received to the destination (rename) and reports the end (where it was placed,
/// and a warning reporting what was skipped). So as not to conflict with cutting off
/// (Transfer::stop), while holding the notice lock, check that it has not been cut off, move, and
/// finish reporting. If cut off first, do not move. If cut off after moving, stop sends no notice.
/// A notice returned by rename is added to the warning.
fn place_download(
    events: &TransferEvents,
    cancelled: &AtomicBool,
    path: String,
    rename: &dyn Fn() -> Result<Option<String>, String>,
    warning: Option<String>,
) -> Result<(), String> {
    let mut events = events.lock().unwrap();
    if events.is_none() || cancelled.load(Ordering::SeqCst) {
        return Err(CANCELLED.to_owned());
    }
    let moved = rename()?;
    if let Some(events) = events.take() {
        let _ = events.send(TransferEvent::End {
            error: None,
            path: Some(path),
            warning: transfer::notices([warning, moved]),
        });
    }
    Ok(())
}

/// Starts a transfer task. job receives the notices to the UI and the cut-off flag, and returns
/// where it was placed. When done, sends End (not sent after cutting off or if job has already sent
/// it).
fn spawn_transfer<F>(
    on_event: Channel<TransferEvent>,
    job: impl FnOnce(TransferEvents, Arc<AtomicBool>) -> F,
) -> (TransferEvents, Arc<AtomicBool>, JoinHandle<()>)
where
    F: Future<Output = Result<String, String>> + Send + 'static,
{
    let events: TransferEvents = Arc::new(Mutex::new(Some(on_event)));
    let cancelled = Arc::new(AtomicBool::new(false));
    let running = job(events.clone(), cancelled.clone());
    let shared = events.clone();
    let task = tauri::async_runtime::spawn(async move {
        let result = running.await;
        if let Some(events) = shared.lock().unwrap().take() {
            let (error, path) = match result {
                Ok(path) => (None, Some(path)),
                Err(error) => (Some(error), None),
            };
            let _ = events.send(TransferEvent::End {
                error,
                path,
                warning: None,
            });
        }
    });
    (events, cancelled, task)
}

#[allow(clippy::too_many_arguments)]
fn start_upload(
    connections: &Connections,
    log: Arc<OperationLog>,
    connection_id: String,
    (namespace, pod, container): (String, String, String),
    entries: Vec<(String, std::path::PathBuf)>,
    destination: String,
    owner: transfer::UploadOwner,
    on_event: Channel<TransferEvent>,
) -> Result<u64, String> {
    cluster::path_segment(&namespace)?;
    cluster::path_segment(&pod)?;
    if destination.is_empty() {
        return Err("enter a folder in the container to upload to".to_owned());
    }
    // As with terminals, hold the list lock from checking that it is not readonly until it has been
    // added to the list.
    let mut transfers = connections.transfers.lock().unwrap();
    // Remove finished transfers from the list.
    transfers.retain(|_, transfer| !transfer.task.inner().is_finished());
    let to = Destination::Namespace(namespace.clone());
    let client = connections.writable_client(&connection_id, &to)?;
    let workspace = connections
        .workspace
        .get()
        .ok_or("cannot prepare a private folder for the upload")?;
    let id = connections.next_id.fetch_add(1, Ordering::Relaxed);
    let archive = Arc::new(Scratch::new(workspace.upload_archive(id)));
    // Just before sending the actual tar -x, check once more that it is not readonly (the same rule
    // as apply checking again just before sending). Cutting off on readonly takes effect only at
    // the next await, so a request that has started to be sent cannot be stopped.
    let writable = writable_check(connections.clients.clone(), connection_id.clone(), to);
    let (events, cancelled, task) = spawn_transfer(on_event, |events, cancelled| async move {
        let pods = kube::Api::namespaced(client, &namespace);
        let report = |event: TransferEvent| send_progress(&events, event);
        transfer::upload(
            &pods,
            &pod,
            &container,
            entries,
            &destination,
            owner,
            archive,
            log,
            cancelled,
            &report,
            writable,
        )
        .await
        .map(|()| destination)
    });
    transfers.insert(
        id,
        Transfer {
            connection_id,
            writes: true,
            events,
            cancelled,
            task,
        },
    );
    Ok(id)
}

/// How to read logs.
#[derive(serde::Deserialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
enum LogRead {
    /// Follow the current run.
    Follow,
    /// Read the previous run (before the last restart) just once.
    Previous,
    /// Read once, up to the limit, from a given time onward.
    From(log_range::RangeFrom),
}

#[tauri::command]
#[allow(clippy::too_many_arguments)]
async fn stream_logs(
    connections: State<'_, Connections>,
    connection_id: String,
    namespace: String,
    pod: String,
    uid: Option<String>,
    container: Option<String>,
    read: LogRead,
    on_event: Channel<LogEvent>,
) -> Result<u64, String> {
    start_logs(
        &connections,
        connection_id,
        namespace,
        pod,
        uid,
        container,
        read,
        on_event,
    )
}

#[cfg(test)]
thread_local! {
    // A signal sent just before taking the list lock. The test of the race with disconnecting uses
    // it to know, without guessing with sleep, when the starting side begins waiting for the lock.
    // Tests run in parallel, so it is held per thread.
    static BEFORE_LIST_LOCK: std::cell::RefCell<Option<std::sync::mpsc::Sender<()>>> =
        const { std::cell::RefCell::new(None) };
}

#[cfg(test)]
fn before_list_lock() {
    BEFORE_LIST_LOCK.with_borrow(|signal| {
        if let Some(signal) = signal {
            let _ = signal.send(());
        }
    });
}

#[allow(clippy::too_many_arguments)]
fn start_logs(
    connections: &Connections,
    connection_id: String,
    namespace: String,
    pod: String,
    uid: Option<String>,
    container: Option<String>,
    read: LogRead,
    on_event: Channel<LogEvent>,
) -> Result<u64, String> {
    // So as not to conflict with disconnecting, hold the list lock from obtaining the Client until
    // it has been added to the list. The disconnecting side removes the Client first and then
    // empties the lists, so a follow added in between can be stopped too.
    #[cfg(test)]
    before_list_lock();
    let mut streams = connections.log_streams.lock().unwrap();
    // Remove finished follows from the list.
    streams.retain(|_, (_, task)| !task.inner().is_finished());
    connections.client(&connection_id)?;
    let (clients, id) = (connections.clients.clone(), connection_id.clone());
    // Obtain the Client and the flag under the same lock. If a reconnect happens in between, the
    // replacement would be missed.
    let client = move || {
        let table = clients.lock().unwrap();
        let connection = table.connections.get(&id).ok_or(CONNECTION_NOT_FOUND)?;
        Ok((connection.client.clone(), connection.sign_in.renewal()))
    };
    let source = logs::Cluster::new(client, namespace, pod, container)?.pinned_to(uid);
    // If the UI is closed and it cannot send, stop reading.
    let send = move |event| on_event.send(event).is_ok();
    // Every way of reading is stopped with stop_logs.
    let task = match read {
        LogRead::Follow => tauri::async_runtime::spawn(logs::follow(source, send)),
        LogRead::Previous => tauri::async_runtime::spawn(logs::read_previous(source, send)),
        LogRead::From(from) => {
            tauri::async_runtime::spawn(log_range::read_range(source, from, send))
        }
    };
    let id = connections.next_id.fetch_add(1, Ordering::Relaxed);
    streams.insert(id, (connection_id, task));
    Ok(id)
}

#[tauri::command]
fn stop_logs(connections: State<'_, Connections>, stream_id: u64) {
    stop_logs_with(&connections, stream_id);
}

fn stop_logs_with(connections: &Connections, stream_id: u64) {
    if let Some((_, task)) = connections.log_streams.lock().unwrap().remove(&stream_id) {
        task.abort();
    }
}

/// Opens a terminal inside a Pod (Shell, Attach, Debug) and returns the ID used for input, size
/// changes and closing. Progress up to connecting and output are streamed to `on_event`. Anything
/// can be run inside, and Debug changes the Pod, so it is refused while readonly.
#[tauri::command]
#[allow(clippy::too_many_arguments)]
async fn open_terminal(
    connections: State<'_, Connections>,
    connection_id: String,
    namespace: String,
    pod: String,
    container: String,
    mode: TerminalMode,
    cols: u16,
    rows: u16,
    on_event: Channel,
) -> Result<u64, String> {
    start_terminal(
        &connections,
        connection_id,
        namespace,
        pod,
        container,
        mode,
        (cols, rows),
        on_event,
    )
}

#[allow(clippy::too_many_arguments)]
fn start_terminal(
    connections: &Connections,
    connection_id: String,
    namespace: String,
    pod: String,
    container: String,
    mode: TerminalMode,
    (cols, rows): (u16, u16),
    on_event: Channel,
) -> Result<u64, String> {
    // So as not to conflict with the operation that makes it readonly, hold the list lock from
    // checking that it is not readonly until it has been added to the list. The side that makes it
    // readonly first makes the connection readonly and then takes its terminals from the list, so a
    // terminal added in between can be closed too.
    let mut terminals = connections.terminals.lock().unwrap();
    // Remove terminals that ended by themselves from the list.
    terminals.retain(|_, terminal| !terminal.task.inner().is_finished());
    let to = Destination::Namespace(namespace.clone());
    let client = connections.writable_client(&connection_id, &to)?;
    cluster::path_segment(&namespace)?;
    cluster::path_segment(&pod)?;
    let (input, inputs) = mpsc::unbounded_channel();
    // Report the screen size as soon as it is connected.
    let _ = input.send(TerminalInput::Resize { cols, rows });
    let events = Arc::new(Mutex::new(Some(on_event)));
    let shared = events.clone();
    let cut_at_once = Arc::new(AtomicBool::new(matches!(
        mode,
        TerminalMode::Debug { .. } | TerminalMode::Temporary { .. }
    )));
    let waiting = cut_at_once.clone();
    let writable = writable_check(connections.clients.clone(), connection_id.clone(), to);
    let task = tauri::async_runtime::spawn(async move {
        let send = |event: TerminalEvent| send_terminal(&shared, event);
        let report = |event: TerminalEvent| {
            send(event);
        };
        let opening = async {
            if let TerminalMode::Temporary { uid, attach } = &mode {
                let waited = temporary_pod::Waited {
                    namespace: &namespace,
                    pod: &pod,
                    container: &container,
                    uid,
                    attach: *attach,
                };
                temporary_pod::wait_started(&client, waited, &report).await?;
                // Clear the flag before checking. If it is made Read-only during this, it is either
                // cut off or refused here.
                waiting.store(false, Ordering::SeqCst);
                writable()?;
            }
            terminal::open(&client, &namespace, &pod, &container, &mode, &report).await
        };
        let ended = match opening.await {
            Ok(opened) => {
                send(TerminalEvent::Connected {
                    container: opened.container,
                    input: opened.input,
                    stdin_once: opened.stdin_once,
                });
                terminal::run(opened.process, opened.farewell, opened.tty, inputs, &send).await
            }
            Err(error) => terminal::Ended::cut(Some(error)),
        };
        end_terminal(&shared, ended);
    });
    let id = connections.next_id.fetch_add(1, Ordering::Relaxed);
    terminals.insert(
        id,
        Terminal {
            connection_id,
            input,
            events,
            cut_at_once,
            task,
        },
    );
    Ok(id)
}

/// Sends typed characters (including control characters) to the terminal.
#[tauri::command]
fn terminal_input(connections: State<'_, Connections>, session_id: u64, data: String) {
    terminal_input_with(&connections, session_id, data);
}

fn terminal_input_with(connections: &Connections, session_id: u64, data: String) {
    let terminals = connections.terminals.lock().unwrap();
    if let Some(terminal) = terminals.get(&session_id) {
        // Characters typed between the arrival of the expiry and the closing of the terminal (about
        // 1 second) are discarded without being sent.
        if unlocked_connection(
            &connections.clients.lock().unwrap(),
            &terminal.connection_id,
        )
        .is_ok()
        {
            let _ = terminal.input.send(TerminalInput::Data(data));
        }
    }
}

/// Reports the terminal size (columns and rows).
#[tauri::command]
fn resize_terminal(connections: State<'_, Connections>, session_id: u64, cols: u16, rows: u16) {
    if let Some(terminal) = connections.terminals.lock().unwrap().get(&session_id) {
        let _ = terminal.input.send(TerminalInput::Resize { cols, rows });
    }
}

/// Closes a terminal. The shell of a Shell waiting at a prompt receives end of input and exits (it
/// remains if in the middle of a command). A container added by Debug cannot be removed from the
/// Pod, so it remains, and the shell in it keeps running (same as kubectl debug; it can be
/// reconnected with Attach).
#[tauri::command]
fn close_terminal(connections: State<'_, Connections>, session_id: u64) {
    close_terminal_with(&connections, session_id);
}

fn close_terminal_with(connections: &Connections, session_id: u64) {
    let terminal = connections.terminals.lock().unwrap().remove(&session_id);
    if let Some(terminal) = terminal {
        terminal.stop(None);
    }
}

fn start_download(
    connections: &Connections,
    log: Arc<OperationLog>,
    connection_id: String,
    (namespace, pod, container): (String, String, String),
    source: String,
    destination: String,
    on_event: Channel<TransferEvent>,
) -> Result<u64, String> {
    // So as not to conflict with disconnecting, hold the list lock from obtaining the Client until
    // it has been added to the list. The disconnecting side removes the Client first and then
    // empties the lists, so a download added in between is cut off too.
    #[cfg(test)]
    before_list_lock();
    let mut transfers = connections.transfers.lock().unwrap();
    // Remove finished transfers from the list.
    transfers.retain(|_, transfer| !transfer.task.inner().is_finished());
    let client = connections.client(&connection_id)?;
    cluster::path_segment(&namespace)?;
    cluster::path_segment(&pod)?;
    let (parent, base) = transfer::download_source(&source)?;
    let target = transfer::download_target(&destination, &base)?;
    let id = connections.next_id.fetch_add(1, Ordering::Relaxed);
    let path = transfer::download_scratch(&destination);
    // Keep the location of the working directory so that it can be removed when the app exits or at
    // the next startup. Once removed, the record disappears too.
    let scratch = Arc::new(match connections.workspace.get() {
        Some(workspace) => workspace.record_download(id, path),
        None => Scratch::new(path),
    });
    let (events, cancelled, task) = spawn_transfer(on_event, |events, cancelled| async move {
        let pods = kube::Api::namespaced(client, &namespace);
        let report = |event: TransferEvent| send_progress(&events, event);
        let path = target.display().to_string();
        let place = {
            let (events, cancelled, path) = (events.clone(), cancelled.clone(), path.clone());
            move |rename: &dyn Fn() -> Result<Option<String>, String>, warning: Option<String>| {
                place_download(&events, &cancelled, path, rename, warning)
            }
        };
        transfer::download(
            &pods,
            &pod,
            &container,
            (parent, base),
            target,
            scratch,
            log,
            cancelled,
            &report,
            place,
        )
        .await
        .map(|()| path)
    });
    transfers.insert(
        id,
        Transfer {
            connection_id,
            writes: false,
            events,
            cancelled,
            task,
        },
    );
    Ok(id)
}

/// Writes logs to a file. With one source, places one file at destination/name; with two or more,
/// places one file per Pod and container pair in the folder destination/name. Those that could not
/// be read are reported with warning.
#[tauri::command]
#[allow(clippy::too_many_arguments)]
async fn save_logs(
    connections: State<'_, Connections>,
    log: State<'_, Arc<OperationLog>>,
    connection_id: String,
    sources: Vec<save::LogFile>,
    previous: bool,
    destination: String,
    name: String,
    on_event: Channel<TransferEvent>,
) -> Result<u64, String> {
    let logs: Vec<_> = sources
        .into_iter()
        .map(|source| save::EvidenceLog { source, previous })
        .collect();
    if logs.is_empty() {
        return Err("there are no logs to save".to_owned());
    }
    start_save(
        &connections,
        log.inner().clone(),
        connection_id,
        save::Job::Logs(logs),
        (destination, name),
        on_event,
    )
}

/// Writes an investigation snapshot (the YAML and event text the UI built, and logs) into the
/// folder destination/name. Also places a list of the files written and what is missing
/// (contents.txt). Canceling leaves nothing behind.
#[tauri::command]
#[allow(clippy::too_many_arguments)]
async fn save_evidence(
    connections: State<'_, Connections>,
    log: State<'_, Arc<OperationLog>>,
    connection_id: String,
    documents: Vec<save::TextFile>,
    contents: save::Contents,
    logs: Vec<save::EvidenceLog>,
    destination: String,
    name: String,
    on_event: Channel<TransferEvent>,
) -> Result<u64, String> {
    start_save(
        &connections,
        log.inner().clone(),
        connection_id,
        save::Job::Evidence {
            documents,
            contents,
            logs,
        },
        (destination, name),
        on_event,
    )
}

fn start_save(
    connections: &Connections,
    log: Arc<OperationLog>,
    connection_id: String,
    job: save::Job,
    (destination, name): (String, String),
    on_event: Channel<TransferEvent>,
) -> Result<u64, String> {
    // As with downloads (start_download), hold the list lock from obtaining the Client until it has
    // been added to the list.
    #[cfg(test)]
    before_list_lock();
    let mut transfers = connections.transfers.lock().unwrap();
    transfers.retain(|_, transfer| !transfer.task.inner().is_finished());
    let client = connections.client(&connection_id)?;
    for save::EvidenceLog { source, .. } in job.logs() {
        cluster::path_segment(&source.namespace)?;
        cluster::path_segment(&source.pod)?;
    }
    if !transfer::is_file_name(&name) {
        return Err(format!("{name} is not a file name"));
    }
    let target = transfer::download_target(&destination, &name)?;
    let id = connections.next_id.fetch_add(1, Ordering::Relaxed);
    let path = transfer::download_scratch(&destination);
    let scratch = Arc::new(match connections.workspace.get() {
        Some(workspace) => workspace.record_download(id, path),
        None => Scratch::new(path),
    });
    let (events, cancelled, task) = spawn_transfer(on_event, |events, cancelled| async move {
        let folder = save::SaveFolder::create(scratch)?;
        let report = |event: TransferEvent| send_progress(&events, event);
        let failures = job
            .write(client, &folder, transfer::Progress::new(&report, None))
            .await?;
        let path = target.display().to_string();
        log.record_cancellable(
            OperationKind::File,
            None,
            "write",
            path.clone(),
            &cancelled,
            || {
                place_download(
                    &events,
                    &cancelled,
                    path.clone(),
                    &|| folder.place(&target, job.only()).map(|()| None),
                    (!failures.is_empty()).then(|| failures.join("\n")),
                )
            },
        )?;
        Ok(path)
    });
    transfers.insert(
        id,
        Transfer {
            connection_id,
            writes: false,
            events,
            cancelled,
            task,
        },
    );
    Ok(id)
}

/// Location of the settings file. settings.json in the OS-specific app config directory.
fn settings_path(app: &AppHandle) -> Result<std::path::PathBuf, String> {
    let directory = app
        .path()
        .app_config_dir()
        .map_err(|error| error.to_string())?;
    Ok(directory.join("settings.json"))
}

/// Returns the location of the settings file. When it could not be read, the UI uses it to show the
/// location and open the folder.
#[tauri::command]
fn settings_file_path(app: AppHandle) -> Result<String, String> {
    Ok(settings_path(&app)?.display().to_string())
}

#[tauri::command]
async fn read_settings(
    app: AppHandle,
    log: State<'_, Arc<OperationLog>>,
) -> Result<Option<String>, String> {
    let path = settings_path(&app)?;
    log.record(
        OperationKind::File,
        None,
        "read",
        path.display().to_string(),
        || settings::read(&path),
    )
}

#[tauri::command]
async fn write_settings(
    app: AppHandle,
    log: State<'_, Arc<OperationLog>>,
    contents: String,
) -> Result<(), String> {
    let path = settings_path(&app)?;
    log.record(
        OperationKind::File,
        None,
        "write",
        path.display().to_string(),
        || settings::write(&path, &contents),
    )
}

/// Copies the unreadable settings file and then rewrites it with contents. Returns the path of the
/// copy. If the settings file disappeared before rewriting, writes without copying and returns
/// null.
#[tauri::command]
async fn reset_settings(
    app: AppHandle,
    log: State<'_, Arc<OperationLog>>,
    contents: String,
) -> Result<Option<String>, String> {
    let path = settings_path(&app)?;
    log.record(
        OperationKind::File,
        None,
        "reset",
        path.display().to_string(),
        || settings::back_up_and_write(&path, &contents),
    )
}

/// The window is created hidden (visible in tauri.conf.json). The UI shows it with show_window
/// after it has applied the theme setting. In case the UI loading stalls, setup also shows it after
/// this time.
const WINDOW_SHOW_FALLBACK: std::time::Duration = std::time::Duration::from_secs(5);

/// Shows the window and brings it to the front. All showing goes through here.
fn show_main_window(app: &AppHandle) {
    if let Some(window) = app.get_webview_window("main") {
        let _ = window.unminimize();
        let _ = window.show();
        let _ = window.set_focus();
    }
}

/// Shows and brings the window to the front only when it is hidden. A visible window and a window
/// the user minimized are not touched (on some OSes is_visible can be false for a minimized window;
/// this is inferred from the behavior of macOS isVisible and has not been checked on real hardware;
/// minimization is checked separately so that it is not shown again and brought to the front).
fn show_hidden_main_window(app: &AppHandle) {
    let hidden = app.get_webview_window("main").is_some_and(|window| {
        !window.is_visible().unwrap_or(false) && !window.is_minimized().unwrap_or(false)
    });
    if hidden {
        show_main_window(app);
    }
}

/// Shows the window that was created hidden. Called after the UI has applied the theme setting. It
/// is called every time the UI is reloaded, so a visible window is not brought to the front and
/// minimization is not undone (as the port promises, nothing changes after it has been shown).
#[tauri::command]
fn show_window(app: AppHandle) {
    show_hidden_main_window(&app);
}

/// Window position and size. The position is the top left of the outer frame, the size is the size
/// of the content, both in physical pixels. Even when maximized, x through height hold the size
/// before maximizing. The UI saves it to settings.json.
#[derive(Serialize, serde::Deserialize, Clone, Copy, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
struct SavedWindow {
    x: i32,
    y: i32,
    width: u32,
    height: u32,
    maximized: bool,
}

/// A rectangle in physical pixels. Used for window position and size and for monitor work areas.
#[derive(Clone, Copy, Debug, PartialEq)]
struct Rect {
    x: i32,
    y: i32,
    width: u32,
    height: u32,
}

/// Position and size to apply to the window. If position is None, no position is applied (the
/// monitors cannot be obtained).
#[derive(Debug, PartialEq)]
struct Placement {
    position: Option<(i32, i32)>,
    width: u32,
    height: u32,
}

/// Height of the band at the top of the window that decides whether the title bar can be grabbed
/// and moved.
const TITLE_BAND_HEIGHT: i64 = 48;
/// If the band overlaps a work area by at least this width (or the window width if narrower), keep
/// the position.
const TITLE_BAND_MIN_VISIBLE: i64 = 96;

/// Adjusts a saved position and size to the current monitors. If the band at the top of the window
/// overlaps some work area enough to grab the title bar, keep the position. If it does not (it was
/// on a removed monitor, or the resolution dropped), place it in the center of the primary monitor
/// (or the first monitor if there is none). Shrink the size to fit the target work area. The OS
/// enforces the minimum size, so no lower bound is applied here.
fn fit_window(saved: Rect, work_areas: &[Rect], primary: Option<Rect>) -> Placement {
    let overlap = |area: &Rect| {
        let left = i64::from(saved.x).max(i64::from(area.x));
        let right = (i64::from(saved.x) + i64::from(saved.width))
            .min(i64::from(area.x) + i64::from(area.width));
        let top = i64::from(saved.y).max(i64::from(area.y));
        let bottom = (i64::from(saved.y) + TITLE_BAND_HEIGHT)
            .min(i64::from(area.y) + i64::from(area.height));
        if bottom > top { right - left } else { 0 }
    };
    let needed = TITLE_BAND_MIN_VISIBLE.min(i64::from(saved.width));
    if let Some(area) = work_areas
        .iter()
        .find(|area| overlap(area) >= needed.max(1))
    {
        return Placement {
            position: Some((saved.x, saved.y)),
            width: saved.width.min(area.width),
            height: saved.height.min(area.height),
        };
    }
    let Some(area) = primary.or_else(|| work_areas.first().copied()) else {
        return Placement {
            position: None,
            width: saved.width,
            height: saved.height,
        };
    };
    let width = saved.width.min(area.width);
    let height = saved.height.min(area.height);
    // The difference does not exceed the work area size, so it fits in i32.
    let x = area.x + ((area.width - width) / 2) as i32;
    let y = area.y + ((area.height - height) / 2) as i32;
    Placement {
        position: Some((x, y)),
        width,
        height,
    }
}

/// Sends the window position and size to the UI. false if it cannot send.
type PlacementWatcher = Box<dyn Fn(SavedWindow) -> bool + Send>;

/// The window position and size when not maximized, and the subscription to its changes.
#[derive(Default)]
struct WindowPlacement(Mutex<PlacementState>);

#[derive(Default)]
struct PlacementState {
    /// Position and size when not maximized, minimized or full screen. restore_window fills it
    /// first.
    normal: Option<Rect>,
    watcher: Option<(u64, PlacementWatcher)>,
}

impl PlacementState {
    /// Sends the current value to the subscriber. Not sent if there is no normal yet.
    fn notify(&mut self, maximized: bool) {
        let (Some(normal), Some((_, watcher))) = (self.normal, &self.watcher) else {
            return;
        };
        let sent = watcher(SavedWindow {
            x: normal.x,
            y: normal.y,
            width: normal.width,
            height: normal.height,
            maximized,
        });
        if !sent {
            self.watcher = None;
        }
    }
}

/// Current position and size of a window that is not maximized, minimized or full screen. None if
/// it cannot be read.
fn normal_rect<R: tauri::Runtime>(window: &tauri::Window<R>) -> Option<Rect> {
    let position = window.outer_position().ok()?;
    let size = window.inner_size().ok()?;
    Some(Rect {
        x: position.x,
        y: position.y,
        width: size.width,
        height: size.height,
    })
}

/// The window was moved, resized, or maximization toggled. Not sent while minimized (on some OSes
/// the maximized state cannot be read then, and maximization would be lost on closing).
fn window_placement_changed<R: tauri::Runtime>(window: &tauri::Window<R>) {
    if window.label() != "main" || window.is_minimized().unwrap_or(false) {
        return;
    }
    let maximized = window.is_maximized().unwrap_or(false);
    let fullscreen = window.is_fullscreen().unwrap_or(false);
    let state = window.state::<WindowPlacement>();
    let mut state = state.0.lock().unwrap();
    // Position and size while maximized or full screen are not the values restored afterwards, so
    // do not keep them.
    if !maximized && !fullscreen {
        // Do not keep values from before restore_window (such as right after the window is
        // created). restore_window fills it first.
        if state.normal.is_some()
            && let Some(rect) = normal_rect(window)
        {
            state.normal = Some(rect);
        }
    }
    state.notify(maximized);
}

/// Applies the saved position and size to the window. A position off screen is discarded and it is
/// centered, and if larger than the work area it is shrunk. Nothing is applied if null. In both
/// cases, fills the source (normal) of the values sent afterwards. Does not show the window
/// (show_window does).
#[tauri::command]
fn restore_window(
    window: tauri::Window,
    placement_state: State<'_, WindowPlacement>,
    placement: Option<SavedWindow>,
) {
    let normal = match placement {
        Some(saved) => {
            let rect = Rect {
                x: saved.x,
                y: saved.y,
                width: saved.width,
                height: saved.height,
            };
            let area = |monitor: &tauri::Monitor| {
                let area = monitor.work_area();
                Rect {
                    x: area.position.x,
                    y: area.position.y,
                    width: area.size.width,
                    height: area.size.height,
                }
            };
            let work_areas: Vec<Rect> = window
                .available_monitors()
                .unwrap_or_default()
                .iter()
                .map(area)
                .collect();
            let primary = window
                .primary_monitor()
                .ok()
                .flatten()
                .map(|monitor| area(&monitor));
            let fitted = fit_window(rect, &work_areas, primary);
            let _ = window.set_size(tauri::PhysicalSize::new(fitted.width, fitted.height));
            if let Some((x, y)) = fitted.position {
                let _ = window.set_position(tauri::PhysicalPosition::new(x, y));
            }
            // On some OSes the applying takes effect later, so use the applied values as the source
            // without re-reading.
            let position = fitted.position.or_else(|| {
                window
                    .outer_position()
                    .ok()
                    .map(|position| (position.x, position.y))
            });
            if saved.maximized {
                let _ = window.maximize();
            }
            position.map(|(x, y)| Rect {
                x,
                y,
                width: fitted.width,
                height: fitted.height,
            })
        }
        None => normal_rect(&window),
    };
    placement_state.0.lock().unwrap().normal = normal;
}

/// Starts a subscription to the window position and size. Sends when it is moved, resized, or
/// maximization is toggled.
#[tauri::command]
fn watch_window_placement(
    connections: State<'_, Connections>,
    placement: State<'_, WindowPlacement>,
    on_change: Channel<SavedWindow>,
) -> u64 {
    let id = connections.next_id.fetch_add(1, Ordering::Relaxed);
    placement.0.lock().unwrap().watcher =
        Some((id, Box::new(move |value| on_change.send(value).is_ok())));
    id
}

/// Ends the subscription. Does nothing if the ID differs from the current subscription (because
/// with StrictMode remounting it arrives after the new subscription).
#[tauri::command]
fn unwatch_window_placement(placement: State<'_, WindowPlacement>, watch_id: u64) {
    let mut state = placement.0.lock().unwrap();
    if state
        .watcher
        .as_ref()
        .is_some_and(|(current, _)| *current == watch_id)
    {
        state.watcher = None;
    }
}

/// This OS. The UI uses it to decide key bindings (copy and paste in the terminal, tab keys).
#[tauri::command]
fn desktop_os() -> &'static str {
    if cfg!(target_os = "macos") {
        "macos"
    } else if cfg!(target_os = "windows") {
        "windows"
    } else {
        "linux"
    }
}

/// Whether the console window can be hidden when launching exec auth plugins (kubelogin, aws and so
/// on). A window opens only for the Windows release build, which has no console, so true only on
/// Windows.
#[tauri::command]
fn can_hide_console_windows() -> bool {
    cfg!(windows)
}

/// Changes whether to hide the console window from the next time a plugin is launched. auth_exec
/// reads KUBE_RS_UNSTABLE_CREATE_NO_WINDOW (the same name as kube-client) every time it launches a
/// plugin, and does not create a window only when it is 1. Even when hidden, guidance on standard
/// error (such as device codes) appears in the UI. Does nothing on other OSes.
#[tauri::command]
fn set_hide_console_windows(hide: bool) {
    let value = if hide { "1" } else { "0" };
    #[cfg(windows)]
    // SAFETY: the documentation of std::env::set_var says it is always sound to call from multiple threads on Windows.
    // On other OSes, writing while another thread reads the environment is undefined behavior, so
    // this is not reached there.
    unsafe {
        std::env::set_var("KUBE_RS_UNSTABLE_CREATE_NO_WINDOW", value)
    };
    #[cfg(not(windows))]
    let _ = value;
}

/// If, without the UI having replied that it received a close request, the next request comes after
/// this long, treat the UI as frozen and exit without asking.
const UNANSWERED_QUIT_GRACE: std::time::Duration = std::time::Duration::from_secs(5);

/// Sends a close request to the UI. false if it cannot send.
type QuitWatcher = Box<dyn Fn() -> bool + Send>;

/// State for stopping requests to close the window or quit the app and asking the UI. The UI asks
/// if there is something to lose (unsaved edits, terminals, transfers), and calls finish_quit if it
/// is fine to close.
#[derive(Default)]
struct QuitGate(Mutex<QuitRequests>);

#[derive(Default)]
struct QuitRequests {
    /// The UI's subscription and its ID. If absent, there is no one to ask.
    watcher: Option<(u64, QuitWatcher)>,
    /// Time the first request the UI has not yet acknowledged was sent.
    unanswered_since: Option<std::time::Instant>,
}

impl QuitRequests {
    /// Starts a subscription. Replaces a previous one (such as that of the screen before a reload).
    fn watch(&mut self, id: u64, watcher: QuitWatcher) {
        self.watcher = Some((id, watcher));
        self.unanswered_since = None;
    }

    /// Ends the subscription. Does nothing if the ID differs from the current subscription (because
    /// with StrictMode remounting the signal ending the old subscription arrives after the new
    /// one).
    fn unwatch(&mut self, id: u64) {
        if self
            .watcher
            .as_ref()
            .is_some_and(|(current, _)| *current == id)
        {
            self.clear();
        }
    }

    /// Removes the subscription. For when the UI is reloaded.
    fn clear(&mut self) {
        self.watcher = None;
        self.unanswered_since = None;
    }

    /// The UI received the request.
    fn acknowledge(&mut self) {
        self.unanswered_since = None;
    }

    /// A close request came. Returns true if it should exit without asking. It exits if there is no
    /// subscription, it cannot send, or the grace period has passed without the UI answering the
    /// previous request. Otherwise sends it to the UI. However many times it is pressed while
    /// waiting for an answer, time is counted from the first (advancing it would keep someone who
    /// keeps pressing every few seconds on a frozen screen from ever quitting).
    fn request(&mut self, now: std::time::Instant) -> bool {
        let Some((_, watcher)) = &self.watcher else {
            return true;
        };
        if self
            .unanswered_since
            .is_some_and(|since| now.duration_since(since) >= UNANSWERED_QUIT_GRACE)
        {
            return true;
        }
        if !watcher() {
            self.clear();
            return true;
        }
        self.unanswered_since.get_or_insert(now);
        false
    }
}

/// A request to close the window or quit the app. Ask the UI, or exit if there is no one to ask.
fn request_quit(app: &AppHandle) {
    let exit = app
        .state::<QuitGate>()
        .0
        .lock()
        .unwrap()
        .request(std::time::Instant::now());
    if exit {
        app.exit(0);
    }
}

/// Starts a subscription to close requests. The UI calls acknowledge_quit_request as soon as one
/// arrives.
#[tauri::command]
fn watch_quit_requests(
    connections: State<'_, Connections>,
    gate: State<'_, QuitGate>,
    on_event: Channel<()>,
) -> u64 {
    let id = connections.next_id.fetch_add(1, Ordering::Relaxed);
    gate.0
        .lock()
        .unwrap()
        .watch(id, Box::new(move || on_event.send(()).is_ok()));
    id
}

#[tauri::command]
fn unwatch_quit_requests(gate: State<'_, QuitGate>, watch_id: u64) {
    gate.0.lock().unwrap().unwatch(watch_id);
}

#[tauri::command]
fn acknowledge_quit_request(gate: State<'_, QuitGate>) {
    gate.0.lock().unwrap().acknowledge();
}

/// Quits the app without asking. Cleanup (closing terminals, stopping transfers) is done by
/// shutdown in RunEvent::Exit.
#[tauri::command]
fn finish_quit(app: AppHandle) {
    app.exit(0);
}

// Menu items passed to the UI. The IDs are the same strings as the UI's MenuCommand.
const SCREEN_MENU_COMMANDS: [&str; 13] = [
    "newTab",
    "closeTab",
    "nextTab",
    "previousTab",
    "moveTabLeft",
    "moveTabRight",
    "back",
    "forward",
    "goTo",
    "zoomIn",
    "zoomOut",
    "zoomReset",
    "shortcuts",
];
const MENU_COMMAND_EVENT: &str = "menu-command";
// The item that quits the app. It is not forwarded to the UI and is treated as a close request.
const QUIT_MENU_ID: &str = "quit";

// The macOS menu. Adapted from Menu::default in tauri 2.13.0 (src/menu/menu.rs, Copyright (c) 2017
// - Present Tauri Apps Contributors, used under the MIT License; see THIRD_PARTY_NOTICES.txt). It
// keeps that layout, replaces the close and quit items and adds this app's own items. By default
// Cmd+W closes the window and loses the connections and terminals of all tabs at once. As in
// browsers and terminals, Cmd+W closes the current tab, and the window is closed with Shift+Cmd+W.
fn app_menu(app: &AppHandle) -> tauri::Result<Menu<tauri::Wry>> {
    let package = app.package_info();
    let config = app.config();
    let about = AboutMetadata {
        name: Some(package.name.clone()),
        version: Some(package.version.to_string()),
        copyright: config.bundle.copyright.clone(),
        authors: config
            .bundle
            .publisher
            .clone()
            .map(|publisher| vec![publisher]),
        ..Default::default()
    };
    let item = |id: &str, text: &str, accelerator: &str| {
        MenuItem::with_id(app, id, text, true, Some(accelerator))
    };
    // Items whose keys the UI handles on every OS (such as the same key as Cluster Map). Writing
    // the key here could take it before the UI does.
    let keyless = |id: &str, text: &str| MenuItem::with_id(app, id, text, true, None::<&str>);
    Menu::with_items(
        app,
        &[
            &Submenu::with_items(
                app,
                package.name.clone(),
                true,
                &[
                    &PredefinedMenuItem::about(app, None, Some(about))?,
                    &PredefinedMenuItem::separator(app)?,
                    &PredefinedMenuItem::services(app, None)?,
                    &PredefinedMenuItem::separator(app)?,
                    &PredefinedMenuItem::hide(app, None)?,
                    &PredefinedMenuItem::hide_others(app, None)?,
                    &PredefinedMenuItem::separator(app)?,
                    // The default Quit cannot be stopped (it ends with terminate:), so use our own
                    // item and ask before quitting.
                    &item(
                        QUIT_MENU_ID,
                        &format!("Quit {}", package.name),
                        "CmdOrCtrl+Q",
                    )?,
                ],
            )?,
            &Submenu::with_items(
                app,
                "File",
                true,
                &[
                    &item("newTab", "New Tab", "CmdOrCtrl+T")?,
                    &PredefinedMenuItem::separator(app)?,
                    &item("closeTab", "Close Tab", "CmdOrCtrl+W")?,
                    &item("closeWindow", "Close Window", "Shift+CmdOrCtrl+W")?,
                ],
            )?,
            // Without this, the copy and paste keys stop working in input fields and the terminal.
            &Submenu::with_items(
                app,
                "Edit",
                true,
                &[
                    &PredefinedMenuItem::undo(app, None)?,
                    &PredefinedMenuItem::redo(app, None)?,
                    &PredefinedMenuItem::separator(app)?,
                    &PredefinedMenuItem::cut(app, None)?,
                    &PredefinedMenuItem::copy(app, None)?,
                    &PredefinedMenuItem::paste(app, None)?,
                    &PredefinedMenuItem::select_all(app, None)?,
                ],
            )?,
            &Submenu::with_items(
                app,
                "View",
                true,
                &[
                    &keyless("zoomIn", "Zoom In")?,
                    &keyless("zoomOut", "Zoom Out")?,
                    &keyless("zoomReset", "Actual Size")?,
                    &PredefinedMenuItem::separator(app)?,
                    &PredefinedMenuItem::fullscreen(app, None)?,
                ],
            )?,
            &Submenu::with_items(
                app,
                "Go",
                true,
                &[
                    &item("back", "Back", "CmdOrCtrl+[")?,
                    &item("forward", "Forward", "CmdOrCtrl+]")?,
                    &PredefinedMenuItem::separator(app)?,
                    &item("goTo", "Go To…", "CmdOrCtrl+P")?,
                ],
            )?,
            &Submenu::with_id_and_items(
                app,
                WINDOW_SUBMENU_ID,
                "Window",
                true,
                &[
                    &PredefinedMenuItem::minimize(app, None)?,
                    &PredefinedMenuItem::maximize(app, None)?,
                    &PredefinedMenuItem::separator(app)?,
                    &item("nextTab", "Show Next Tab", "CmdOrCtrl+Shift+]")?,
                    &item("previousTab", "Show Previous Tab", "CmdOrCtrl+Shift+[")?,
                    &PredefinedMenuItem::separator(app)?,
                    &item("moveTabLeft", "Move Tab Left", "CmdOrCtrl+Shift+PageUp")?,
                    &item("moveTabRight", "Move Tab Right", "CmdOrCtrl+Shift+PageDown")?,
                ],
            )?,
            &Submenu::with_id_and_items(
                app,
                HELP_SUBMENU_ID,
                "Help",
                true,
                &[&keyless("shortcuts", "Keyboard Shortcuts")?],
            )?,
        ],
    )
}

/// Appends the location and message of a panic, with the time, to path, then passes it to the
/// previous hook (by default, output to standard error). release is panic = "abort", so the reason
/// for ending would otherwise remain nowhere. The way it ends is unchanged; only the reason is
/// kept. Only the panic message and location are written, not kubeconfig contents and the like.
fn record_panics(path: std::path::PathBuf) {
    let previous = std::panic::take_hook();
    std::panic::set_hook(Box::new(move |info| {
        // Even if the clock cannot be read, write with an empty time so that the hook does not
        // panic.
        let time = k8s_openapi::jiff::Timestamp::try_from(std::time::SystemTime::now())
            .map(|time| time.to_string())
            .unwrap_or_default();
        append_panic(&path, &format!("{time} {info}\n"));
        previous(info);
    }));
}

/// Appends one panic record. Failures are discarded so that a failed write does not change how the
/// panic is handled.
fn append_panic(path: &std::path::Path, entry: &str) {
    use std::io::Write;
    let mut options = std::fs::OpenOptions::new();
    options.create(true).append(true);
    // The panic message can contain things such as the names of resources that were open, so make
    // it readable only by the user.
    #[cfg(unix)]
    std::os::unix::fs::OpenOptionsExt::mode(&mut options, 0o600);
    if let Ok(mut file) = options.open(path) {
        let _ = file.write_all(entry.as_bytes());
    }
}

pub fn run() {
    // Check the arguments typed in the terminal. It may print usage and exit or relaunch itself, so
    // do it before importing the environment.
    launch::prepare();
    // When launched from Finder and the like, import the login shell's environment. It calls
    // set_var, so it is the first step, before any other thread exists. Only steps that create no
    // threads and change no environment variables may be added before this. Records remain in the
    // Operation Log registered after this.
    let log = Arc::new(OperationLog::default());
    shell_env::import(&log);
    let builder = tauri::Builder::default();
    // Attaching a menu on Linux and Windows puts a menu bar in the window. Attach it only on macOS.
    let builder = if cfg!(target_os = "macos") {
        builder.menu(app_menu)
    } else {
        builder
    };
    builder
        // A second launch notifies the running instance during this plugin's initialization and
        // exits. Register it first so that other plugins do not run before it. On Linux without a
        // session D-Bus, the plugin emits a warning and starts without stopping. Even if this means
        // showing the window before the settings are read, show it, because the user launched it.
        .plugin(tauri_plugin_single_instance::init(|app, args, _cwd| {
            show_main_window(app);
            launch::receive(app, &args);
        }))
        .on_menu_event(|app, event| {
            let id = event.id().as_ref();
            if id == "closeWindow" {
                // It becomes a close request (CloseRequested), which on_window_event stops to ask
                // the UI.
                if let Some(window) = app.get_webview_window("main") {
                    let _ = window.close();
                }
            } else if id == QUIT_MENU_ID {
                request_quit(app);
            } else if SCREEN_MENU_COMMANDS.contains(&id) {
                let _ = app.emit(MENU_COMMAND_EVENT, id);
            }
        })
        // Window close requests (the close button, Shift+Cmd+W, Alt+F4, the window manager) are
        // stopped and the UI is asked. If it is fine to close, the UI calls finish_quit. When the
        // window is moved or resized, send the current position and size to the UI (the UI saves
        // them to settings.json). Do not save on a close request (it also arrives when canceled;
        // the UI saves before finish_quit).
        .on_window_event(|window, event| match event {
            tauri::WindowEvent::CloseRequested { api, .. } => {
                api.prevent_close();
                request_quit(window.app_handle());
            }
            tauri::WindowEvent::Moved(_) | tauri::WindowEvent::Resized(_) => {
                window_placement_changed(window);
            }
            _ => {}
        })
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_clipboard_manager::init())
        .plugin(tauri_plugin_notification::init())
        .manage(Connections::default())
        .manage(QuitGate::default())
        .manage(WindowPlacement::default())
        .manage(RestoreKeyState::default())
        .manage(launch::Launches::default())
        .manage(log)
        // When the UI is reloaded (a Vite reload during development, F5 on Windows and so on), stop
        // what the previous screen opened. Also remove the close request subscription, and exit
        // without asking until the reloaded screen subscribes again.
        .on_page_load(|webview, payload| {
            if matches!(payload.event(), tauri::webview::PageLoadEvent::Started) {
                webview.state::<Connections>().disconnect_all();
                webview.state::<QuitGate>().0.lock().unwrap().clear();
                webview.state::<WindowPlacement>().0.lock().unwrap().watcher = None;
            }
        })
        .setup(|app| {
            launch::receive(app.handle(), &std::env::args().collect::<Vec<_>>());
            if let Ok(directory) = app.path().app_cache_dir() {
                os_terminal::init(&directory);
            }
            // If it cannot be created, only sending is unavailable. The app still starts.
            if let Ok(directory) = app.path().app_cache_dir()
                && let Ok(workspace) = Workspace::open(&directory.join("transfers"))
            {
                let _ = app.state::<Connections>().workspace.set(workspace);
            }
            // If the location cannot be obtained, just do not record. The app still starts.
            if let Ok(directory) = app.path().app_log_dir()
                && std::fs::create_dir_all(&directory).is_ok()
            {
                record_panics(directory.join(about::PANIC_LOG));
            }
            // So that the verification key does not travel with settings.json (app_config_dir)
            // through sync or backup, put it in the Keychain on macOS and in app_local_data_dir,
            // which stays on the machine, on other OSes. If it cannot be read or created, the app
            // starts, only without connecting automatically.
            #[cfg(target_os = "macos")]
            let key = load_keychain_restore_key(&app.config().identifier);
            #[cfg(not(target_os = "macos"))]
            let key = app
                .path()
                .app_local_data_dir()
                .ok()
                .and_then(|directory| load_restore_key(&directory.join(RESTORE_KEY_FILE)));
            if let Some(key) = key {
                let _ = app.state::<RestoreKeyState>().0.set(key);
            }
            // Even if the UI cannot call show_window (loading stalled, crashed with an exception),
            // the window must appear.
            let handle = app.handle().clone();
            tauri::async_runtime::spawn(async move {
                tokio::time::sleep(WINDOW_SHOW_FALLBACK).await;
                show_hidden_main_window(&handle);
            });
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            about::app_report,
            updates::latest_release,
            updates::startup_release,
            list_contexts,
            list_restored_contexts,
            list_folder_contexts,
            list_aws_profiles,
            connect_cluster,
            cancel_attempt,
            wait_until_reachable,
            disconnect_cluster,
            access::set_write_access,
            watch_write_access,
            unwatch_write_access,
            reconnect_cluster,
            watch_unauthorized,
            unwatch_unauthorized,
            watch_throttled,
            unwatch_throttled,
            list_resources,
            list_page,
            watch_resources,
            stop_watch,
            notify::notify,
            waiting::wait_for_done,
            cluster_watch::watch_cluster,
            list_api_resources,
            list_kinds,
            list_namespaces,
            pod_metrics,
            pod_resource_usage,
            cluster_map,
            get_resource,
            read_log_tail,
            read::read_objects,
            read::read_object,
            openapi::read_schema,
            kueue::kueue_pending_workloads,
            examples::field_examples,
            helm::helm_chart,
            helm::helm_compare,
            helm::helm_release,
            references::check_secret,
            references::read_secret,
            revisions::roll_back,
            app_metrics::pod_app_metrics,
            app_metrics::prometheus_range,
            app_metrics::gpu_usage,
            run::measure_container,
            run::run_in_pod,
            run::pod_disk_usage,
            eviction::evict_pod,
            subresource::has_subresource,
            reviews::who_am_i,
            reviews::own_rules,
            reviews::review_access,
            certificate::summarize_certificate,
            certificate::read_certificate,
            data_files::read_data_files,
            apply_manifest,
            stream_logs,
            stop_logs,
            open_terminal,
            terminal_input,
            resize_terminal,
            close_terminal,
            change::change_object,
            change::delete_object,
            connection_test::test_connection,
            route_test::test_route,
            relay::create_relay,
            temporary_pod::create_temporary_pod,
            temporary_pod::release_temporary_pod,
            start_port_forward,
            stop_port_forward,
            watch_port_forwards,
            unwatch_port_forwards,
            mcp::start_mcp_server,
            mcp::stop_mcp_server,
            check_upload,
            upload_to_pod,
            download_from_pod,
            list_container_folder,
            save_logs,
            save_evidence,
            cancel_transfer,
            watch_operations,
            unwatch_operations,
            read_settings,
            write_settings,
            reset_settings,
            settings_file_path,
            show_window,
            restore_window,
            watch_window_placement,
            unwatch_window_placement,
            desktop_os,
            launch::take_launches,
            os_terminal::terminal_apps,
            os_terminal::open_in_terminal,
            wsl::can_read_wsl,
            wsl::list_wsl_distributions,
            can_hide_console_windows,
            set_hide_console_windows,
            watch_quit_requests,
            unwatch_quit_requests,
            acknowledge_quit_request,
            finish_quit
        ])
        .build(tauri::generate_context!())
        .expect("error while running tauri application")
        .run(|app, event| {
            if let tauri::RunEvent::Exit = event {
                app.state::<Connections>().shutdown();
                os_terminal::clean_up();
            }
        });
}

#[cfg(test)]
mod tests {
    use kube::api::DeleteParams;
    use kube::core::Request;
    use serde_json::json;

    use super::*;

    /// A close request subscription that counts how many times it was sent. If sends is false, it
    /// cannot send.
    fn counting_quit_watcher(sends: bool) -> (QuitWatcher, Arc<AtomicU64>) {
        let count = Arc::new(AtomicU64::new(0));
        let counted = count.clone();
        let watcher: QuitWatcher = Box::new(move || {
            counted.fetch_add(1, Ordering::SeqCst);
            sends
        });
        (watcher, count)
    }

    // The Windows branch (which writes the variable) cannot be run in the Linux container.
    #[cfg(not(windows))]
    #[test]
    fn outside_windows_the_console_window_cannot_be_hidden_and_toggling_changes_no_env_var() {
        assert!(!can_hide_console_windows());
        let before = std::env::var_os("KUBE_RS_UNSTABLE_CREATE_NO_WINDOW");
        set_hide_console_windows(true);
        assert_eq!(
            std::env::var_os("KUBE_RS_UNSTABLE_CREATE_NO_WINDOW"),
            before
        );
    }

    #[test]
    fn close_request_exits_without_asking_when_there_is_no_subscription() {
        let mut requests = QuitRequests::default();
        assert!(requests.request(std::time::Instant::now()));
    }

    #[test]
    fn close_request_asks_the_ui_when_subscribed_and_asks_again_as_long_as_it_answers() {
        let mut requests = QuitRequests::default();
        let (watcher, count) = counting_quit_watcher(true);
        requests.watch(1, watcher);
        let start = std::time::Instant::now();

        assert!(!requests.request(start));
        requests.acknowledge();
        // If there was an answer, ask again even for a request after the grace period.
        assert!(!requests.request(start + UNANSWERED_QUIT_GRACE * 2));
        assert_eq!(count.load(Ordering::SeqCst), 2);
    }

    #[test]
    fn the_next_request_after_the_grace_period_without_an_answer_exits_without_asking() {
        let mut requests = QuitRequests::default();
        let (watcher, count) = counting_quit_watcher(true);
        requests.watch(1, watcher);
        let start = std::time::Instant::now();
        let second = std::time::Duration::from_secs(1);

        assert!(!requests.request(start));
        // However many times it is pressed while waiting for an answer, time is counted from the
        // first request.
        assert!(!requests.request(start + second * 3));
        assert!(!requests.request(start + second * 4));
        assert!(requests.request(start + UNANSWERED_QUIT_GRACE));
        assert_eq!(count.load(Ordering::SeqCst), 3);
    }

    #[test]
    fn if_the_close_request_cannot_be_sent_drops_the_subscription_and_exits() {
        let mut requests = QuitRequests::default();
        let (watcher, _) = counting_quit_watcher(false);
        requests.watch(1, watcher);

        assert!(requests.request(std::time::Instant::now()));
        assert!(requests.watcher.is_none());
    }

    #[test]
    fn ending_an_old_subscription_keeps_the_current_one_and_a_reload_removes_it() {
        let mut requests = QuitRequests::default();
        let (first, _) = counting_quit_watcher(true);
        let (second, count) = counting_quit_watcher(true);
        // With StrictMode remounting, the signal ending the old subscription arrives after the new
        // subscription.
        requests.watch(1, first);
        requests.watch(2, second);
        requests.unwatch(1);
        assert!(!requests.request(std::time::Instant::now()));
        assert_eq!(count.load(Ordering::SeqCst), 1);

        // Removed when the UI starts loading. Exit without asking until the reloaded screen
        // subscribes again.
        requests.clear();
        assert!(requests.request(std::time::Instant::now()));
    }

    #[test]
    fn a_new_subscription_does_not_inherit_the_previous_pending_answer() {
        let mut requests = QuitRequests::default();
        let (first, _) = counting_quit_watcher(true);
        let (second, _) = counting_quit_watcher(true);
        let start = std::time::Instant::now();
        requests.watch(1, first);
        assert!(!requests.request(start));
        requests.watch(2, second);

        assert!(!requests.request(start + UNANSWERED_QUIT_GRACE));
    }

    #[test]
    fn shape_of_the_connection_sent_to_the_ui() {
        let version = || cluster::ServerVersion {
            git_version: "v1.33.4-gke.1".into(),
            major: "1".into(),
            minor: "33+".into(),
        };
        let connection = ClusterConnection {
            id: "1".into(),
            context: "dev".into(),
            server: "https://k3s:6443".into(),
            namespace: Some("team-a".into()),
            version: version(),
            certificate: Some(ClientCertificate::Read {
                not_before: "2026-01-01T00:00:00Z".into(),
                not_after: "2027-01-01T00:00:00Z".into(),
            }),
        };
        assert_eq!(
            serde_json::to_value(connection).unwrap(),
            json!({
                "id": "1", "context": "dev", "server": "https://k3s:6443", "namespace": "team-a",
                "version": { "gitVersion": "v1.33.4-gke.1", "major": "1", "minor": "33+" },
                "certificate": {
                    "kind": "read",
                    "notBefore": "2026-01-01T00:00:00Z",
                    "notAfter": "2027-01-01T00:00:00Z",
                },
            })
        );
        // If the context has no namespace, send null.
        let connection = ClusterConnection {
            id: "2".into(),
            context: "dev".into(),
            server: "https://k3s:6443".into(),
            namespace: None,
            version: version(),
            certificate: None,
        };
        assert_eq!(
            serde_json::to_value(&connection).unwrap()["namespace"],
            Value::Null
        );
        // The result of connect_cluster is told apart by kind.
        assert_eq!(
            serde_json::to_value(ConnectOutcome::Connected {
                connection: Box::new(connection),
                fingerprint: Some("ab12".into()),
            })
            .unwrap(),
            json!({
                "kind": "connected",
                "connection": { "id": "2", "context": "dev", "server": "https://k3s:6443", "namespace": null,
                    "version": { "gitVersion": "v1.33.4-gke.1", "major": "1", "minor": "33+" }, "certificate": null },
                "fingerprint": "ab12",
            })
        );
        assert_eq!(
            serde_json::to_value(ConnectOutcome::Changed).unwrap(),
            json!({ "kind": "changed" })
        );
    }

    #[test]
    fn upload_recheck_refuses_when_readonly_or_there_is_no_connection() {
        tauri::async_runtime::block_on(async {
            let connections = with_workspace();
            let client =
                kube::Client::try_from(kube::Config::new("http://127.0.0.1:1".parse().unwrap()))
                    .unwrap();
            connections.insert("1", client, true);
            let writable = writable_check(
                connections.clients.clone(),
                "1".to_owned(),
                Destination::Namespace("shop".into()),
            );
            assert!(writable().is_err());
            connections.set_read_only("1", false).unwrap();
            assert_eq!(writable(), Ok(()));
            disconnect(&connections, "1");
            assert!(writable().is_err());
        });
    }

    /// A connection added in tests. The values for retrying are placeholders for tests that do not
    /// use them.
    pub(crate) fn connection(client: kube::Client, read_only: bool) -> Connection {
        Connection {
            client,
            access: if read_only {
                WriteAccess::ReadOnly
            } else {
                writable_everywhere()
            },
            origin: ConnectionOrigin {
                source: KubeconfigSource::Default,
                context: "dev".into(),
                command_digest: None,
                aws_profile: None,
                server: "http://127.0.0.1:1".into(),
                target_settings: Default::default(),
                default_namespace: "default".into(),
            },
            unauthorized: Arc::default(),
            sign_in: SignIn::new(|| {}),
            schemas: Arc::default(),
        }
    }

    /// Writable over everything with no expiry.
    pub(crate) fn writable_everywhere() -> WriteAccess {
        WriteAccess::Writable {
            scope: access::WriteScope::All,
            until: None,
        }
    }

    impl Connections {
        /// Makes it Read-only, or Writable over everything with no expiry.
        pub(crate) fn set_read_only(&self, id: &str, read_only: bool) -> Result<(), String> {
            let access = match read_only {
                true => WriteAccess::ReadOnly,
                false => writable_everywhere(),
            };
            let table = self.clients.lock().unwrap();
            let seen = table.connections.get(id);
            let seen = seen.map_or(WriteAccess::ReadOnly, |connection| {
                connection.access.clone()
            });
            drop(table);
            self.set_access(id, access, &seen)
        }

        /// Adds a connection. read_only is the initial readonly value of the connection.
        pub(crate) fn insert(&self, id: &str, client: kube::Client, read_only: bool) {
            self.clients
                .lock()
                .unwrap()
                .connections
                .insert(id.to_owned(), connection(client, read_only));
        }
    }

    #[test]
    fn a_client_for_changes_is_unavailable_while_the_connection_is_readonly() {
        tauri::async_runtime::block_on(async {
            let connections = Connections::default();

            // A connection not in the table is refused whether or not it is readonly. The body of
            // the apply command goes through the same check.
            let missing = connections
                .writable_client("1", &Destination::Cluster)
                .err()
                .unwrap();
            assert!(missing.contains("connection not found"), "{missing}");
            let missing = apply_with(
                &connections,
                "1",
                &json!({}),
                ApplyMode::Create,
                false,
                None,
            )
            .await
            .unwrap_err();
            assert!(missing.contains("connection not found"), "{missing}");

            // A connection added as readonly is refused.
            let (connections, _) = connections_to(false);
            let refused = connections
                .writable_client("1", &Destination::Cluster)
                .err()
                .unwrap();
            assert!(refused.contains("read-only"), "{refused}");
            // Even if the UI holds a draft, create, replace and validation-only requests (dry-run)
            // are all refused.
            for mode in [ApplyMode::Create, ApplyMode::Update] {
                for dry_run in [false, true] {
                    let refused = apply_with(&connections, "1", &json!({}), mode, dry_run, None)
                        .await
                        .unwrap_err();
                    assert!(refused.contains("read-only"), "{refused}");
                }
            }
            assert!(connections.writable("1", &Destination::Cluster).is_err());

            // Once made Writable, it passes.
            connections.set_read_only("1", false).unwrap();
            assert!(
                connections
                    .writable_client("1", &Destination::Cluster)
                    .is_ok()
            );
            assert!(connections.writable("1", &Destination::Cluster).is_ok());
        });
    }

    #[test]
    fn readonly_decided_when_adding_a_connection_applies_to_change_checks() {
        tauri::async_runtime::block_on(async {
            let (connections, _) = connections_to(false);
            let client = connections.client("1").unwrap();
            let generation = connections.generation.load(Ordering::SeqCst);
            let read_only = connections
                .admit(
                    generation,
                    connections.new_connection_id(),
                    connection(client.clone(), true),
                )
                .unwrap();
            let writable = connections
                .admit(
                    generation,
                    connections.new_connection_id(),
                    connection(client, false),
                )
                .unwrap();

            let refused = connections
                .writable_client(&read_only, &Destination::Cluster)
                .err()
                .unwrap();
            assert!(refused.contains("read-only"), "{refused}");
            assert!(
                connections
                    .writable_client(&writable, &Destination::Cluster)
                    .is_ok()
            );
        });
    }

    #[test]
    fn readonly_of_a_connection_not_in_the_table_cannot_be_changed() {
        let connections = Connections::default();
        let missing = connections.set_read_only("1", true).unwrap_err();
        assert!(missing.contains("connection not found"), "{missing}");
        let missing = connections.set_read_only("1", false).unwrap_err();
        assert!(missing.contains("connection not found"), "{missing}");
    }

    /// A Client identifiable by its default namespace. Sends no requests.
    pub(crate) fn client_in(namespace: &str) -> kube::Client {
        let mut config = kube::Config::new("http://127.0.0.1:1".parse().unwrap());
        config.default_namespace = namespace.to_owned();
        kube::Client::try_from(config).unwrap()
    }

    /// Subscription to auth flags. Accumulates the lists that arrive.
    fn collect_unauthorized(connections: &Connections) -> Arc<Mutex<Vec<Vec<CredentialProblem>>>> {
        let received = Arc::new(Mutex::new(Vec::new()));
        let collected = received.clone();
        connections.watch_unauthorized(
            7,
            Box::new(move |problems| {
                collected.lock().unwrap().push(problems.to_vec());
                true
            }),
        );
        received
    }

    /// A list with only the 401 flags set.
    fn rejected(ids: &[&str]) -> Vec<CredentialProblem> {
        ids.iter()
            .map(|id| CredentialProblem {
                connection_id: (*id).to_owned(),
                kind: ProblemKind::Rejected,
            })
            .collect()
    }

    /// The status code function of the connection's current Client.
    fn status_of(connections: &Connections, id: &str) -> StatusFn {
        let flag = connections.clients.lock().unwrap().connections[id]
            .unauthorized
            .clone();
        unauthorized_status(Arc::downgrade(&connections.clients), flag)
    }

    #[test]
    fn auth_flag_sets_on_401_clears_below_500_stays_on_500_up_and_sends_only_on_change() {
        tauri::async_runtime::block_on(async {
            let connections = Connections::default();
            connections.insert("1", client_in("a"), true);
            connections.insert("2", client_in("b"), true);
            let received = collect_unauthorized(&connections);
            let on_status = status_of(&connections, "1");
            let other = status_of(&connections, "2");

            on_status(401);
            on_status(401);
            on_status(503);
            other(401);
            on_status(200);
            on_status(401);
            on_status(403);
            other(404);
            let ids = rejected;
            assert_eq!(
                *received.lock().unwrap(),
                vec![
                    ids(&[]),
                    ids(&["1"]),
                    ids(&["1", "2"]),
                    ids(&["2"]),
                    ids(&["1", "2"]),
                    ids(&["2"]),
                    ids(&[]),
                ]
            );

            // Removing a flagged connection removes it from the list.
            on_status(401);
            disconnect(&connections, "1");
            assert_eq!(received.lock().unwrap()[7..], [ids(&["1"]), ids(&[])]);

            // A UI reload ends the subscription.
            connections.disconnect_all();
            assert!(
                connections
                    .clients
                    .lock()
                    .unwrap()
                    .unauthorized_watchers
                    .is_empty()
            );
        });
    }

    #[test]
    fn reconnect_keeps_connection_id_and_readonly_and_replaces_client_auth_flag_and_forward_clients()
     {
        tauri::async_runtime::block_on(async {
            let connections = Connections::default();
            connections.insert("1", client_in("old"), false);
            connections.insert("2", client_in("old"), false);
            for (id, connection_id) in [(10, "1"), (11, "2")] {
                connections.port_forwards.insert_idle(
                    PortForward {
                        id,
                        connection_id: connection_id.into(),
                        namespace: "default".into(),
                        target: forward_target("/Pod", "web"),
                        pod: Some("web".into()),
                        port: 80,
                        local_port: 8080 + id as u16,
                        tcp_connections: 0,
                        error: None,
                        failures: 0,
                        last_failure: None,
                    },
                    client_in("old"),
                );
            }
            let received = collect_unauthorized(&connections);
            let before = status_of(&connections, "1");
            before(401);
            let (_, schemas) = connections.schemas("1").unwrap();

            let reconnected = reconnect_with(&connections, "1", |origin, _| async move {
                assert_eq!(origin.context, "dev");
                Ok(client_in("new"))
            })
            .await;

            assert_eq!(reconnected, Ok(()));
            assert_eq!(connections.client("1").unwrap().default_namespace(), "new");
            // Read definitions are not carried over, and are read again.
            assert!(!Arc::ptr_eq(&schemas, &connections.schemas("1").unwrap().1));
            assert!(connections.writable("1", &Destination::Cluster).is_ok());
            assert_eq!(
                *received.lock().unwrap(),
                vec![vec![], rejected(&["1"]), vec![]]
            );
            // A Client from before the replacement receiving a 401 does not flag the new
            // connection.
            before(401);
            assert_eq!(received.lock().unwrap().len(), 3);
            // Only the forwards of that connection switch to the table's current Client.
            let forward_client = |id| connections.port_forwards.client_namespace(id);
            assert_eq!(forward_client(10).as_deref(), Some("new"));
            assert_eq!(forward_client(11).as_deref(), Some("old"));
            connections.port_forwards.stop(10);
            connections.port_forwards.stop(11);
        });
    }

    #[test]
    fn busy_notice_sends_the_connection_id_on_each_refusal_but_not_while_connecting_or_after_close()
    {
        tauri::async_runtime::block_on(async {
            let connections = Connections::default();
            let received = Arc::new(Mutex::new(Vec::new()));
            let collected = received.clone();
            connections.watch_throttled(
                7,
                Box::new(move |id| {
                    collected.lock().unwrap().push(id.to_owned());
                    true
                }),
            );
            let id = connections.new_connection_id();
            let (_, hooks) = auth_state(&connections.clients, &id);
            // The ID attached to the Operation Log is also that of the same connection.
            assert_eq!(hooks.connection_id, id);
            (hooks.on_throttled)();
            let generation = connections.generation.load(Ordering::SeqCst);
            let added = connection(client_in("a"), true);
            assert_eq!(
                connections.admit(generation, id.clone(), added),
                Some(id.clone())
            );
            (hooks.on_throttled)();
            (hooks.on_throttled)();
            disconnect(&connections, &id);
            (hooks.on_throttled)();
            assert_eq!(*received.lock().unwrap(), [id.clone(), id]);

            // Not sent to an ended subscription or to subscriptions from before the UI reload.
            connections.insert("1", client_in("a"), true);
            connections.unwatch_throttled(7);
            connections.watch_throttled(8, Box::new(|_| panic!("should never send")));
            let (_, hooks) = auth_state(&connections.clients, "1");
            connections.disconnect_all();
            connections.insert("1", client_in("a"), true);
            (hooks.on_throttled)();
            assert_eq!(received.lock().unwrap().len(), 2);
        });
    }

    #[test]
    fn auth_stop_flag_resends_on_reason_change_beats_401_and_sends_early_flags_on_add() {
        tauri::async_runtime::block_on(async {
            let connections = Connections::default();
            let received = collect_unauthorized(&connections);
            let (unauthorized, hooks) = auth_state(&connections.clients, "1");
            // Even if it stops before being added to the table, there is no connection to send.
            hooks.sign_in.set(Some("timed out".to_owned().into()));
            assert_eq!(received.lock().unwrap().len(), 1);
            let generation = connections.generation.load(Ordering::SeqCst);
            let id = connections
                .admit(
                    generation,
                    connections.new_connection_id(),
                    Connection {
                        unauthorized,
                        sign_in: hooks.sign_in.clone(),
                        ..connection(client_in("a"), true)
                    },
                )
                .unwrap();
            let required = |reason: &str| {
                vec![CredentialProblem {
                    connection_id: id.clone(),
                    kind: ProblemKind::SignInRequired {
                        reason: reason.to_owned(),
                    },
                }]
            };
            // A 401 while stopped does not change the list.
            (hooks.on_status)(401);
            hooks.sign_in.set(Some("exit status: 3".to_owned().into()));
            hooks.sign_in.set(Some("exit status: 3".to_owned().into()));
            // Once lifted, it goes back to the remaining 401 flag and wakes the follows waiting
            // between retries.
            let renewal = hooks.sign_in.renewal();
            hooks.sign_in.set(None);
            assert!(renewal.has_changed().unwrap());
            assert_eq!(
                received.lock().unwrap()[1..],
                [
                    required("timed out"),
                    required("exit status: 3"),
                    rejected(&[&id])
                ]
            );
            // The form sent to the UI.
            assert_eq!(
                serde_json::to_value(required("why")).unwrap(),
                json!([{ "connectionId": id, "kind": "signInRequired", "reason": "why" }])
            );
            assert_eq!(
                serde_json::to_value(rejected(&["2"])).unwrap(),
                json!([{ "connectionId": "2", "kind": "rejected" }])
            );
        });
    }

    #[test]
    fn reconnect_lifts_the_stop_and_a_stopping_previous_client_does_not_flag_the_new_connection() {
        tauri::async_runtime::block_on(async {
            let connections = Connections::default();
            connections.insert("1", client_in("old"), true);
            let before = Arc::new(Mutex::new(None));
            for reason in ["first", "second"] {
                let hold = before.clone();
                reconnect_with(&connections, "1", |_, hooks| async move {
                    *hold.lock().unwrap() = Some(hooks.sign_in);
                    Ok(client_in("new"))
                })
                .await
                .unwrap();
                assert_eq!(
                    connections.clients.lock().unwrap().credential_problems(),
                    []
                );
                let sign_in = before.lock().unwrap().clone().unwrap();
                sign_in.set(Some(reason.to_owned().into()));
                assert_eq!(
                    connections
                        .clients
                        .lock()
                        .unwrap()
                        .credential_problems()
                        .len(),
                    1
                );
            }
            // After recreating, the previous Client stops for a different reason.
            let old = before.lock().unwrap().clone().unwrap();
            let renewal = old.renewal();
            reconnect_with(&connections, "1", |_, _| async { Ok(client_in("new")) })
                .await
                .unwrap();
            // Wake the follows waiting on the previous Client.
            assert!(renewal.has_changed().unwrap());
            old.set(Some("late".to_owned().into()));
            assert_eq!(
                connections.clients.lock().unwrap().credential_problems(),
                []
            );
        });
    }

    // If a follow kept holding the Client it started with, commands for the previous Client would
    // run extra times, or it would stay stopped.
    #[cfg(unix)]
    #[test]
    fn auth_failure_during_log_follow_does_not_loop_and_each_reconnect_runs_once_and_resumes() {
        use sign_in::tests::{ApiServer, Plugin, until};

        const POD: &str = r#"{"apiVersion":"v1","kind":"Pod","metadata":{"name":"web"},"spec":{"containers":[{"name":"app"}]},
            "status":{"phase":"Running","containerStatuses":[{"name":"app","image":"","imageID":"","ready":true,"restartCount":0,
            "containerID":"c1","state":{"running":{"startedAt":"2026-01-01T00:00:00Z"}}}]}}"#;
        tauri::async_runtime::block_on(async {
            let opened = AtomicU64::new(0);
            let server = ApiServer::start(move |target| {
                if target.contains("/log") {
                    // Returns new lines every time it is opened. If no continuation arrives, the
                    // interval until retrying keeps growing.
                    let second = opened.fetch_add(1, Ordering::SeqCst) + 1;
                    return (
                        200,
                        format!("2026-01-01T00:00:{second:02}.000000000Z hello\n"),
                    );
                }
                let body = if target.contains("/version") {
                    r#"{"major":"1","minor":"37+","gitVersion":"v1.37.3+k3s1","gitCommit":"","gitTreeState":"","buildDate":"","goVersion":"","compiler":"","platform":""}"#
                } else {
                    POD
                };
                (200, body.to_owned())
            });
            let plugin = Plugin::new();
            let source = KubeconfigSource::Text {
                text: plugin.kubeconfig(json!({ "server": server.url })),
            };
            let log = Arc::new(OperationLog::default());
            let shown = cluster::list_contexts(&source, &log, None)
                .unwrap()
                .contexts
                .remove(0);
            let proof = cluster::ConnectProof::Shown {
                definition_digest: shown.definition_digest.unwrap(),
            };
            let connections = Connections::default();
            plugin.answer_expired("one");
            let (unauthorized, hooks) = auth_state(&connections.clients, "1");
            let sign_in = hooks.sign_in.clone();
            let cluster::Connected {
                client,
                origin,
                version,
                ..
            } = cluster::connect_shown(&source, "c", &proof, None, None, Some(hooks), &log)
                .await
                .unwrap();
            // The version used is the value read for the check, as is.
            assert_eq!(
                (version.git_version.as_str(), version.minor.as_str()),
                ("v1.37.3+k3s1", "37+")
            );
            let id = connections
                .admit(
                    0,
                    "1".into(),
                    Connection {
                        client,
                        access: WriteAccess::ReadOnly,
                        origin,
                        unauthorized,
                        sign_in,
                        schemas: Arc::default(),
                    },
                )
                .unwrap();
            let events = Arc::new(Mutex::new(Vec::new()));
            let sent = events.clone();
            start_logs(
                &connections,
                id.clone(),
                "default".into(),
                "web".into(),
                None,
                None,
                LogRead::Follow,
                Channel::new(move |body| {
                    if let InvokeResponseBody::Json(event) = body {
                        sent.lock().unwrap().push(event);
                    }
                    Ok(())
                }),
            )
            .unwrap();
            let count = |kind: &str| {
                let kind = format!("\"kind\":\"{kind}\"");
                let events = events.lock().unwrap();
                events.iter().filter(|event| event.contains(&kind)).count()
            };
            until("the follow has started", || count("lines") > 0).await;

            for last in [false, true] {
                plugin.fail();
                let stopped = || {
                    !connections
                        .clients
                        .lock()
                        .unwrap()
                        .credential_problems()
                        .is_empty()
                };
                until("it has stopped", stopped).await;
                let (runs, tries) = (plugin.runs(), count("reconnecting"));
                // The follow keeps retrying, but the command does not run.
                until("the follow retries", || count("reconnecting") > tries).await;
                assert_eq!(plugin.runs(), runs);

                if last {
                    plugin.answer("two");
                } else {
                    plugin.answer_expired("two");
                }
                let log = log.clone();
                let resumed = count("resumed");
                reconnect_with(&connections, &id, |origin, hooks| async move {
                    let made = cluster::reconnect(&origin, Some(hooks), &log).await;
                    made.map(|(client, _, _)| client)
                })
                .await
                .unwrap();
                until("the follow has recovered", || count("resumed") > resumed).await;
                if last {
                    assert_eq!(plugin.runs(), runs + 1);
                }
            }
            assert_eq!(count("end"), 0);
            // Disconnecting also ends the follow.
            disconnect(&connections, &id);
            assert!(connections.log_streams.lock().unwrap().is_empty());
        });
    }

    #[test]
    fn disconnecting_during_a_reconnect_fails_without_plugging_in_the_new_client() {
        tauri::async_runtime::block_on(async {
            let connections = Connections::default();
            connections.insert("1", client_in("old"), true);
            let reconnected = reconnect_with(&connections, "1", |_, _| {
                disconnect(&connections, "1");
                async { Ok(client_in("new")) }
            })
            .await;
            assert_eq!(
                reconnected,
                Err("connection was closed; reopen the tab".into())
            );
            assert!(connections.client("1").is_err());
        });
    }

    #[test]
    fn a_connection_not_in_the_table_is_not_reconnected_and_a_failed_client_replaces_nothing() {
        tauri::async_runtime::block_on(async {
            let connections = Connections::default();
            let called = AtomicBool::new(false);
            let missing = reconnect_with(&connections, "1", |_, _| {
                called.store(true, Ordering::SeqCst);
                async { Err("unreachable".into()) }
            })
            .await;
            assert_eq!(missing, Err(CONNECTION_NOT_FOUND.into()));
            assert!(!called.load(Ordering::SeqCst));

            connections.insert("1", client_in("old"), true);
            let failed = reconnect_with(&connections, "1", |_, _| async {
                Err("The context dev is no longer in the kubeconfig".into())
            })
            .await;
            assert!(failed.is_err());
            assert_eq!(connections.client("1").unwrap().default_namespace(), "old");
        });
    }

    #[test]
    fn readonly_table_subscription_sends_the_current_table_at_once_and_the_whole_on_each_change() {
        tauri::async_runtime::block_on(async {
            let (connections, _) = connections_to(false);
            let client = connections.client("1").unwrap();
            let received = Arc::new(Mutex::new(Vec::<HashMap<String, WriteAccess>>::new()));
            let collected = received.clone();
            connections.watch_access(
                7,
                Box::new(move |states| {
                    collected.lock().unwrap().push(states.clone());
                    true
                }),
            );
            let states = |entries: &[(&str, bool)]| -> HashMap<String, WriteAccess> {
                entries
                    .iter()
                    .map(|(id, read_only)| {
                        let access = match read_only {
                            true => WriteAccess::ReadOnly,
                            false => writable_everywhere(),
                        };
                        ((*id).to_owned(), access)
                    })
                    .collect()
            };

            // Add, change, change to the same value (not sent), disconnect.
            let generation = connections.generation.load(Ordering::SeqCst);
            let added = connections
                .admit(
                    generation,
                    connections.new_connection_id(),
                    connection(client, false),
                )
                .unwrap();
            connections.set_read_only("1", false).unwrap();
            connections.set_read_only("1", false).unwrap();
            disconnect(&connections, &added);
            // Disconnecting a missing connection sends nothing.
            disconnect(&connections, &added);
            assert_eq!(
                *received.lock().unwrap(),
                vec![
                    states(&[("1", true)]),
                    states(&[("1", true), (&added, false)]),
                    states(&[("1", false), (&added, false)]),
                    states(&[("1", false)]),
                ]
            );

            // Nothing is sent after ending.
            connections.unwatch_access(7);
            connections.set_read_only("1", true).unwrap();
            assert_eq!(received.lock().unwrap().len(), 4);
        });
    }

    #[test]
    fn removes_readonly_subscribers_that_could_not_be_sent_to() {
        tauri::async_runtime::block_on(async {
            let (connections, _) = connections_to(false);
            let calls = Arc::new(Mutex::new(0));
            let counted = calls.clone();
            // The first table could be sent, but not later ones.
            connections.watch_access(
                7,
                Box::new(move |_| {
                    let mut calls = counted.lock().unwrap();
                    *calls += 1;
                    *calls == 1
                }),
            );
            connections.set_read_only("1", false).unwrap();
            connections.set_read_only("1", true).unwrap();
            assert_eq!(*calls.lock().unwrap(), 2);
            assert!(
                connections
                    .clients
                    .lock()
                    .unwrap()
                    .access_watchers
                    .is_empty()
            );
        });
    }

    #[test]
    fn cannot_open_a_terminal_while_readonly() {
        tauri::async_runtime::block_on(async {
            let (connections, _) = connections_to(false);
            let refused = start_terminal(
                &connections,
                "1".into(),
                "default".into(),
                "web".into(),
                "app".into(),
                TerminalMode::Shell,
                (80, 24),
                Channel::new(|_| Ok(())),
            )
            .unwrap_err();
            assert!(refused.contains("read-only"), "{refused}");
            assert!(connections.terminals.lock().unwrap().is_empty());
        });
    }

    #[test]
    fn cannot_open_a_terminal_with_an_invalid_namespace_or_pod_name() {
        // Creating a kube Client requires an async runtime.
        tauri::async_runtime::block_on(async {
            let (connections, _) = connections_to(false);
            connections.set_read_only("1", false).unwrap();
            for (namespace, pod) in [
                ("", "web"),
                ("default", ""),
                ("default", ".."),
                ("default", "web/exec"),
                ("default", "web?command=sh"),
                ("a#b", "web"),
            ] {
                let refused = start_terminal(
                    &connections,
                    "1".into(),
                    namespace.into(),
                    pod.into(),
                    "app".into(),
                    TerminalMode::Shell,
                    (80, 24),
                    Channel::new(|_| Ok(())),
                )
                .unwrap_err();
                assert!(refused.contains("invalid name"), "{refused}");
                assert!(connections.terminals.lock().unwrap().is_empty());
            }
        });
    }

    #[test]
    fn making_readonly_closes_open_terminals_and_reports_the_reason_once() {
        tauri::async_runtime::block_on(async {
            // The target only accepts and does not respond. The terminal stays in the middle of
            // connecting.
            let silent = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
            let url = format!("http://{}", silent.local_addr().unwrap());
            let client = kube::Client::try_from(kube::Config::new(url.parse().unwrap())).unwrap();
            let connections = Connections::default();
            connections.insert("1", client, true);
            connections.set_read_only("1", false).unwrap();
            let received = Arc::new(Mutex::new(Vec::<String>::new()));
            let collected = received.clone();
            start_terminal(
                &connections,
                "1".into(),
                "default".into(),
                "web".into(),
                "app".into(),
                TerminalMode::Shell,
                (80, 24),
                Channel::new(move |body| {
                    // Output arrives as bytes. Put it in the same list so that any mixing is not
                    // overlooked.
                    collected.lock().unwrap().push(match body {
                        InvokeResponseBody::Json(json) => json,
                        InvokeResponseBody::Raw(bytes) => format!("raw {bytes:?}"),
                    });
                    Ok(())
                }),
            )
            .unwrap();

            connections.set_read_only("1", true).unwrap();
            assert!(connections.terminals.lock().unwrap().is_empty());
            // The End with a reason arrives the moment it is closed. The mechanism that suppresses
            // the End the task sends later is covered by the test that checks how the task sends
            // after closing.
            let received = received.lock().unwrap();
            assert_eq!(received.len(), 1, "{received:?}");
            assert!(
                received[0].contains("read-only mode was turned on"),
                "{received:?}"
            );
        });
    }

    #[test]
    fn making_readonly_cuts_off_a_connecting_debug_without_the_grace_period() {
        tauri::async_runtime::block_on(async {
            // The target only accepts and does not respond. It stays waiting for the response to
            // the request that adds the container.
            let (connections, _silent) = connections_to(true);
            connections.set_read_only("1", false).unwrap();
            let (channel, received) = collecting::<InvokeResponseBody>();
            let id = start_terminal(
                &connections,
                "1".into(),
                "default".into(),
                "web".into(),
                "app".into(),
                TerminalMode::debug("busybox"),
                (80, 24),
                channel,
            )
            .unwrap();
            let events = Arc::downgrade(&connections.terminals.lock().unwrap()[&id].events);

            connections.set_read_only("1", true).unwrap();
            // The cut-off task lets go of the notice sender it held.
            wait_until(|| events.upgrade().is_none()).await;
            let received = received.lock().unwrap();
            assert_eq!(
                received.last(),
                Some(
                    &json!({ "kind": "end", "error": "read-only mode was turned on", "exited": false })
                ),
                "{received:?}"
            );
        });
    }

    #[test]
    fn disconnecting_closes_only_that_connection_terminals() {
        tauri::async_runtime::block_on(async {
            // The target only accepts and does not respond. The terminal stays in the middle of
            // connecting.
            let (connections, _silent) = connections_to(true);
            let client = connections.client("1").unwrap();
            connections.insert("2", client, false);
            connections.set_read_only("1", false).unwrap();
            let open = |connection_id: &str| {
                start_terminal(
                    &connections,
                    connection_id.into(),
                    "default".into(),
                    "web".into(),
                    "app".into(),
                    TerminalMode::Shell,
                    (80, 24),
                    Channel::new(|_| Ok(())),
                )
                .unwrap()
            };
            open("1");
            open("1");
            let kept = open("2");

            disconnect(&connections, "1");
            let terminals = connections.terminals.lock().unwrap();
            assert_eq!(terminals.keys().copied().collect::<Vec<_>>(), vec![kept]);
            assert_eq!(terminals[&kept].connection_id, "2");
        });
    }

    #[test]
    fn sends_shutdown_before_closing_input_only_when_closed_with_a_reason() {
        tauri::async_runtime::block_on(async {
            // Compares the sequence of input the task receives for each way of closing.
            let inputs_after = |reason: Option<&str>| {
                let (input, mut inputs) = mpsc::unbounded_channel();
                Terminal {
                    connection_id: "1".to_owned(),
                    input,
                    events: Arc::new(Mutex::new(None)),
                    cut_at_once: Arc::default(),
                    task: tauri::async_runtime::spawn(std::future::pending()),
                }
                .stop(reason);
                let mut received = Vec::new();
                loop {
                    match inputs.try_recv() {
                        Ok(input) => received.push(input),
                        Err(end) => {
                            // The sender was released, so the input is closed after the sequence
                            // that arrived.
                            assert_eq!(end, mpsc::error::TryRecvError::Disconnected);
                            return received;
                        }
                    }
                }
            };
            assert_eq!(
                inputs_after(Some("read-only mode was turned on")),
                vec![TerminalInput::Shutdown]
            );
            assert_eq!(inputs_after(None), Vec::<TerminalInput>::new());
        });
    }

    /// A fake API server that switches to readonly when asked about a kind (GET). Records the
    /// method and path of requests received.
    struct TurnsReadOnly {
        connections: Arc<Connections>,
        requests: Arc<Mutex<Vec<String>>>,
        /// What to do to the connection table when asked about a kind.
        on_get: fn(&Connections),
    }

    impl tower_service::Service<http::Request<kube::client::Body>> for TurnsReadOnly {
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
            self.requests.lock().unwrap().push(format!(
                "{} {}",
                request.method(),
                request.uri().path()
            ));
            let body = if request.method() == http::Method::GET {
                (self.on_get)(&self.connections);
                json!({
                    "kind": "APIResourceList", "apiVersion": "v1", "groupVersion": "v1",
                    "resources": [{
                        "name": "configmaps", "singularName": "configmap", "namespaced": true,
                        "kind": "ConfigMap", "verbs": ["create", "update"]
                    }]
                })
            } else {
                json!({ "apiVersion": "v1", "kind": "ConfigMap", "metadata": { "name": "web" } })
            };
            std::future::ready(Ok(http::Response::builder()
                .status(200)
                .body(kube::client::Body::from(body.to_string().into_bytes()))
                .unwrap()))
        }
    }

    /// Applies with connection "1" to a fake API server that does on_get when asked about a kind.
    /// Returns the result and the requests the server received.
    async fn apply_while(on_get: fn(&Connections)) -> (Result<ChangeOutcome, String>, Vec<String>) {
        let connections = Arc::new(Connections::default());
        let requests = Arc::new(Mutex::new(Vec::new()));
        let server = TurnsReadOnly {
            connections: connections.clone(),
            requests: requests.clone(),
            on_get,
        };
        let client = kube::Client::new(server, "default");
        connections.insert("1", client.clone(), false);
        connections.insert("2", client, false);
        let manifest = json!({
            "apiVersion": "v1",
            "kind": "ConfigMap",
            "metadata": { "name": "web", "namespace": "default" }
        });
        let result = apply_with(&connections, "1", &manifest, ApplyMode::Create, false, None).await;
        let requests = requests.lock().unwrap().clone();
        (result, requests)
    }

    #[test]
    fn making_the_connection_readonly_while_apply_asks_about_the_kind_sends_no_create() {
        tauri::async_runtime::block_on(async {
            let (result, requests) =
                apply_while(|connections| connections.set_read_only("1", true).unwrap()).await;
            let refused = result.unwrap_err();
            assert!(refused.contains("read-only"), "{refused}");
            assert!(
                !requests.is_empty() && requests.iter().all(|line| line.starts_with("GET ")),
                "{requests:?}"
            );
        });
    }

    #[test]
    fn disconnecting_while_apply_asks_about_the_kind_sends_no_create() {
        tauri::async_runtime::block_on(async {
            let (result, requests) = apply_while(|connections| disconnect(connections, "1")).await;
            let refused = result.unwrap_err();
            assert!(refused.contains("connection not found"), "{refused}");
            assert!(
                !requests.is_empty() && requests.iter().all(|line| line.starts_with("GET ")),
                "{requests:?}"
            );
        });
    }

    #[test]
    fn making_another_connection_readonly_while_apply_asks_about_the_kind_still_sends_the_create() {
        tauri::async_runtime::block_on(async {
            let (result, requests) =
                apply_while(|connections| connections.set_read_only("2", true).unwrap()).await;
            assert!(
                matches!(result, Ok(ChangeOutcome::Done { .. })),
                "{result:?}"
            );
            assert!(
                requests.iter().any(|line| line.starts_with("POST ")),
                "{requests:?}"
            );
        });
    }

    // Actually connects to the development cluster (the k3s of compose). Run with cargo test --
    // --ignored.
    #[test]
    #[ignore = "requires the development cluster"]
    fn while_readonly_manifests_cannot_be_applied_and_the_cluster_does_not_change() {
        use futures::FutureExt;
        tauri::async_runtime::block_on(async {
            let (client, _) = cluster::connect(
                &KubeconfigSource::Default,
                cluster::DEV_CONTEXT,
                &Arc::default(),
            )
            .await
            .unwrap();
            let connections = Connections::default();
            connections.insert("1", client.clone(), true);
            let name = format!("stelaro-readonly-{}", std::process::id());
            let manifest = json!({
                "apiVersion": "v1",
                "kind": "ConfigMap",
                "metadata": { "name": name, "namespace": "default" }
            });
            let target = ResourceRef {
                group: String::new(),
                version: "v1".into(),
                plural: "configmaps".into(),
                namespace: Some("default".into()),
                name: name.clone(),
            };

            // Delete the check ConfigMap even if it fails partway.
            let checked = std::panic::AssertUnwindSafe(async {
                let refused =
                    apply_with(&connections, "1", &manifest, ApplyMode::Create, false, None)
                        .await
                        .unwrap_err();
                assert!(refused.contains("read-only"), "{refused}");
                assert!(cluster::get(&client, &target).await.is_err());

                connections.set_read_only("1", false).unwrap();
                let saved =
                    apply_with(&connections, "1", &manifest, ApplyMode::Create, false, None).await;
                assert!(matches!(saved, Ok(ChangeOutcome::Done { .. })), "{saved:?}");
                assert!(cluster::get(&client, &target).await.is_ok());
            })
            .catch_unwind()
            .await;

            let request = Request::new("/api/v1/namespaces/default/configmaps")
                .delete(&name, &DeleteParams::default())
                .unwrap();
            let deleted = client.request::<Value>(request).await;
            if let Err(panic) = checked {
                std::panic::resume_unwind(panic);
            }
            deleted.unwrap();
        });
    }

    /// A connection with a target Client. If silent, it only accepts and does not respond;
    /// otherwise it is closed and fails immediately.
    pub(crate) fn connections_to(silent: bool) -> (Connections, Option<std::net::TcpListener>) {
        let listener = silent.then(|| std::net::TcpListener::bind("127.0.0.1:0").unwrap());
        // A released port can be taken by the listener of a parallel test. For the closed one, use
        // a port the OS does not choose.
        let url = match &listener {
            Some(listener) => format!("http://{}", listener.local_addr().unwrap()),
            None => "http://127.0.0.1:1".into(),
        };
        let client = kube::Client::try_from(kube::Config::new(url.parse().unwrap())).unwrap();
        let connections = with_workspace();
        connections.insert("1", client, true);
        (connections, listener)
    }

    /// A connection whose target responds over websocket only to the Upload tar (-xm...) exec. The
    /// first time (the check before sending), it answers that tar succeeded once it receives end of
    /// input. The second time (the actual sending of the created archive), it only receives and
    /// returns no ending, so the transfer stops there. Notifies sending when the actual input first
    /// arrives and closed when the actual connection is cut. Other requests (the download's tar cf)
    /// are only accepted and not answered.
    pub(crate) fn connections_to_upload_server() -> (
        Connections,
        tokio::sync::mpsc::UnboundedReceiver<()>,
        tokio::sync::mpsc::UnboundedReceiver<()>,
    ) {
        use futures::{SinkExt, StreamExt};
        use tokio::io::AsyncReadExt;
        use tokio_tungstenite::tungstenite::Message;
        use tokio_tungstenite::tungstenite::handshake::server::{
            ErrorResponse, Request as Handshake, Response,
        };

        let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        listener.set_nonblocking(true).unwrap();
        let url = format!("http://{}", listener.local_addr().unwrap());
        let client = kube::Client::try_from(kube::Config::new(url.parse().unwrap())).unwrap();
        let connections = with_workspace();
        connections.insert("1", client, true);
        let (sending, sending_rx) = tokio::sync::mpsc::unbounded_channel();
        let (closed, closed_rx) = tokio::sync::mpsc::unbounded_channel();
        tauri::async_runtime::spawn(async move {
            let listener = tokio::net::TcpListener::from_std(listener).unwrap();
            let mut uploads = 0;
            loop {
                let (mut socket, _) = listener.accept().await.unwrap();
                // Peeks at the request line without consuming it, to tell whether it is the Upload
                // tar.
                let mut head = vec![0; 4096];
                let line = loop {
                    let count = socket.peek(&mut head).await.unwrap();
                    // From a peer that closed without sending anything, nothing comes however long
                    // you keep peeking.
                    if count == 0 {
                        break None;
                    }
                    if let Some(end) = head[..count].windows(2).position(|pair| pair == b"\r\n") {
                        break Some(String::from_utf8_lossy(&head[..end]).into_owned());
                    }
                    tokio::task::yield_now().await;
                };
                let Some(line) = line else {
                    continue;
                };
                if !line.contains("command=-xm") {
                    tauri::async_runtime::spawn(async move {
                        let _ = socket.read_to_end(&mut Vec::new()).await;
                    });
                    continue;
                }
                uploads += 1;
                let precheck = uploads == 1;
                let (sending, closed) = (sending.clone(), closed.clone());
                tauri::async_runtime::spawn(async move {
                    let protocol = |_: &Handshake,
                                    mut response: Response|
                     -> Result<Response, ErrorResponse> {
                        response.headers_mut().insert(
                            "sec-websocket-protocol",
                            "v5.channel.k8s.io".parse().unwrap(),
                        );
                        Ok(response)
                    };
                    let mut stream = tokio_tungstenite::accept_hdr_async(socket, protocol)
                        .await
                        .unwrap();
                    let mut started = false;
                    while let Some(Ok(message)) = stream.next().await {
                        let Message::Binary(frame) = message else {
                            continue;
                        };
                        match frame.first() {
                            // Input (channel 0).
                            Some(0) if !precheck && !started => {
                                started = true;
                                let _ = sending.send(());
                            }
                            // End of input (CLOSE of v5.channel.k8s.io).
                            Some(255) if precheck => {
                                let mut status = vec![3];
                                status.extend_from_slice(br#"{"metadata":{},"status":"Success"}"#);
                                let _ = stream.send(Message::binary(status)).await;
                                return;
                            }
                            _ => {}
                        }
                    }
                    if !precheck {
                        let _ = closed.send(());
                    }
                });
            }
        });
        (connections, sending_rx, closed_rx)
    }

    /// Waits for a notice from the target (at most 5 seconds).
    pub(crate) async fn notified(
        receiver: &mut tokio::sync::mpsc::UnboundedReceiver<()>,
        what: &str,
    ) {
        tokio::time::timeout(std::time::Duration::from_secs(5), receiver.recv())
            .await
            .unwrap_or_else(|_| panic!("{what} does not arrive within 5 seconds"))
            .unwrap();
    }

    /// A connection list with a working location. Locations are created under the same parent
    /// across runs, and leftovers of the previous run are cleaned up in the next run.
    pub(crate) fn with_workspace() -> Connections {
        let connections = Connections::default();
        let parent = std::env::temp_dir().join("stelaro-lib-workspaces");
        let _ = connections.workspace.set(Workspace::open(&parent).unwrap());
        connections
    }

    /// A Channel that accumulates the notices that arrive. Terminal output arrives as raw bytes, so
    /// turn it into `{ "raw": [...] }` and put it in the same list, so that its arrival is not
    /// overlooked.
    pub(crate) fn collecting<T: tauri::ipc::IpcResponse>() -> (Channel<T>, Arc<Mutex<Vec<Value>>>) {
        let received = Arc::new(Mutex::new(Vec::new()));
        let collected = received.clone();
        let channel = Channel::new(move |body| {
            let value = match body {
                InvokeResponseBody::Json(json) => serde_json::from_str(&json).unwrap(),
                InvokeResponseBody::Raw(bytes) => json!({ "raw": bytes }),
            };
            collected.lock().unwrap().push(value);
            Ok(())
        });
        (channel, received)
    }

    pub(crate) fn ends(received: &Arc<Mutex<Vec<Value>>>) -> Vec<Value> {
        received
            .lock()
            .unwrap()
            .iter()
            // Cancellation of a transfer (cancelled) is also an end notice.
            .filter(|event| event["kind"] == "end" || event["kind"] == "cancelled")
            .cloned()
            .collect()
    }

    pub(crate) fn scratch_dir(name: &str) -> std::path::PathBuf {
        let directory =
            std::env::temp_dir().join(format!("stelaro-lib-{name}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&directory);
        std::fs::create_dir_all(&directory).unwrap();
        directory
    }

    fn rect(x: i32, y: i32, width: u32, height: u32) -> Rect {
        Rect {
            x,
            y,
            width,
            height,
        }
    }

    #[test]
    fn a_window_within_one_monitor_keeps_its_position_and_size() {
        let screen = rect(0, 25, 1920, 1055);
        assert_eq!(
            fit_window(rect(100, 200, 1280, 800), &[screen], Some(screen)),
            Placement {
                position: Some((100, 200)),
                width: 1280,
                height: 800,
            }
        );
    }

    #[test]
    fn a_window_from_a_removed_monitor_is_centered_on_the_primary_monitor() {
        let primary = rect(0, 0, 1920, 1080);
        assert_eq!(
            fit_window(rect(2500, 100, 1280, 800), &[primary], Some(primary)),
            Placement {
                position: Some((320, 140)),
                width: 1280,
                height: 800,
            }
        );
        // If the primary monitor is unknown, place it on the first in the list.
        let first = rect(-1920, 0, 1920, 1080);
        assert_eq!(
            fit_window(rect(5000, 0, 1280, 800), &[first, primary], None).position,
            Some((-1600, 140))
        );
    }

    #[test]
    fn a_window_whose_title_band_alone_is_off_the_work_area_is_re_centered() {
        let screen = rect(0, 0, 1920, 1080);
        // Even if the lower part is visible, it cannot be grabbed if the title bar is above the
        // screen.
        assert_eq!(
            fit_window(rect(100, -60, 1280, 800), &[screen], Some(screen)).position,
            Some((320, 140))
        );
        // Keep it if even part of the band overlaps.
        assert_eq!(
            fit_window(rect(100, -40, 1280, 800), &[screen], Some(screen)).position,
            Some((100, -40))
        );
    }

    #[test]
    fn a_window_whose_band_overlaps_less_than_96_pixels_is_re_centered() {
        let screen = rect(0, 0, 1920, 1080);
        assert_eq!(
            fit_window(rect(1825, 100, 1280, 800), &[screen], Some(screen)).position,
            Some((320, 140))
        );
        assert_eq!(
            fit_window(rect(1824, 100, 1280, 800), &[screen], Some(screen)).position,
            Some((1824, 100))
        );
    }

    #[test]
    fn a_window_larger_than_the_work_area_is_shrunk_to_fit() {
        let screen = rect(0, 0, 1366, 768);
        assert_eq!(
            fit_window(rect(0, 0, 2560, 1440), &[screen], Some(screen)),
            Placement {
                position: Some((0, 0)),
                width: 1366,
                height: 768,
            }
        );
    }

    #[test]
    fn without_monitors_only_the_size_is_applied() {
        assert_eq!(
            fit_window(rect(100, 100, 1280, 800), &[], None),
            Placement {
                position: None,
                width: 1280,
                height: 800,
            }
        );
    }

    #[test]
    fn creates_a_32_byte_verification_key_if_missing_and_reads_the_same_one_afterwards() {
        let path = scratch_dir("restore-key")
            .join("nested")
            .join("restore.key");
        let created = load_restore_key(&path).unwrap();
        assert!(created.renewed);
        assert_eq!(std::fs::read(&path).unwrap(), created.key);
        let read = LoadedRestoreKey {
            key: created.key,
            renewed: false,
        };
        assert_eq!(load_restore_key(&path), Some(read));
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let mode = std::fs::metadata(&path).unwrap().permissions().mode();
            assert_eq!(mode & 0o777, 0o600);
        }
    }

    #[test]
    fn recreates_a_key_file_of_the_wrong_length_and_leaves_no_temporary_file() {
        let directory = scratch_dir("restore-key-broken");
        let path = directory.join("restore.key");
        std::fs::write(&path, b"short").unwrap();
        // It can be created even if a temporary file from an earlier crash remains.
        std::fs::write(directory.join("restore.key.tmp"), b"half").unwrap();
        let created = load_restore_key(&path).unwrap();
        assert!(created.renewed);
        assert_eq!(std::fs::read(&path).unwrap(), created.key);
        let read = LoadedRestoreKey {
            key: created.key,
            renewed: false,
        };
        assert_eq!(load_restore_key(&path), Some(read));
        assert!(!directory.join("restore.key.tmp").exists());
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let mode = std::fs::metadata(&path).unwrap().permissions().mode();
            assert_eq!(mode & 0o777, 0o600);
        }
    }

    #[test]
    fn at_an_unreadable_unreplaceable_key_location_holds_no_key_and_leaves_no_temporary_file() {
        // A directory cannot be read as a key, nor can a rename place one over it. Tests run as
        // root, so a file unreadable by permission cannot be made, and this form is used to check.
        let directory = scratch_dir("restore-key-unreadable");
        let path = directory.join("restore.key");
        std::fs::create_dir_all(&path).unwrap();
        assert_eq!(load_restore_key(&path), None);
        assert!(!directory.join("restore.key.tmp").exists());
    }

    #[test]
    fn when_the_keychain_cannot_be_read_holds_no_key_and_does_not_replace_it() {
        // The case where permission is denied on macOS. Replacing would lose the previous key when
        // permission is next granted.
        let mut written = false;
        let key = load_or_create_restore_key(
            StoredRestoreKey::Unavailable("User canceled the operation.".to_owned()),
            "the keychain item",
            |_| {
                written = true;
                Ok(())
            },
        );
        assert_eq!(key, None);
        assert!(!written);
    }

    #[test]
    fn creates_the_key_if_missing_or_wrong_length_and_holds_none_if_it_cannot_be_placed() {
        let mut saved = None;
        let key =
            load_or_create_restore_key(StoredRestoreKey::Missing, "the keychain item", |key| {
                saved = Some(*key);
                Ok(())
            })
            .unwrap();
        assert!(key.renewed);
        assert_eq!(saved, Some(key.key));
        let mut saved = None;
        let key = load_or_create_restore_key(
            StoredRestoreKey::Found(b"short".to_vec()),
            "the keychain item",
            |key| {
                saved = Some(*key);
                Ok(())
            },
        )
        .unwrap();
        assert!(key.renewed);
        assert_eq!(saved, Some(key.key));
        // A key that could not be placed cannot be read at the next startup, so it is not used.
        let key =
            load_or_create_restore_key(StoredRestoreKey::Missing, "the keychain item", |_| {
                Err("write failed".to_owned())
            });
        assert_eq!(key, None);
        // If it is 32 bytes, use it as is and do not place it again.
        let stored = [7u8; 32];
        let key = load_or_create_restore_key(
            StoredRestoreKey::Found(stored.to_vec()),
            "the keychain item",
            |_| panic!("an existing key is not written again"),
        );
        assert_eq!(
            key,
            Some(LoadedRestoreKey {
                key: stored,
                renewed: false
            })
        );
    }

    #[test]
    fn candidates_are_marked_with_whether_the_key_was_created_in_this_launch() {
        let list = || cluster::ContextList {
            contexts: Vec::new(),
            missing: None,
            skipped: Vec::new(),
            seal: None,
            key_renewed: false,
        };
        // When there is no key, do not say one was created (candidates get no verification value,
        // so the UI shows that it cannot verify).
        assert!(!RestoreKeyState::default().mark(list()).key_renewed);
        let state = |renewed| {
            let state = RestoreKeyState::default();
            let _ = state.0.set(LoadedRestoreKey {
                key: [1; 32],
                renewed,
            });
            state
        };
        assert!(state(true).mark(list()).key_renewed);
        assert!(!state(false).mark(list()).key_renewed);
    }

    /// The set of files to send, passed to start_upload. Pass only paths that exist.
    pub(crate) fn entries_of(path: &std::path::Path) -> Vec<(String, std::path::PathBuf)> {
        transfer::upload_entries(&[path.display().to_string()]).unwrap()
    }

    pub(crate) fn pod(name: &str) -> (String, String, String) {
        ("default".into(), name.into(), "app".into())
    }

    #[test]
    fn upload_rechecks_writability_just_before_the_actual_tar_and_sends_nothing_if_refused() {
        tauri::async_runtime::block_on(async {
            let (connections, mut sending, _closed) = connections_to_upload_server();
            let directory = scratch_dir("upload-recheck");
            std::fs::write(directory.join("data.txt"), "data").unwrap();
            let archive = Arc::new(Scratch::new(
                connections.workspace.get().unwrap().upload_archive(9001),
            ));
            let (namespace, name, container) = pod("web");
            let pods = kube::Api::namespaced(connections.client("1").unwrap(), &namespace);
            let checks = Arc::new(AtomicU64::new(0));
            let counted = checks.clone();
            let refused = "read-only mode is on; turn it off to make changes";
            let uploaded = transfer::upload(
                &pods,
                &name,
                &container,
                entries_of(&directory.join("data.txt")),
                "/tmp",
                transfer::UploadOwner::Container,
                archive,
                Arc::default(),
                Arc::default(),
                &|_| {},
                move || {
                    counted.fetch_add(1, Ordering::SeqCst);
                    Err(refused.to_owned())
                },
            )
            .await;

            assert_eq!(uploaded, Err(refused.to_owned()));
            // Writability was checked exactly once, after the check before sending (the empty
            // archive) had passed.
            assert_eq!(checks.load(Ordering::SeqCst), 1);
            // The actual tar -x request is not sent.
            let sent =
                tokio::time::timeout(std::time::Duration::from_millis(500), sending.recv()).await;
            assert!(sent.is_err());
        });
    }

    /// Deletes a Pod in default with connection "1", in the form the UI sends. With kill, the grace
    /// period is 0.
    async fn delete_pod(
        connections: &Connections,
        name: &str,
        uid: &str,
        kill: bool,
    ) -> Result<ChangeOutcome, String> {
        let target = json!({
            "group": "", "version": "v1", "plural": "pods",
            "namespace": "default", "name": name, "uid": uid
        });
        let deletion = match kill {
            true => json!({ "gracePeriodSeconds": 0, "purpose": "kill" }),
            false => json!({ "purpose": "delete" }),
        };
        change::delete_with(
            connections,
            "1",
            &serde_json::from_value(target).unwrap(),
            &serde_json::from_value(deletion).unwrap(),
        )
        .await
    }

    #[test]
    fn while_readonly_pods_cannot_be_deleted_and_files_cannot_be_sent() {
        // Creating a kube Client requires an async runtime.
        tauri::async_runtime::block_on(async {
            let (connections, _) = connections_to(false);
            let refused = delete_pod(&connections, "web", "uid-1", true)
                .await
                .unwrap_err();
            assert!(refused.contains("read-only"), "{refused}");
            let refused = start_upload(
                &connections,
                Arc::default(),
                "1".into(),
                pod("web"),
                Vec::new(),
                "/tmp".into(),
                transfer::UploadOwner::Container,
                Channel::new(|_| Ok(())),
            )
            .unwrap_err();
            assert!(refused.contains("read-only"), "{refused}");
            assert!(connections.transfers.lock().unwrap().is_empty());
            // Checking for the same names before sending is also part of Upload, so refuse before
            // examining local files.
            let refused =
                check_upload_with(&connections, "1", pod("web"), Vec::new(), "/tmp".into())
                    .await
                    .unwrap_err();
            assert!(refused.contains("read-only"), "{refused}");
        });
    }

    #[test]
    fn while_readonly_files_can_still_be_received_and_port_forwards_started() {
        tauri::async_runtime::block_on(async {
            let (connections, _) = connections_to(false);
            let destination = scratch_dir("readonly-download");
            let (channel, received) = collecting();
            start_download(
                &connections,
                Arc::default(),
                "1".into(),
                pod("web"),
                "/var/log".into(),
                destination.display().to_string(),
                channel,
            )
            .unwrap();
            // The target is closed, so it ends in failure. Not because of readonly.
            wait_until(|| !ends(&received).is_empty()).await;
            let ended = ends(&received);
            assert_eq!(ended.len(), 1, "{ended:?}");
            assert!(
                !ended[0]["error"].as_str().unwrap().contains("read-only"),
                "{ended:?}"
            );
            // Leave no working directory.
            assert_eq!(std::fs::read_dir(&destination).unwrap().count(), 0);

            let request = ForwardRequest {
                namespace: "default".into(),
                target: forward_target("/Pod", "web"),
                port: 80,
                local_port: None,
            };
            let failed = match forward_with(&connections, "1".into(), request).await {
                StartOutcome::Failed { error } => error,
                other => panic!("{other:?}"),
            };
            assert!(!failed.contains("read-only"), "{failed}");
            std::fs::remove_dir_all(&destination).unwrap();
        });
    }

    /// A fake API server that returns only the log API. Decides the answer by Pod name.
    #[derive(Clone)]
    struct LogServer;

    impl tower_service::Service<http::Request<kube::client::Body>> for LogServer {
        type Response = http::Response<kube::client::Body>;
        type Error = std::convert::Infallible;
        type Future =
            std::pin::Pin<Box<dyn Future<Output = Result<Self::Response, Self::Error>> + Send>>;

        fn poll_ready(
            &mut self,
            _: &mut std::task::Context<'_>,
        ) -> std::task::Poll<Result<(), Self::Error>> {
            std::task::Poll::Ready(Ok(()))
        }

        fn call(&mut self, request: http::Request<kube::client::Body>) -> Self::Future {
            let path = request.uri().path().to_owned();
            let query = request.uri().query().unwrap_or_default().to_owned();
            let name = path.split('/').nth(6).unwrap_or_default().to_owned();
            Box::pin(async move {
                if name == "stuck" {
                    std::future::pending::<()>().await;
                }
                let (status, body) = if name == "gone" {
                    let status = json!({
                        "kind": "Status", "apiVersion": "v1", "status": "Failure",
                        "message": "pods \"gone\" not found", "reason": "NotFound", "code": 404
                    });
                    (404, status.to_string())
                } else if path.ends_with("/log") {
                    // It cuts neither by line count nor by time, and does not follow.
                    assert!(!query.contains("tailLines"), "{query}");
                    assert!(!query.contains("sinceTime"), "{query}");
                    assert!(!query.contains("follow=true"), "{query}");
                    let run = if query.contains("previous=true") {
                        "old"
                    } else {
                        "new"
                    };
                    (200, format!("2026-12-23T10:00:00Z {name} {run}\n"))
                } else {
                    let metadata = json!({ "name": name, "uid": format!("{name}-uid") });
                    let object = json!({
                        "kind": "PartialObjectMetadata", "apiVersion": "meta.k8s.io/v1",
                        "metadata": metadata
                    });
                    (200, object.to_string())
                };
                Ok(http::Response::builder()
                    .status(status)
                    .body(kube::client::Body::from(body.into_bytes()))
                    .unwrap())
            })
        }
    }

    fn log_file(pod: &str) -> save::LogFile {
        save::LogFile {
            namespace: "shop".into(),
            pod: pod.into(),
            uid: Some(if pod == "swapped" {
                "other".into()
            } else {
                format!("{pod}-uid")
            }),
            container: "app".into(),
            file: format!("{pod}_app.log"),
            label: pod.into(),
        }
    }

    fn evidence_log(pod: &str, previous: bool) -> save::EvidenceLog {
        save::EvidenceLog {
            source: log_file(pod),
            previous,
        }
    }

    #[test]
    fn evidence_keeps_the_rest_without_logs_lists_what_is_missing_and_leaves_nothing_if_cancelled()
    {
        tauri::async_runtime::block_on(async {
            let connections = Connections::default();
            // It can be used while readonly.
            connections.insert("1", kube::Client::new(LogServer, "default"), true);
            let destination = scratch_dir("save-evidence");
            let start = |logs: Vec<save::EvidenceLog>, notes: &[&str], name: &str| {
                let (channel, received) = collecting();
                let id = start_save(
                    &connections,
                    Arc::default(),
                    "1".into(),
                    save::Job::Evidence {
                        documents: vec![save::TextFile {
                            file: "pod.yaml".into(),
                            text: "kind: Pod\n".into(),
                        }],
                        contents: save::Contents {
                            about: "Pod web-0 in shop\n".into(),
                            notes: notes.iter().map(|note| (*note).to_owned()).collect(),
                        },
                        logs,
                    },
                    (destination.display().to_string(), name.into()),
                    channel,
                )
                .unwrap();
                (id, received)
            };
            let read = |path: &str| std::fs::read_to_string(destination.join(path)).unwrap();

            // Writes the current and previous runs mixed, and keeps in the list the logs that could
            // not be read and the things the UI could not read.
            let mut before = evidence_log("web-0", true);
            before.source.file = "web-0_app_previous.log".into();
            let logs = vec![
                evidence_log("web-0", false),
                before,
                evidence_log("gone", false),
            ];
            let (_, received) = start(logs, &["Events could not be read: forbidden"], "all");
            wait_until(|| !ends(&received).is_empty()).await;
            let end = ends(&received).remove(0);
            assert_eq!(end["error"], Value::Null, "{end}");
            assert_eq!(end["warning"], "gone: pods \"gone\" not found");
            assert_eq!(read("all/pod.yaml"), "kind: Pod\n");
            assert_eq!(
                read("all/web-0_app.log"),
                "2026-12-23T10:00:00Z web-0 new\n"
            );
            assert_eq!(
                read("all/web-0_app_previous.log"),
                "2026-12-23T10:00:00Z web-0 old\n"
            );
            assert_eq!(
                read("all/contents.txt"),
                "Pod web-0 in shop\n\nFiles\n- pod.yaml\n- web-0_app.log\n\
                 - web-0_app_previous.log\n\nMissing or cut off\n\
                 - Events could not be read: forbidden\n\
                 - gone_app.log was not written: pods \"gone\" not found\n"
            );

            // Unlike log-only export, the YAML is kept even if not a single log can be read.
            let (_, received) = start(vec![evidence_log("gone", false)], &[], "yaml-only");
            wait_until(|| !ends(&received).is_empty()).await;
            assert_eq!(ends(&received).remove(0)["error"], Value::Null);
            assert_eq!(read("yaml-only/pod.yaml"), "kind: Pod\n");
            // Things with no logs (such as ConfigMap) can be exported too.
            let (_, received) = start(Vec::new(), &[], "no-logs");
            wait_until(|| !ends(&received).is_empty()).await;
            assert!(read("no-logs/contents.txt").contains("Nothing was reported as missing"));

            // If canceled partway, the written YAML is not kept either.
            let count = || std::fs::read_dir(&destination).unwrap().count();
            let (id, _) = start(vec![evidence_log("stuck", false)], &[], "stopped");
            tokio::time::sleep(std::time::Duration::from_millis(100)).await;
            assert_eq!(count(), 4, "the working directory exists");
            cancel_transfer_with(&connections, id);
            wait_until(|| count() == 3).await;
            std::fs::remove_dir_all(&destination).unwrap();
        });
    }

    #[test]
    fn log_export_keeps_what_was_read_with_reasons_and_nothing_if_all_fail_or_cancelled() {
        tauri::async_runtime::block_on(async {
            let connections = Connections::default();
            // It can be used while readonly.
            connections.insert("1", kube::Client::new(LogServer, "default"), true);
            let log: Arc<OperationLog> = Arc::default();
            let destination = scratch_dir("save-logs");
            let start = |pods: &[&str], previous: bool, name: &str| {
                let (channel, received) = collecting();
                let id = start_save(
                    &connections,
                    log.clone(),
                    "1".into(),
                    save::Job::Logs(pods.iter().map(|pod| evidence_log(pod, previous)).collect()),
                    (destination.display().to_string(), name.into()),
                    channel,
                );
                (id, received)
            };
            let finish = |received: Arc<Mutex<Vec<Value>>>| async move {
                wait_until(|| !ends(&received).is_empty()).await;
                ends(&received).remove(0)
            };
            let listed = || {
                let mut names: Vec<String> = std::fs::read_dir(&destination)
                    .unwrap()
                    .map(|entry| entry.unwrap().file_name().into_string().unwrap())
                    .collect();
                names.sort();
                names
            };

            let (_, received) = start(&["web-0", "gone", "swapped", "web-1"], false, "web-logs");
            let end = finish(received).await;
            assert_eq!(end["error"], Value::Null, "{end}");
            assert_eq!(
                end["path"],
                destination.join("web-logs").display().to_string()
            );
            let warning = end["warning"].as_str().unwrap().to_owned();
            assert_eq!(warning.lines().count(), 2, "{warning}");
            assert!(
                warning.contains("gone: pods \"gone\" not found"),
                "{warning}"
            );
            assert!(
                warning.contains("swapped: the pod was replaced"),
                "{warning}"
            );
            assert_eq!(listed(), ["web-logs"]);
            let mut files: Vec<_> = std::fs::read_dir(destination.join("web-logs"))
                .unwrap()
                .map(|entry| entry.unwrap().file_name().into_string().unwrap())
                .collect();
            files.sort();
            assert_eq!(files, ["web-0_app.log", "web-1_app.log"]);
            assert_eq!(
                std::fs::read_to_string(destination.join("web-logs/web-0_app.log")).unwrap(),
                "2026-12-23T10:00:00Z web-0 new\n"
            );
            // The Operation Log keeps only the location where it was placed.
            assert!(
                log.entries()
                    .iter()
                    .any(|entry| entry.kind == OperationKind::File
                        && entry.action == "write"
                        && entry.target.ends_with("web-logs"))
            );

            // If the same name exists, do not start.
            let (refused, _) = start(&["web-0"], false, "web-logs");
            assert!(refused.unwrap_err().contains("already exists"));
            let (refused, _) = start(&["web-0"], false, "../x");
            assert!(refused.unwrap_err().contains("is not a file name"));

            // With just one, make it a single file. Asks for the previous run.
            let (_, received) = start(&["web-0"], true, "one.log");
            assert_eq!(finish(received).await["error"], Value::Null);
            assert_eq!(
                std::fs::read_to_string(destination.join("one.log")).unwrap(),
                "2026-12-23T10:00:00Z web-0 old\n"
            );

            let (_, received) = start(&["gone"], false, "none.log");
            let end = finish(received).await;
            assert!(
                end["error"].as_str().unwrap().contains("not found"),
                "{end}"
            );
            assert_eq!(listed(), ["one.log", "web-logs"]);

            // Cancel partway. What was already read is not placed either.
            let (id, received) = start(&["web-0", "stuck"], false, "stopped");
            // Until the working directory is created.
            wait_until(|| listed().len() == 3).await;
            cancel_transfer_with(&connections, id.unwrap());
            wait_until(|| listed() == ["one.log", "web-logs"]).await;
            assert_eq!(
                received.lock().unwrap().last().unwrap()["kind"],
                "cancelled"
            );

            // Disconnecting also stops it.
            start(&["stuck"], false, "stopped").0.unwrap();
            tokio::time::sleep(std::time::Duration::from_millis(100)).await;
            disconnect(&connections, "1");
            wait_until(|| listed() == ["one.log", "web-logs"]).await;
            std::fs::remove_dir_all(&destination).unwrap();
        });
    }

    #[test]
    fn downloads_and_follows_racing_with_disconnect_are_not_registered() {
        tauri::async_runtime::block_on(async {
            let (connections, _silent) = connections_to(true);
            let connections = Arc::new(connections);
            let destination = scratch_dir("race-download");
            // Receives the signal the spawned thread sends just before taking the list lock.
            let (signal, waiting) = std::sync::mpsc::channel();

            // While the starting side waits for the list lock, the disconnect removes the Client.
            let held = connections.transfers.lock().unwrap();
            let download = {
                let connections = connections.clone();
                let destination = destination.display().to_string();
                let signal = signal.clone();
                std::thread::spawn(move || {
                    BEFORE_LIST_LOCK.set(Some(signal));
                    start_download(
                        &connections,
                        Arc::default(),
                        "1".into(),
                        pod("web"),
                        "/var/log".into(),
                        destination,
                        Channel::new(|_| Ok(())),
                    )
                })
            };
            waiting.recv().unwrap();
            connections.clients.lock().unwrap().connections.remove("1");
            drop(held);
            let refused = download.join().unwrap().unwrap_err();
            assert!(refused.contains("connection not found"), "{refused}");
            assert!(connections.transfers.lock().unwrap().is_empty());
            std::fs::remove_dir_all(&destination).unwrap();

            let (silent, _) = connections_to(true);
            let connections = Arc::new(silent);
            let held = connections.log_streams.lock().unwrap();
            let logs = {
                let connections = connections.clone();
                std::thread::spawn(move || {
                    BEFORE_LIST_LOCK.set(Some(signal));
                    start_logs(
                        &connections,
                        "1".into(),
                        "default".into(),
                        "web".into(),
                        None,
                        None,
                        LogRead::Follow,
                        Channel::new(|_| Ok(())),
                    )
                })
            };
            waiting.recv().unwrap();
            connections.clients.lock().unwrap().connections.remove("1");
            drop(held);
            let refused = logs.join().unwrap().unwrap_err();
            assert!(refused.contains("connection not found"), "{refused}");
            assert!(connections.log_streams.lock().unwrap().is_empty());
        });
    }

    #[test]
    fn making_readonly_stops_only_files_being_sent_and_reports_the_reason_once() {
        tauri::async_runtime::block_on(async {
            // The sending side stops after passing the check and starting to send the archive. The
            // download stays in the middle of connecting.
            let (connections, mut sending, mut closed) = connections_to_upload_server();
            connections.set_read_only("1", false).unwrap();
            let directory = scratch_dir("readonly-upload");
            std::fs::write(directory.join("data.txt"), "data").unwrap();
            let (upload_events, uploaded) = collecting();
            let upload = start_upload(
                &connections,
                Arc::default(),
                "1".into(),
                pod("web"),
                entries_of(&directory.join("data.txt")),
                "/tmp".into(),
                transfer::UploadOwner::Container,
                upload_events,
            )
            .unwrap();
            let (download_events, downloaded) = collecting();
            let download = start_download(
                &connections,
                Arc::default(),
                "1".into(),
                pod("web"),
                "/var/log".into(),
                directory.display().to_string(),
                download_events,
            )
            .unwrap();
            notified(&mut sending, "the actual upload").await;
            let archive = connections.workspace.get().unwrap().upload_archive(upload);
            // It is in the middle of sending, so the created archive exists.
            assert!(archive.exists());

            connections.set_read_only("1", true).unwrap();
            let transfers: Vec<u64> = connections
                .transfers
                .lock()
                .unwrap()
                .keys()
                .copied()
                .collect();
            assert_eq!(transfers, vec![download]);
            // Cut off the sending request and remove the working files.
            notified(&mut closed, "the sending request to be cut off").await;
            wait_until(|| !archive.exists()).await;
            // The task was dropped, so this is the only end notice.
            let ended = ends(&uploaded);
            assert_eq!(
                ended,
                vec![
                    json!({ "kind": "end", "error": "read-only mode was turned on", "path": null, "warning": null })
                ]
            );
            assert!(ends(&downloaded).is_empty());

            // Disconnecting cuts off the download too.
            disconnect(&connections, "1");
            // The download's working directory is removed when the task is dropped.
            wait_until(|| std::fs::read_dir(&directory).unwrap().count() == 1).await;
            assert_eq!(ends(&downloaded), vec![json!({ "kind": "cancelled" })]);
            assert!(connections.transfers.lock().unwrap().is_empty());
            // Only the files placed for sending remain.
            let left: Vec<_> = std::fs::read_dir(&directory)
                .unwrap()
                .map(|entry| entry.unwrap().file_name())
                .collect();
            assert_eq!(left, vec!["data.txt"]);
            std::fs::remove_dir_all(&directory).unwrap();
        });
    }

    #[test]
    fn making_a_connection_readonly_leaves_other_connections_terminals_and_uploads_open() {
        tauri::async_runtime::block_on(async {
            // The target does not respond, so the terminals and transfers stay in the middle of
            // connecting.
            let (connections, _silent) = connections_to(true);
            let client = connections.client("1").unwrap();
            connections.insert("2", client, false);
            connections.set_read_only("1", false).unwrap();
            let directory = scratch_dir("readonly-other-connection");
            std::fs::write(directory.join("data.txt"), "data").unwrap();
            let mut ended = Vec::new();
            let mut open = |connection_id: &str| {
                let (terminal_events, terminal_received) = collecting::<InvokeResponseBody>();
                let terminal = start_terminal(
                    &connections,
                    connection_id.into(),
                    "default".into(),
                    "web".into(),
                    "app".into(),
                    TerminalMode::Shell,
                    (80, 24),
                    terminal_events,
                )
                .unwrap();
                let (upload_events, uploaded) = collecting();
                let upload = start_upload(
                    &connections,
                    Arc::default(),
                    connection_id.into(),
                    pod("web"),
                    entries_of(&directory.join("data.txt")),
                    "/tmp".into(),
                    transfer::UploadOwner::Container,
                    upload_events,
                )
                .unwrap();
                ended.push((terminal_received, uploaded));
                (terminal, upload)
            };
            open("1");
            let (kept_terminal, kept_upload) = open("2");

            connections.set_read_only("1", true).unwrap();
            assert_eq!(
                connections
                    .terminals
                    .lock()
                    .unwrap()
                    .keys()
                    .copied()
                    .collect::<Vec<_>>(),
                vec![kept_terminal]
            );
            assert_eq!(
                connections
                    .transfers
                    .lock()
                    .unwrap()
                    .keys()
                    .copied()
                    .collect::<Vec<_>>(),
                vec![kept_upload]
            );
            tokio::time::sleep(std::time::Duration::from_millis(300)).await;
            // Send the End with a reason only once, and only to those of the closed connection.
            let (closed_terminal, closed_upload) = &ended[0];
            wait_until(|| !ends(closed_terminal).is_empty() && !ends(closed_upload).is_empty())
                .await;
            assert_eq!(
                ends(closed_terminal),
                vec![
                    json!({ "kind": "end", "error": "read-only mode was turned on", "exited": false })
                ]
            );
            assert_eq!(
                ends(closed_upload),
                vec![
                    json!({ "kind": "end", "error": "read-only mode was turned on", "path": null, "warning": null })
                ]
            );
            let (kept_terminal_received, kept_uploaded) = &ended[1];
            assert!(ends(kept_terminal_received).is_empty());
            assert!(ends(kept_uploaded).is_empty());

            disconnect(&connections, "2");
            std::fs::remove_dir_all(&directory).unwrap();
        });
    }

    #[test]
    fn exit_cuts_off_transfers_and_removes_working_files() {
        tauri::async_runtime::block_on(async {
            // The sending side stops after passing the check and starting to send the archive. The
            // download stays in the middle of connecting.
            let (connections, mut sending, mut closed) = connections_to_upload_server();
            connections.set_read_only("1", false).unwrap();
            let directory = scratch_dir("shutdown");
            std::fs::write(directory.join("data.txt"), "data").unwrap();
            let (upload_events, uploaded) = collecting();
            let upload = start_upload(
                &connections,
                Arc::default(),
                "1".into(),
                pod("web"),
                entries_of(&directory.join("data.txt")),
                "/tmp".into(),
                transfer::UploadOwner::Container,
                upload_events,
            )
            .unwrap();
            start_download(
                &connections,
                Arc::default(),
                "1".into(),
                pod("web"),
                "/var/log".into(),
                directory.display().to_string(),
                Channel::new(|_| Ok(())),
            )
            .unwrap();
            notified(&mut sending, "the actual upload").await;
            let workspace = connections.workspace.get().unwrap();
            let archive = workspace.upload_archive(upload);
            // It is in the middle of sending, so the created archive exists.
            assert!(archive.exists());
            // Check the cleanup with things that do not disappear even when the cut-off task is
            // dropped (the working location and the lock).
            let place = archive.parent().unwrap().to_owned();
            let lock = std::path::PathBuf::from(format!("{}.lock", place.display()));
            assert!(place.exists() && lock.exists());
            let names = || -> Vec<String> {
                let mut names: Vec<String> = std::fs::read_dir(&directory)
                    .unwrap()
                    .map(|entry| entry.unwrap().file_name().to_string_lossy().into_owned())
                    .collect();
                names.sort();
                names
            };
            // The download's working directory is created by the download task.
            wait_until(|| names().len() == 2).await;

            connections.shutdown();
            assert!(connections.transfers.lock().unwrap().is_empty());
            assert!(!archive.exists());
            assert!(!place.exists());
            assert!(!lock.exists());
            assert_eq!(names(), vec!["data.txt"]);
            // Cut off the sending request and report the cancellation to the UI only once.
            notified(&mut closed, "the sending request to be cut off").await;
            assert_eq!(ends(&uploaded), vec![json!({ "kind": "cancelled" })]);
            std::fs::remove_dir_all(&directory).unwrap();
        });
    }

    /// Waits bit by bit until the condition holds (at most 5 seconds).
    pub(crate) async fn wait_until(check: impl Fn() -> bool) {
        for _ in 0..50 {
            if check() {
                return;
            }
            tokio::time::sleep(std::time::Duration::from_millis(100)).await;
        }
        assert!(check());
    }

    #[test]
    fn cancelling_a_transfer_sends_end_once_and_removes_working_files() {
        tauri::async_runtime::block_on(async {
            // The sending side stops after passing the check and starting to send the archive.
            let (connections, mut sending, mut closed) = connections_to_upload_server();
            connections.set_read_only("1", false).unwrap();
            let directory = scratch_dir("cancel-upload");
            std::fs::write(directory.join("data.txt"), "data").unwrap();
            let (channel, received) = collecting();
            let upload = start_upload(
                &connections,
                Arc::default(),
                "1".into(),
                pod("web"),
                entries_of(&directory.join("data.txt")),
                "/tmp".into(),
                transfer::UploadOwner::Container,
                channel,
            )
            .unwrap();
            notified(&mut sending, "the actual upload").await;
            let archive = connections.workspace.get().unwrap().upload_archive(upload);
            // It is in the middle of sending, so the created archive exists.
            assert!(archive.exists());

            cancel_transfer_with(&connections, upload);
            // Canceling again something removed from the list does nothing.
            cancel_transfer_with(&connections, upload);
            assert!(connections.transfers.lock().unwrap().is_empty());
            // Cut off the sending request and remove the working files.
            notified(&mut closed, "the sending request to be cut off").await;
            wait_until(|| !archive.exists()).await;
            // The task was dropped, so this is the only end notice.
            assert_eq!(ends(&received), vec![json!({ "kind": "cancelled" })]);
            std::fs::remove_dir_all(&directory).unwrap();
        });
    }

    #[test]
    fn stopping_a_finished_transfer_does_not_send_end_again() {
        tauri::async_runtime::block_on(async {
            let (channel, received) = collecting::<TransferEvent>();
            let (events, cancelled, task) =
                spawn_transfer(channel, |_, _| async { Ok("/tmp/done".to_owned()) });
            wait_until(|| task.inner().is_finished()).await;

            // Stops a transfer that remains in the list after finishing, the same way as when made
            // readonly.
            Transfer {
                connection_id: "1".to_owned(),
                writes: true,
                events,
                cancelled,
                task,
            }
            .stop(Some("read-only mode was turned on"));
            assert_eq!(
                ends(&received),
                vec![json!({ "kind": "end", "error": null, "path": "/tmp/done", "warning": null })]
            );
        });
    }

    #[test]
    fn cancelling_after_moving_what_was_received_reports_only_where_it_was_placed() {
        tauri::async_runtime::block_on(async {
            let (channel, received) = collecting::<TransferEvent>();
            // A download that has finished extracting and reached the point of moving. The task
            // does not end.
            let (events, cancelled, task) = spawn_transfer(channel, |_, _| std::future::pending());
            let moved = AtomicBool::new(false);
            let rename = || {
                moved.store(true, Ordering::SeqCst);
                Ok(None)
            };
            // The text reporting what was skipped also arrives with where it was placed.
            let warning = Some("Skipped 1 special file: a/fifo".to_owned());
            place_download(&events, &cancelled, "/dl/a".into(), &rename, warning).unwrap();
            assert!(moved.load(Ordering::SeqCst));

            Transfer {
                connection_id: "1".to_owned(),
                writes: false,
                events,
                cancelled,
                task,
            }
            .stop(None);
            assert_eq!(
                ends(&received),
                vec![json!({
                    "kind": "end",
                    "error": null,
                    "path": "/dl/a",
                    "warning": "Skipped 1 special file: a/fifo"
                })]
            );
        });
    }

    #[test]
    fn a_notice_found_while_moving_is_added_to_the_successful_end() {
        let (channel, received) = collecting::<TransferEvent>();
        let events: TransferEvents = Arc::new(Mutex::new(Some(channel)));
        let rename = || Ok(Some("Could not restore the permissions".to_owned()));
        let warning = Some("Skipped 1 special file: a/fifo".to_owned());

        place_download(
            &events,
            &AtomicBool::new(false),
            "/dl/a".into(),
            &rename,
            warning,
        )
        .unwrap();

        assert_eq!(
            ends(&received),
            vec![json!({
                "kind": "end",
                "error": null,
                "path": "/dl/a",
                "warning": "Skipped 1 special file: a/fifo\nCould not restore the permissions"
            })]
        );
    }

    #[test]
    fn after_cancelling_does_not_move_what_was_received_or_send_a_notice() {
        let moved = AtomicBool::new(false);
        let rename = || {
            moved.store(true, Ordering::SeqCst);
            Ok(None)
        };

        // The cancellation had already reported the end first.
        let taken: TransferEvents = Arc::new(Mutex::new(None));
        let placed = place_download(
            &taken,
            &AtomicBool::new(false),
            "/dl/a".into(),
            &rename,
            None,
        );
        assert_eq!(placed, Err(CANCELLED.to_owned()));

        // The cancel flag was set, and it was just about to report the end.
        let (channel, received) = collecting::<TransferEvent>();
        let events: TransferEvents = Arc::new(Mutex::new(Some(channel)));
        let placed = place_download(
            &events,
            &AtomicBool::new(true),
            "/dl/a".into(),
            &rename,
            None,
        );
        assert_eq!(placed, Err(CANCELLED.to_owned()));
        assert!(received.lock().unwrap().is_empty());
        assert!(events.lock().unwrap().is_some());

        assert!(!moved.load(Ordering::SeqCst));
    }

    #[test]
    fn terminal_output_is_sent_as_raw_bytes_and_other_notices_as_json() {
        let raw = Arc::new(Mutex::new(Vec::new()));
        let json = Arc::new(Mutex::new(Vec::new()));
        let (raw_sent, json_sent) = (raw.clone(), json.clone());
        let channel = Channel::new(move |body| {
            match body {
                InvokeResponseBody::Raw(bytes) => raw_sent.lock().unwrap().push(bytes),
                InvokeResponseBody::Json(text) => json_sent
                    .lock()
                    .unwrap()
                    .push(serde_json::from_str::<Value>(&text).unwrap()),
            }
            Ok(())
        });
        let events: TerminalEvents = Arc::new(Mutex::new(Some(channel)));

        assert!(send_terminal(
            &events,
            TerminalEvent::Output {
                data: vec![0, b'x', 255]
            }
        ));
        end_terminal(&events, terminal::Ended::cut(None));

        assert_eq!(*raw.lock().unwrap(), vec![vec![0, b'x', 255]]);
        assert_eq!(
            *json.lock().unwrap(),
            vec![json!({ "kind": "end", "error": null, "exited": false })]
        );
    }

    #[test]
    fn output_and_end_sent_later_by_a_closed_terminal_task_do_not_reach_the_ui() {
        tauri::async_runtime::block_on(async {
            let (channel, received) = collecting::<InvokeResponseBody>();
            let events: TerminalEvents = Arc::new(Mutex::new(Some(channel)));
            let (input, _inputs) = mpsc::unbounded_channel();
            Terminal {
                connection_id: "1".to_owned(),
                input,
                events: events.clone(),
                cut_at_once: Arc::default(),
                task: tauri::async_runtime::spawn(std::future::pending()),
            }
            .stop(Some("read-only mode was turned on"));

            // Even if the task from before the cut-off sends, it does not overwrite the End with a
            // reason. It reports success so that it can keep reading output until the other side
            // ends.
            assert!(send_terminal(
                &events,
                TerminalEvent::Output { data: vec![b'x'] }
            ));
            end_terminal(&events, terminal::Ended::cut(None));
            assert_eq!(
                *received.lock().unwrap(),
                vec![
                    json!({ "kind": "end", "error": "read-only mode was turned on", "exited": false })
                ]
            );
        });
    }

    #[test]
    fn a_self_ended_terminal_sends_no_second_end_on_readonly_and_is_dropped_on_next_open() {
        tauri::async_runtime::block_on(async {
            // The target is closed, so the terminal cannot connect and ends by itself.
            let (connections, _) = connections_to(false);
            connections.set_read_only("1", false).unwrap();
            let open = |channel| {
                start_terminal(
                    &connections,
                    "1".into(),
                    "default".into(),
                    "web".into(),
                    "app".into(),
                    TerminalMode::Shell,
                    (80, 24),
                    channel,
                )
                .unwrap()
            };
            let finished = |id: u64| {
                let terminals = connections.terminals.lock().unwrap();
                terminals[&id].task.inner().is_finished()
            };

            let (channel, first_events) = collecting::<InvokeResponseBody>();
            let first = open(channel);
            wait_until(|| finished(first)).await;
            assert_eq!(ends(&first_events).len(), 1);
            let (channel, second_events) = collecting::<InvokeResponseBody>();
            let second = open(channel);
            assert_eq!(
                connections
                    .terminals
                    .lock()
                    .unwrap()
                    .keys()
                    .copied()
                    .collect::<Vec<_>>(),
                vec![second]
            );

            // Making it readonly before the UI closes it does not overwrite the finished terminal's
            // End.
            wait_until(|| finished(second)).await;
            connections.set_read_only("1", true).unwrap();
            let ended = ends(&second_events);
            assert_eq!(ended.len(), 1, "{ended:?}");
            assert!(
                !ended[0]["error"].as_str().unwrap().contains("read-only"),
                "{ended:?}"
            );
        });
    }

    #[test]
    fn removes_only_the_closed_terminal_and_ignores_later_input_and_a_second_close() {
        tauri::async_runtime::block_on(async {
            // The target only accepts and does not respond. The terminal stays in the middle of
            // connecting.
            let (connections, _silent) = connections_to(true);
            connections.set_read_only("1", false).unwrap();
            let (channel, received) = collecting::<InvokeResponseBody>();
            let open = |channel| {
                start_terminal(
                    &connections,
                    "1".into(),
                    "default".into(),
                    "web".into(),
                    "app".into(),
                    TerminalMode::Shell,
                    (80, 24),
                    channel,
                )
                .unwrap()
            };
            let closed = open(channel);
            let kept = open(Channel::new(|_| Ok(())));

            close_terminal_with(&connections, closed);
            terminal_input_with(&connections, closed, "ls\n".into());
            close_terminal_with(&connections, closed);
            assert_eq!(
                connections
                    .terminals
                    .lock()
                    .unwrap()
                    .keys()
                    .copied()
                    .collect::<Vec<_>>(),
                vec![kept]
            );
            // The UI closed it itself, so no End is sent.
            assert!(ends(&received).is_empty());
        });
    }

    #[test]
    fn disconnecting_stops_only_that_connection_log_follows_and_removes_them() {
        tauri::async_runtime::block_on(async {
            let connections = Connections::default();
            // In place of follow tasks, put tasks that keep waiting while holding an owned value.
            // When cut off they let go of it.
            let follow = |connection_id: &str, id: u64| {
                let held = Arc::new(());
                let alive = Arc::downgrade(&held);
                let task = tauri::async_runtime::spawn(async move {
                    let _held = held;
                    std::future::pending::<()>().await
                });
                connections
                    .log_streams
                    .lock()
                    .unwrap()
                    .insert(id, (connection_id.to_owned(), task));
                alive
            };
            let disconnected = follow("1", 1);
            let stopped = follow("2", 2);
            let kept = follow("2", 3);

            disconnect(&connections, "1");
            stop_logs_with(&connections, 2);
            assert_eq!(
                connections
                    .log_streams
                    .lock()
                    .unwrap()
                    .keys()
                    .copied()
                    .collect::<Vec<_>>(),
                vec![3]
            );
            wait_until(|| disconnected.upgrade().is_none() && stopped.upgrade().is_none()).await;
            assert!(kept.upgrade().is_some());
        });
    }

    #[test]
    fn when_the_ui_starts_loading_disconnects_all_and_new_connections_work_afterwards() {
        tauri::async_runtime::block_on(async {
            // On the first load there is nothing to stop. Nothing happens.
            let empty = Connections::default();
            empty.disconnect_all();
            assert!(empty.clients.lock().unwrap().connections.is_empty());

            // The target does not respond, so the follow, terminal and download stay in the middle
            // of connecting.
            let (connections, _silent) = connections_to(true);
            let client = connections.client("1").unwrap();
            connections.insert("2", client.clone(), true);
            connections.set_read_only("1", false).unwrap();
            let destination = scratch_dir("page-load");
            let download = |connection_id: &str| {
                start_download(
                    &connections,
                    Arc::default(),
                    connection_id.into(),
                    pod("web"),
                    "/var/log".into(),
                    destination.display().to_string(),
                    Channel::new(|_| Ok(())),
                )
            };
            let logs = |connection_id: &str| {
                start_logs(
                    &connections,
                    connection_id.into(),
                    "default".into(),
                    "web".into(),
                    None,
                    None,
                    LogRead::Follow,
                    Channel::new(|_| Ok(())),
                )
            };
            start_terminal(
                &connections,
                "1".into(),
                "default".into(),
                "web".into(),
                "app".into(),
                TerminalMode::Shell,
                (80, 24),
                Channel::new(|_| Ok(())),
            )
            .unwrap();
            logs("2").unwrap();
            let old = download("1").unwrap();
            connections.port_forwards.watch(0, Box::new(|_| true));
            assert_eq!(connections.port_forwards.watcher_count(), 1);
            connections.watch_access(1, Box::new(|_| true));
            // Wait until the download has created its working files (as in other tests).
            let settle = || tokio::time::sleep(std::time::Duration::from_millis(300));
            settle().await;

            connections.disconnect_all();
            assert!(connections.clients.lock().unwrap().connections.is_empty());
            // No readonly subscription of the previous screen remains either.
            assert!(
                connections
                    .clients
                    .lock()
                    .unwrap()
                    .access_watchers
                    .is_empty()
            );
            assert!(connections.log_streams.lock().unwrap().is_empty());
            assert!(connections.terminals.lock().unwrap().is_empty());
            assert!(connections.transfers.lock().unwrap().is_empty());
            assert_eq!(connections.port_forwards.watcher_count(), 0);
            // The previous screen's connections cannot be used.
            let refused = logs("1").unwrap_err();
            assert!(refused.contains("connection not found"), "{refused}");

            // With a connection the new screen made, both a download that uses the working location
            // and a follow can be started. The ID does not overlap earlier ones.
            connections.insert("3", client, true);
            assert!(download("3").unwrap() > old);
            logs("3").unwrap();
            assert_eq!(connections.transfers.lock().unwrap().len(), 1);
            assert_eq!(connections.log_streams.lock().unwrap().len(), 1);
            settle().await;

            connections.disconnect_all();
            // The working directory of a cut-off download is removed when the task is dropped.
            wait_until(|| std::fs::read_dir(&destination).unwrap().count() == 0).await;
            std::fs::remove_dir_all(&destination).unwrap();
        });
    }

    #[test]
    fn a_connection_started_before_a_reload_is_not_added_after_it() {
        tauri::async_runtime::block_on(async {
            let (connections, _silent) = connections_to(true);
            let client = connections.client("1").unwrap();
            // The UI was reloaded while connecting.
            let before = connections.generation.load(Ordering::SeqCst);
            connections.disconnect_all();
            assert_eq!(
                connections.admit(
                    before,
                    connections.new_connection_id(),
                    connection(client.clone(), true)
                ),
                None
            );
            assert!(connections.clients.lock().unwrap().connections.is_empty());
            // What the screen after the reload connected is added.
            let after = connections.generation.load(Ordering::SeqCst);
            assert!(
                connections
                    .admit(
                        after,
                        connections.new_connection_id(),
                        connection(client, true)
                    )
                    .is_some()
            );
            assert_eq!(connections.clients.lock().unwrap().connections.len(), 1);
        });
    }

    #[test]
    fn panic_records_are_appended_to_a_file_and_nothing_happens_if_it_cannot_be_written() {
        let directory = scratch_dir("panic-log");
        let path = directory.join("panic.log");
        append_panic(&path, "first\n");
        append_panic(&path, "second\n");
        assert_eq!(std::fs::read_to_string(&path).unwrap(), "first\nsecond\n");
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let mode = std::fs::metadata(&path).unwrap().permissions().mode();
            assert_eq!(mode & 0o777, 0o600);
        }
        // At a location that cannot be written (inside a missing directory), the failure is
        // discarded.
        append_panic(&directory.join("missing").join("panic.log"), "lost\n");
        std::fs::remove_dir_all(&directory).unwrap();
    }

    fn forward_target(kind: &str, name: &str) -> portforward::ForwardTarget {
        portforward::ForwardTarget {
            kind: kind.into(),
            name: name.into(),
        }
    }

    /// Starts on a free local port against a target in default.
    async fn forward_to(
        connections: &Connections,
        target: portforward::ForwardTarget,
        port: u16,
    ) -> PortForward {
        let request = ForwardRequest {
            namespace: "default".into(),
            target,
            port,
            local_port: None,
        };
        match forward_with(connections, "1".into(), request).await {
            StartOutcome::Started { forward } => forward,
            other => panic!("{other:?}"),
        }
    }

    async fn dev_client() -> kube::Client {
        cluster::connect(
            &KubeconfigSource::Default,
            cluster::DEV_CONTEXT,
            &Arc::default(),
        )
        .await
        .unwrap()
        .0
    }

    /// Creates a check Pod in default, waits until it is running and then runs check. Whether the
    /// wait fails or check fails, the check Pod is deleted.
    async fn with_pod(client: &kube::Client, manifest: Value, check: impl Future<Output = ()>) {
        use futures::FutureExt;
        use k8s_openapi::api::core::v1::Pod;
        let pods: kube::Api<Pod> = kube::Api::namespaced(client.clone(), "default");
        let name = manifest["metadata"]["name"].as_str().unwrap().to_owned();
        pods.create(
            &kube::api::PostParams::default(),
            &serde_json::from_value(manifest).unwrap(),
        )
        .await
        .unwrap();
        let checked = std::panic::AssertUnwindSafe(async {
            let mut running = false;
            for _ in 0..60 {
                let phase = pods
                    .get(&name)
                    .await
                    .unwrap()
                    .status
                    .and_then(|status| status.phase);
                if phase.as_deref() == Some("Running") {
                    running = true;
                    break;
                }
                tokio::time::sleep(std::time::Duration::from_secs(1)).await;
            }
            assert!(running, "{name} did not start");
            check.await;
        })
        .catch_unwind()
        .await;
        let _ = pods
            .delete(
                &name,
                &DeleteParams {
                    grace_period_seconds: Some(0),
                    ..DeleteParams::default()
                },
            )
            .await;
        if let Err(panic) = checked {
            std::panic::resume_unwind(panic);
        }
    }

    /// Waits until the end notice arrives.
    async fn wait_end(received: &Arc<Mutex<Vec<Value>>>) -> Value {
        for _ in 0..1200 {
            if let Some(end) = ends(received).pop() {
                return end;
            }
            tokio::time::sleep(std::time::Duration::from_millis(100)).await;
        }
        panic!("the transfer did not end: {:?}", received.lock().unwrap());
    }

    /// Lists the contents of a local directory (relative paths and contents) in name order.
    fn tree(root: &std::path::Path) -> Vec<(String, Vec<u8>)> {
        let mut found = Vec::new();
        let mut pending = vec![root.to_path_buf()];
        while let Some(directory) = pending.pop() {
            for entry in std::fs::read_dir(&directory).unwrap() {
                let path = entry.unwrap().path();
                let name = path.strip_prefix(root).unwrap().display().to_string();
                if path.is_dir() {
                    found.push((format!("{name}/"), Vec::new()));
                    pending.push(path);
                } else {
                    found.push((name, std::fs::read(&path).unwrap()));
                }
            }
        }
        found.sort();
        found
    }

    // Actually connects to the development cluster (the k3s of compose). Creates a check Pod in
    // default and deletes it at the end.
    #[test]
    #[ignore = "requires the development cluster"]
    fn port_forwards_to_a_development_cluster_pod_and_transfers_files() {
        tauri::async_runtime::block_on(async {
            let client = dev_client().await;
            let name = format!("stelaro-pf-{}", std::process::id());
            let check = async {
                check_forward(&client, &name).await;
                check_transfer(&client, &name).await;
            };
            with_pod(
                &client,
                json!({
                    "apiVersion": "v1", "kind": "Pod",
                    "metadata": { "name": name },
                    "spec": {
                        "terminationGracePeriodSeconds": 0,
                        "containers": [{
                            "name": "app", "image": "busybox", "imagePullPolicy": "IfNotPresent",
                            "command": ["sh", "-c", "mkdir -p /www && echo stelaro-pf > /www/index.html && exec httpd -f -p 8080 -h /www"]
                        }]
                    }
                }),
                check,
            )
            .await;
        });
    }

    // Actually connects to the development cluster (the k3s of compose). Creates a check Pod in
    // default and deletes it at the end.
    #[test]
    #[ignore = "requires the development cluster"]
    fn development_cluster_reconnect_keeps_the_forward_reachable_on_the_same_local_port() {
        tauri::async_runtime::block_on(async {
            let log = Arc::new(OperationLog::default());
            let source = KubeconfigSource::Default;
            let shown = cluster::list_contexts(&source, &log, None)
                .unwrap()
                .contexts
                .into_iter()
                .find(|context| context.name == cluster::DEV_CONTEXT)
                .unwrap();
            let proof = cluster::ConnectProof::Shown {
                definition_digest: shown.definition_digest.unwrap(),
            };
            let cluster::Connected {
                client,
                origin,
                version,
                ..
            } = cluster::connect_shown(
                &source,
                cluster::DEV_CONTEXT,
                &proof,
                None,
                None,
                None,
                &log,
            )
            .await
            .unwrap();
            assert!(version.git_version.starts_with("v1."), "{version:?}");
            let name = format!("stelaro-reconnect-{}", std::process::id());
            let check = async {
                let connections = with_workspace();
                connections.clients.lock().unwrap().connections.insert(
                    "1".into(),
                    Connection {
                        origin,
                        ..connection(client.clone(), true)
                    },
                );
                let forward = forward_to(&connections, forward_target("/Pod", &name), 8080).await;
                // Even after it is Running, it takes a little while for httpd to start listening.
                let reached = || async {
                    for _ in 0..30 {
                        if http_get(forward.local_port)
                            .await
                            .is_some_and(|response| response.contains("stelaro-pf"))
                        {
                            return true;
                        }
                        tokio::time::sleep(std::time::Duration::from_secs(1)).await;
                    }
                    false
                };
                assert!(reached().await, "no response through the forward");

                reconnect_with(&connections, "1", |origin, hooks| {
                    let log = log.clone();
                    async move {
                        let made = cluster::reconnect(&origin, Some(hooks), &log).await;
                        made.map(|(client, _, _)| client)
                    }
                })
                .await
                .unwrap();

                assert!(reached().await, "no response after reconnecting");
                let [after] = connections.port_forwards.list().try_into().unwrap();
                assert_eq!(after.local_port, forward.local_port);
                assert!(
                    connections.writable("1", &Destination::Cluster).is_err(),
                    "readonly is kept"
                );
            };
            with_pod(
                &client,
                json!({
                    "apiVersion": "v1", "kind": "Pod",
                    "metadata": { "name": name },
                    "spec": {
                        "terminationGracePeriodSeconds": 0,
                        "containers": [{
                            "name": "app", "image": "busybox", "imagePullPolicy": "IfNotPresent",
                            "command": ["sh", "-c", "mkdir -p /www && echo stelaro-pf > /www/index.html && exec httpd -f -p 8080 -h /www"]
                        }]
                    }
                }),
                check,
            )
            .await;
        });
    }

    async fn check_forward(client: &kube::Client, name: &str) {
        let connections = with_workspace();
        connections.insert("1", client.clone(), true);

        // Port forwarding can be used while readonly and does not stop when made readonly.
        let forward = forward_to(&connections, forward_target("/Pod", name), 8080).await;
        connections.set_read_only("1", true).unwrap();
        let address = ("127.0.0.1", forward.local_port);
        // Even after it is Running, it takes a little while for httpd to start listening.
        let mut response = None;
        for _ in 0..30 {
            response = http_get(forward.local_port)
                .await
                .filter(|response| response.contains("stelaro-pf"));
            if response.is_some() {
                break;
            }
            tokio::time::sleep(std::time::Duration::from_secs(1)).await;
        }
        assert!(response.is_some(), "no response through the forward");
        // Open connections are counted, and the count goes back down when they close. Wait for the
        // cleanup of the earlier requests to finish before counting.
        let count = || connections.port_forwards.list()[0].tcp_connections;
        let settle = |want: u32| async move {
            for _ in 0..100 {
                if count() == want {
                    break;
                }
                tokio::time::sleep(std::time::Duration::from_millis(100)).await;
            }
            assert_eq!(count(), want);
        };
        settle(0).await;
        // Even for a connection httpd closes first (after the HTTP response), no failure remains if
        // it ends well.
        assert_eq!(connections.port_forwards.list()[0].error, None);
        let idle = tokio::net::TcpStream::connect(address).await.unwrap();
        settle(1).await;
        drop(idle);
        settle(0).await;
        assert_eq!(connections.port_forwards.list()[0].error, None);

        // A connection the local side cut midway (RST) does not count as a failure. Failures until
        // httpd starts listening are counted, so check that the number does not increase from
        // there.
        let failures = || connections.port_forwards.list()[0].failures;
        let before = failures();
        let mut cut = tokio::net::TcpStream::connect(address).await.unwrap();
        tokio::io::AsyncWriteExt::write_all(&mut cut, b"GET / HTTP/1.0\r\n")
            .await
            .unwrap();
        settle(1).await;
        cut.set_zero_linger().unwrap();
        drop(cut);
        settle(0).await;
        assert_eq!(failures(), before);

        // For a port nothing listens on, the per-connection failure remains.
        let unused = forward_to(&connections, forward_target("/Pod", name), 9).await;
        let _ = http_get(unused.local_port).await;
        let mut error = None;
        for _ in 0..100 {
            error = connections
                .port_forwards
                .list()
                .into_iter()
                .find(|forward| forward.id == unused.id)
                .and_then(|forward| forward.error);
            if error.is_some() {
                break;
            }
            tokio::time::sleep(std::time::Duration::from_millis(100)).await;
        }
        assert!(error.is_some(), "no error for a closed port");
        // Failures on the Pod side also remain in the failure count and the last failure message.
        let failed = connections
            .port_forwards
            .list()
            .into_iter()
            .find(|forward| forward.id == unused.id)
            .unwrap();
        assert!(failed.failures >= 1);
        assert_eq!(failed.last_failure, error);

        // Stopping it also stops listening.
        connections.port_forwards.stop(forward.id);
        let mut closed = false;
        for _ in 0..50 {
            if tokio::net::TcpStream::connect(address).await.is_err() {
                closed = true;
                break;
            }
            tokio::time::sleep(std::time::Duration::from_millis(100)).await;
        }
        assert!(closed, "still listening after stop");
        // Disconnecting stops the rest too.
        disconnect(&connections, "1");
        assert!(connections.port_forwards.list().is_empty());
    }

    // Actually connects to the development cluster (the k3s of compose). Creates a check Deployment
    // and Service in default and deletes them at the end.
    #[test]
    #[ignore = "requires the development cluster"]
    fn development_cluster_service_pod_replacement_keeps_the_local_port_and_one_batch() {
        use futures::FutureExt;
        use k8s_openapi::api::apps::v1::Deployment;
        use k8s_openapi::api::core::v1::Service;
        tauri::async_runtime::block_on(async {
            let log = Arc::new(OperationLog::default());
            let source = KubeconfigSource::Default;
            let client = cluster::connect(&source, cluster::DEV_CONTEXT, &log)
                .await
                .unwrap()
                .0;
            let name = format!("stelaro-pf-service-{}", std::process::id());
            let labels = json!({ "app": name });
            let deployments: kube::Api<Deployment> =
                kube::Api::namespaced(client.clone(), "default");
            let services: kube::Api<Service> = kube::Api::namespaced(client.clone(), "default");
            let deployment = json!({
                "apiVersion": "apps/v1", "kind": "Deployment", "metadata": { "name": name },
                "spec": {
                    "selector": { "matchLabels": labels },
                    "template": {
                        "metadata": { "labels": labels },
                        "spec": {
                            "terminationGracePeriodSeconds": 0,
                            "containers": [{
                                "name": "app", "image": "busybox", "imagePullPolicy": "IfNotPresent",
                                "command": ["sh", "-c", "mkdir -p /www && echo stelaro-pf > /www/index.html && exec httpd -f -p 8080 -h /www"],
                                "ports": [{ "name": "http", "containerPort": 8080 }],
                                "readinessProbe": { "tcpSocket": { "port": 8080 }, "periodSeconds": 1 }
                            }]
                        }
                    }
                }
            });
            let service = json!({
                "apiVersion": "v1", "kind": "Service", "metadata": { "name": name },
                "spec": { "selector": labels, "ports": [{ "port": 80, "targetPort": "http" }] }
            });
            let post = kube::api::PostParams::default();
            let checked = std::panic::AssertUnwindSafe(async {
                deployments
                    .create(&post, &serde_json::from_value(deployment).unwrap())
                    .await
                    .unwrap();
                services
                    .create(&post, &serde_json::from_value(service).unwrap())
                    .await
                    .unwrap();
                check_service(&client, &name, &log).await;
            })
            .catch_unwind()
            .await;
            let _ = services.delete(&name, &DeleteParams::default()).await;
            let _ = deployments.delete(&name, &DeleteParams::default()).await;
            if let Err(panic) = checked {
                std::panic::resume_unwind(panic);
            }
        });
    }

    async fn check_service(client: &kube::Client, name: &str, log: &OperationLog) {
        use k8s_openapi::api::core::v1::Pod;
        let connections = with_workspace();
        connections.insert("1", client.clone(), true);
        let request = ForwardRequest {
            namespace: "default".into(),
            target: forward_target("/Service", name),
            port: 80,
            local_port: None,
        };
        // Until it is ready, gives the reason and does not start.
        let mut started = None;
        for _ in 0..60 {
            match forward_with(&connections, "1".into(), request.clone()).await {
                StartOutcome::Started { forward } => {
                    started = Some(forward);
                    break;
                }
                StartOutcome::Failed { error } => {
                    assert!(
                        error.starts_with("no pods match") || error.starts_with("no ready pod"),
                        "{error}"
                    );
                }
                other => panic!("{other:?}"),
            }
            tokio::time::sleep(std::time::Duration::from_secs(1)).await;
        }
        let forward = started.expect("the pod did not become ready");
        let reached = || async {
            http_get(forward.local_port)
                .await
                .is_some_and(|body| body.contains("stelaro-pf"))
        };
        assert!(reached().await, "no response through the forward");

        let pods: kube::Api<Pod> = kube::Api::namespaced(client.clone(), "default");
        let old = forward.pod.clone().unwrap();
        pods.delete(&old, &DeleteParams::default()).await.unwrap();
        let mut back = false;
        for _ in 0..60 {
            back = reached().await;
            if back && connections.port_forwards.list()[0].pod.as_ref() != Some(&old) {
                break;
            }
            tokio::time::sleep(std::time::Duration::from_millis(500)).await;
        }
        assert!(back, "no response after the pod was replaced");
        // After the arriving response has been read to the end, the relay ends and the previous
        // failure clears.
        for _ in 0..50 {
            if connections.port_forwards.list()[0].error.is_none() {
                break;
            }
            tokio::time::sleep(std::time::Duration::from_millis(100)).await;
        }
        let [after] = connections.port_forwards.list().try_into().unwrap();
        assert_ne!(after.pod.as_ref(), Some(&old));
        assert_eq!(after.local_port, forward.local_port);
        assert_eq!(after.error, None);
        disconnect(&connections, "1");

        // The forward's requests, including those switched to WebSocket, go into one batch.
        let id = format!("forward-{}", forward.id);
        let entries = log.entries();
        let own: Vec<_> = entries
            .iter()
            .filter(|entry| entry.batch.as_ref().is_some_and(|batch| batch.id == id))
            .collect();
        let switched = |entry: &&&operations::Operation| {
            entry.status == Some(101) && entry.target.contains("/portforward")
        };
        assert!(own.iter().filter(switched).count() >= 2, "{own:?}");
        assert!(own.iter().any(|entry| entry.target.contains("/services/")));
        assert!(
            entries
                .iter()
                .filter(|entry| entry.target.contains("/portforward"))
                .all(|entry| entry.batch.is_some())
        );
    }

    // Actually connects to the development cluster (the k3s of compose). Creates a check Pod in
    // default, deletes and recreates it, and deletes it at the end.
    #[test]
    #[ignore = "requires the development cluster"]
    fn development_cluster_pod_deleted_or_recreated_makes_the_forward_close_with_a_reason() {
        tauri::async_runtime::block_on(async {
            let client = dev_client().await;
            let name = format!("stelaro-pf-gone-{}", std::process::id());
            let manifest = json!({
                "apiVersion": "v1", "kind": "Pod",
                "metadata": { "name": name },
                "spec": {
                    "terminationGracePeriodSeconds": 0,
                    "containers": [{
                        "name": "app", "image": "busybox", "imagePullPolicy": "IfNotPresent",
                        "command": ["sh", "-c", "mkdir -p /www && echo stelaro-pf > /www/index.html && exec httpd -f -p 8080 -h /www"]
                    }]
                }
            });
            with_pod(
                &client,
                manifest.clone(),
                check_replaced(&client, &name, manifest),
            )
            .await;
        });
    }

    async fn check_replaced(client: &kube::Client, name: &str, manifest: Value) {
        use k8s_openapi::api::core::v1::Pod;
        let connections = with_workspace();
        connections.insert("1", client.clone(), true);
        let forward = forward_to(&connections, forward_target("/Pod", name), 8080).await;
        let pods: kube::Api<Pod> = kube::Api::namespaced(client.clone(), "default");
        // To a Pod that has not been replaced, open the portforward, then check the Pod, and relay.
        // Connections before httpd starts listening count as failures, so repeat until it gets
        // through and take the failure count at that point as the baseline.
        let mut reached = false;
        for _ in 0..30 {
            if http_get(forward.local_port)
                .await
                .is_some_and(|body| body.contains("stelaro-pf"))
            {
                reached = true;
                break;
            }
            tokio::time::sleep(std::time::Duration::from_secs(1)).await;
        }
        assert!(reached, "the forward did not reach {name}");
        let [current] = connections.port_forwards.list().try_into().unwrap();
        let baseline = current.failures;
        // Waits for the failure count to increase by want from the baseline and returns the last
        // failure message.
        let failed = |want: u32| {
            let connections = &connections;
            async move {
                for _ in 0..100 {
                    let [current] = connections.port_forwards.list().try_into().unwrap();
                    if current.failures == baseline + want {
                        assert_eq!(current.error, current.last_failure);
                        return current.last_failure.unwrap_or_default();
                    }
                    tokio::time::sleep(std::time::Duration::from_millis(100)).await;
                }
                panic!("failures did not reach {want}");
            }
        };

        // Does not connect to a deleted Pod; closes the connection and gives the reason.
        pods.delete(
            name,
            &DeleteParams {
                grace_period_seconds: Some(0),
                ..DeleteParams::default()
            },
        )
        .await
        .unwrap();
        let mut gone = false;
        for _ in 0..60 {
            if let Err(kube::Error::Api(status)) = pods.get(name).await
                && status.code == 404
            {
                gone = true;
                break;
            }
            tokio::time::sleep(std::time::Duration::from_secs(1)).await;
        }
        assert!(gone, "{name} was not deleted");
        assert_eq!(http_get(forward.local_port).await.unwrap_or_default(), "");
        let error = failed(1).await;
        assert!(error.contains("no longer exists"), "{error}");

        // Does not silently connect to a Pod recreated under the same name either.
        pods.create(
            &kube::api::PostParams::default(),
            &serde_json::from_value(manifest.clone()).unwrap(),
        )
        .await
        .unwrap();
        let mut running = false;
        for _ in 0..60 {
            let phase = pods
                .get(name)
                .await
                .unwrap()
                .status
                .and_then(|status| status.phase);
            if phase.as_deref() == Some("Running") {
                running = true;
                break;
            }
            tokio::time::sleep(std::time::Duration::from_secs(1)).await;
        }
        assert!(running, "{name} did not start again");
        assert_eq!(http_get(forward.local_port).await.unwrap_or_default(), "");
        let error = failed(2).await;
        assert!(error.contains("was recreated"), "{error}");
        // The forward stays in the list until Stop.
        assert_eq!(connections.port_forwards.list().len(), 1);
        disconnect(&connections, "1");

        // relay opens the portforward and then checks the Pod. As its premise, check that an opened
        // portforward is bound to the Pod as of when it was opened and does not flow to a Pod later
        // recreated under the same name.
        check_portforward_stays_on_opened_pod(&pods, name, manifest).await;
    }

    async fn check_portforward_stays_on_opened_pod(
        pods: &kube::Api<k8s_openapi::api::core::v1::Pod>,
        name: &str,
        manifest: Value,
    ) {
        use tokio::io::{AsyncReadExt, AsyncWriteExt};
        let mut forwarder = pods.portforward(name, &[8080]).await.unwrap();
        let mut upstream = forwarder.take_stream(8080).unwrap();
        // With a grace period of 0, it disappears from the API before the container stops. To check
        // after the old Pod has really stopped, delete it with a grace period.
        pods.delete(
            name,
            &DeleteParams {
                grace_period_seconds: Some(1),
                ..DeleteParams::default()
            },
        )
        .await
        .unwrap();
        let mut gone = false;
        for _ in 0..60 {
            if let Err(kube::Error::Api(status)) = pods.get(name).await
                && status.code == 404
            {
                gone = true;
                break;
            }
            tokio::time::sleep(std::time::Duration::from_secs(1)).await;
        }
        assert!(gone, "{name} was not deleted");
        // The recreated Pod returns a different body. If this body arrives on the old stream, it
        // shows that it flowed to the recreated Pod.
        let mut renewed = manifest;
        renewed["spec"]["containers"][0]["command"] = json!([
            "sh",
            "-c",
            "mkdir -p /www && echo stelaro-pf-renewed > /www/index.html && exec httpd -f -p 8080 -h /www"
        ]);
        pods.create(
            &kube::api::PostParams::default(),
            &serde_json::from_value(renewed).unwrap(),
        )
        .await
        .unwrap();
        let mut running = false;
        for _ in 0..60 {
            let phase = pods
                .get(name)
                .await
                .unwrap()
                .status
                .and_then(|status| status.phase);
            if phase.as_deref() == Some("Running") {
                running = true;
                break;
            }
            tokio::time::sleep(std::time::Duration::from_secs(1)).await;
        }
        assert!(running, "{name} did not start again");
        let _ = upstream.write_all(b"GET / HTTP/1.0\r\n\r\n").await;
        let mut answer = Vec::new();
        let _ = tokio::time::timeout(
            std::time::Duration::from_secs(10),
            upstream.read_to_end(&mut answer),
        )
        .await;
        let answer = String::from_utf8_lossy(&answer);
        assert!(!answer.contains("stelaro-pf-renewed"), "{answer}");
        forwarder.abort();

        // Read the same way, a response does arrive from a portforward newly opened to the
        // recreated Pod. This rules out that the check above passed only because of how the
        // response is read.
        let mut forwarder = pods.portforward(name, &[8080]).await.unwrap();
        let mut upstream = forwarder.take_stream(8080).unwrap();
        upstream.write_all(b"GET / HTTP/1.0\r\n\r\n").await.unwrap();
        let mut answer = Vec::new();
        let _ = tokio::time::timeout(
            std::time::Duration::from_secs(10),
            upstream.read_to_end(&mut answer),
        )
        .await;
        let answer = String::from_utf8_lossy(&answer);
        assert!(answer.contains("stelaro-pf-renewed"), "{answer}");
        forwarder.abort();
    }

    async fn check_transfer(client: &kube::Client, name: &str) {
        let connections = with_workspace();
        connections.insert("1", client.clone(), true);

        // Send: a nested directory and a binary file.
        let local = scratch_dir("dev-upload");
        let folder = format!("stelaro-cp-{}", std::process::id());
        let source = local.join(&folder);
        std::fs::create_dir_all(source.join("nested/deeper")).unwrap();
        std::fs::write(source.join("hello.txt"), "hello\n").unwrap();
        std::fs::write(
            source.join("nested/data.bin"),
            (0..=255u8).cycle().take(3_000_000).collect::<Vec<_>>(),
        )
        .unwrap();
        std::fs::write(source.join("nested/deeper/empty"), "").unwrap();
        // Cannot send while readonly.
        assert!(
            start_upload(
                &connections,
                Arc::default(),
                "1".into(),
                pod(name),
                entries_of(&source),
                "/tmp".into(),
                transfer::UploadOwner::Container,
                Channel::new(|_| Ok(()))
            )
            .unwrap_err()
            .contains("read-only")
        );
        connections.set_read_only("1", false).unwrap();
        let (events, received) = collecting();
        start_upload(
            &connections,
            Arc::default(),
            "1".into(),
            pod(name),
            entries_of(&source),
            "/tmp".into(),
            transfer::UploadOwner::Container,
            events,
        )
        .unwrap();
        assert_eq!(
            wait_end(&received).await,
            json!({ "kind": "end", "error": null, "path": "/tmp", "warning": null })
        );
        let progress: Vec<Value> = received
            .lock()
            .unwrap()
            .iter()
            .filter(|event| event["kind"] == "progress")
            .cloned()
            .collect();
        let last = progress.last().unwrap();
        assert_eq!(last["bytes"], last["total"]);

        // If there is no location to place into, fail without waiting forever.
        let (events, received) = collecting();
        start_upload(
            &connections,
            Arc::default(),
            "1".into(),
            pod(name),
            entries_of(&source),
            "/missing/place".into(),
            transfer::UploadOwner::Container,
            events,
        )
        .unwrap();
        let failed = wait_end(&received).await;
        assert!(
            failed["error"].as_str().unwrap().contains("/missing/place"),
            "{failed}"
        );

        // Receive: the contents are the same as what was sent.
        let back = scratch_dir("dev-download");
        let (events, received) = collecting();
        start_download(
            &connections,
            Arc::default(),
            "1".into(),
            pod(name),
            format!("/tmp/{folder}/"),
            back.display().to_string(),
            events,
        )
        .unwrap();
        let ended = wait_end(&received).await;
        assert_eq!(ended["error"], Value::Null, "{ended}");
        assert_eq!(ended["path"], back.join(&folder).display().to_string());
        assert_eq!(tree(&back.join(&folder)), tree(&source));
        // Leave no working directory. It is removed after reporting where it was placed, so wait
        // until it disappears.
        wait_until(|| std::fs::read_dir(&back).unwrap().count() == 1).await;

        // Do not receive if it already exists. A missing one fails with tar's reason.
        assert!(
            start_download(
                &connections,
                Arc::default(),
                "1".into(),
                pod(name),
                format!("/tmp/{folder}"),
                back.display().to_string(),
                Channel::new(|_| Ok(()))
            )
            .unwrap_err()
            .contains("already exists")
        );
        let (events, received) = collecting();
        start_download(
            &connections,
            Arc::default(),
            "1".into(),
            pod(name),
            "/tmp/stelaro-missing".into(),
            back.display().to_string(),
            events,
        )
        .unwrap();
        let failed = wait_end(&received).await;
        assert!(
            failed["error"]
                .as_str()
                .unwrap()
                .contains("stelaro-missing"),
            "{failed}"
        );
        assert_eq!(std::fs::read_dir(&back).unwrap().count(), 1);

        std::fs::remove_dir_all(&local).unwrap();
        std::fs::remove_dir_all(&back).unwrap();
    }

    /// Sends a GET to a local port and reads the response. Even if the target keeps the connection
    /// without responding, does not wait forever.
    async fn http_get(port: u16) -> Option<String> {
        use tokio::io::{AsyncReadExt, AsyncWriteExt};
        let mut socket = tokio::net::TcpStream::connect(("127.0.0.1", port))
            .await
            .ok()?;
        socket.write_all(b"GET / HTTP/1.0\r\n\r\n").await.ok()?;
        let mut response = String::new();
        tokio::time::timeout(
            std::time::Duration::from_secs(5),
            socket.read_to_string(&mut response),
        )
        .await
        .ok()?
        .ok()?;
        Some(response)
    }

    // GNU tar does not check the -C location for an empty archive, so the check before sending does
    // not reveal that the location is missing. Even then, fail naming the location without waiting
    // forever. Creates a check Pod in default and deletes it at the end.
    #[test]
    #[ignore = "requires the development cluster"]
    fn upload_to_missing_location_on_a_gnu_tar_pod_in_dev_cluster_fails_without_hanging() {
        tauri::async_runtime::block_on(async {
            let client = dev_client().await;
            let name = format!("stelaro-gnu-tar-{}", std::process::id());
            let manifest = json!({
                "apiVersion": "v1", "kind": "Pod",
                "metadata": { "name": name },
                "spec": {
                    "terminationGracePeriodSeconds": 0,
                    "containers": [{
                        "name": "app", "image": "debian:bookworm-slim", "imagePullPolicy": "IfNotPresent",
                        "command": ["sleep", "3600"]
                    }]
                }
            });
            let check = async {
                let connections = with_workspace();
                connections.insert("1", client.clone(), true);
                connections.set_read_only("1", false).unwrap();
                let local = scratch_dir("dev-gnu-tar");
                std::fs::write(local.join("data.txt"), "data").unwrap();
                let (events, received) = collecting();
                let started = std::time::Instant::now();
                start_upload(
                    &connections,
                    Arc::default(),
                    "1".into(),
                    pod(&name),
                    entries_of(&local.join("data.txt")),
                    "/no/such/dir".into(),
                    transfer::UploadOwner::Container,
                    events,
                )
                .unwrap();
                let failed = wait_end(&received).await;
                // If tar ends first it is that reason, and if the ending does not arrive it is the
                // timeout reason. Both name the location.
                assert!(
                    failed["error"].as_str().unwrap().contains("/no/such/dir"),
                    "{failed}"
                );
                let limit = transfer::STALL_TIMEOUT + std::time::Duration::from_secs(10);
                assert!(started.elapsed() < limit, "{:?}", started.elapsed());
                std::fs::remove_dir_all(&local).unwrap();
            };
            with_pod(&client, manifest, check).await;
        });
    }

    /// Runs a command in the app container of the check Pod and returns standard output.
    async fn output_of(client: &kube::Client, pod: &str, command: &[&str]) -> String {
        use k8s_openapi::api::core::v1::Pod;
        use tokio::io::AsyncReadExt;
        let pods: kube::Api<Pod> = kube::Api::namespaced(client.clone(), "default");
        let params = kube::api::AttachParams::default()
            .container("app")
            .stderr(false);
        let mut process = pods.exec(pod, command.to_vec(), &params).await.unwrap();
        let mut output = String::new();
        process
            .stdout()
            .unwrap()
            .read_to_string(&mut output)
            .await
            .unwrap();
        process.join().await.unwrap();
        output
    }

    // A canceled tar left behind keeps using the container's disk and CPU. The folder listing is
    // also checked with the same Pod.
    #[test]
    #[ignore = "requires the development cluster"]
    fn development_cluster_cancelled_download_leaves_no_tar_and_folders_can_be_listed() {
        tauri::async_runtime::block_on(async {
            let client = dev_client().await;
            let name = format!("stelaro-stop-tar-{}", std::process::id());
            let manifest = json!({
                "apiVersion": "v1", "kind": "Pod",
                "metadata": { "name": name },
                "spec": {
                    "terminationGracePeriodSeconds": 0,
                    "containers": [{
                        "name": "app", "image": "busybox:1.36", "imagePullPolicy": "IfNotPresent",
                        "command": ["sh", "-c", "mkdir -p '/data/a b/deep' && echo hi > '/data/a b/note' && ln -s 'a b' /data/link && exec sleep 3600"]
                    }]
                }
            });
            let check = async {
                let connections = with_workspace();
                connections.insert("1", client.clone(), true);
                let processes = || output_of(&client, &name, &["ps", "-o", "args"]);
                // Place a file of a size that does not finish before canceling.
                let back = scratch_dir("dev-stop-tar");
                output_of(
                    &client,
                    &name,
                    &["dd", "if=/dev/zero", "of=/data/big", "bs=1M", "count=400"],
                )
                .await;
                let (events, received) = collecting();
                let id = start_download(
                    &connections,
                    Arc::default(),
                    "1".into(),
                    pod(&name),
                    "/data".into(),
                    back.display().to_string(),
                    events,
                )
                .unwrap();
                wait_until(|| {
                    received
                        .lock()
                        .unwrap()
                        .iter()
                        .any(|event| event["kind"] == "progress")
                })
                .await;
                let running = processes().await;
                assert!(running.contains("tar cf - -C /"), "{running}");
                cancel_transfer_with(&connections, id);
                assert_eq!(wait_end(&received).await["kind"], "cancelled");
                let mut left = String::new();
                for _ in 0..50 {
                    left = processes().await;
                    if !left.contains("tar cf") && !left.contains("cat") {
                        break;
                    }
                    tokio::time::sleep(std::time::Duration::from_millis(200)).await;
                }
                assert!(!left.contains("tar cf") && !left.contains("cat"), "{left}");
                std::fs::remove_dir_all(&back).unwrap();

                let pods = kube::Api::namespaced(client.clone(), "default");
                let listed = folder::list(&pods, &name, "app", "/data").await.unwrap();
                let listed = serde_json::to_value(listed).unwrap();
                assert_eq!(listed["namesOnly"], false, "{listed}");
                let entry = |wanted: &str| {
                    listed["entries"]
                        .as_array()
                        .unwrap()
                        .iter()
                        .find(|entry| entry["name"] == wanted)
                        .cloned()
                        .unwrap_or_default()
                };
                assert_eq!(entry("a b")["kind"], "folder", "{listed}");
                assert_eq!(entry("big")["size"], 400 * 1024 * 1024);
                assert_eq!(entry("link")["target"], "a b");
                // A folder a link points to can be opened too.
                let inside = folder::list(&pods, &name, "app", "/data/link")
                    .await
                    .unwrap();
                let inside = serde_json::to_value(inside).unwrap();
                assert_eq!(inside["entries"][1]["name"], "note", "{inside}");
                assert!(folder::list(&pods, &name, "app", "/missing").await.is_err());
            };
            with_pod(&client, manifest, check).await;
        });
    }

    /// Starts sending and waits for the end notice.
    async fn upload_and_wait(
        connections: &Connections,
        name: &str,
        sources: &[String],
        destination: &str,
        owner: transfer::UploadOwner,
    ) -> Value {
        let (events, received) = collecting();
        start_upload(
            connections,
            Arc::default(),
            "1".into(),
            pod(name),
            transfer::upload_entries(sources).unwrap(),
            destination.into(),
            owner,
            events,
        )
        .unwrap();
        wait_end(&received).await
    }

    /// Checks for the same name before sending, sends with each of the 2 owner choices, and checks
    /// the owner inside the container. The Pod runs as root. Sending with "Same as this computer"
    /// into an existing folder also changes that folder's owner. Unix only, because it reads the
    /// local uid (on Windows the archive's uid is 0 and the 2 choices cannot be told apart).
    #[cfg(unix)]
    async fn check_owner(client: &kube::Client, name: &str) {
        use std::os::unix::fs::MetadataExt;
        let connections = with_workspace();
        connections.insert("1", client.clone(), true);
        connections.set_read_only("1", false).unwrap();
        let local = scratch_dir(&format!("dev-owner-{name}"));
        let folder = local.join("owned");
        std::fs::create_dir_all(&folder).unwrap();
        std::fs::write(folder.join("data.txt"), "data").unwrap();
        std::fs::write(local.join("single.txt"), "single").unwrap();
        std::fs::write(local.join("fresh.txt"), "fresh").unwrap();
        // If the local uid is 0, it equals the Pod's root and the 2 choices cannot be told apart.
        // The development container runs as root by default, so in that case change to a non-zero
        // owner before sending.
        if std::fs::metadata(&folder).unwrap().uid() == 0 {
            for item in [
                folder.clone(),
                folder.join("data.txt"),
                local.join("single.txt"),
                local.join("fresh.txt"),
            ] {
                std::os::unix::fs::chown(&item, Some(4321), Some(4321)).unwrap();
            }
        }
        let uid = std::fs::metadata(folder.join("data.txt")).unwrap().uid();
        assert_ne!(
            uid, 0,
            "with a local uid of 0 the 2 choices cannot be told apart"
        );
        let destination = format!("/tmp/{name}");
        output_of(client, name, &["mkdir", "-p", &destination]).await;
        let path = |item: &str| local.join(item).display().to_string();
        let sources = vec![path("owned"), path("single.txt")];
        let owners = || async {
            output_of(
                client,
                name,
                &[
                    "stat",
                    "-c",
                    "%u",
                    &format!("{destination}/owned"),
                    &format!("{destination}/owned/data.txt"),
                    &format!("{destination}/single.txt"),
                ],
            )
            .await
        };

        // There is no same name yet.
        let checked = check_upload_with(
            &connections,
            "1",
            pod(name),
            sources.clone(),
            destination.clone(),
        )
        .await;
        assert_eq!(checked, Ok(Some(Vec::new())));

        // The default Container user: ownership is not restored, so what tar running as root places
        // becomes 0.
        let ended = upload_and_wait(
            &connections,
            name,
            &sources,
            &destination,
            transfer::UploadOwner::Container,
        )
        .await;
        assert_eq!(ended["error"], Value::Null, "{ended}");
        assert_eq!(owners().await, "0\n0\n0\n");

        // Returns only the names that already exist.
        let checked = check_upload_with(
            &connections,
            "1",
            pod(name),
            vec![path("owned"), path("single.txt"), path("fresh.txt")],
            destination.clone(),
        )
        .await;
        assert_eq!(
            checked,
            Ok(Some(vec!["owned".to_owned(), "single.txt".to_owned()]))
        );

        // Same as this computer: placed with the local uid kept. The owner of an existing folder
        // changes too.
        let ended = upload_and_wait(
            &connections,
            name,
            &sources,
            &destination,
            transfer::UploadOwner::Archive,
        )
        .await;
        assert_eq!(ended["error"], Value::Null, "{ended}");
        assert_eq!(owners().await, format!("{uid}\n{uid}\n{uid}\n"));

        output_of(client, name, &["rm", "-rf", &destination]).await;
        disconnect(&connections, "1");
        std::fs::remove_dir_all(&local).unwrap();
    }

    // Checks the behavior of tar -o and ls -d -- with both busybox and GNU tar (debian). Creates
    // check Pods in default and deletes them at the end.
    #[cfg(unix)]
    #[test]
    #[ignore = "requires the development cluster"]
    fn development_cluster_busybox_and_debian_owner_choice_and_same_names_at_the_destination() {
        tauri::async_runtime::block_on(async {
            let client = dev_client().await;
            for (label, image) in [("busybox", "busybox"), ("debian", "debian:bookworm-slim")] {
                let name = format!("stelaro-owner-{label}-{}", std::process::id());
                let manifest = json!({
                    "apiVersion": "v1", "kind": "Pod",
                    "metadata": { "name": name },
                    "spec": {
                        "terminationGracePeriodSeconds": 0,
                        "containers": [{
                            "name": "app", "image": image, "imagePullPolicy": "IfNotPresent",
                            "command": ["sleep", "3600"]
                        }]
                    }
                });
                with_pod(&client, manifest, check_owner(&client, &name)).await;
            }
        });
    }

    // If there is a file that changed while being read, GNU tar prints its name and ends with exit
    // code 1. Even then, extract and put the name in the warning. Creates a check Pod in default
    // and deletes it at the end.
    #[test]
    #[ignore = "requires the development cluster"]
    fn development_cluster_gnu_tar_pod_extracts_files_changed_while_read_with_a_warning() {
        tauri::async_runtime::block_on(async {
            let client = dev_client().await;
            let name = format!("stelaro-changing-{}", std::process::id());
            // Creates a large file and keeps appending to it. The file changes while it takes time
            // to read.
            let manifest = json!({
                "apiVersion": "v1", "kind": "Pod",
                "metadata": { "name": name },
                "spec": {
                    "terminationGracePeriodSeconds": 0,
                    "containers": [{
                        "name": "app", "image": "debian:bookworm-slim", "imagePullPolicy": "IfNotPresent",
                        "command": ["sh", "-c", "mkdir -p /data && head -c 20000000 /dev/zero > /data/app.log && touch /data/ready && while true; do echo x >> /data/app.log; sleep 0.01; done"]
                    }]
                }
            });
            let check = async {
                let connections = with_workspace();
                connections.insert("1", client.clone(), true);
                for _ in 0..50 {
                    if output_of(&client, &name, &["ls", "/data"])
                        .await
                        .contains("ready")
                    {
                        break;
                    }
                    tokio::time::sleep(std::time::Duration::from_millis(200)).await;
                }
                let back = scratch_dir("dev-changing");
                let (events, received) = collecting();
                start_download(
                    &connections,
                    Arc::default(),
                    "1".into(),
                    pod(&name),
                    "/data".into(),
                    back.display().to_string(),
                    events,
                )
                .unwrap();
                let ended = wait_end(&received).await;
                assert_eq!(ended["error"], Value::Null, "{ended}");
                let warning = ended["warning"].as_str().unwrap_or_default();
                assert!(
                    warning.contains("changed while") && warning.contains("data/app.log"),
                    "{ended}"
                );
                assert!(back.join("data/app.log").exists());
                disconnect(&connections, "1");
                std::fs::remove_dir_all(&back).unwrap();
            };
            with_pod(&client, manifest, check).await;
        });
    }

    #[test]
    #[ignore = "requires the development cluster"]
    fn development_cluster_pod_not_deleted_with_wrong_uid_deleted_with_grace_and_killed_at_once() {
        use k8s_openapi::api::core::v1::Pod;
        tauri::async_runtime::block_on(async {
            let client = dev_client().await;
            let name = format!("stelaro-delete-{}", std::process::id());
            // The grace period stays the default (30 seconds). sleep does not end on SIGTERM, so it
            // remains during the grace period.
            let manifest = json!({
                "apiVersion": "v1", "kind": "Pod",
                "metadata": { "name": name },
                "spec": { "containers": [{
                    "name": "app", "image": "busybox", "imagePullPolicy": "IfNotPresent",
                    "command": ["sleep", "3600"]
                }] }
            });
            let check = async {
                let connections = Connections::default();
                connections.insert("1", client.clone(), true);
                connections.set_read_only("1", false).unwrap();
                let pods: kube::Api<Pod> = kube::Api::namespaced(client.clone(), "default");
                let uid = pods.get(&name).await.unwrap().metadata.uid.unwrap();

                // Pretend to have been looking at a different Pod recreated under the same name.
                // Returns the reason without deleting.
                let other = delete_pod(
                    &connections,
                    &name,
                    "00000000-0000-0000-0000-000000000000",
                    true,
                )
                .await;
                assert!(
                    matches!(
                        other,
                        Ok(ChangeOutcome::Rejected {
                            code: 409,
                            replaced: true,
                            conflict: false,
                            ..
                        })
                    ),
                    "{other:?}"
                );
                let kept = pods.get(&name).await.unwrap();
                assert!(kept.metadata.deletion_timestamp.is_none());

                let deleted = delete_pod(&connections, &name, &uid, false).await;
                assert!(
                    matches!(deleted, Ok(ChangeOutcome::Done { .. })),
                    "{deleted:?}"
                );
                let terminating = pods.get(&name).await.unwrap();
                assert!(terminating.metadata.deletion_timestamp.is_some());

                let deleted = delete_pod(&connections, &name, &uid, true).await;
                assert!(
                    matches!(deleted, Ok(ChangeOutcome::Done { .. })),
                    "{deleted:?}"
                );
                let mut gone = false;
                for _ in 0..100 {
                    if pods.get_opt(&name).await.unwrap().is_none() {
                        gone = true;
                        break;
                    }
                    tokio::time::sleep(std::time::Duration::from_millis(100)).await;
                }
                assert!(gone, "the pod is still there after kill");
            };
            with_pod(&client, manifest, check).await;
        });
    }
}
