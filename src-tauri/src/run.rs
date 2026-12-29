//! Runs a short command once in a container and receives stdout, stderr and the exit code.
//! Read-only commands decided by the app (Probe) can be used in read-only mode, like the tar for
//! Download.
//! Commands written by the user (run_in_pod) run only on destinations that allow writes.
//!
//! Cutting the communication does not end the command in the container. On timeout, cancellation,
//! disconnect and Read-only, another exec stops the whole process group and returns whether it
//! stopped.

use std::future::pending;
use std::sync::Arc;
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use k8s_openapi::api::core::v1::Pod;
use k8s_openapi::apimachinery::pkg::apis::meta::v1::Status;
use kube::api::{Api, AttachParams};
use kube::core::Request;
use kube::{Client, Resource};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use tauri::State;
use tokio::io::{AsyncRead, AsyncReadExt};
use tokio::sync::{oneshot, watch};

use crate::Connections;
use crate::change::Destination;
use crate::cluster::{path_segment, within_code};
use crate::map::pick;
use crate::operations::{Batch, Purpose, abandon};
use crate::read::ReadOutcome;
use crate::terminal::{Process, connect_as, pods_request};
use crate::transfer::exit_code;
use crate::work::{Needs, StopReason, Works};

/// Read-only commands decided by the app. The UI passes only the kind and values and cannot pass
/// command text.
#[derive(Deserialize, Debug, PartialEq)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum Probe {
    /// Listening TCP ports.
    ListeningPorts,
    /// Usage and inodes per mount point.
    DiskUsage { paths: Vec<String> },
    /// The number of periods throttled by the CPU limit, read twice, 5 seconds apart.
    CpuThrottling,
}

/// The reason it was stopped.
#[derive(Serialize, Clone, Copy, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub enum StopCause {
    Cancelled,
    TimedOut,
    ReadOnly,
    /// Disconnected or the app exited.
    Disconnected,
    /// The communication was cut before how it ended arrived.
    Lost,
}

/// The result returned to the UI.
#[derive(Serialize, Debug, PartialEq)]
#[serde(
    tag = "kind",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
pub enum RunOutcome {
    /// The command finished. exit_code is None if unreadable.
    Finished {
        read_at: u64,
        exit_code: Option<i32>,
        stdout: String,
        stderr: String,
        truncated: bool,
    },
    /// Could not be started (permission, no sh, recreated as a different Pod and so on).
    NotStarted {
        code: Option<u16>,
        error: String,
        /// The container has no sh.
        no_shell: bool,
    },
    /// Gave up waiting for it to finish. stopped says whether it was confirmed to have stopped
    /// inside the container too.
    Stopped {
        reason: StopCause,
        stopped: bool,
        stdout: String,
        stderr: String,
        truncated: bool,
    },
}

impl RunOutcome {
    fn not_started(error: impl Into<String>) -> Self {
        Self::NotStarted {
            code: None,
            error: error.into(),
            no_shell: false,
        }
    }
}

/// The amount of output kept. Anything beyond is read and discarded.
const STDOUT_LIMIT: usize = 256 * 1024;
const STDERR_LIMIT: usize = 16 * 1024;
const PROBE_LIMIT: Duration = Duration::from_secs(15);
const CPU_LIMIT: Duration = Duration::from_secs(20);
/// The maximum time to wait for a user command (seconds).
const MAX_SECONDS: u64 = 300;
/// How long to wait for the exec to connect.
const CONNECT_LIMIT: Duration = Duration::from_secs(20);
/// After giving up waiting, how long to wait for it to connect and the PID to arrive. Without it, a
/// command that started running cannot be stopped.
const PID_LIMIT: Duration = Duration::from_secs(5);
/// How long to wait for the stop request. STOP takes a little over 5 seconds at most.
const STOP_LIMIT: Duration = Duration::from_secs(10);

