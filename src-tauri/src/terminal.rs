// Parts of this file are derived from kube-client 5.2.0 (https://github.com/kube-rs/kube),
// kube-client/src/api/remote_command.rs: PIPE_BUFFER, Process (its fields, Drop, start, the stream
// accessors, take_status and join), LoopEnds, the channel constants, message_loop, heard, and the
// error messages they return. They correspond to MAX_BUF_SIZE, AttachedProcess, start_message_loop,
// filter_message and the Error enum there.
// Copyright 2018 The kube-rs Authors. Licensed under the Apache License, Version 2.0. The license
// text is in THIRD_PARTY_NOTICES.txt at the repository root.
// These parts were modified for stelaro, including: Pings are sent every 15 seconds, the loop ends
// with an error when nothing is received for 30 seconds, receiving continues while a frame is being
// sent, message filtering is merged into heard, and errors are returned as text.
// The rest of this file is under the MIT License (LICENSE).

//! Terminals inside Pods (Shell, Attach, Debug).
//! Connecting (`open`) is separated from input and output after connecting (`run`).
//! All of them can change the cluster (anything can be run inside, and Debug adds a container to
//! the Pod), so the caller passes a Client for writing (not obtainable while read-only).

use std::collections::VecDeque;
use std::ops::ControlFlow;
use std::task::Poll;
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use futures::future::BoxFuture;
use futures::{FutureExt, Sink, SinkExt, Stream, StreamExt};
use k8s_openapi::api::core::v1::{Pod, SecurityContext, VolumeMount};
use k8s_openapi::apimachinery::pkg::apis::meta::v1::Status;
use kube::api::{Api, AttachParams, Patch, PatchParams, TerminalSize};
use kube::client::Connection;
use kube::core::Request;
use kube::{Client, Resource};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use tokio::io::{
    AsyncRead, AsyncReadExt, AsyncWrite, AsyncWriteExt, ReadHalf, SimplexStream, WriteHalf,
};
use tokio::sync::{mpsc, oneshot};
use tokio::task::JoinHandle;
use tokio::time::{Instant, MissedTickBehavior};
use tokio_tungstenite::tungstenite::{Error as WsError, Message};

use crate::change::mark_batch;
use crate::cluster::{within, within_code, within_write};
use crate::connect_failure::plain_with_details;
use crate::operations::{Batch, Purpose, acting};

/// How the terminal is opened.
#[derive(Deserialize, Debug, Clone, PartialEq)]
#[serde(
    tag = "kind",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
pub enum TerminalMode {
    /// Runs a shell in the container (kubectl exec -it … -- sh).
    Shell,
    /// Attaches to the main process of the container (kubectl attach -it).
    Attach,
    /// Adds an ephemeral container and connects (kubectl debug -it --target). uid is that of the
    /// Pod being viewed in the UI.
    Debug {
        uid: String,
        image: String,
        security_context: Option<Box<SecurityContext>>,
        #[serde(default)]
        volume_mounts: Vec<VolumeMount>,
    },
    /// Waits for the startup of a Pod the app created with that uid (temporary_pod::wait_started)
    /// and connects like Shell.
    /// With attach, connects to the main process like Attach.
    Temporary {
        uid: String,
        #[serde(default)]
        attach: bool,
    },
}

/// Notices sent to the UI.
#[derive(Serialize, Debug, Clone, PartialEq)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum TerminalEvent {
    /// Bytes to show in the terminal.
    Output { data: Vec<u8> },
    /// Progress until connected (starting the Debug container and so on).
    Status { message: String },
    /// Connected. container is the connected container (for Debug, the added one).
    /// If input is false, input does not arrive (Attach to a container without standard input
    /// open).
    /// If stdin_once is true, closing also closes the container's standard input (Attach to a
    /// stdinOnce container).
    Connected {
        container: String,
        input: bool,
        #[serde(rename = "stdinOnce")]
        stdin_once: bool,
    },
    /// Finished. On failure and on non-zero exit, a reason is attached.
    /// exited means Kubernetes reported that the remote command finished. false on communication
    /// failure and read-only.
    End { error: Option<String>, exited: bool },
}

/// Input arriving from the UI.
#[derive(Debug, PartialEq)]
pub enum TerminalInput {
    Data(String),
    Resize {
        cols: u16,
        rows: u16,
    },
    /// Discards accepted but unwritten input. The input then closes and only farewell is written
    /// (when switched to read-only).
    Shutdown,
}

/// A connected terminal.
pub struct Opened {
    pub process: Process,
    pub container: String,
    pub input: bool,
    /// Whether a TTY is used. If not, line endings are converted to match the terminal and the
    /// process.
    pub tty: bool,
    /// Whether closing also closes the container's standard input.
    pub stdin_once: bool,
    /// The input sent when closing.
    pub farewell: &'static [u8],
}

/// The input sent when closing a Shell. Moves to the end of line (Ctrl+E), erases the half-typed
/// line (Ctrl+U) and sends end of input (Ctrl+D).
/// Ctrl+U erases only before the cursor, so without first moving to the end, Ctrl+D would delete a
/// character when the cursor is mid-line.
/// With a TTY, closing the input does not deliver end of input to the shell, so it is sent as
/// characters.
/// A shell waiting at the prompt ends with this. In the middle of a command, both the shell and the
/// command remain, and the shell remains after the command finishes (in a terminal where a command
/// is running, Ctrl+D does not reach the shell as end of input).
/// Kubernetes has no way to tell the command that it was disconnected (the same as when kubectl
/// exec is cut).
const SHELL_FAREWELL: &[u8] = b"\x05\x15\x04";

/// The command run by Shell. Runs bash if present, otherwise sh.
const SHELL: [&str; 3] = [
    "sh",
    "-c",
    "command -v bash >/dev/null 2>&1 && exec bash || exec sh",
];

/// How long to wait for the Debug container and the Pod the app created to start running. Includes
/// pulling the image.
const START_TIMEOUT: Duration = Duration::from_secs(180);

/// How long to keep waiting, without giving up, while image pull failures continue.
/// When a pull fails the kubelet reports ErrImagePull and retries after a while (temporary
/// connection failures to the registry are cured this way).
const PULL_RETRY_GRACE: Duration = Duration::from_secs(30);

/// The number of consecutive Pod read failures at which the wait ends with an error.
const POLL_FAILURES_ALLOWED: u32 = 3;

/// Connects input and allocates a terminal (TTY).
fn interactive(container: &str) -> AttachParams {
    AttachParams {
        container: Some(container.to_owned()),
        stdin: true,
        stdout: true,
        stderr: false,
        tty: true,
        ..AttachParams::default()
    }
}

/// Opens a terminal. Progress is passed to report.
pub async fn open(
    client: &Client,
    namespace: &str,
    pod: &str,
    container: &str,
    mode: &TerminalMode,
    report: &(dyn Fn(TerminalEvent) + Sync),
) -> Result<Opened, String> {
    let pods: Api<Pod> = Api::namespaced(client.clone(), namespace);
    match mode {
        TerminalMode::Shell | TerminalMode::Temporary { attach: false, .. } => {
            let params = interactive(container);
            let request = pods_request(namespace).exec(pod, SHELL, &params);
            let process = connect(client, request, Purpose::Shell, &params).await?;
            Ok(Opened {
                process,
                container: container.to_owned(),
                input: true,
                tty: true,
                stdin_once: false,
                farewell: SHELL_FAREWELL,
            })
        }
        TerminalMode::Attach | TerminalMode::Temporary { attach: true, .. } => {
            // Use input and TTY only when the container has standard input and TTY open (it is
            // rejected if not).
            let object = within(pods.get(pod)).await?;
            let (stdin, tty, stdin_once) = stdin_and_tty(
                &serde_json::to_value(&object).unwrap_or_default(),
                container,
            )
            .ok_or_else(|| format!("container {container} is not in pod {pod}"))?;
            let params = AttachParams {
                container: Some(container.to_owned()),
                stdin,
                stdout: true,
                stderr: !tty,
                tty,
                ..AttachParams::default()
            };
            let request = pods_request(namespace).attach(pod, &params);
            let process = connect(client, request, Purpose::Attach, &params).await?;
            // When closing, do not send Ctrl+D and the like; only close the input.
            // For a stdinOnce container, however, Kubernetes closes the container's standard input
            // at the end of the first attach, so the main process reading input may receive end of
            // input and exit (same as kubectl attach).
            Ok(Opened {
                process,
                container: container.to_owned(),
                input: stdin,
                tty,
                stdin_once: stdin && stdin_once,
                farewell: b"",
            })
        }
        TerminalMode::Debug {
            uid,
            image,
            security_context,
            volume_mounts,
        } => {
            if uid.trim().is_empty() {
                return Err(
                    "the UID of this pod is not known, so nothing was added; refresh and try again"
                        .to_owned(),
                );
            }
            let name = debug_container_name();
            report(TerminalEvent::Status {
                message: format!("Adding debug container {name} ({image})…"),
            });
            let patch = debug_patch(
                &name,
                image,
                container,
                uid,
                security_context.as_deref(),
                volume_mounts,
            );
            let added = acting(
                Purpose::Debug,
                within_write(pods.patch_ephemeral_containers(
                    pod,
                    &PatchParams::default(),
                    &Patch::Strategic(patch),
                )),
            )
            .await;
            if let Err((code, message)) = added {
                return Err(match code {
                    Some(409 | 422) if is_replaced(&pods, pod, uid).await => {
                        "nothing was added: the pod was deleted and created again. \
                         Refresh to see the new one"
                            .to_owned()
                    }
                    _ => message,
                });
            }
            let started = StartWait {
                subject: "the debug container",
                state_of: &|object| container_state(object, &["ephemeralContainerStatuses"], &name),
                warnings: None,
            };
            wait_running(&pods, pod, started, report)
                .await
                .map_err(|message| stays_in_pod(&name, message))?;
            let params = interactive(&name);
            let request = pods_request(namespace).attach(pod, &params);
            let process = connect(client, request, Purpose::Debug, &params)
                .await
                .map_err(|message| stays_in_pod(&name, message))?;
            // As with kubectl debug, keep the shell after closing so that Attach can reconnect.
            Ok(Opened {
                process,
                container: name,
                input: true,
                tty: true,
                stdin_once: false,
                farewell: b"",
            })
        }
    }
}

/// Builds exec and attach requests from the path of the namespace's Pod list (same path as kube's
/// Api::namespaced).
pub(crate) fn pods_request(namespace: &str) -> Request {
    Request::new(Pod::url_path(&(), Some(namespace)))
}

/// Connects the terminal WebSocket. Sends the request with the same steps as kube's Api::exec and
/// Api::attach (kube-client 5.2.0 api/subresource.rs:678-683,726-738) and runs the communication
/// loop with our own Process.
/// The request goes through the same Client layers (Recorder), so the Operation Log records are the
/// same as when using kube's functions.
async fn connect(
    client: &Client,
    request: Result<http::Request<Vec<u8>>, kube::core::request::Error>,
    purpose: Purpose,
    params: &AttachParams,
) -> Result<Process, String> {
    connect_as(client, request, purpose, None, params)
        .await
        .map_err(|(_, message)| message)
}

/// Same as connect. It can attach the mark of bulk requests and also returns the HTTP code on
/// failure.
pub(crate) async fn connect_as(
    client: &Client,
    request: Result<http::Request<Vec<u8>>, kube::core::request::Error>,
    purpose: Purpose,
    batch: Option<&Batch>,
    params: &AttachParams,
) -> Result<Process, (Option<u16>, String)> {
    let mut request =
        request.map_err(|error| (None, kube::Error::BuildRequest(error).to_string()))?;
    // As with kube's Api, include the subresource name too.
    request.extensions_mut().insert(match purpose {
        Purpose::Shell | Purpose::Exec | Purpose::Run => "exec",
        _ => "attach",
    });
    request.extensions_mut().insert(purpose);
    mark_batch(&mut request, batch);
    let connection = within_code(client.connect(request)).await?;
    Ok(Process::new(connection, params))
}

/// The interval for sending Ping to the API server.
const PING_INTERVAL: Duration = Duration::from_secs(15);

/// How long after last receiving something (Pong, output or Status) before the communication is
/// considered cut. Two Pings' worth.
const ALIVE_TIMEOUT: Duration = Duration::from_secs(30);

/// The size of the input and output pipes (same as kube's AttachedProcess).
const PIPE_BUFFER: usize = 1024;

/// The process of a connected terminal. It has the same surface that kube's AttachedProcess shows
/// to run.
/// kube's AttachedProcess discards received Pongs, so a silently cut network goes unnoticed.
/// So the communication loop is run here, and ends with a reason when nothing comes back any more.
pub struct Process {
    stdin: Option<WriteHalf<SimplexStream>>,
    stdout: Option<ReadHalf<SimplexStream>>,
    stderr: Option<ReadHalf<SimplexStream>>,
    status: Option<oneshot::Receiver<Status>>,
    resize: Option<futures::channel::mpsc::Sender<TerminalSize>>,
    task: Option<JoinHandle<Result<(), String>>>,
}

/// The end held by the communication loop. Pairs with the end held by Process.
struct LoopEnds {
    stdin: Option<ReadHalf<SimplexStream>>,
    stdout: Option<WriteHalf<SimplexStream>>,
    stderr: Option<WriteHalf<SimplexStream>>,
    status: Option<oneshot::Sender<Status>>,
    resize: Option<futures::channel::mpsc::Receiver<TerminalSize>>,
}

// Ends the same way as kube: dropping it aborts the communication task (closing the terminal leaves
// no communication behind).
impl Drop for Process {
    fn drop(&mut self) {
        if let Some(task) = &self.task {
            task.abort();
        }
    }
}

impl Process {
    fn new(connection: Connection, params: &AttachParams) -> Self {
        // Read before into_stream.
        let stream_close = connection.supports_stream_close();
        Self::start(
            connection.into_stream(),
            stream_close,
            params,
            (PING_INTERVAL, ALIVE_TIMEOUT),
        )
    }

    /// params (stdin, stdout, stderr, tty) decides which streams are created.
    /// stream_close says whether the end of input can be signalled without closing the WebSocket
    /// (the v5 protocol).
    fn start<S>(
        socket: S,
        stream_close: bool,
        params: &AttachParams,
        timing: (Duration, Duration),
    ) -> Self
    where
        S: Stream<Item = Result<Message, WsError>>
            + Sink<Message, Error = WsError>
            + Send
            + 'static,
    {
        fn pipe(
            open: bool,
            size: Option<usize>,
        ) -> (
            Option<ReadHalf<SimplexStream>>,
            Option<WriteHalf<SimplexStream>>,
        ) {
            if !open {
                return (None, None);
            }
            let (reader, writer) = tokio::io::simplex(size.unwrap_or(PIPE_BUFFER));
            (Some(reader), Some(writer))
        }
        let (stdin_reader, stdin_writer) = pipe(params.stdin, params.max_stdin_buf_size);
        let (stdout_reader, stdout_writer) = pipe(params.stdout, params.max_stdout_buf_size);
        let (stderr_reader, stderr_writer) = pipe(params.stderr, params.max_stderr_buf_size);
        let (status_sender, status) = oneshot::channel();
        let (resize, resize_receiver) = if params.tty {
            let (sender, receiver) = futures::channel::mpsc::channel(10);
            (Some(sender), Some(receiver))
        } else {
            (None, None)
        };
        let ends = LoopEnds {
            stdin: stdin_reader,
            stdout: stdout_writer,
            stderr: stderr_writer,
            status: Some(status_sender),
            resize: resize_receiver,
        };
        Self {
            stdin: stdin_writer,
            stdout: stdout_reader,
            stderr: stderr_reader,
            status: Some(status),
            resize,
            task: Some(tokio::spawn(message_loop(
                Box::pin(socket),
                stream_close,
                ends,
                timing,
            ))),
        }
    }

    pub fn stdin(&mut self) -> Option<WriteHalf<SimplexStream>> {
        self.stdin.take()
    }

    pub fn stdout(&mut self) -> Option<ReadHalf<SimplexStream>> {
        self.stdout.take()
    }

    pub fn stderr(&mut self) -> Option<ReadHalf<SimplexStream>> {
        self.stderr.take()
    }

    pub fn terminal_size(&mut self) -> Option<futures::channel::mpsc::Sender<TerminalSize>> {
        self.resize.take()
    }

    /// Returns the Status that arrived. None if the communication ended without one.
    pub fn take_status(&mut self) -> Option<impl Future<Output = Option<Status>> + use<>> {
        self.status.take().map(|receiver| receiver.map(Result::ok))
    }

    /// Waits for the communication task to finish. Closes the input and discards the senders of
    /// output, Status and size before waiting (same order as kube's AttachedProcess::join so the
    /// task does not block on unread output). Dropping it after waiting has started does not abort
    /// the task.
    pub async fn join(mut self) -> Result<(), String> {
        if let Some(stdin) = self.stdin.as_mut() {
            let _ = stdin.shutdown().await;
        }
        self.stdin = None;
        self.stdout = None;
        self.stderr = None;
        self.status = None;
        self.resize = None;
        match self.task.take() {
            Some(task) => task.await.unwrap_or_else(|error| {
                Err(format!("failed to complete the background task: {error}"))
            }),
            None => Ok(()),
        }
    }
}

// The channel numbers (the Kubernetes remotecommand protocol; same as kube-client 5.2.0
// api/remote_command.rs:292-300).
const STDIN_CHANNEL: u8 = 0;
const STDOUT_CHANNEL: u8 = 1;
const STDERR_CHANNEL: u8 = 2;
const STATUS_CHANNEL: u8 = 3;
const RESIZE_CHANNEL: u8 = 4;
/// In v5, signals the end of a channel.
const CLOSE_CHANNEL: u8 = 255;