/// Wraps with sh, prints the PID on the first line of stderr and then replaces itself with the
/// command.
/// The arrival of the PID also proves that sh has started.
const WRAP: [&str; 4] = ["sh", "-c", r#"echo $$ >&2; exec "$@""#, "sh"];

/// Stops the group of $1. Sends TERM, waits 3 seconds, and sends KILL if it remains. Exits 0 if
/// stopped.
/// Processes waiting to be reaped by their parent (Z) are no longer running, so they are not
/// counted (kill -0 cannot tell them apart).
/// Children that moved to another group with setsid cannot be stopped.
// ponytail: if it just exited and the same number is reused, another group could be stopped.
// Matching the start time too would prevent it.
const STOP: &str = r#"
alive() {
  for f in /proc/[0-9]*/stat; do
    read -r line 2>/dev/null < "$f" || continue
    set -- "$1" ${line##*) }
    [ "$4" = "$1" ] && [ "$2" != Z ] && return 0
  done
  return 1
}
kill -TERM -$1 2>/dev/null
for i in 1 2 3; do alive "$1" || exit 0; sleep 1; done
alive "$1" || exit 0
kill -KILL -$1 2>/dev/null
for i in 1 2; do alive "$1" || exit 0; sleep 1; done
alive "$1" && exit 1
exit 0
"#;

/// Prints only the address and port of listening lines (state 0A). Reads with sh builtins only so
/// it works without cat and grep.
/// Each file starts with an @ line and prints an = line when done reading (so truncation is
/// detectable).
const LISTENING: &str = r#"
for f in tcp tcp6; do
  if [ ! -e /proc/net/$f ]; then echo "@ $f missing"; continue; fi
  echo "@ $f"
  { while read -r n local remote state rest; do
      if [ "$state" = 0A ]; then echo "$local"; fi
    done < /proc/net/$f; } && echo "= $f"
done
exit 0
"#;

/// Reads size and inodes per mount point. Printed separately with the exit code so that one failure
/// does not lose the other values.
const DISK_USAGE: &str = r#"
n=0
for p in "$@"; do
  for mode in -k -i; do
    echo "@ $n $mode"
    df -P $mode "$p" 2>&1
    echo "= $?"
  done
  n=$((n+1))
done
"#;

/// Reads the first cpu.stat found, in cgroup v2 then v1 order, twice 5 seconds apart.
const CPU_STAT: &str = r#"
show() { echo "@ $1"; while read -r key value; do echo "$key $value"; done < "$1"; echo "="; }
for f in /sys/fs/cgroup/cpu.stat /sys/fs/cgroup/cpu/cpu.stat /sys/fs/cgroup/cpu,cpuacct/cpu.stat; do
  [ -r "$f" ] || continue
  show "$f"
  sleep 5 || exit
  show "$f"
  exit 0
done
echo "@ none"
"#;

impl Probe {
    fn limit(&self) -> Duration {
        match self {
            Self::CpuThrottling => CPU_LIMIT,
            _ => PROBE_LIMIT,
        }
    }

    fn argv(self) -> Result<Vec<String>, String> {
        let script = |script: &str| vec!["sh".to_owned(), "-c".to_owned(), script.to_owned()];
        Ok(match self {
            Self::ListeningPorts => script(LISTENING),
            Self::CpuThrottling => script(CPU_STAT),
            Self::DiskUsage { paths } => {
                // Passed only as arguments. Starting with / means they cannot become df options
                // either.
                if paths.is_empty() || !paths.iter().all(|path| path.starts_with('/')) {
                    return Err("a mount path must start with /".to_owned());
                }
                let mut argv = script(DISK_USAGE);
                argv.push("sh".to_owned());
                argv.extend(paths);
                argv
            }
        })
    }
}

/// The target to run on.
pub(crate) struct Target {
    pub namespace: String,
    pub pod: String,
    pub uid: String,
    pub container: String,
}

pub(crate) struct Command {
    pub argv: Vec<String>,
    pub limit: Duration,
    pub purpose: Purpose,
    pub batch: Option<Batch>,
}

/// Runs a fixed read-only command once in a container. It does not change the cluster, so it can be
/// used in read-only mode too.
/// run_id is the ID passed to cancel_attempt to cancel.
#[tauri::command]
#[allow(clippy::too_many_arguments)]
pub(crate) async fn measure_container(
    connections: State<'_, Connections>,
    connection_id: String,
    run_id: String,
    namespace: String,
    pod: String,
    uid: String,
    container: String,
    probe: Probe,
) -> Result<RunOutcome, String> {
    let command = Command {
        limit: probe.limit(),
        argv: probe.argv()?,
        purpose: Purpose::Exec,
        batch: None,
    };
    let target = Target {
        namespace,
        pod,
        uid,
        container,
    };
    run(&connections, &connection_id, &run_id, target, command).await
}

/// Runs one line of command written by the user once in a container. It can change anything, so it
/// is rejected if the destination cannot be written.
/// run_id is the ID passed to cancel_attempt to cancel.
#[tauri::command]
#[allow(clippy::too_many_arguments)]
pub(crate) async fn run_in_pod(
    connections: State<'_, Connections>,
    connection_id: String,
    run_id: String,
    namespace: String,
    pod: String,
    uid: String,
    container: String,
    command: String,
    seconds: u64,
    batch: Option<Batch>,
) -> Result<RunOutcome, String> {
    let target = Target {
        namespace,
        pod,
        uid,
        container,
    };
    let command = user_command(&command, seconds, batch)?;
    run(&connections, &connection_id, &run_id, target, command).await
}

fn user_command(line: &str, seconds: u64, batch: Option<Batch>) -> Result<Command, String> {
    if line.trim().is_empty() {
        return Err("enter a command".to_owned());
    }
    if !(1..=MAX_SECONDS).contains(&seconds) {
        return Err(format!(
            "the time limit must be from 1 to {MAX_SECONDS} seconds"
        ));
    }
    Ok(Command {
        argv: vec!["sh".to_owned(), "-c".to_owned(), line.to_owned()],
        limit: Duration::from_secs(seconds),
        purpose: Purpose::Run,
        batch,
    })
}

/// Removes it from the work list when done.
struct Listed(Arc<Works>, u64);

impl Drop for Listed {
    fn drop(&mut self) {
        self.0.finish(self.1);
    }
}

/// Output up to the limit. Kept outside the reading future so that what has been read can be used
/// after giving up waiting.
struct Capped {
    kept: Vec<u8>,
    limit: usize,
    truncated: bool,
    /// Set to true once the first line has been read.
    first_line: watch::Sender<bool>,
}

impl Capped {
    fn new(limit: usize) -> Self {
        Self {
            kept: Vec::new(),
            limit,
            truncated: false,
            first_line: watch::Sender::new(false),
        }
    }

    /// Reads to the end and keeps up to the limit. Without reading, the communication task backs up
    /// and stops.
    async fn read(&mut self, reader: Option<impl AsyncRead + Unpin>) {
        let Some(mut reader) = reader else {
            return;
        };
        let mut buffer = vec![0; 8192];
        while let Ok(count) = reader.read(&mut buffer).await {
            if count == 0 {
                break;
            }
            let room = self.limit - self.kept.len();
            self.kept.extend_from_slice(&buffer[..count.min(room)]);
            self.truncated |= count > room;
            if !*self.first_line.borrow() && self.kept.contains(&b'\n') {
                self.first_line.send_replace(true);
            }
        }
    }

    fn text(&self) -> String {
        String::from_utf8_lossy(&self.kept).into_owned()
    }
}

/// Splits stderr into the PID printed by WRAP and the command's stderr. Without a PID, sh did not
/// start.
fn split_pid(stderr: &str) -> (Option<u32>, String) {
    match stderr.split_once('\n') {
        Some((first, rest)) => match first.trim().parse() {
            Ok(pid) => (Some(pid), rest.to_owned()),
            Err(_) => (None, stderr.to_owned()),
        },
        None => (None, stderr.to_owned()),
    }
}

fn now() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_millis() as u64
}

/// Runs once and returns the result. All five measurements and runs go through here.
/// Returns Err only when rejected before sending, such as when writes are not allowed.
pub(crate) async fn run(
    connections: &Connections,
    connection_id: &str,
    run_id: &str,
    target: Target,
    command: Command,
) -> Result<RunOutcome, String> {
    path_segment(&target.pod)?;
    path_segment(&target.namespace)?;
    if target.uid.trim().is_empty() {
        return Err(
            "the UID of this pod is not known, so nothing was run; refresh and try again"
                .to_owned(),
        );
    }
    let to = Destination::Namespace(target.namespace.clone());
    let changes = command.purpose == Purpose::Run;
    let client = if changes {
        connections.writable_client(connection_id, &to)?
    } else {
        connections.client(connection_id)?
    };
    let (stop, mut stops) = watch::channel(None);
    let (ended, finished) = oneshot::channel::<()>();
    let needs = if changes {
        Needs::Writable(to.clone())
    } else {
        Needs::Connection
    };
    let id = connections.register(connection_id, needs, |_| {
        Box::new(move |reason| {
            stop.send_replace(Some(match reason {
                StopReason::ReadOnly => StopCause::ReadOnly,
                StopReason::Disconnected | StopReason::Asked | StopReason::Exit => {
                    StopCause::Disconnected
                }
            }));
            // Wait for stopping inside the container to finish. ended is dropped when run ends.
            Box::pin(async move { drop(finished.await) })
        })
    })?;
    let _ended = ended;
    let _listed = Listed(connections.works.clone(), id);

    let stopping = async {
        tokio::select! {
            biased;
            cause = async { stops.wait_for(Option::is_some).await.ok().and_then(|cause| *cause) } => {
                match cause {
                    Some(cause) => cause,
                    // The list holds the sending side, so this is never reached.
                    None => pending().await,
                }
            }
            _ = connections.attempts.run(run_id, pending::<()>()) => StopCause::Cancelled,
        }
    };
    tokio::pin!(stopping);

    // Even with the same name, do not run if it was recreated as a different Pod. A gap remains
    // between the check and the exec (exec does not accept a uid).
    let pods: Api<Pod> = Api::namespaced(client.clone(), &target.namespace);
    let read = tokio::select! {
        biased;
        _ = &mut stopping => {
            return Ok(RunOutcome::not_started("it was stopped before the command started"));
        }
        read = within_code(pods.get_metadata(&target.pod)) => read,
    };
    match read {
        Ok(found) if found.metadata.uid.as_deref() == Some(&target.uid) => {}
        Ok(_) => {
            // The Run command screen keeps the Pod list from when it was opened, so Refresh does
            // not replace it.
            return Ok(RunOutcome::not_started(format!(
                "the pod was deleted and created again, so nothing was run. {} to see the new one",
                if changes {
                    "Press Reload pods"
                } else {
                    "Refresh"
                }
            )));
        }
        Err((code, error)) => {
            return Ok(RunOutcome::NotStarted {
                code,
                error,
                no_shell: false,
            });
        }
    }
    if changes {
        connections.writable(connection_id, &to)?;
    }

    let argv = WRAP
        .iter()
        .map(|part| (*part).to_owned())
        .chain(command.argv);
    let mut connecting = Box::pin(exec(
        &client,
        &target,
        argv,
        command.purpose,
        command.batch.as_ref(),
    ));
    let connected = tokio::select! {
        biased;
        cause = &mut stopping => Err(cause),
        connected = &mut connecting => Ok(connected),
        () = tokio::time::sleep(CONNECT_LIMIT) => Err(StopCause::TimedOut),
    };
    // If the request arrived, the command starts, so wait a little for the connection before
    // stopping.
    let (connected, early) = match connected {
        Ok(connected) => (Ok(connected), None),
        Err(StopCause::TimedOut) => (Err(StopCause::TimedOut), None),
        Err(reason) => (
            tokio::time::timeout(PID_LIMIT, &mut connecting)
                .await
                .map_err(|_| reason),
            Some(reason),
        ),
    };
    let mut process = match connected {
        Ok(Ok(process)) => process,
        Ok(Err((code, error))) => {
            return Ok(RunOutcome::NotStarted {
                code,
                error,
                no_shell: false,
            });
        }
        // It may be running, but it cannot be stopped because the PID is unknown.
        Err(reason) => {
            if reason == StopCause::TimedOut {
                abandon(
                    connecting,
                    &format!(
                        "no response from the cluster within {} seconds",
                        CONNECT_LIMIT.as_secs()
                    ),
                );
            }
            return Ok(RunOutcome::Stopped {
                reason,
                stopped: false,
                stdout: String::new(),
                stderr: String::new(),
                truncated: false,
            });
        }
    };

    let mut out = Capped::new(STDOUT_LIMIT);
    let mut err = Capped::new(STDERR_LIMIT);
    let mut first_line = err.first_line.subscribe();
    let ended = {
        let finishing = finish(&mut process, &mut out, &mut err);
        tokio::pin!(finishing);
        let ended = match early {
            Some(reason) => Err(reason),
            None => tokio::select! {
                biased;
                status = &mut finishing => status.ok_or(StopCause::Lost),
                cause = &mut stopping => Err(cause),
                () = tokio::time::sleep(command.limit) => Err(StopCause::TimedOut),
            },
        };
        match ended {
            Err(reason) if reason != StopCause::Lost => tokio::select! {
                biased;
                // If it finishes while waiting, there is nothing to stop.
                status = &mut finishing => status.ok_or(reason),
                _ = tokio::time::timeout(PID_LIMIT, first_line.wait_for(|read| *read)) => Err(reason),
            },
            ended => ended,
        }
    };
    drop(process);
    let (pid, stderr) = split_pid(&err.text());
    let stdout = out.text();
    let truncated = out.truncated || err.truncated;
    Ok(match ended {
        Ok(status) if pid.is_none() && status.status.as_deref() != Some("Success") => {
            let error = status.message.clone().unwrap_or(stderr);
            RunOutcome::NotStarted {
                code: None,
                no_shell: shell_missing(&error),
                error,
            }
        }
        Ok(status) => RunOutcome::Finished {
            read_at: now(),
            exit_code: match status.status.as_deref() {
                Some("Success") => Some(0),
                _ => exit_code(&status).and_then(|code| code.parse().ok()),
            },
            stdout,
            stderr,
            truncated,
        },
        Err(reason) => RunOutcome::Stopped {
            reason,
            stopped: match pid {
                Some(pid) => stop_group(&client, &target, pid, command.batch.as_ref()).await,
                None => false,
            },
            stdout,
            stderr,
            truncated,
        },
    })
}

/// Whether it could not start because there is no sh. It appears in the runtime message as an
/// executable not found.
fn shell_missing(message: &str) -> bool {
    message.contains(r#"exec: "sh": executable file not found"#)
        || (message.contains(r#""sh""#) && message.contains("no such file or directory"))
}

async fn exec(
    client: &Client,
    Target {
        namespace,
        pod,
        container,
        ..
    }: &Target,
    argv: impl IntoIterator<Item = String>,
    purpose: Purpose,
    batch: Option<&Batch>,
) -> Result<Process, (Option<u16>, String)> {
    let params = AttachParams {
        container: Some(container.clone()),
        stdin: false,
        stdout: true,
        stderr: true,
        tty: false,
        ..AttachParams::default()
    };
    let request = pods_request(namespace).exec(pod, argv, &params);
    connect_as(client, request, purpose, batch, &params).await
}

/// Waits for how it ended to arrive while reading the output. None if the communication was cut
/// before it arrived.
/// On a communication failure the output is not closed, so look at how it ended first, not at the
/// end of the output.
async fn finish(process: &mut Process, out: &mut Capped, err: &mut Capped) -> Option<Status> {
    let status = process.take_status()?;
    let (stdout, stderr) = (process.stdout(), process.stderr());
    let reading = futures::future::join(out.read(stdout), err.read(stderr));
    tokio::pin!(status, reading);
    tokio::select! {
        status = &mut status => {
            if status.is_some() {
                reading.await;
            }
            status
        }
        _ = &mut reading => status.await,
    }
}

/// Stops the command in the container together with its group. true if confirmed stopped.
async fn stop_group(client: &Client, target: &Target, pid: u32, batch: Option<&Batch>) -> bool {
    let stopping = async {
        let argv = ["sh", "-c", STOP, "sh"]
            .into_iter()
            .map(str::to_owned)
            .chain([pid.to_string()]);
        let mut process = exec(client, target, argv, Purpose::Exec, batch)
            .await
            .ok()?;
        finish(
            &mut process,
            &mut Capped::new(STDERR_LIMIT),
            &mut Capped::new(STDERR_LIMIT),
        )
        .await
    };
    tokio::time::timeout(STOP_LIMIT, stopping)
        .await
        .ok()
        .flatten()
        .is_some_and(|status| status.status.as_deref() == Some("Success"))
}

/// The disk usage of one Pod as measured by the kubelet. pod is null if the Pod is not in the
/// kubelet response.
#[derive(Serialize, Debug, PartialEq)]
pub struct PodDiskUsage {
    pod: Value,
}

/// Returns from the Node kubelet's stats/summary only the part of the Pod with a matching uid.
/// Needs get on nodes/proxy.
/// A static Pod may have different uids on the kubelet and the API server, so both are passed in
/// uids.
#[tauri::command]
pub(crate) async fn pod_disk_usage(
    connections: State<'_, Connections>,
    connection_id: String,
    node: String,
    uids: Vec<String>,
) -> Result<ReadOutcome<PodDiskUsage>, String> {
    disk_usage(&connections.client(&connection_id)?, &node, &uids).await
}

async fn disk_usage(
    client: &Client,
    node: &str,
    uids: &[String],
) -> Result<ReadOutcome<PodDiskUsage>, String> {
    let path = format!(
        "{}/{}/proxy/stats/summary",
        k8s_openapi::api::core::v1::Node::url_path(&(), None),
        path_segment(node)?
    );
    let request = Request::new(path)
        .list(&kube::api::ListParams::default())
        .map_err(|error| error.to_string())?;
    let read = within_code(client.request::<Value>(request)).await;
    Ok(ReadOutcome::of(read, |summary| PodDiskUsage {
        pod: pod_usage(summary, uids),
    }))
}

fn pod_usage(mut summary: Value, uids: &[String]) -> Value {
    let Some(Value::Array(pods)) = summary.get_mut("pods").map(Value::take) else {
        return Value::Null;
    };
    pods.into_iter()
        .find(|pod| {
            pod.pointer("/podRef/uid")
                .and_then(Value::as_str)
                .is_some_and(|uid| uids.iter().any(|wanted| wanted == uid))
        })
        .and_then(|pod| {
            pick(
                pod,
                &[
                    &["containers", "name"],
                    &["containers", "rootfs", "usedBytes"],
                    &["containers", "logs", "usedBytes"],
                    &["volume", "name"],
                    &["volume", "usedBytes"],
                    &["ephemeral-storage", "usedBytes"],
                ],
            )
        })
        .unwrap_or(Value::Null)
}

#[cfg(test)]
pub(crate) mod tests {
    use std::sync::Mutex;

    use futures::{SinkExt, StreamExt};
    use serde_json::json;
    use tokio::io::AsyncWriteExt;
    use tokio::net::{TcpListener, TcpStream};
    use tokio_tungstenite::tungstenite::Message;
    use tokio_tungstenite::tungstenite::handshake::server::{Request as Handshake, Response};

    use super::*;
    use crate::disconnect;
    use crate::operations::{Operation, OperationLog, Recorder};

    /// The answer to exec. stdout, stderr and how it ended (if None, waits without ending).
    type Answer = fn(&str) -> (Vec<u8>, &'static str, Option<Value>);

    fn success() -> Option<Value> {
        Some(json!({ "status": "Success" }))
    }

    /// A command that never ends. Answers a stop request with "stopped".
    fn endless(command: &str) -> (Vec<u8>, &'static str, Option<Value>) {
        if command.contains("kill") {
            (Vec::new(), "9\n", success())
        } else {
            (b"partial".to_vec(), "42\n", None)
        }
    }

    /// An API server that holds one Pod and answers exec as answer says. Keeps the URLs of received
    /// execs.
    pub(crate) async fn serve(answer: Answer, requests: Arc<Mutex<Vec<String>>>) -> String {
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let address = format!("http://{}", listener.local_addr().unwrap());
        tokio::spawn(async move {
            while let Ok((stream, _)) = listener.accept().await {
                tokio::spawn(answer_one(stream, answer, requests.clone()));
            }
        });
        address
    }

    async fn answer_one(mut stream: TcpStream, answer: Answer, requests: Arc<Mutex<Vec<String>>>) {
        let mut head = [0; 1024];
        let count = stream.peek(&mut head).await.unwrap();
        if !String::from_utf8_lossy(&head[..count]).contains("/exec?") {
            let body = json!({
                "apiVersion": "meta.k8s.io/v1", "kind": "PartialObjectMetadata",
                "metadata": { "name": "web", "uid": "u1" }
            })
            .to_string();
            let _ = stream.read(&mut head).await;
            let reply = format!(
                "HTTP/1.1 200 OK\r\ncontent-type: application/json\r\nconnection: close\r\ncontent-length: {}\r\n\r\n{body}",
                body.len()
            );
            stream.write_all(reply.as_bytes()).await.unwrap();
            return;
        }
        let slow = String::from_utf8_lossy(&head[..count]).contains("command=slow");
        let delay = Duration::from_millis(if slow { 200 } else { 0 });
        tokio::time::sleep(delay).await;
        let mut url = String::new();
        #[allow(clippy::result_large_err)]
        let socket = tokio_tungstenite::accept_hdr_async(
            stream,
            |request: &Handshake, mut response: Response| {
                url = request.uri().to_string();
                response.headers_mut().insert(
                    "sec-websocket-protocol",
                    "v5.channel.k8s.io".parse().unwrap(),
                );
                Ok(response)
            },
        )
        .await
        .unwrap();
        requests.lock().unwrap().push(url.clone());
        let (stdout, stderr, status) = answer(&url);
        let (mut sender, mut receiver) = socket.split();
        let frame = |channel: u8, data: &[u8]| Message::binary([&[channel], data].concat());
        tokio::time::sleep(delay).await;
        let _ = sender.send(frame(2, stderr.as_bytes())).await;
        for chunk in stdout.chunks(4096) {
            let _ = sender.send(frame(1, chunk)).await;
        }
        if let Some(status) = status {
            let _ = sender.send(frame(3, status.to_string().as_bytes())).await;
        }
        while let Some(Ok(_)) = receiver.next().await {}
    }

    struct Fixture {
        connections: Connections,
        requests: Arc<Mutex<Vec<String>>>,
        log: Arc<OperationLog>,
        /// What reached the subscription from the time the record started.
        seen: Arc<Mutex<Vec<Operation>>>,
    }

    impl Fixture {
        async fn new(answer: Answer, read_only: bool) -> Self {
            let requests = Arc::default();
            let address = serve(answer, Arc::clone(&requests)).await;
            let config = kube::Config::new(address.parse().unwrap());
            let log = Arc::new(OperationLog::default());
            let seen: Arc<Mutex<Vec<Operation>>> = Arc::default();
            let sink = seen.clone();
            log.watch(Box::new(move |operations| {
                sink.lock().unwrap().extend_from_slice(operations);
                true
            }));
            let recorder = Recorder::new(log.clone(), "dev", &config.cluster_url);
            let client = kube::client::ClientBuilder::try_from(config)
                .unwrap()
                .with_layer(&recorder)
                .build();
            let connections = Connections::default();
            connections.insert("1", client, read_only);
            Self {
                connections,
                requests,
                log,
                seen,
            }
        }

        async fn run(&self, uid: &str, command: Command) -> Result<RunOutcome, String> {
            let target = Target {
                namespace: "shop".into(),
                pod: "web".into(),
                uid: uid.into(),
                container: "app".into(),
            };
            let run = run(&self.connections, "1", "run-1", target, command);
            tokio::time::timeout(Duration::from_secs(20), run)
                .await
                .expect("ends without stopping")
        }

        fn requests(&self) -> Vec<String> {
            self.requests.lock().unwrap().clone()
        }

        /// Waits until the first exec arrives.
        async fn started(&self) {
            while self.requests().is_empty() {
                tokio::time::sleep(Duration::from_millis(5)).await;
            }
            // Until the PID arrives.
            tokio::time::sleep(Duration::from_millis(100)).await;
        }
    }

    fn user(line: &str) -> Command {
        user_command(line, 60, None).unwrap()
    }

    fn probe() -> Command {
        Command {
            argv: Probe::ListeningPorts.argv().unwrap(),
            limit: PROBE_LIMIT,
            purpose: Purpose::Exec,
            batch: None,
        }
    }

    fn stopped(reason: StopCause) -> RunOutcome {
        RunOutcome::Stopped {
            reason,
            stopped: true,
            stdout: "partial".into(),
            stderr: String::new(),
            truncated: false,
        }
    }

    #[tokio::test]
    async fn returns_output_and_exit_code_separately_and_does_not_leave_the_first_pid_line_in_stderr()
     {
        let fixture = Fixture::new(
            |_| {
                let failed = json!({
                    "status": "Failure", "reason": "NonZeroExitCode", "message": "command terminated",
                    "details": { "causes": [{ "reason": "ExitCode", "message": "127" }] }
                });
                (b"out\n".to_vec(), "42\nwarn\n", Some(failed))
            },
            false,
        )
        .await;
        let RunOutcome::Finished {
            exit_code,
            stdout,
            stderr,
            truncated,
            ..
        } = fixture.run("u1", user("nope")).await.unwrap()
        else {
            panic!("has not ended");
        };
        // A 127 returned by a user command does not count as failing to start.
        assert_eq!(exit_code, Some(127));
        assert_eq!((stdout.as_str(), stderr.as_str()), ("out\n", "warn\n"));
        assert!(!truncated);
        // A finished command is not stopped.
        assert_eq!(fixture.requests().len(), 1);
    }

    #[tokio::test]
    async fn output_over_the_limit_is_cut_and_reported_as_cut() {
        let fixture =
            Fixture::new(|_| (vec![b'x'; STDOUT_LIMIT + 1], "42\n", success()), false).await;
        let outcome = fixture.run("u1", user("cat big")).await.unwrap();
        let RunOutcome::Finished {
            stdout, truncated, ..
        } = outcome
        else {
            panic!("has not ended");
        };
        assert_eq!(stdout.len(), STDOUT_LIMIT);
        assert!(truncated);
    }

    #[tokio::test]
    async fn reports_that_it_could_not_start_when_there_is_no_sh() {
        let fixture = Fixture::new(
            |_| {
                let failed = json!({
                    "status": "Failure", "reason": "InternalError",
                    "message": "OCI runtime exec failed: exec: \"sh\": executable file not found in $PATH: unknown"
                });
                (Vec::new(), "", Some(failed))
            },
            true,
        )
        .await;
        let outcome = fixture.run("u1", probe()).await.unwrap();
        assert!(
            matches!(outcome, RunOutcome::NotStarted { no_shell: true, .. }),
            "{outcome:?}"
        );
    }

    #[tokio::test]
    async fn on_timeout_stops_the_group_in_the_container_only_once() {
        let fixture = Fixture::new(endless, false).await;
        let command = Command {
            limit: Duration::from_millis(300),
            ..user("sleep 100")
        };
        assert_eq!(
            fixture.run("u1", command).await,
            Ok(stopped(StopCause::TimedOut))
        );
        let requests = fixture.requests();
        assert_eq!(requests.len(), 2);
        assert!(requests[1].contains("command=42"), "{}", requests[1]);
    }

    #[tokio::test]
    async fn stops_on_cancel_read_only_and_disconnect_but_read_only_does_not_stop_read_commands() {
        let fixture = Fixture::new(endless, false).await;
        let (outcome, ()) = tokio::join!(fixture.run("u1", user("sleep 100")), async {
            fixture.started().await;
            fixture.connections.attempts.cancel("run-1");
        });
        assert_eq!(outcome, Ok(stopped(StopCause::Cancelled)));

        let fixture = Fixture::new(endless, false).await;
        let (outcome, ()) = tokio::join!(fixture.run("u1", user("sleep 100")), async {
            fixture.started().await;
            fixture.connections.set_read_only("1", true).unwrap();
        });
        assert_eq!(outcome, Ok(stopped(StopCause::ReadOnly)));

        let fixture = Fixture::new(endless, false).await;
        let (outcome, ()) = tokio::join!(fixture.run("u1", probe()), async {
            fixture.started().await;
            fixture.connections.set_read_only("1", true).unwrap();
            tokio::time::sleep(Duration::from_millis(100)).await;
            assert_eq!(fixture.requests().len(), 1);
            disconnect(&fixture.connections, "1");
        });
        assert_eq!(outcome, Ok(stopped(StopCause::Disconnected)));
        assert!(fixture.connections.attempts.is_empty());
    }

    #[tokio::test]
    async fn waits_for_the_pid_and_stops_when_cancelled_while_connecting_or_before_it_arrives() {
        // For commands containing "slow", take 200 milliseconds each before the handshake and
        // before the PID.
        for cancel_after in [50, 300] {
            let fixture = Fixture::new(endless, false).await;
            let (outcome, ()) = tokio::join!(fixture.run("u1", user("slow")), async {
                while fixture
                    .seen
                    .lock()
                    .unwrap()
                    .iter()
                    .all(|operation| !operation.target.contains("/exec?"))
                {
                    tokio::time::sleep(Duration::from_millis(5)).await;
                }
                tokio::time::sleep(Duration::from_millis(cancel_after)).await;
                fixture.connections.attempts.cancel("run-1");
            });
            assert!(
                matches!(
                    outcome,
                    Ok(RunOutcome::Stopped {
                        reason: StopCause::Cancelled,
                        stopped: true,
                        ..
                    })
                ),
                "{cancel_after}: {outcome:?}"
            );
            assert!(fixture.requests()[1].contains("command=42"));
        }
    }

    #[tokio::test]
    async fn does_not_send_exec_when_cancel_arrives_before_start() {
        let fixture = Fixture::new(endless, false).await;
        fixture.connections.attempts.cancel("run-1");
        let outcome = fixture.run("u1", user("sleep 100")).await.unwrap();
        assert!(matches!(outcome, RunOutcome::NotStarted { .. }));
        assert!(fixture.requests().is_empty());
    }

    #[tokio::test]
    async fn read_only_rejects_user_commands_and_allows_read_commands() {
        let fixture = Fixture::new(|_| (Vec::new(), "42\n", success()), true).await;
        assert!(fixture.run("u1", user("id")).await.is_err());
        assert!(fixture.requests().is_empty());
        let outcome = fixture.run("u1", probe()).await.unwrap();
        assert!(matches!(
            outcome,
            RunOutcome::Finished {
                exit_code: Some(0),
                ..
            }
        ));
    }

    #[tokio::test]
    async fn does_not_run_on_a_recreated_pod_or_a_pod_with_an_unknown_uid() {
        let fixture = Fixture::new(endless, false).await;
        let outcome = fixture.run("old", user("id")).await.unwrap();
        assert!(
            matches!(&outcome, RunOutcome::NotStarted { error, .. } if error.contains("created again")),
            "{outcome:?}"
        );
        assert!(fixture.run("", user("id")).await.is_err());
        assert!(fixture.requests().is_empty());
    }

    #[tokio::test]
    async fn user_commands_are_masked_from_the_start_of_the_record_and_marked_as_a_batch() {
        let fixture = Fixture::new(|_| (Vec::new(), "42\n", success()), false).await;
        let batch: Batch =
            serde_json::from_value(json!({ "id": "b1", "label": "Run a command in 3 pods" }))
                .unwrap();
        let command = user_command("mysql -ps3cret --password hunter2", 60, Some(batch)).unwrap();
        fixture.run("u1", command).await.unwrap();
        fixture.run("u1", probe()).await.unwrap();
        for operation in fixture.seen.lock().unwrap().iter() {
            assert!(!operation.target.contains("s3cret"), "{}", operation.target);
            assert!(
                !operation.target.contains("hunter2"),
                "{}",
                operation.target
            );
        }
        let execs: Vec<Operation> = fixture
            .log
            .entries()
            .into_iter()
            .filter(|operation| operation.target.contains("/exec?"))
            .collect();
        assert_eq!(execs.len(), 2);
        assert_eq!(execs[0].purpose, Some(Purpose::Run));
        assert_eq!(execs[0].batch.as_ref().unwrap().id, "b1");
        assert_eq!(execs[0].target.matches("command=").count(), 7);
        assert_eq!(execs[0].target.matches("command=***").count(), 7);
        // Commands decided by the app contain no secrets, so they are kept.
        assert_eq!(execs[1].purpose, Some(Purpose::Exec));
        assert!(execs[1].target.contains("tcp6"));
    }

    #[test]
    fn unusable_values_are_rejected_before_sending() {
        assert!(user_command("  ", 60, None).is_err());
        assert!(user_command("id", 0, None).is_err());
        assert!(user_command("id", 301, None).is_err());
        let usage = |path: &str| {
            Probe::DiskUsage {
                paths: vec![path.into()],
            }
            .argv()
        };
        assert!(usage("-h").is_err());
        assert!(
            usage("/data; id")
                .unwrap()
                .contains(&"/data; id".to_owned())
        );
    }

    #[test]
    fn tables_without_listeners_and_tables_ending_in_non_listening_lines_are_reported_as_read() {
        let dir = std::env::temp_dir().join(format!("stelaro-listening-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let read = |tcp: &str| {
            let head = "  sl  local_address rem_address   st tx_queue\n";
            std::fs::write(dir.join("tcp"), format!("{head}{tcp}")).unwrap();
            let script = LISTENING.replace("/proc/net", dir.to_str().unwrap());
            let output = std::process::Command::new("sh")
                .args(["-c", &script])
                .output()
                .unwrap();
            String::from_utf8(output.stdout).unwrap()
        };
        assert_eq!(read(""), "@ tcp\n= tcp\n@ tcp6 missing\n");
        assert_eq!(
            read(
                "   0: 00000000:1F90 00000000:0000 0A 0:0\n   1: 0100007F:1F90 0100007F:C350 01 0:0\n"
            ),
            "@ tcp\n00000000:1F90\n= tcp\n@ tcp6 missing\n"
        );
        std::fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn returns_only_the_usage_of_the_pod_with_a_matching_uid_from_the_kubelet_response() {
        let pod = |uid: &str, used: u64| {
            json!({
                "podRef": { "name": "web", "uid": uid },
                "containers": [{ "name": "app", "cpu": { "time": "x" },
                    "rootfs": { "usedBytes": used, "capacityBytes": 9 }, "logs": { "usedBytes": 2 } }],
                "volume": [{ "name": "cache", "usedBytes": 3, "inodes": 4 }],
                "ephemeral-storage": { "usedBytes": 6 }
            })
        };
        let summary = json!({ "node": {}, "pods": [pod("other", 100), pod("u1", 1)] });
        assert_eq!(
            pod_usage(summary.clone(), &["mirror".into(), "u1".into()]),
            json!({
                "containers": [{ "name": "app", "rootfs": { "usedBytes": 1 }, "logs": { "usedBytes": 2 } }],
                "volume": [{ "name": "cache", "usedBytes": 3 }],
                "ephemeral-storage": { "usedBytes": 6 }
            })
        );
        assert_eq!(pod_usage(summary, &["gone".into()]), Value::Null);
        assert_eq!(pod_usage(Value::Null, &["u1".into()]), Value::Null);
    }

    // Actually connects to the development cluster (the compose k3s). Creates a test Pod in default
    // and deletes it at the end.
    // Run with cargo test -- --ignored.
    #[test]
    #[ignore = "requires the development cluster"]
    fn on_the_dev_cluster_reads_measurements_and_stopped_commands_do_not_remain_in_the_container() {
        use futures::FutureExt;
        use kube::api::{DeleteParams, PostParams};

        tauri::async_runtime::block_on(async {
            let (client, _) = crate::cluster::connect(
                &crate::cluster::KubeconfigSource::Default,
                crate::cluster::DEV_CONTEXT,
                &Arc::default(),
            )
            .await
            .unwrap();
            let pods: Api<Pod> = Api::namespaced(client.clone(), "default");
            let name = format!("stelaro-run-{}", std::process::id());
            let pod: Pod = serde_json::from_value(json!({
                "metadata": { "name": name },
                "spec": {
                    "terminationGracePeriodSeconds": 0,
                    "containers": [{
                        "name": "app", "image": "busybox", "imagePullPolicy": "IfNotPresent",
                        "command": ["sh", "-c", "httpd -p 127.0.0.1:8081; exec httpd -f -p 8080"],
                        "resources": { "limits": { "cpu": "50m" } }
                    }]
                }
            }))
            .unwrap();
            pods.create(&PostParams::default(), &pod).await.unwrap();
            let checked = std::panic::AssertUnwindSafe(async {
                let mut uid = String::new();
                for _ in 0..60 {
                    let pod = pods.get(&name).await.unwrap();
                    if pod.status.and_then(|status| status.phase).as_deref() == Some("Running") {
                        uid = pod.metadata.uid.unwrap();
                        break;
                    }
                    tokio::time::sleep(Duration::from_secs(1)).await;
                }
                assert!(!uid.is_empty(), "{name} did not start");
                let connections = Connections::default();
                connections.insert("1", client.clone(), false);
                check_runs(&connections, &name, &uid).await;
            })
            .catch_unwind()
            .await;
            pods.delete(&name, &DeleteParams::default()).await.unwrap();
            if let Err(panic) = checked {
                std::panic::resume_unwind(panic);
            }
        });
    }

    async fn check_runs(connections: &Connections, pod: &str, uid: &str) {
        let go = |id: &'static str, command: Command| {
            let target = Target {
                namespace: "default".into(),
                pod: pod.into(),
                uid: uid.into(),
                container: "app".into(),
            };
            run(connections, "1", id, target, command)
        };
        let output = |outcome: RunOutcome| match outcome {
            RunOutcome::Finished {
                stdout,
                exit_code: Some(0),
                ..
            } => stdout,
            other => panic!("{other:?}"),
        };
        let measure = |probe: Probe| Command {
            limit: probe.limit(),
            argv: probe.argv().unwrap(),
            purpose: Purpose::Exec,
            batch: None,
        };

        let ports = output(go("p", measure(Probe::ListeningPorts)).await.unwrap());
        assert!(ports.contains("0100007F:1F91"), "{ports}");
        assert!(ports.contains(":1F90"), "{ports}");
        assert!(
            ports.contains("= tcp\n") && ports.contains("= tcp6\n"),
            "{ports}"
        );
        let paths = vec!["/".into(), "/nope".into()];
        let usage = output(go("d", measure(Probe::DiskUsage { paths })).await.unwrap());
        assert!(
            usage.contains("@ 0 -i") && usage.contains("@ 1 -k"),
            "{usage}"
        );
        let cpu = output(go("c", measure(Probe::CpuThrottling)).await.unwrap());
        assert_eq!(cpu.matches("nr_throttled").count(), 2, "{cpu}");

        // Timeout. The pipeline, background children and children ignoring TERM disappear too.
        let command = "trap '' TERM; sleep 611 & sleep 612 | cat; sleep 613";
        let outcome = go(
            "t",
            Command {
                limit: Duration::from_secs(1),
                ..user(command)
            },
        )
        .await
        .unwrap();
        assert!(
            matches!(
                outcome,
                RunOutcome::Stopped {
                    reason: StopCause::TimedOut,
                    stopped: true,
                    ..
                }
            ),
            "{outcome:?}"
        );
        // Cancellation.
        let (outcome, ()) = tokio::join!(go("x", user("sleep 621 | cat")), async {
            tokio::time::sleep(Duration::from_secs(1)).await;
            connections.attempts.cancel("x");
        });
        let outcome = outcome.unwrap();
        assert!(
            matches!(
                outcome,
                RunOutcome::Stopped {
                    reason: StopCause::Cancelled,
                    stopped: true,
                    ..
                }
            ),
            "{outcome:?}"
        );
        // Cancellation while connecting and just after connecting.
        for wait in [10, 30, 60, 90] {
            let (outcome, ()) = tokio::join!(go("e", user("sleep 641 | cat")), async {
                tokio::time::sleep(Duration::from_millis(wait)).await;
                connections.attempts.cancel("e");
            });
            let outcome = outcome.unwrap();
            assert!(
                matches!(
                    outcome,
                    RunOutcome::Stopped { stopped: true, .. } | RunOutcome::NotStarted { .. }
                ),
                "{wait}: {outcome:?}"
            );
        }
        let left = output(go("ps", user("ps -o stat,args")).await.unwrap());
        assert!(
            !left
                .lines()
                .any(|line| line.contains("sleep 6") && !line.starts_with('Z')),
            "{left}"
        );
        // Disconnect.
        let (outcome, ()) = tokio::join!(go("y", user("sleep 631 | cat")), async {
            tokio::time::sleep(Duration::from_secs(1)).await;
            disconnect(connections, "1");
        });
        let outcome = outcome.unwrap();
        assert!(
            matches!(
                outcome,
                RunOutcome::Stopped {
                    reason: StopCause::Disconnected,
                    stopped: true,
                    ..
                }
            ),
            "{outcome:?}"
        );
    }
}