/// The terminal communication loop. Adapted from start_message_loop in kube-client 5.2.0
/// (Apache-2.0) api/remote_command.rs:302-433; see the notice at the top of this file. The main
/// changes:
/// - Sends a Ping every ping_interval (kube uses 60 seconds).
/// - Ends with Err once alive_timeout has passed since the last frame received. Not limited to
///   Pong, anything received counts as a sign of life (so a delayed Pong during large output does
///   not cut it).
///   Waiting on the sending side also waits within the same deadline, because on a silently cut
///   connection sending stalls and never returns to where the deadline is checked.
///   Receiving continues while sending (otherwise the peer's output backs up and the peer stops
///   reading input).
async fn message_loop<S>(
    socket: std::pin::Pin<Box<S>>,
    stream_close: bool,
    mut ends: LoopEnds,
    (ping_interval, alive_timeout): (Duration, Duration),
) -> Result<(), String>
where
    S: Stream<Item = Result<Message, WsError>> + Sink<Message, Error = WsError>,
{
    let (mut sender, mut receiver) = socket.split();
    let no_reply = || {
        format!(
            "no reply from the cluster for {} seconds; the connection may have dropped",
            alive_timeout.as_secs()
        )
    };
    let mut heard_at = Instant::now();
    let mut ping = tokio::time::interval_at(heard_at + ping_interval, ping_interval);
    ping.set_missed_tick_behavior(MissedTickBehavior::Delay);
    let mut input = vec![0; PIPE_BUFFER];
    'frames: loop {
        let next_size = async {
            match ends.resize.as_mut() {
                Some(sizes) => sizes.next().await,
                None => std::future::pending().await,
            }
        };
        let outgoing = tokio::select! {
            () = tokio::time::sleep_until(heard_at + alive_timeout) => return Err(no_reply()),
            _ = ping.tick() => Message::Ping(Default::default()),
            frame = receiver.next() => {
                if heard(frame, &mut ends).await?.is_break() {
                    break 'frames;
                }
                heard_at = Instant::now();
                continue;
            }
            read = read_some(&mut ends.stdin, &mut input) => match read {
                Ok(0) => {
                    ends.stdin = None;
                    if stream_close {
                        Message::binary(vec![CLOSE_CHANNEL, STDIN_CHANNEL])
                    } else {
                        // In v4 the only way is to close the WebSocket. Output not yet arrived may
                        // be lost.
                        Message::Close(None)
                    }
                }
                Ok(count) => {
                    let mut data = Vec::with_capacity(count + 1);
                    data.push(STDIN_CHANNEL);
                    data.extend_from_slice(&input[..count]);
                    Message::binary(data)
                }
                Err(error) => return Err(format!("failed to read from stdin: {error}")),
            },
            size = next_size => match size {
                Some(size) => {
                    let size = serde_json::to_vec(&size).map_err(|error| {
                        format!("failed to serialize TerminalSize object: {error}")
                    })?;
                    let mut data = Vec::with_capacity(size.len() + 1);
                    data.push(RESIZE_CHANNEL);
                    data.extend_from_slice(&size);
                    Message::binary(data)
                }
                None => {
                    ends.resize = None;
                    continue;
                }
            },
        };
        let sending = sender.send(outgoing);
        tokio::pin!(sending);
        loop {
            tokio::select! {
                biased;
                sent = &mut sending => {
                    sent.map_err(|error| {
                        plain_with_details(format!("failed to send a WebSocket message: {error}"))
                    })?;
                    break;
                }
                () = tokio::time::sleep_until(heard_at + alive_timeout) => return Err(no_reply()),
                frame = receiver.next() => {
                    if heard(frame, &mut ends).await?.is_break() {
                        break 'frames;
                    }
                    heard_at = Instant::now();
                }
            }
        }
    }
    if let Some(mut stdout) = ends.stdout.take() {
        let _ = stdout.shutdown().await;
    }
    if let Some(mut stderr) = ends.stderr.take() {
        let _ = stderr.shutdown().await;
    }
    Ok(())
}

/// Passes one received frame on as output or Status. Break once Status has arrived or the peer
/// closed.
async fn heard(
    frame: Option<Result<Message, WsError>>,
    ends: &mut LoopEnds,
) -> Result<ControlFlow<()>, String> {
    let data = match frame {
        // By the protocol only binary arrives. Right after connecting, just the number (1 byte)
        // arrives.
        Some(Ok(Message::Binary(data))) if data.len() > 1 => data,
        // Pong, Ping, Close and so on. After a close, None follows.
        Some(Ok(_)) => return Ok(ControlFlow::Continue(())),
        Some(Err(error)) => {
            return Err(plain_with_details(format!(
                "failed to receive a WebSocket message: {error}"
            )));
        }
        None => return Ok(ControlFlow::Break(())),
    };
    match data[0] {
        STDOUT_CHANNEL => {
            if let Some(stdout) = ends.stdout.as_mut() {
                stdout
                    .write_all(&data[1..])
                    .await
                    .map_err(|error| format!("failed to write to stdout: {error}"))?;
            }
        }
        STDERR_CHANNEL => {
            if let Some(stderr) = ends.stderr.as_mut() {
                stderr
                    .write_all(&data[1..])
                    .await
                    .map_err(|error| format!("failed to write to stderr: {error}"))?;
            }
        }
        STATUS_CHANNEL => {
            let status = serde_json::from_slice::<Status>(&data[1..])
                .map_err(|error| format!("failed to deserialize status object: {error}"))?;
            ends.status
                .take()
                .and_then(|sender| sender.send(status).ok())
                .ok_or("failed to send status object")?;
            return Ok(ControlFlow::Break(()));
        }
        // The input and size channels do not arrive from the peer.
        _ => {}
    }
    Ok(ControlFlow::Continue(()))
}

/// Reads from the Pod's JSON whether the container (including init and ephemeral containers) has
/// standard input and TTY open, and whether standard input closes at the end of the first attach
/// (stdinOnce).
fn stdin_and_tty(pod: &Value, container: &str) -> Option<(bool, bool, bool)> {
    let spec = pod.get("spec")?;
    ["containers", "initContainers", "ephemeralContainers"]
        .iter()
        .filter_map(|key| spec.get(key)?.as_array())
        .flatten()
        .find(|entry| entry.get("name").and_then(Value::as_str) == Some(container))
        .map(|entry| {
            let flag = |key: &str| entry.get(key).and_then(Value::as_bool).unwrap_or(false);
            (flag("stdin"), flag("tty"), flag("stdinOnce"))
        })
}

/// Output without a TTY has LF-only newlines, which do not return to the start of the line in a
/// terminal.
/// Adds CR before an LF whose preceding byte (including the end of the previously sent chunk) is
/// not CR. last is the last byte sent.
fn crlf(data: &[u8], last: &mut u8) -> Vec<u8> {
    let mut converted = Vec::with_capacity(data.len());
    for &byte in data {
        if byte == b'\n' && *last != b'\r' {
            converted.push(b'\r');
        }
        converted.push(byte);
        *last = byte;
    }
    converted
}

/// In input without a TTY, the CR of Enter does not become a newline, so convert it to the LF that
/// a line-reading process waits for.
fn lf(data: &str) -> String {
    data.replace('\r', "\n")
}

/// The name of the container Debug adds. As with kubectl debug, 5 characters are appended to
/// debugger-.
fn debug_container_name() -> String {
    const LETTERS: &[u8] = b"bcdfghjklmnpqrstvwxz2456789";
    let mut seed = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|elapsed| elapsed.as_nanos())
        .unwrap_or_default();
    let suffix: String = (0..5)
        .map(|_| {
            let letter = LETTERS[(seed % LETTERS.len() as u128) as usize] as char;
            seed /= LETTERS.len() as u128;
            letter
        })
        .collect();
    format!("debugger-{suffix}")
}

/// The patch that adds an ephemeral container to a Pod. targetContainerName is set so that the
/// target's processes are visible.
/// An image already present is not pulled again. The API server verifies uid and rejects if it was
/// recreated as a different Pod.
fn debug_patch(
    name: &str,
    image: &str,
    target: &str,
    uid: &str,
    security_context: Option<&SecurityContext>,
    volume_mounts: &[VolumeMount],
) -> Value {
    let mut container = json!({
        "name": name,
        "image": image,
        "imagePullPolicy": "IfNotPresent",
        "stdin": true,
        "tty": true,
        "targetContainerName": target,
    });
    if let Some(context) = security_context {
        container["securityContext"] = json!(context);
    }
    if !volume_mounts.is_empty() {
        container["volumeMounts"] = json!(volume_mounts);
    }
    json!({
        "metadata": { "uid": uid },
        "spec": { "ephemeralContainers": [container] }
    })
}

/// Whether, reading once after being rejected, it was confirmed to have been recreated as a
/// different Pod with the same name.
async fn is_replaced(pods: &Api<Pod>, pod: &str, uid: &str) -> bool {
    matches!(
        within(pods.get(pod)).await,
        Ok(Pod { metadata, .. }) if metadata.uid.as_deref().is_some_and(|now| now != uid)
    )
}

/// An added container cannot be removed from the Pod, so the failure message says so.
fn stays_in_pod(name: &str, message: String) -> String {
    format!("{message} (the container {name} stays in the pod)")
}

/// What to wait for to start.
pub(crate) struct StartWait<'a> {
    /// The name used in messages (the debug container, the pod).
    pub subject: &'a str,
    pub state_of: &'a (dyn Fn(&Value) -> StartState + Sync),
    /// The warning event of that Pod, read when the reason for waiting does not change. Shows
    /// reasons that do not appear in the status (a volume cannot be attached and so on).
    pub warnings: Option<&'a (dyn Fn() -> BoxFuture<'a, Option<String>> + Sync)>,
}

/// The warning event is read every this many reads with the same reason.
const WARNING_POLLS: u32 = 10;

/// Adds the last warning event to the waiting reason. When scheduling cannot be decided, the
/// condition and event have the same text, so it is not repeated.
fn with_warning(reason: String, warning: &str) -> String {
    if reason.contains(warning.trim().trim_end_matches('.')) {
        return reason;
    }
    format!("{reason} ({warning})")
}

/// Waits until the container starts running. When the reason for waiting changes, passes it to
/// report.
pub(crate) async fn wait_running(
    pods: &Api<Pod>,
    pod: &str,
    StartWait {
        subject,
        state_of,
        warnings,
    }: StartWait<'_>,
    report: &(dyn Fn(TerminalEvent) + Sync),
) -> Result<(), String> {
    let deadline = tokio::time::Instant::now() + START_TIMEOUT;
    let mut last = String::new();
    let mut failures = 0;
    // The number of consecutive reads with the same reason, and the warning read in that time.
    let mut unchanged = 0;
    let mut waited = String::new();
    let mut warning = None;
    // The time of the first failure while image pulls keep failing.
    let mut pulling_failed_since: Option<tokio::time::Instant> = None;
    loop {
        // Do not give up on a temporary failure (added containers remain in the Pod, so they
        // increase with each retry).
        let object = match within(pods.get(pod)).await {
            Ok(object) => {
                failures = 0;
                serde_json::to_value(object).unwrap_or_default()
            }
            Err(message) => {
                failures += 1;
                if failures >= POLL_FAILURES_ALLOWED {
                    return Err(message);
                }
                tokio::time::sleep(Duration::from_secs(1)).await;
                continue;
            }
        };
        let (prefix, mut reason) = match state_of(&object) {
            StartState::Running => return Ok(()),
            StartState::Failed(reason) => {
                return Err(format!("{subject} could not start: {reason}"));
            }
            StartState::Finished(message) => return Err(message),
            StartState::PullFailing(reason) => {
                let since = *pulling_failed_since.get_or_insert_with(tokio::time::Instant::now);
                if since.elapsed() >= PULL_RETRY_GRACE {
                    return Err(format!("{subject} could not start: {reason}"));
                }
                ("Retrying to pull the image".to_owned(), reason)
            }
            StartState::Waiting(reason) => {
                pulling_failed_since = None;
                (format!("Waiting for {subject}"), reason)
            }
        };
        if reason == waited {
            unchanged += 1;
        } else {
            waited.clone_from(&reason);
            unchanged = 1;
            warning = None;
        }
        if unchanged % WARNING_POLLS == 0
            && let Some(read) = warnings
        {
            warning = read().await.or(warning);
        }
        if let Some(warning) = &warning {
            reason = with_warning(reason, warning);
        }
        if tokio::time::Instant::now() >= deadline {
            return Err(format!(
                "{subject} did not start within {} seconds: {reason}",
                START_TIMEOUT.as_secs()
            ));
        }
        if reason != last {
            report(TerminalEvent::Status {
                message: format!("{prefix}: {reason}"),
            });
            last = reason;
        }
        tokio::time::sleep(Duration::from_secs(1)).await;
    }
}

#[derive(Debug, PartialEq)]
pub(crate) enum StartState {
    Running,
    Waiting(String),
    /// The image has not been pulled. The kubelet retries, so wait for a while.
    PullFailing(String),
    Failed(String),
    /// It ran but finished before connecting. The text is the reason as is.
    Finished(String),
}

/// Reasons it will not start no matter how long you wait (wrong image name or wrong configuration).
const HOPELESS: [&str; 2] = ["InvalidImageName", "CreateContainerConfigError"];

/// Image pull failures. The kubelet retries.
const PULL_FAILURES: [&str; 2] = ["ErrImagePull", "ImagePullBackOff"];

/// Finds the state of the container with that name in the lists (lists) under status in the Pod's
/// JSON.
pub(crate) fn status_of<'a>(pod: &'a Value, lists: &[&str], name: &str) -> Option<&'a Value> {
    lists
        .iter()
        .filter_map(|list| pod.get("status")?.get(list)?.as_array())
        .flatten()
        .find(|status| status.get("name").and_then(Value::as_str) == Some(name))
}

/// Reads from the Pod's JSON whether the container has started running.
pub(crate) fn container_state(pod: &Value, lists: &[&str], name: &str) -> StartState {
    let Some(state) = status_of(pod, lists, name).and_then(|status| status.get("state")) else {
        // No field means the kubelet has not written the state yet.
        let pending = pod.pointer("/status/phase").and_then(Value::as_str) == Some("Pending");
        return StartState::Waiting(
            if pending {
                "the pod is still pending"
            } else {
                "the kubelet has not reported it yet"
            }
            .to_owned(),
        );
    };
    let text = |pointer: &str| {
        state
            .pointer(pointer)
            .and_then(Value::as_str)
            .unwrap_or_default()
            .to_owned()
    };
    if state.get("running").is_some() {
        StartState::Running
    } else if state.get("terminated").is_some() {
        StartState::Failed(format!("it exited ({})", text("/terminated/reason")))
    } else {
        let reason = text("/waiting/reason");
        let message = text("/waiting/message");
        let described = if message.is_empty() {
            reason.clone()
        } else {
            format!("{reason}: {message}")
        };
        if HOPELESS.contains(&reason.as_str()) {
            StartState::Failed(described)
        } else if PULL_FAILURES.contains(&reason.as_str()) {
            StartState::PullFailing(described)
        } else {
            StartState::Waiting(if described.is_empty() {
                "starting".to_owned()
            } else {
                described
            })
        }
    }
}

/// When there is nothing to read (closed output), wait forever.
async fn read_some(
    reader: &mut Option<impl AsyncRead + Unpin>,
    buffer: &mut [u8],
) -> std::io::Result<usize> {
    match reader {
        Some(reader) => reader.read(buffer).await,
        None => std::future::pending().await,
    }
}

/// Runs the input and output of a connected terminal until it ends. Output is passed to send, and
/// stops when send returns false (the screen closed).
/// When inputs closes (the app side closed), writes farewell, closes the input and reads output
/// until the peer ends.
/// On Shutdown, discards unwritten input and writes only the farewell that arrives afterwards.
/// If tty is false, converts output LF to CRLF and input CR to LF.
/// On failure and on non-zero exit, also returns the reason.
pub async fn run(
    mut process: Process,
    farewell: &[u8],
    tty: bool,
    inputs: mpsc::UnboundedReceiver<TerminalInput>,
    send: &(dyn Fn(TerminalEvent) -> bool + Sync),
) -> Ended {
    let streams = (process.stdin(), process.stdout(), process.stderr());
    let resize = process.terminal_size();
    let status = process.take_status();
    let pumping = pump(streams, resize, farewell, tty, inputs, send);
    let reported = async move { status?.await };
    let status = match until_ended(pumping, reported, process.join()).await {
        Ok(Some(status)) => status,
        Ok(None) => return Ended::cut(None),
        Err(error) => return Ended::cut(error),
    };
    Ended {
        error: ended_reason(status),
        exited: true,
    }
}

/// How the terminal ended. The meaning of the values is the same as TerminalEvent::End.
#[derive(Debug, PartialEq)]
pub struct Ended {
    pub error: Option<String>,
    pub exited: bool,
}

impl Ended {
    /// Ended without the end of the command arriving.
    pub fn cut(error: Option<String>) -> Self {
        Self {
            error,
            exited: false,
        }
    }
}

/// Decides the reason it ended from the Status that arrived. None on success.
/// If it merely exited non-zero (NonZeroExitCode), returns only the exit code instead of
/// Kubernetes' long text.
/// A shell exits with the last command's exit code, so that leaving normally after a failed command
/// does not read as broken.
/// When the exit code cannot be read, and for other failures, returns the Kubernetes text as is.
fn ended_reason(status: k8s_openapi::apimachinery::pkg::apis::meta::v1::Status) -> Option<String> {
    if status.status.as_deref() != Some("Failure") {
        return None;
    }
    // The exit code is read the same way as in file transfer (outcome in transfer.rs).
    let exit_code = status
        .details
        .as_ref()
        .and_then(|details| details.causes.as_ref())
        .and_then(|causes| {
            causes
                .iter()
                .find(|cause| cause.reason.as_deref() == Some("ExitCode"))
        })
        .and_then(|cause| cause.message.as_deref()?.parse::<i64>().ok());
    if status.reason.as_deref() == Some("NonZeroExitCode")
        && let Some(code) = exit_code
    {
        return Some(format!("exit code {code}"));
    }
    Some(
        status
            .message
            .unwrap_or_else(|| "the command failed".to_owned()),
    )
}

/// While running pumping, waits for the communication task to end and returns the Status that
/// arrived.
/// The task closes the output only when it ends properly. If it ends with a communication failure,
/// the output writer is dropped without closing and reading never ends (the terminal stays stuck as
/// connected).
/// So if the task ends without a Status (reported is None), read the task's result with joined and,
/// on failure, end with that as the reason.
/// Do not start awaiting joined before that. The Process that joined holds aborts the task when
/// dropped, but dropping it after waiting has started does not abort it (the communication remains
/// even after the terminal closes).
async fn until_ended<S>(
    pumping: impl Future<Output = Result<(), Option<String>>>,
    reported: impl Future<Output = Option<S>>,
    joined: impl Future<Output = Result<(), impl std::fmt::Display>>,
) -> Result<Option<S>, Option<String>> {
    tokio::pin!(pumping, reported);
    let status = tokio::select! {
        // Pass the output that arrived before the failure to the UI first.
        biased;
        ended = &mut pumping => {
            ended?;
            return Ok(reported.await);
        }
        status = &mut reported => status,
    };
    if status.is_none()
        && let Err(error) = joined.await
    {
        return Err(Some(error.to_string()));
    }
    pumping.await?;
    Ok(status)
}

/// Runs the input and output of run until both outputs close. When stopping midway, returns as Err
/// the value run returns.
async fn pump(
    (mut stdin, mut stdout, mut stderr): (
        Option<impl AsyncWrite + Unpin>,
        Option<impl AsyncRead + Unpin>,
        Option<impl AsyncRead + Unpin>,
    ),
    mut resize: Option<futures::channel::mpsc::Sender<TerminalSize>>,
    farewell: &[u8],
    tty: bool,
    mut inputs: mpsc::UnboundedReceiver<TerminalInput>,
    send: &(dyn Fn(TerminalEvent) -> bool + Sync),
) -> Result<(), Option<String>> {
    /// What happened on the input side: received input, or the result of a write.
    enum Step {
        Input(Option<TerminalInput>),
        Written(std::io::Result<usize>),
    }
    let mut out = vec![0; 8192];
    let mut err = vec![0; 8192];
    // Input not yet written. Keep reading output while waiting for it to be written.
    // Without reading, the communication loop stops unable to pass output, and stops accepting
    // input too (stalls on a large paste).
    let mut pending = VecDeque::<u8>::new();
    let mut inputs_open = true;
    // The last byte sent to the terminal. stdout and stderr mix into the same terminal, so one
    // variable tracks it.
    let mut last = 0;
    let mut shown = |data: &[u8]| {
        if tty {
            data.to_vec()
        } else {
            crlf(data, &mut last)
        }
    };
    while stdout.is_some() || stderr.is_some() {
        // Once the app side has closed and the half-written input has been written, close the
        // input.
        if !inputs_open
            && pending.is_empty()
            && let Some(mut writer) = stdin.take()
        {
            let _ = writer.shutdown().await;
        }
        tokio::select! {
            read = read_some(&mut stdout, &mut out) => match read {
                Ok(0) => stdout = None,
                Ok(count) => {
                    if !send(TerminalEvent::Output { data: shown(&out[..count]) }) {
                        return Err(None);
                    }
                }
                Err(error) => return Err(Some(error.to_string())),
            },
            read = read_some(&mut stderr, &mut err) => match read {
                Ok(0) => stderr = None,
                Ok(count) => {
                    if !send(TerminalEvent::Output { data: shown(&err[..count]) }) {
                        return Err(None);
                    }
                }
                Err(error) => return Err(Some(error.to_string())),
            },
            // Always look at input reception before writing. If writing were chosen first when both
            // are ready, input that should be discarded would be written before the Shutdown that
            // has already arrived.
            step = std::future::poll_fn(|cx| {
                if inputs_open && let Poll::Ready(input) = inputs.poll_recv(cx) {
                    return Poll::Ready(Step::Input(input));
                }
                match stdin.as_mut() {
                    Some(writer) if !pending.is_empty() => std::pin::Pin::new(writer)
                        .poll_write(cx, pending.as_slices().0)
                        .map(Step::Written),
                    _ => Poll::Pending,
                }
            }) => match step {
                // Discarded when input is not open (Attach to a container without standard input).
                Step::Input(Some(TerminalInput::Data(data))) => {
                    if stdin.is_some() {
                        if tty {
                            pending.extend(data.as_bytes());
                        } else {
                            pending.extend(lf(&data).as_bytes());
                        }
                    }
                }
                // Do not wait. Discard if it cannot be passed (the next change catches up).
                Step::Input(Some(TerminalInput::Resize { cols, rows })) => {
                    if let Some(sender) = resize.as_mut() {
                        let _ = sender.try_send(TerminalSize { width: cols, height: rows });
                    }
                }
                // The sender closes right after, so next receive None and queue only farewell.
                Step::Input(Some(TerminalInput::Shutdown)) => pending.clear(),
                Step::Input(None) => {
                    inputs_open = false;
                    resize = None;
                    if stdin.is_some() {
                        pending.extend(farewell);
                    }
                }
                Step::Written(Ok(count)) => {
                    pending.drain(..count);
                }
                // The peer closed the input. Wait for the output to end.
                Step::Written(Err(_)) => {
                    stdin = None;
                    pending.clear();
                }
            },
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    impl TerminalMode {
        /// A Debug that adds no privileges or mounts to the Pod with uid "uid-1".
        pub(crate) fn debug(image: &str) -> Self {
            Self::Debug {
                uid: "uid-1".to_owned(),
                image: image.to_owned(),
                security_context: None,
                volume_mounts: Vec::new(),
            }
        }
    }

    #[test]
    fn debug_patch_targets_the_target_container_and_uses_the_local_image() {
        assert_eq!(
            debug_patch("debugger-abcde", "busybox", "app", "uid-1", None, &[]),
            json!({ "metadata": { "uid": "uid-1" }, "spec": { "ephemeralContainers": [{
                "name": "debugger-abcde",
                "image": "busybox",
                "imagePullPolicy": "IfNotPresent",
                "stdin": true,
                "tty": true,
                "targetContainerName": "app",
            }] } })
        );
        // Privileges and mounts are added as passed.
        let mode: TerminalMode = serde_json::from_value(json!({
            "kind": "debug", "uid": "uid-1", "image": "busybox",
            "securityContext": { "capabilities": { "add": ["SYS_PTRACE"] }, "runAsUser": 1000 },
            "volumeMounts": [{ "name": "data", "mountPath": "/data", "readOnly": true }],
        }))
        .unwrap();
        let TerminalMode::Debug {
            security_context,
            volume_mounts,
            ..
        } = mode
        else {
            panic!("should be debug");
        };
        let patch = debug_patch(
            "debugger-abcde",
            "busybox",
            "app",
            "uid-1",
            security_context.as_deref(),
            &volume_mounts,
        );
        let added = &patch["spec"]["ephemeralContainers"][0];
        assert_eq!(
            added["securityContext"],
            json!({ "capabilities": { "add": ["SYS_PTRACE"] }, "runAsUser": 1000 })
        );
        assert_eq!(
            added["volumeMounts"],
            json!([{ "name": "data", "mountPath": "/data", "readOnly": true }])
        );
        let name = debug_container_name();
        assert!(name.starts_with("debugger-") && name.len() == 14, "{name}");
    }

    #[tokio::test(start_paused = true)]
    async fn timeout_of_the_debug_container_request_says_the_change_may_have_been_applied() {
        // An API server that returns no response.
        struct Silent;

        impl tower_service::Service<http::Request<kube::client::Body>> for Silent {
            type Response = http::Response<String>;
            type Error = std::convert::Infallible;
            type Future = std::future::Pending<Result<Self::Response, Self::Error>>;

            fn poll_ready(
                &mut self,
                _: &mut std::task::Context<'_>,
            ) -> Poll<Result<(), Self::Error>> {
                Poll::Ready(Ok(()))
            }

            fn call(&mut self, _: http::Request<kube::client::Body>) -> Self::Future {
                std::future::pending()
            }
        }

        let client = Client::new(Silent, "default");
        let mode = TerminalMode::debug("busybox");
        let Err(message) = open(&client, "shop", "web", "app", &mode, &|_| {}).await else {
            panic!("should fail with a timeout");
        };
        assert!(
            message.ends_with("check the resource before trying again"),
            "{message}"
        );
    }

    #[test]
    fn closing_a_shell_moves_to_end_of_line_erases_the_line_and_sends_end_of_input() {
        // In the order Ctrl+E, Ctrl+U, Ctrl+D. With Ctrl+U alone, what is after the cursor remains
        // and Ctrl+D is not EOF.
        assert_eq!(SHELL_FAREWELL, b"\x05\x15\x04");
    }

    #[test]
    fn failure_message_says_the_container_added_by_debug_stays_in_the_pod() {
        assert_eq!(
            stays_in_pod("debugger-abcde", "boom".into()),
            "boom (the container debugger-abcde stays in the pod)"
        );
    }

    #[test]
    fn attach_uses_only_the_stdin_and_tty_that_the_container_has_open() {
        let pod = json!({ "spec": {
            "containers": [
                { "name": "app" },
                { "name": "repl", "stdin": true, "tty": true },
                { "name": "once", "stdin": true, "stdinOnce": true },
            ],
            "initContainers": [{ "name": "proxy", "restartPolicy": "Always", "stdin": true, "tty": true }],
            "ephemeralContainers": [{ "name": "debugger-x", "stdin": true, "tty": true }],
        } });
        assert_eq!(stdin_and_tty(&pod, "app"), Some((false, false, false)));
        assert_eq!(stdin_and_tty(&pod, "repl"), Some((true, true, false)));
        assert_eq!(stdin_and_tty(&pod, "once"), Some((true, false, true)));
        assert_eq!(stdin_and_tty(&pod, "debugger-x"), Some((true, true, false)));
        // Native sidecars (init containers) are searched too.
        assert_eq!(stdin_and_tty(&pod, "proxy"), Some((true, true, false)));
        assert_eq!(stdin_and_tty(&pod, "missing"), None);
    }

    #[test]
    fn non_tty_output_turns_lf_into_crlf_without_adding_to_crlf_split_across_chunks() {
        let mut last = 0;
        assert_eq!(crlf(b"one\ntwo\r\n", &mut last), b"one\r\ntwo\r\n");
        // If the previous chunk ended with CR, do not add to the LF at the start of the next one.
        assert_eq!(crlf(b"three\r", &mut last), b"three\r");
        assert_eq!(crlf(b"\nfour\n\n", &mut last), b"\nfour\r\n\r\n");
        // The input Enter (CR) becomes LF.
        assert_eq!(lf("ls\r"), "ls\n");
    }

    #[test]
    fn does_not_add_a_warning_event_equal_to_the_waiting_reason() {
        let unschedulable = "not scheduled yet: 0/1 nodes are available: 1 node(s) lacked ports.";
        let warning = "0/1 nodes are available: 1 node(s) lacked ports.";
        assert_eq!(
            with_warning(unschedulable.to_owned(), warning),
            unschedulable
        );
        assert_eq!(
            with_warning("ContainerCreating".to_owned(), "MountVolume failed"),
            "ContainerCreating (MountVolume failed)"
        );
    }

    #[test]
    fn waits_for_the_debug_container_to_start_and_gives_up_if_the_image_cannot_be_pulled() {
        let pod = |state: Value| json!({ "status": { "ephemeralContainerStatuses": [{ "name": "debugger-x", "state": state }] } });
        assert_eq!(
            container_state(
                &json!({ "status": {} }),
                &["ephemeralContainerStatuses"],
                "debugger-x"
            ),
            StartState::Waiting("the kubelet has not reported it yet".into())
        );
        assert_eq!(
            container_state(
                &json!({ "status": { "phase": "Pending" } }),
                &["ephemeralContainerStatuses"],
                "debugger-x"
            ),
            StartState::Waiting("the pod is still pending".into())
        );
        assert_eq!(
            container_state(
                &pod(json!({ "waiting": { "reason": "ContainerCreating" } })),
                &["ephemeralContainerStatuses"],
                "debugger-x"
            ),
            StartState::Waiting("ContainerCreating".into())
        );
        assert_eq!(
            container_state(
                &pod(json!({ "waiting": { "reason": "ErrImagePull", "message": "not found" } })),
                &["ephemeralContainerStatuses"],
                "debugger-x"
            ),
            StartState::PullFailing("ErrImagePull: not found".into())
        );
        assert_eq!(
            container_state(
                &pod(json!({ "waiting": { "reason": "ImagePullBackOff" } })),
                &["ephemeralContainerStatuses"],
                "debugger-x"
            ),
            StartState::PullFailing("ImagePullBackOff".into())
        );
        assert_eq!(
            container_state(
                &pod(json!({ "waiting": { "reason": "InvalidImageName" } })),
                &["ephemeralContainerStatuses"],
                "debugger-x"
            ),
            StartState::Failed("InvalidImageName".into())
        );
        // A waiting with no reason yet is shown as "starting".
        assert_eq!(
            container_state(
                &pod(json!({ "waiting": {} })),
                &["ephemeralContainerStatuses"],
                "debugger-x"
            ),
            StartState::Waiting("starting".into())
        );
        assert_eq!(
            container_state(
                &pod(json!({ "waiting": { "reason": "ErrImagePull" } })),
                &["ephemeralContainerStatuses"],
                "debugger-x"
            ),
            StartState::PullFailing("ErrImagePull".into())
        );
        assert_eq!(
            container_state(
                &pod(json!({ "running": {} })),
                &["ephemeralContainerStatuses"],
                "debugger-x"
            ),
            StartState::Running
        );
        assert_eq!(
            container_state(
                &pod(json!({ "terminated": { "reason": "Error" } })),
                &["ephemeralContainerStatuses"],
                "debugger-x"
            ),
            StartState::Failed("it exited (Error)".into())
        );
    }

    /// Connects our communication loop to a WebSocket peer over tokio::io::duplex.
    /// buffer is the size of the duplex (making it small stalls sending when the peer does not
    /// read).
    async fn looped(
        params: AttachParams,
        stream_close: bool,
        buffer: usize,
    ) -> (
        Process,
        tokio_tungstenite::WebSocketStream<tokio::io::DuplexStream>,
    ) {
        use tokio_tungstenite::WebSocketStream;
        use tokio_tungstenite::tungstenite::protocol::Role;
        let (near, far) = tokio::io::duplex(buffer);
        let near = WebSocketStream::from_raw_socket(near, Role::Client, None).await;
        let far = WebSocketStream::from_raw_socket(far, Role::Server, None).await;
        let process = Process::start(near, stream_close, &params, (PING_INTERVAL, ALIVE_TIMEOUT));
        (process, far)
    }

    /// The next frame the peer received. Pings are skipped (tungstenite returns Pong
    /// automatically).
    async fn next_frame(
        far: &mut tokio_tungstenite::WebSocketStream<tokio::io::DuplexStream>,
    ) -> Message {
        loop {
            match far.next().await.unwrap().unwrap() {
                Message::Ping(_) => {}
                frame => return frame,
            }
        }
    }

    fn shell_params() -> AttachParams {
        interactive("app")
    }

    #[tokio::test(start_paused = true)]
    async fn ends_with_a_reason_after_alive_timeout_when_the_peer_returns_nothing() {
        // The peer is not read. No Pong comes back for Ping.
        let (process, _far) = looped(shell_params(), true, 64 * 1024).await;
        let started = Instant::now();
        let ended = process.join().await;
        assert_eq!(started.elapsed(), ALIVE_TIMEOUT);
        assert_eq!(
            ended,
            Err(
                "no reply from the cluster for 30 seconds; the connection may have dropped"
                    .to_owned()
            )
        );
    }

    #[tokio::test(start_paused = true)]
    async fn does_not_end_without_output_while_the_peer_returns_pong() {
        let (process, mut far) = looped(shell_params(), true, 64 * 1024).await;
        // A peer that keeps reading. With tungstenite, the reading side automatically returns Pong
        // to Ping.
        let pings = tokio::spawn(async move {
            let mut pings = 0;
            while let Some(Ok(frame)) = far.next().await {
                if matches!(frame, Message::Ping(_)) {
                    pings += 1;
                }
            }
            pings
        });
        tokio::time::sleep(ALIVE_TIMEOUT * 4).await;
        assert!(!process.task.as_ref().unwrap().is_finished());
        drop(process);
        // Sent every 15 seconds (8 times in 120 seconds; the last one overlaps the end of the
        // wait).
        let pings = pings.await.unwrap();
        assert!((7..=8).contains(&pings), "{pings}");
    }

    #[tokio::test(start_paused = true)]
    async fn output_status_resize_and_input_use_the_same_frame_format_as_kube() {
        let (mut process, mut far) = looped(
            AttachParams {
                stderr: true,
                tty: false,
                ..shell_params()
            },
            true,
            64 * 1024,
        )
        .await;
        let mut stdin = process.stdin().unwrap();
        let mut stdout = process.stdout().unwrap();
        let mut stderr = process.stderr().unwrap();
        let status = process.take_status().unwrap();
        // If tty is false, size changes cannot be sent.
        assert!(process.terminal_size().is_none());

        // The number-only frame that arrives right after connecting is skipped.
        far.send(Message::binary(vec![STDOUT_CHANNEL]))
            .await
            .unwrap();
        far.send(Message::binary(b"\x01hello".to_vec()))
            .await
            .unwrap();
        far.send(Message::binary(b"\x02oops".to_vec()))
            .await
            .unwrap();
        let mut out = [0; 5];
        stdout.read_exact(&mut out).await.unwrap();
        assert_eq!(&out, b"hello");
        let mut err = [0; 4];
        stderr.read_exact(&mut err).await.unwrap();
        assert_eq!(&err, b"oops");

        stdin.write_all(b"ls\n").await.unwrap();
        assert_eq!(
            next_frame(&mut far).await,
            Message::binary(b"\x00ls\n".to_vec())
        );
        // In v5, the end of input is signalled without closing the WebSocket.
        stdin.shutdown().await.unwrap();
        assert_eq!(next_frame(&mut far).await, Message::binary(vec![255, 0]));

        far.send(Message::binary(
            b"\x03{\"metadata\":{},\"status\":\"Success\"}".to_vec(),
        ))
        .await
        .unwrap();
        assert_eq!(status.await.unwrap().status.as_deref(), Some("Success"));
        // After Status, the output is closed and it ends.
        assert_eq!(stdout.read(&mut out).await.unwrap(), 0);
        assert_eq!(process.join().await, Ok(()));
    }

    #[tokio::test(start_paused = true)]
    async fn sends_resize_and_closes_the_websocket_at_end_of_input_on_v4() {
        let (mut process, mut far) = looped(shell_params(), false, 64 * 1024).await;
        let mut resize = process.terminal_size().unwrap();
        resize
            .send(TerminalSize {
                width: 80,
                height: 24,
            })
            .await
            .unwrap();
        assert_eq!(
            next_frame(&mut far).await,
            Message::binary(b"\x04{\"Width\":80,\"Height\":24}".to_vec())
        );
        process.stdin().unwrap().shutdown().await.unwrap();
        assert!(matches!(next_frame(&mut far).await, Message::Close(_)));
    }

    #[tokio::test(start_paused = true)]
    async fn ends_at_the_deadline_even_when_sending_stalls_because_the_peer_does_not_read() {
        // Make the duplex small so that sending stalls when the peer does not read.
        let (mut process, _far) = looped(shell_params(), true, 64).await;
        let mut stdin = process.stdin().unwrap();
        stdin.write_all(&[b'x'; 1000]).await.unwrap();
        let started = Instant::now();
        let ended = process.join().await;
        assert!(
            started.elapsed() <= ALIVE_TIMEOUT,
            "{:?}",
            started.elapsed()
        );
        assert_eq!(
            ended,
            Err(
                "no reply from the cluster for 30 seconds; the connection may have dropped"
                    .to_owned()
            )
        );
    }

    #[tokio::test(start_paused = true)]
    async fn dropping_the_process_ends_the_communication_task_and_closes_the_peers_connection() {
        let (process, mut far) = looped(shell_params(), true, 64 * 1024).await;
        drop(process);
        // It is cut without going through the closing procedure, so the peer receives None or a
        // failure.
        let closed = tokio::time::timeout(Duration::from_secs(1), far.next())
            .await
            .unwrap();
        assert!(!matches!(closed, Some(Ok(_))), "{closed:?}");
    }

    #[tokio::test(start_paused = true)]
    async fn dropping_join_after_it_started_waiting_does_not_abort_the_task() {
        let (process, mut far) = looped(shell_params(), true, 64 * 1024).await;
        let mut joined = Box::pin(process.join());
        assert!(futures::poll!(joined.as_mut()).is_pending());
        drop(joined);
        // That join closed the input arrives, and Pings still arrive afterwards (the task is
        // running).
        assert_eq!(
            next_frame_with_pings(&mut far).await,
            Message::binary(vec![255, 0])
        );
        assert!(matches!(
            next_frame_with_pings(&mut far).await,
            Message::Ping(_)
        ));
    }

    /// The next frame the peer received (including Ping).
    async fn next_frame_with_pings(
        far: &mut tokio_tungstenite::WebSocketStream<tokio::io::DuplexStream>,
    ) -> Message {
        far.next().await.unwrap().unwrap()
    }

    /// Runs the terminal and sends inputs in order. Waits until want appears in the output (waits 1
    /// second if empty), then moves on.
    /// Finally closes the app side (closes input) and waits until it ends.
    async fn converse(opened: Opened, steps: &[(&str, &str)]) -> (String, Option<String>) {
        use std::sync::{Arc, Mutex};
        let output = Arc::new(Mutex::new(Vec::<u8>::new()));
        let (input, inputs) = mpsc::unbounded_channel();
        let collected = output.clone();
        let task = tokio::spawn(async move {
            let send = move |event: TerminalEvent| {
                if let TerminalEvent::Output { data } = event {
                    collected.lock().unwrap().extend(data);
                }
                true
            };
            run(opened.process, opened.farewell, opened.tty, inputs, &send).await
        });
        let text = |output: &Arc<Mutex<Vec<u8>>>| {
            String::from_utf8_lossy(&output.lock().unwrap()).into_owned()
        };
        for (data, want) in steps {
            input.send(TerminalInput::Data((*data).to_owned())).unwrap();
            // For steps with no output to wait for (starting sleep and so on), wait a little for
            // the peer to receive.
            if want.is_empty() {
                tokio::time::sleep(Duration::from_secs(1)).await;
            }
            let deadline = tokio::time::Instant::now() + Duration::from_secs(10);
            while !want.is_empty() && !text(&output).contains(want) {
                assert!(
                    tokio::time::Instant::now() < deadline,
                    "{want:?} not in {:?}",
                    text(&output)
                );
                tokio::time::sleep(Duration::from_millis(100)).await;
            }
        }
        drop(input);
        let error = tokio::time::timeout(Duration::from_secs(10), task)
            .await
            .expect("the session ends")
            .unwrap()
            .error;
        (text(&output), error)
    }

    /// Passes input to pump and returns the bytes written to the peer (the terminal side). farewell
    /// is Ctrl+D.
    /// queued is sent before starting, and held is sent while the peer is not reading and it is
    /// stalled. Finally closes the input and the peer starts reading.
    fn pumped(queued: Vec<TerminalInput>, held: Vec<TerminalInput>) -> Vec<u8> {
        tauri::async_runtime::block_on(async {
            // Only up to 64 bytes can be written while the peer is not reading.
            let (stdin, mut terminal) = tokio::io::duplex(64);
            let (stdout, output) = tokio::io::duplex(64);
            let (input, inputs) = mpsc::unbounded_channel();
            for item in queued {
                input.send(item).unwrap();
            }
            let send = |_: TerminalEvent| true;
            let streams = (Some(stdin), Some(stdout), None::<tokio::io::DuplexStream>);
            let pumping = pump(streams, None, b"\x04", true, inputs, &send);
            let closing = async move {
                tokio::time::sleep(Duration::from_millis(100)).await;
                for item in held {
                    input.send(item).unwrap();
                }
                drop(input);
                let mut written = Vec::new();
                terminal.read_to_end(&mut written).await.unwrap();
                drop(output);
                written
            };
            let (ended, written) = tokio::join!(pumping, closing);
            assert_eq!(ended, Ok(()));
            written
        })
    }

    #[test]
    fn when_the_user_closes_writes_the_half_written_input_then_farewell() {
        let paste = "x".repeat(10_000);
        let written = pumped(vec![TerminalInput::Data(paste.clone())], vec![]);
        assert_eq!(written, [paste.as_bytes(), b"\x04"].concat());
    }

    #[test]
    fn when_closed_by_read_only_discards_unwritten_input_and_writes_only_farewell() {
        // Stalled in the middle of a paste. After the 64 bytes written, only farewell arrives.
        let paste = "x".repeat(10_000);
        let written = pumped(
            vec![TerminalInput::Data(paste.clone())],
            vec![TerminalInput::Shutdown],
        );
        assert_eq!(written, [&paste.as_bytes()[..64], b"\x04"].concat());

        // Input that arrived before Shutdown and has not been written is not written either.
        let written = pumped(
            vec![
                TerminalInput::Data("echo leaked\r".into()),
                TerminalInput::Shutdown,
            ],
            vec![],
        );
        assert_eq!(written, b"\x04");
    }

    /// A send that concatenates and accumulates the output sent to the UI, and the accumulated
    /// output.
    fn shown() -> (
        impl Fn(TerminalEvent) -> bool + Sync,
        std::sync::Arc<std::sync::Mutex<Vec<u8>>>,
    ) {
        let output = std::sync::Arc::new(std::sync::Mutex::new(Vec::new()));
        let collected = output.clone();
        let send = move |event: TerminalEvent| {
            if let TerminalEvent::Output { data } = event {
                collected.lock().unwrap().extend(data);
            }
            true
        };
        (send, output)
    }

    #[test]
    fn keeps_reading_output_while_a_write_is_stalled() {
        tauri::async_runtime::block_on(async {
            let (stdin, mut terminal_in) = tokio::io::duplex(64);
            let (stdout, mut terminal_out) = tokio::io::duplex(64);
            let (input, inputs) = mpsc::unbounded_channel();
            let paste = "x".repeat(10_000);
            input.send(TerminalInput::Data(paste.clone())).unwrap();
            let (send, output) = shown();
            let streams = (Some(stdin), Some(stdout), None::<tokio::io::DuplexStream>);
            let pumping = pump(streams, None, b"", true, inputs, &send);
            // The peer does not read input until it has passed all output (during a large paste,
            // the shell stalls on output).
            let terminal = async move {
                terminal_out.write_all(&[b'y'; 10_000]).await.unwrap();
                let mut written = vec![0; paste.len()];
                terminal_in.read_exact(&mut written).await.unwrap();
                drop(input);
                drop(terminal_out);
                written == paste.as_bytes()
            };
            let both = futures::future::join(pumping, terminal);
            let (ended, intact) = tokio::time::timeout(Duration::from_secs(5), both)
                .await
                .expect("ends without stopping");
            assert_eq!(ended, Ok(()));
            assert!(intact);
            assert_eq!(output.lock().unwrap().len(), 10_000);
        });
    }

    #[test]
    fn when_the_peer_closes_input_discards_unwritten_input_and_keeps_reading_output() {
        tauri::async_runtime::block_on(async {
            let (stdin, terminal_in) = tokio::io::duplex(64);
            let (stdout, mut terminal_out) = tokio::io::duplex(64);
            let (input, inputs) = mpsc::unbounded_channel();
            input.send(TerminalInput::Data("x".repeat(10_000))).unwrap();
            let (send, output) = shown();
            let streams = (Some(stdin), Some(stdout), None::<tokio::io::DuplexStream>);
            let pumping = pump(streams, None, b"\x04", true, inputs, &send);
            let terminal = async move {
                drop(terminal_in);
                // Waits for the write to fail, then emits output and ends.
                tokio::time::sleep(Duration::from_millis(100)).await;
                terminal_out.write_all(b"bye").await.unwrap();
                drop(terminal_out);
                drop(input);
            };
            let both = futures::future::join(pumping, terminal);
            let (ended, ()) = tokio::time::timeout(Duration::from_secs(5), both)
                .await
                .expect("ends without stopping");
            assert_eq!(ended, Ok(()));
            assert_eq!(*output.lock().unwrap(), b"bye");
        });
    }

    #[test]
    fn when_the_task_fails_passes_the_output_so_far_and_ends_with_the_failure_as_reason() {
        tauri::async_runtime::block_on(async {
            // Connected with simplex as kube does. Dropping the writer without closing it does not
            // end the read.
            let (stdout, mut writer) = tokio::io::simplex(64);
            let (status_tx, status_rx) = tokio::sync::oneshot::channel::<()>();
            // The task fails after writing output, and drops the output writer and the Status
            // sender without closing them.
            writer.write_all(b"partial").await.unwrap();
            drop(writer);
            drop(status_tx);
            let (_input, inputs) = mpsc::unbounded_channel();
            let (send, output) = shown();
            let streams = (
                None::<tokio::io::DuplexStream>,
                Some(stdout),
                None::<tokio::io::DuplexStream>,
            );
            let pumping = pump(streams, None, b"", true, inputs, &send);
            let reported = async move { status_rx.await.ok() };
            let joined = std::future::ready(Err::<(), _>("failed to receive a WebSocket message"));
            let failing = until_ended(pumping, reported, joined);
            let ended = tokio::time::timeout(Duration::from_secs(5), failing)
                .await
                .expect("ends without stopping");
            assert_eq!(
                ended,
                Err(Some("failed to receive a WebSocket message".to_owned()))
            );
            assert_eq!(*output.lock().unwrap(), b"partial");
        });
    }

    #[test]
    fn when_the_task_ends_properly_reads_until_output_closes_and_returns_the_status() {
        tauri::async_runtime::block_on(async {
            // When it ends after sending Status, and when it ends by closing the WebSocket without
            // sending it.
            for status in [Some("Success"), None] {
                let (stdout, mut writer) = tokio::io::simplex(64);
                let (status_tx, status_rx) = tokio::sync::oneshot::channel();
                let (input, inputs) = mpsc::unbounded_channel();
                // Even if input arrives at a terminal without standard input (Attach), the output
                // and how it ends do not change.
                input.send(TerminalInput::Data("ls\r".into())).unwrap();
                let (send, output) = shown();
                let streams = (
                    None::<tokio::io::DuplexStream>,
                    Some(stdout),
                    None::<tokio::io::DuplexStream>,
                );
                let pumping = pump(streams, None, b"", true, inputs, &send);
                let reported = async move { status_rx.await.ok() };
                // The task result is read only when Status did not arrive.
                let joined = std::future::ready(match status {
                    Some(_) => Err("read the result after the status"),
                    None => Ok(()),
                });
                // Even if closing the output comes later than learning the task has ended, keep
                // reading until it closes.
                let task = async move {
                    match status {
                        Some(status) => status_tx.send(status).unwrap(),
                        None => drop(status_tx),
                    }
                    tokio::time::sleep(Duration::from_millis(100)).await;
                    writer.write_all(b"last").await.unwrap();
                    writer.shutdown().await.unwrap();
                };
                let both = futures::future::join(until_ended(pumping, reported, joined), task);
                let (ended, ()) = tokio::time::timeout(Duration::from_secs(5), both)
                    .await
                    .expect("ends without stopping");
                assert_eq!(ended, Ok(status));
                assert_eq!(*output.lock().unwrap(), b"last");
            }
        });
    }

    // Actually connects to the development cluster (the compose k3s). Creates a test Pod in default
    // and deletes it at the end.
    // Run with cargo test -- --ignored.
    #[test]
    #[ignore = "requires the development cluster"]
    fn opens_shell_attach_and_debug_on_a_dev_cluster_pod() {
        use futures::FutureExt;
        use kube::api::{DeleteParams, PostParams};
        use std::sync::Arc;

        tauri::async_runtime::block_on(async {
            let (client, _) = crate::cluster::connect(
                &crate::cluster::KubeconfigSource::Default,
                crate::cluster::DEV_CONTEXT,
                &Arc::default(),
            )
            .await
            .unwrap();
            let pods: Api<Pod> = Api::namespaced(client.clone(), "default");
            let name = format!("stelaro-terminal-{}", std::process::id());
            let pod: Pod = serde_json::from_value(json!({
                "metadata": { "name": name },
                "spec": {
                    "terminationGracePeriodSeconds": 0,
                    "containers": [{
                        "name": "app", "image": "busybox", "imagePullPolicy": "IfNotPresent",
                        "command": ["sleep", "3600"]
                    }]
                }
            }))
            .unwrap();
            pods.create(&PostParams::default(), &pod).await.unwrap();
            // The test Pod is deleted even if something fails midway, including the wait until it
            // starts.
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
                    tokio::time::sleep(Duration::from_secs(1)).await;
                }
                assert!(running, "{name} did not start");
                check_terminals(&client, &name).await;
            })
            .catch_unwind()
            .await;
            pods.delete(&name, &DeleteParams::default()).await.unwrap();
            if let Err(panic) = checked {
                std::panic::resume_unwind(panic);
            }
        });
    }

    /// Verifies Shell, Attach and Debug on the Pod's app container (sleep 3600).
    async fn check_terminals(client: &Client, name: &str) {
        let report = |_: TerminalEvent| {};

        // Shell: input arrives, a large paste is accepted, Ctrl+C stops and Ctrl+D exits.
        let shell = open(
            client,
            "default",
            name,
            "app",
            &TerminalMode::Shell,
            &report,
        )
        .await
        .unwrap();
        // While output is flowing, paste about 1 MB at once. Well larger than kube's input/output
        // handoff (1 KB).
        let paste = format!(
            "yes | head -n 100000\r{}echo paste-$((1+1))\r",
            format!(": {}\r", "x".repeat(60)).repeat(16000)
        );
        let (output, error) = converse(
            shell,
            &[
                ("echo stelaro-$((40+2))\r", "stelaro-42"),
                (paste.as_str(), "paste-2"),
                ("sleep 30\r", ""),
                ("\u{3}", ""),
                ("echo after-ctrl-c\r", "after-ctrl-c"),
                ("\u{4}", ""),
            ],
        )
        .await;
        assert_eq!(error, None, "{output}");

        // A shell waiting at the prompt ends when closed (on receiving end of input) and does not
        // remain in the Pod.
        // When closed in the middle of a command, it does not end unless the command reads input
        // (Kubernetes has no way to report the disconnect).
        let shell = open(
            client,
            "default",
            name,
            "app",
            &TerminalMode::Shell,
            &report,
        )
        .await
        .unwrap();
        // The peer does not cut the communication until the process ends. converse finishing means
        // the shell ended.
        converse(shell, &[("echo opened-$((6*7))\r", "opened-42")]).await;

        // Even with the cursor in the middle of a half-typed line, closing ends the shell (Ctrl+B
        // goes back 2 characters).
        let shell = open(
            client,
            "default",
            name,
            "app",
            &TerminalMode::Shell,
            &report,
        )
        .await
        .unwrap();
        converse(
            shell,
            &[
                ("echo opened-$((6*7))\r", "opened-42"),
                ("echo partial", ""),
                ("\u{2}\u{2}", ""),
            ],
        )
        .await;

        // Even after waiting longer than ALIVE_TIMEOUT without typing anything, the terminal does
        // not end as long as the API server returns Pong to Ping.
        let idle = open(
            client,
            "default",
            name,
            "app",
            &TerminalMode::Shell,
            &report,
        )
        .await
        .unwrap();
        tokio::time::sleep(ALIVE_TIMEOUT + Duration::from_secs(10)).await;
        assert!(!idle.process.task.as_ref().unwrap().is_finished());
        let (output, error) = converse(idle, &[("echo alive-$((1+1))\r", "alive-2")]).await;
        assert_eq!(error, None, "{output}");

        // Attach: connect to a container without standard input open with output only.
        let attached = open(
            client,
            "default",
            name,
            "app",
            &TerminalMode::Attach,
            &report,
        )
        .await
        .unwrap();
        assert!(!attached.input);
        drop(attached);

        let uid = Api::<Pod>::namespaced(client.clone(), "default")
            .get(name)
            .await
            .unwrap()
            .metadata
            .uid
            .unwrap();
        // With another Pod's uid, do not add, and report that it was recreated.
        let refused = open(
            client,
            "default",
            name,
            "app",
            &TerminalMode::debug("busybox"),
            &report,
        )
        .await;
        assert!(
            refused.is_err_and(|error| error.contains("deleted and created again")),
            "uid is not verified"
        );
        // Debug: the target container's processes are visible from the added container.
        let debug = open(
            client,
            "default",
            name,
            "app",
            &TerminalMode::Debug {
                uid,
                image: "busybox".into(),
                security_context: None,
                volume_mounts: Vec::new(),
            },
            &report,
        )
        .await
        .unwrap();
        assert!(
            debug.container.starts_with("debugger-"),
            "{}",
            debug.container
        );
        let (output, _) = converse(debug, &[("ps\r", "sleep 3600"), ("exit\r", "")]).await;
        assert!(output.contains("sleep 3600"), "{output}");
    }

    #[test]
    fn wire_format_with_the_ui() {
        assert_eq!(
            serde_json::from_value::<TerminalMode>(
                json!({ "kind": "debug", "uid": "uid-1", "image": "busybox", "securityContext": null })
            )
            .unwrap(),
            TerminalMode::debug("busybox")
        );
        assert_eq!(
            serde_json::to_value(TerminalEvent::Connected {
                container: "app".into(),
                input: true,
                stdin_once: true,
            })
            .unwrap(),
            json!({ "kind": "connected", "container": "app", "input": true, "stdinOnce": true })
        );
    }

    #[test]
    fn plain_non_zero_exit_gives_only_the_exit_code_and_other_failures_use_the_kubernetes_text() {
        let status = |value: Value| -> k8s_openapi::apimachinery::pkg::apis::meta::v1::Status {
            serde_json::from_value(value).unwrap()
        };
        // The ExitCode format is what Kubernetes (the kubelet's exec) returns.
        let non_zero = |code: &str| {
            status(json!({
                "status": "Failure",
                "reason": "NonZeroExitCode",
                "message": "command terminated with non-zero exit code: exit status 2",
                "details": { "causes": [{ "reason": "ExitCode", "message": code }] }
            }))
        };
        assert_eq!(ended_reason(non_zero("2")), Some("exit code 2".to_owned()));
        // If the exit code cannot be read, show the Kubernetes text as is.
        assert_eq!(
            ended_reason(non_zero("two")),
            Some("command terminated with non-zero exit code: exit status 2".to_owned())
        );
        assert_eq!(
            ended_reason(status(json!({
                "status": "Failure",
                "reason": "NonZeroExitCode",
                "message": "command terminated with non-zero exit code"
            }))),
            Some("command terminated with non-zero exit code".to_owned())
        );
        // Failures other than a non-zero exit stay as before even with an exit code attached.
        assert_eq!(
            ended_reason(status(json!({
                "status": "Failure",
                "reason": "InternalError",
                "message": "container not found",
                "details": { "causes": [{ "reason": "ExitCode", "message": "1" }] }
            }))),
            Some("container not found".to_owned())
        );
        assert_eq!(
            ended_reason(status(json!({ "status": "Failure" }))),
            Some("the command failed".to_owned())
        );
        assert_eq!(ended_reason(status(json!({ "status": "Success" }))), None);
    }
}
