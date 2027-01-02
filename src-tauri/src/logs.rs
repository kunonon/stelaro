//! Following Pod logs (kubectl logs -f) and reading the previous run's log (kubectl logs
//! --previous). If communication is lost, re-reads from shortly before the newest line sent, skips
//! the lines already sent and sends the rest. If the container restarted, sends a divider and
//! reads from the start of the next run. It does not change the cluster, so it can be used while
//! readonly.

use std::collections::BTreeMap;
use std::future::Future;
use std::time::Duration;

use futures::StreamExt;
use k8s_openapi::api::core::v1::Pod;
use k8s_openapi::jiff::{SignedDuration, Timestamp};
use kube::Client;
use kube::api::Api;
use serde::Serialize;
use tokio::sync::watch;

use crate::cluster::{LogChunks, LogFrom, LogRun, log_chunks, path_segment, within_code};
use crate::connect_failure::plain;
use crate::operations::{error_chain, expecting};

/// Waiting times. Shortened in tests.
#[derive(Clone, Copy)]
struct Pace {
    /// If not a single line arrives during this time, re-read. When the machine returns from sleep
    /// or the network is switched, it can stall without the disconnect ever arriving (the kube
    /// Client does not use TCP keepalive, and no read timeout is set for following).
    idle: Duration,
    /// How long to wait before reconnecting and before re-reading the status of a waiting
    /// container. Doubled each consecutive time, capped at max_delay.
    first_delay: Duration,
    max_delay: Duration,
}

/// If nothing at all arrives for this long while reading, treat it as stalled.
pub(crate) const IDLE: Duration = Duration::from_secs(60);

/// Upper limit on the bytes of the previous run's log that recover keeps.
const RECOVER_LIMIT: usize = 32 * 1024 * 1024;

const PACE: Pace = Pace {
    idle: IDLE,
    first_delay: Duration::from_secs(1),
    max_delay: Duration::from_secs(30),
};

/// One log line sent to the UI.
#[derive(Serialize, Clone, Debug, PartialEq)]
pub struct LogLine {
    /// Time the container wrote it. UTC, with fractional seconds aligned to 9 digits (comparing as
    /// strings gives time order). None for a line whose leading time could not be read.
    pub time: Option<String>,
    pub text: String,
}

/// A notice sent to the UI about a followed log.
#[derive(Serialize, Clone, Debug, PartialEq)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum LogEvent {
    Lines {
        lines: Vec<LogLine>,
    },
    /// Communication was lost and it is reconnecting. error is why it was lost or why it could not
    /// reconnect.
    Reconnecting {
        error: String,
    },
    /// It reconnected, or the log of the waiting container could be opened.
    Resumed,
    /// The container restarted, so lines of the next run are sent from here. at is the time the
    /// next run started (same form as LogLine's time; None if unknown). The times of the next run's
    /// lines are at or after at. The divider is normally sent before that run's lines. However, if
    /// the kubelet writes the Pod status late, the restart may be noticed after lines of the next
    /// run were sent. In that case the divider and the unread lines of the previous run are sent
    /// afterwards. The UI inserts the divider at the position of at and the lines at the position
    /// of time. missed means that between the previous divider and this one there is a run whose
    /// lines may not have been read (the next run also ended and restarted while reopening, the
    /// previous run's log could not be read, and so on).
    Restarted {
        at: Option<String>,
        missed: bool,
        /// How the run just before the divider ended. None if the run cannot be matched.
        ended: Option<EndedRun>,
    },
    /// The previous run's log was read to the end, but the current run is not running (waiting to
    /// restart, or ended). How the run that was read ended. at is the time to insert the divider.
    Exited {
        at: Option<String>,
        ended: EndedRun,
    },
    /// The container has not started yet, or is waiting to restart. reason is a reason such as
    /// CrashLoopBackOff.
    Waiting {
        reason: String,
    },
    /// Lines from here belong to this run (containerID; None if the status cannot be read). This
    /// and everything down to Gap are sent only when reading from a time.
    Reading {
        run: Option<String>,
    },
    /// Read up to the line limit. There is a continuation.
    Capped,
    /// The oldest remaining line was later than the requested time. The value is that line's time.
    Oldest {
        time: String,
    },
    /// A line sent before no longer remained. There may be a gap between it and the lines that
    /// follow.
    Gap,
    /// Following ended. If it ended in failure, a reason is attached.
    End {
        error: Option<String>,
    },
}

/// A run that ended. Fields of lastState.terminated (and state.terminated).
#[derive(Serialize, Clone, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct EndedRun {
    /// The containerID of that run. Held only to match the run just before a divider, and not sent
    /// to the UI.
    #[serde(skip)]
    pub run: String,
    pub reason: Option<String>,
    pub exit_code: i32,
    pub started_at: Option<String>,
    pub finished_at: Option<String>,
}

/// The HTTP code (None if there was no response) and reason when it could not be read.
#[derive(Debug, Clone, PartialEq)]
pub struct Failure {
    pub code: Option<u16>,
    pub message: String,
}

/// Reason when the Pod with the requested uid is gone and there is another Pod with the same name
/// (such as one a StatefulSet recreated).
const REPLACED: &str = "the pod was replaced by another pod with the same name";

impl Failure {
    /// It is the same as the Pod being read disappearing, so make it 404.
    fn replaced() -> Self {
        Self {
            code: Some(404),
            message: REPLACED.to_owned(),
        }
    }

    fn is_replaced(&self) -> bool {
        self.message == REPLACED
    }

    /// Whether it might succeed on retry. 4xx are errors of input or permission, so do not retry
    /// (except 408 and 429).
    fn retryable(&self) -> bool {
        crate::cluster::retryable(self.code)
    }
}

impl From<(Option<u16>, String)> for Failure {
    fn from((code, message): (Option<u16>, String)) -> Self {
        Self { code, message }
    }
}

/// Current status of the container being read.
#[derive(Debug, Clone, PartialEq)]
pub struct Container {
    /// The run (containerID) the status points to. It changes on every restart and stays the
    /// previous one while waiting to restart. None if it has never started (substituting
    /// restartCount would mistake the first start for a restart).
    pub run: Option<String>,
    /// Time that run started (None if unknown).
    pub started: Option<Timestamp>,
    /// The run one before (containerID of lastState). The previous run's log (previous) belongs to
    /// this run. None if there is none.
    pub previous: Option<String>,
    pub state: State,
    /// Restart count the kubelet counted (restartCount).
    pub restarts: i32,
    /// Ended runs known from this status (state.terminated is the run of run, lastState.terminated
    /// is the run of previous).
    pub ends: Vec<EndedRun>,
}

/// Whether the container is running.
#[derive(Debug, Clone, PartialEq)]
pub enum State {
    Running,
    /// Not started yet, or waiting to restart. The value is the reason (CrashLoopBackOff,
    /// ContainerCreating and so on).
    Waiting(String),
    /// Stopped and will not restart.
    Finished,
}

/// Where logs are read from. Replaced with a fake in tests.
pub trait Source {
    /// Starts following.
    fn open(&mut self, from: LogFrom) -> impl Future<Output = Result<LogChunks, Failure>> + Send;
    /// Reads the log of the run before the restart from from, without following.
    fn open_previous(
        &mut self,
        from: LogFrom,
    ) -> impl Future<Output = Result<LogChunks, Failure>> + Send;
    /// Reads the current run's log from from, without following.
    fn open_current(
        &mut self,
        from: LogFrom,
    ) -> impl Future<Output = Result<LogChunks, Failure>> + Send;
    /// Current status of the container being read.
    fn container(&mut self) -> impl Future<Output = Result<Container, Failure>> + Send;
    /// Whether the Pod is determined by uid. If so, container turns a different Pod with the same
    /// name into Failure::replaced. The log API can choose a Pod only by name, so streams opened
    /// after a pause are checked with container before sending.
    fn pinned(&self) -> bool {
        false
    }
    /// Pauses before reopening or re-reading the status.
    fn pause(&mut self, time: Duration) -> impl Future<Output = ()> + Send {
        tokio::time::sleep(time)
    }
}

/// The connection's current Client, and a flag that changes when it may send again after failing
/// (sign_in::SignIn::renewal).
type Current = (Client, watch::Receiver<()>);

/// Logs of a Pod in the cluster.
pub struct Cluster {
    /// Returns the connection's current Client. Obtained on every open, so that after a reconnect
    /// it reads with the new credentials. If the Client from the start were kept, a follow whose
    /// previous Client stopped on an auth failure (sign_in) could never return, and expired tokens
    /// would be refetched per Client, running the auth command extra times.
    client: Box<dyn Fn() -> Result<Current, String> + Send + Sync>,
    /// The flag of the Client obtained last.
    renewed: Option<watch::Receiver<()>>,
    namespace: String,
    pod: String,
    /// uid of the Pod to read. If None, read by name only.
    uid: Option<String>,
    container: Option<String>,
}

impl Cluster {
    /// Check first that the namespace and Pod name can go into the URL path (retrying would not fix
    /// them).
    pub fn new(
        client: impl Fn() -> Result<Current, String> + Send + Sync + 'static,
        namespace: String,
        pod: String,
        container: Option<String>,
    ) -> Result<Self, String> {
        path_segment(&namespace)?;
        path_segment(&pod)?;
        Ok(Self {
            client: Box::new(client),
            renewed: None,
            namespace,
            pod,
            uid: None,
            container,
        })
    }

    /// Reads only the Pod with uid. If it is recreated under the same name, it ends as if the Pod
    /// disappeared.
    pub fn pinned_to(self, uid: Option<String>) -> Self {
        Self { uid, ..self }
    }

    /// The current Client. If the connection is gone, make it the same 404 failure as a missing Pod
    /// and end without retrying.
    fn client(&mut self) -> Result<Client, Failure> {
        let (client, renewed) = (self.client)().map_err(|message| Failure {
            code: Some(404),
            message,
        })?;
        self.renewed = Some(renewed);
        Ok(client)
    }

    async fn read(&mut self, from: LogFrom, run: LogRun) -> Result<LogChunks, Failure> {
        log_chunks(
            &self.client()?,
            &self.namespace,
            &self.pod,
            self.container.clone(),
            from,
            run,
        )
        .await
        .map_err(Failure::from)
    }
}

impl Source for Cluster {
    async fn open(&mut self, from: LogFrom) -> Result<LogChunks, Failure> {
        self.read(from, LogRun::Follow).await
    }

    async fn open_previous(&mut self, from: LogFrom) -> Result<LogChunks, Failure> {
        self.read(from, LogRun::Previous).await
    }

    async fn open_current(&mut self, from: LogFrom) -> Result<LogChunks, Failure> {
        self.read(from, LogRun::Current).await
    }

    async fn container(&mut self) -> Result<Container, Failure> {
        let pods = Api::<Pod>::namespaced(self.client()?, &self.namespace);
        let pod = within_code(pods.get(&self.pod)).await?;
        if self.uid.is_some() && pod.metadata.uid != self.uid {
            return Err(Failure::replaced());
        }
        Ok(state_of(&pod, self.container.as_deref()))
    }

    fn pinned(&self) -> bool {
        self.uid.is_some()
    }

    /// If the connection was reconnected or the stopped authentication was lifted, do not wait out
    /// the rest of the pause.
    async fn pause(&mut self, time: Duration) {
        let renewed = async {
            if let Some(renewed) = &mut self.renewed
                && renewed.changed().await.is_ok()
            {
                return;
            }
            // The notifying side is gone.
            std::future::pending().await
        };
        tokio::select! {
            () = tokio::time::sleep(time) => {}
            () = renewed => {}
        }
    }
}

/// Kind of container. Whether it restarts after stopping differs by kind.
#[derive(Clone, Copy, PartialEq)]
enum Kind {
    App,
    Init,
    Ephemeral,
}

/// Status of the container being read, inside the Pod. If container is None, the first container.
fn state_of(pod: &Pod, container: Option<&str>) -> Container {
    let status = pod.status.as_ref();
    let phase = status.and_then(|status| status.phase.as_deref());
    // If the Pod has ended, no container restarts.
    let ended = matches!(phase, Some("Succeeded" | "Failed"));
    let mut statuses = status.into_iter().flat_map(|status| {
        [
            (Kind::App, &status.container_statuses),
            (Kind::Init, &status.init_container_statuses),
            (Kind::Ephemeral, &status.ephemeral_container_statuses),
        ]
        .into_iter()
        .flat_map(|(kind, list)| list.iter().flatten().map(move |status| (kind, status)))
    });
    let found = match container {
        Some(name) => statuses.find(|(_, status)| status.name == name),
        None => statuses.next(),
    };
    let Some((kind, found)) = found else {
        // A name not in the spec (a Pod that does not have the chosen container, such as a Pod of
        // an old ReplicaSet) never starts however long you wait. Treat it as ended so that it gives
        // the reason it could not be opened and ends.
        let declared = match (container, pod.spec.as_ref()) {
            (Some(name), Some(spec)) => {
                spec.containers.iter().any(|entry| entry.name == name)
                    || spec
                        .init_containers
                        .iter()
                        .flatten()
                        .any(|entry| entry.name == name)
                    || spec
                        .ephemeral_containers
                        .iter()
                        .flatten()
                        .any(|entry| entry.name == name)
            }
            // If the spec cannot be read or no name was specified, regard it as merely having no
            // status yet.
            _ => true,
        };
        // Right after creation or while waiting to be scheduled, there may simply be no status yet.
        let state = if ended || !declared {
            State::Finished
        } else {
            State::Waiting(phase.unwrap_or("Pending").to_owned())
        };
        return Container {
            run: None,
            started: None,
            previous: None,
            state,
            restarts: 0,
            ends: Vec::new(),
        };
    };
    let run = found.container_id.clone().filter(|id| !id.is_empty());
    let previous = found
        .last_state
        .as_ref()
        .and_then(|state| state.terminated.as_ref())
        .and_then(|terminated| terminated.container_id.clone())
        .filter(|id| !id.is_empty());
    let state = found.state.as_ref();
    let restarts = found.restart_count;
    let ends: Vec<EndedRun> = [state, found.last_state.as_ref()]
        .into_iter()
        .flatten()
        .filter_map(|state| state.terminated.as_ref())
        .filter_map(|terminated| {
            Some(EndedRun {
                run: terminated
                    .container_id
                    .clone()
                    .filter(|id| !id.is_empty())?,
                reason: terminated
                    .reason
                    .clone()
                    .filter(|reason| !reason.is_empty()),
                exit_code: terminated.exit_code,
                started_at: terminated
                    .started_at
                    .as_ref()
                    .map(|time| time.0.to_string()),
                finished_at: terminated
                    .finished_at
                    .as_ref()
                    .map(|time| time.0.to_string()),
            })
        })
        .collect();
    if let Some(running) = state.and_then(|state| state.running.as_ref()) {
        return Container {
            run,
            started: running.started_at.as_ref().map(|time| time.0),
            previous,
            state: State::Running,
            restarts,
            ends,
        };
    }
    if let Some(terminated) = state.and_then(|state| state.terminated.as_ref()) {
        let spec = pod.spec.as_ref();
        let policy = spec
            .and_then(|spec| spec.restart_policy.as_deref())
            .unwrap_or("Always");
        // An init container with restartPolicy Always (sidecar) restarts regardless of the Pod's
        // restartPolicy.
        let sidecar = kind == Kind::Init
            && spec
                .and_then(|spec| spec.init_containers.as_ref())
                .into_iter()
                .flatten()
                .any(|init| {
                    init.name == found.name && init.restart_policy.as_deref() == Some("Always")
                });
        let exited = terminated.exit_code == 0;
        let finished = ended
            || match kind {
                Kind::Ephemeral => true,
                Kind::Init if sidecar => false,
                Kind::Init if exited => true,
                _ => policy == "Never" || (policy == "OnFailure" && exited),
            };
        return Container {
            run,
            started: terminated.started_at.as_ref().map(|time| time.0),
            previous,
            state: if finished {
                State::Finished
            } else {
                State::Waiting(terminated_text(
                    terminated.reason.as_deref(),
                    terminated.exit_code,
                ))
            },
            restarts,
            ends,
        };
    }
    // It is waiting. run is the previous run, so the start time used is also that of the previous
    // run.
    let started = found
        .last_state
        .as_ref()
        .and_then(|state| state.terminated.as_ref())
        .and_then(|terminated| terminated.started_at.as_ref())
        .map(|time| time.0);
    let state = if ended {
        State::Finished
    } else {
        State::Waiting(
            state
                .and_then(|state| state.waiting.as_ref())
                .and_then(|waiting| waiting.reason.clone())
                .unwrap_or_else(|| "Waiting".to_owned()),
        )
    };
    Container {
        run,
        started,
        previous,
        state,
        restarts,
        ends,
    }
}

/// Reason for waiting for a terminated container to restart.
fn terminated_text(reason: Option<&str>, code: i32) -> String {
    let reason = reason
        .filter(|reason| !reason.is_empty())
        .map_or(String::new(), |reason| format!("{reason}, "));
    format!("Terminated ({reason}exit code {code}), waiting for a restart")
}

/// containerID of the run just before the divider. now is the status after advancing to the next
/// run, and known and restarts are the remembered run and the restartCount at that time. While
/// waiting to restart, run and lastState point to the run after the divider, so lastState is not
/// used as is. None if which run cannot be decided.
fn run_before(now: &Container, known: Option<&str>, restarts: i32) -> Option<String> {
    if now.previous.is_some() && now.previous != now.run {
        now.previous.clone()
    } else if now.restarts == restarts + 1 {
        known.map(str::to_owned)
    } else {
        None
    }
}

/// Remember ended runs learned from reading the status.
fn remember(ends: &mut Vec<EndedRun>, now: &Container) {
    for end in &now.ends {
        ends.retain(|known| known.run != end.run);
        ends.push(end.clone());
    }
    // Only the runs before the most recent dividers are needed. Do not keep growing across repeated
    // restarts.
    let extra = ends.len().saturating_sub(8);
    ends.drain(..extra);
}

pub(crate) fn ended_run(ends: &[EndedRun], run: Option<&str>) -> Option<EndedRun> {
    ends.iter()
        .find(|end| Some(end.run.as_str()) == run)
        .cloned()
}

/// Time of the last line sent and how many lines with that time were sent. Used to find that line
/// in the previous run's log, and to tell whether the lines sent reach the start of a run. It is
/// not necessarily the newest time sent; re-reading while following uses Sent.
#[derive(Debug, Clone, Copy, PartialEq)]
struct Mark {
    time: Timestamp,
    count: usize,
}

/// The lines sent that re-reading can deliver again: how many were sent with each time, from
/// reread_since of the newest time. Standard output and standard error lines can arrive out of time
/// order, so neither the time of the last line nor a single count tells which lines were sent.
#[derive(Debug, Clone, Default)]
struct Sent {
    counts: BTreeMap<Timestamp, usize>,
    /// Time and text of the first line sent, while it is within the range. Not replaced by a later
    /// line once it is gone.
    first: Option<(Timestamp, String)>,
}

impl Sent {
    fn newest(&self) -> Option<Timestamp> {
        self.counts.last_key_value().map(|(time, _)| *time)
    }

    fn record(&mut self, time: Timestamp, text: &str) {
        let since = reread_since(self.newest().map_or(time, |newest| newest.max(time)));
        if self.counts.is_empty() {
            self.first = Some((time, text.to_owned()));
        }
        *self.counts.entry(time).or_default() += 1;
        // Re-reading does not reach the lines before since, including this one if the node's clock
        // was set back. Keeping them would grow the record without limit.
        while let Some(oldest) = self.counts.first_entry()
            && *oldest.key() < since
        {
            oldest.remove();
        }
        self.first.take_if(|(first, _)| *first < since);
    }

    /// Forgets the lines before the next run started. Lines at or after it are kept, because a late
    /// Pod status can let lines of the next run be sent before the restart is noticed. Nothing is
    /// forgotten if the start time is unknown.
    fn forget_before(&mut self, started: Option<Timestamp>) {
        if let Some(started) = started {
            self.counts.retain(|time, _| *time >= started);
            self.first.take_if(|(first, _)| *first < started);
        }
    }

    /// Where to open the followed log, and what to match the delivered lines against. start is
    /// used when there is nothing to re-read.
    fn reopen(&self, start: LogFrom) -> (LogFrom, Option<Resent>) {
        match self.newest() {
            Some(newest) => {
                let since = reread_since(newest);
                let resent = Resent {
                    since,
                    left: self.clone(),
                    met: false,
                };
                (LogFrom::After(since), Some(resent))
            }
            None => (start, None),
        }
    }
}

/// Where re-reading starts: 1 second before the second of the newest line sent, so that lines that
/// are slightly out of order are delivered again.
fn reread_since(newest: Timestamp) -> Timestamp {
    // Below the lower limit of time, use the limit.
    Timestamp::from_second(newest.as_second().saturating_sub(1)).unwrap_or(Timestamp::MIN)
}

/// Matching of one re-read stream against the lines sent before it was opened.
struct Resent {
    /// The position opened.
    since: Timestamp,
    /// A copy of Sent, whose counts are reduced as the lines are delivered again.
    left: Sent,
    /// A line sent before has been delivered. Until then, the lines delivered are older ones that
    /// were never shown (the first read is cut by line count).
    met: bool,
}

impl Resent {
    /// Whether a delivered line is not to be sent: it was sent before, or it comes before the
    /// lines sent.
    fn skips(&mut self, time: Timestamp, text: &str) -> bool {
        if time < self.since {
            return true;
        }
        if !self.met {
            self.met = match &self.left.first {
                // A line that was never shown can have the same time as the first line sent.
                Some((first, line)) if *first == time => line == text,
                _ => {
                    self.left.counts.contains_key(&time)
                        || self.left.newest().is_none_or(|newest| time > newest)
                }
            };
            if !self.met {
                return true;
            }
        }
        match self.left.counts.get_mut(&time) {
            Some(left) if *left > 0 => {
                *left -= 1;
                true
            }
            _ => false,
        }
    }
}

/// Why the container status is read to decide what to do next.
enum Cut {
    /// Nothing has arrived for a while.
    Idle,
    /// Failed while reading.
    Failed(String),
    /// The API server closed the stream.
    Closed,
    /// Opening gave 400 (a container not yet started also does this). The value is the reason.
    Refused(String),
    /// Re-read the status of a waiting container after a pause.
    Waited,
    /// Re-reading the status while lines kept arriving showed the run had advanced, and the lines
    /// sent were at or after that run's start. The opened stream belonged to the next run, not the
    /// remembered one.
    Moved,
}

/// The next move in following.
enum Next {
    Open,
    /// Report the reason, pause and reopen.
    Reconnect(String),
    /// Read the container status.
    Check(Cut),
}

/// Follows the log and passes notices to send. If send returns false (the UI closed), stop. If
/// communication is lost, reconnect and send the lines not sent yet. If it
/// restarted, send a divider and send from the start of the next run. While waiting for the
/// container to start, re-read the status at intervals. Ends when the container stops and will not
/// restart, or the Pod disappears.
pub async fn follow(source: impl Source, send: impl FnMut(LogEvent) -> bool) {
    follow_at(PACE, source, send).await;
}

async fn follow_at(pace: Pace, mut source: impl Source, mut send: impl FnMut(LogEvent) -> bool) {
    // Ended runs learned from the status.
    let mut ends: Vec<EndedRun> = Vec::new();
    // restartCount of the run being read.
    let mut restarts = 0;
    // The run being read. None if unknown, in which case runs are not compared.
    let mut run = match source.container().await {
        Ok(container) => {
            remember(&mut ends, &container);
            restarts = container.restarts;
            container.run
        }
        // As when it could not be opened at first, a missing Pod is a failure. If it was recreated,
        // the UI list was just stale, so it is not a failure (the UI asks for the new Pod
        // separately).
        Err(failure) if failure.code == Some(404) => {
            send(LogEvent::End {
                error: (!failure.is_replaced()).then_some(failure.message),
            });
            return;
        }
        // Even if the status cannot be read, for example without permission to read pods, the log
        // may be readable. Open without knowing the run.
        Err(_) => None,
    };
    // Position to start reading the remembered run. After moving to the next run, from the start of
    // that run.
    let mut start = LogFrom::Tail;
    // The last line sent to the UI. Not cleared even on restart. If the kubelet writes the Pod
    // status late, a stream opened meaning to read the previous run can belong to the next run, and
    // the sent lines may already be lines of the next run.
    let mut mark: Option<Mark> = None;
    // The lines sent that a re-read can deliver again.
    let mut sent = Sent::default();
    // The mark at each time a stream was opened since starting to read the remembered run (oldest
    // first; the same value is not added consecutively). When a restart is noticed, these are
    // candidates for finding the last line sent within the previous run's log. ponytail: not
    // reduced until the run changes. It can grow by one per reopen, so if the same run is cut off
    // thousands of times, the search when a restart is noticed gets slow.
    let mut opens: Vec<Option<Mark>> = Vec::new();
    // The remembered run has not been opened yet. Set when the run changes during following,
    // cleared once opened. If it advances to the next run without having been opened, check that
    // run's lines in the previous run's log (not set for the run at the start of following, because
    // there is no promise to show earlier lines).
    let mut unopened = false;
    // Whether it was ever opened.
    let mut opened = false;
    // Number of consecutive failures or waits. Reset to 0 when a line arrives.
    let mut failures = 0;
    // Whether it has reported that it is reconnecting or waiting. Once opened, report with Resumed.
    let mut interrupted = false;
    // The last reported reason for waiting. The same reason is not sent consecutively. The UI
    // clears the waiting display on Resumed, Restarted and Reconnecting, so forget it once those
    // are sent.
    let mut waiting: Option<String> = None;
    // Start time of the run for which a restart was seen and the divider not yet sent. The divider
    // is sent after opening and confirming that the run is still the same. If the next run starts
    // between reading the status and opening, the opened stream belongs to the next run and the
    // divider and lines disagree. The containerID of the run just before the divider (None if it
    // cannot be decided) is held along with the time.
    let mut unannounced: Option<(Option<Timestamp>, Option<String>)> = None;
    // There is a run that was skipped without its lines being read. Reported with the next divider
    // sent.
    let mut missed = false;
    // Whether there was a pause since the status was last read. During it, the Pod may have been
    // replaced by a different one with the same name.
    let mut paused = false;
    let mut next = Next::Open;
    loop {
        next = match next {
            Next::Open => {
                let (from, mut resent) = sent.reopen(start);
                let open = source.open(from);
                // A 404 after it was opened once means the Pod disappeared while reconnecting, and
                // is not a failure. Mark it as expected so that it is not red in the Operation Log
                // either. A 404 on the first open remains a failure.
                let opening = if opened {
                    expecting(404, "already gone", open).await
                } else {
                    open.await
                };
                match opening {
                    Err(failure) if !failure.retryable() => {
                        if opened && failure.code == Some(404) {
                            send(LogEvent::End { error: None });
                            return;
                        }
                        // Opening a container not yet started gives 400 (is waiting to start).
                        // Check the status and decide whether to wait or end. Other 4xx (no
                        // permission, no Pod and so on) do not succeed by waiting.
                        if failure.code != Some(400) {
                            send(LogEvent::End {
                                error: Some(failure.message),
                            });
                            return;
                        }
                        Next::Check(Cut::Refused(failure.message))
                    }
                    Err(failure) => Next::Reconnect(failure.message),
                    Ok(mut chunks) => {
                        opened = true;
                        if std::mem::take(&mut paused)
                            && source.pinned()
                            && expecting(404, "already gone", source.container())
                                .await
                                .is_err_and(|failure| failure.is_replaced())
                        {
                            // The opened stream belongs to a different Pod. End without sending
                            // lines.
                            send(LogEvent::End { error: None });
                            return;
                        }
                        if let Some((started, before)) = unannounced.take() {
                            // After opening, check that the run is still the same. If it cannot be
                            // read, it cannot be checked, so read as before.
                            let now = expecting(404, "already gone", source.container()).await;
                            if let Ok(now) = &now {
                                remember(&mut ends, now);
                            }
                            if now.as_ref().is_err_and(Failure::is_replaced) {
                                send(LogEvent::End { error: None });
                                return;
                            }
                            if let Ok(now) = now
                                && now.run.is_some()
                                && now.run != run
                            {
                                // The next run started before or after opening. It is unknown which
                                // run the opened stream belongs to, so discard it. If the run whose
                                // divider was about to be sent is one before the next run, it can
                                // be read as the previous run's log.
                                drop(chunks);
                                // No lines of this run have been sent yet, so mark is a position up
                                // to the previous run and is not found.
                                let mut last = None;
                                let lines = if now.previous.is_some() && now.previous == run {
                                    recover(&mut source, pace, start, &[mark], now.started, false)
                                        .await
                                } else {
                                    None
                                };
                                match lines {
                                    Some(Recovered { lines, last: read }) => {
                                        if !send(LogEvent::Restarted {
                                            at: started.map(stamp),
                                            missed: std::mem::take(&mut missed),
                                            ended: ended_run(&ends, before.as_deref()),
                                        }) {
                                            return;
                                        }
                                        if !lines.is_empty() && !send(LogEvent::Lines { lines }) {
                                            return;
                                        }
                                        last = read;
                                    }
                                    // That run's lines cannot be read. Send no divider and report
                                    // it with the next run's divider.
                                    None => missed = true,
                                }
                                let before = run_before(&now, run.as_deref(), restarts);
                                sent.forget_before(now.started);
                                restarts = now.restarts;
                                run = now.run;
                                start = now.started.map_or(LogFrom::Tail, LogFrom::Start);
                                unannounced = Some((boundary(now.started, last), before));
                                opens.clear();
                                unopened = true;
                                next = Next::Open;
                                continue;
                            }
                            if !send(LogEvent::Restarted {
                                at: started.map(stamp),
                                missed: std::mem::take(&mut missed),
                                ended: ended_run(&ends, before.as_deref()),
                            }) {
                                return;
                            }
                        }
                        if interrupted {
                            interrupted = false;
                            waiting = None;
                            if !send(LogEvent::Resumed) {
                                return;
                            }
                        }
                        unopened = false;
                        if opens.last() != Some(&mark) {
                            opens.push(mark);
                        }
                        // Which run the opened stream belongs to is not determined by the status at
                        // the time of opening (the kubelet writes the status late). When silent,
                        // the status is read on Idle, but it is not read while lines keep arriving,
                        // so re-read once on a line that arrives after idle since opening. If the
                        // run is unknown, it cannot be compared, so do not read.
                        let mut verify = run
                            .is_some()
                            .then(|| tokio::time::Instant::now() + pace.idle);
                        let cut = loop {
                            let chunk = match tokio::time::timeout(pace.idle, chunks.next()).await {
                                Err(_) => break Cut::Idle,
                                Ok(None) => break Cut::Closed,
                                Ok(Some(chunk)) => chunk,
                            };
                            let (lines, error) = split_chunk(chunk, |line| {
                                take_followed(line, &mut resent, &mut sent, &mut mark)
                            });
                            if !lines.is_empty() {
                                failures = 0;
                                if !send(LogEvent::Lines { lines }) {
                                    return;
                                }
                            }
                            if let Some(cause) = error {
                                break Cut::Failed(plain(error_chain(&cause)));
                            }
                            if verify.is_none_or(|at| tokio::time::Instant::now() < at) {
                                continue;
                            }
                            verify = None;
                            match expecting(404, "already gone", source.container()).await {
                                // Still the remembered run. Consider the lag of the status at
                                // opening to have caught up, and finish checking.
                                Ok(now) if now.run == run => {}
                                Ok(now) if now.run.is_some() && ahead(mark, now.started) => {
                                    break Cut::Moved;
                                }
                                // It advanced to the next run, but the sent lines are still of the
                                // previous run. It is reading the rest of the previous run, or the
                                // next run has not written yet. Check again after a pause.
                                Ok(now) if now.run.is_some() => {
                                    verify = Some(tokio::time::Instant::now() + pace.idle);
                                }
                                Err(failure) if failure.retryable() => {
                                    verify = Some(tokio::time::Instant::now() + pace.idle);
                                }
                                // The run is unknown or cannot be read (the Pod disappeared, no
                                // permission). Leave it to the check after the stream closes.
                                _ => {}
                            }
                        };
                        drop(chunks);
                        Next::Check(cut)
                    }
                }
            }
            Next::Reconnect(error) => {
                failures += 1;
                if !send(LogEvent::Reconnecting { error }) {
                    return;
                }
                interrupted = true;
                waiting = None;
                source.pause(delay(pace, failures)).await;
                paused = true;
                Next::Open
            }
            Next::Check(cut) => {
                let read = source.container();
                // After it was opened, or after a waiting status could be read, a 404 because the
                // Pod disappeared is not a failure. Do not make it red in the Operation Log either.
                let read = if opened || matches!(cut, Cut::Waited) {
                    expecting(404, "already gone", read).await
                } else {
                    read.await
                };
                let container = match read {
                    Ok(container) => container,
                    Err(failure) => {
                        next = match cut {
                            // Being replaced by a different Pod is the same as the Pod
                            // disappearing.
                            _ if failure.is_replaced() => {
                                send(LogEvent::End { error: None });
                                return;
                            }
                            // Give the reason it could not be opened.
                            Cut::Refused(error) => {
                                send(LogEvent::End { error: Some(error) });
                                return;
                            }
                            // The Pod disappearing is not a failure.
                            _ if failure.code == Some(404) => {
                                send(LogEvent::End { error: None });
                                return;
                            }
                            Cut::Failed(error) => Next::Reconnect(error),
                            _ if failure.retryable() => Next::Reconnect(failure.message),
                            // Even without permission to read pods, after silence re-read from the
                            // continuation as before.
                            Cut::Idle | Cut::Moved => Next::Open,
                            // The status cannot be read, so it cannot be decided whether it stopped
                            // or would start if waited for.
                            Cut::Closed | Cut::Waited => {
                                send(LogEvent::End {
                                    error: Some(failure.message),
                                });
                                return;
                            }
                        };
                        continue;
                    }
                };
                remember(&mut ends, &container);
                // If it differs from the remembered run, it is the run after a restart.
                let restarted = matches!(
                    (&run, &container.run),
                    (Some(known), Some(now)) if known != now
                );
                // The run became known for the first time.
                let learned = run.is_none() && container.run.is_some();
                // The run remembered before the restart.
                let known = run.clone();
                // The run just before the divider when it advanced to the next run.
                let before = run_before(&container, known.as_deref(), restarts);
                if container.run.is_some() {
                    restarts = container.restarts;
                    run = container.run;
                }
                if restarted {
                    waiting = None;
                    // Candidates for how far the remembered run's lines were sent: the positions
                    // when streams were opened, and the current position.
                    let positions: Vec<Option<Mark>> = std::mem::take(&mut opens)
                        .into_iter()
                        .chain([mark])
                        .collect();
                    let from = std::mem::replace(
                        &mut start,
                        container.started.map_or(LogFrom::Tail, LogFrom::Start),
                    );
                    // The previous run's log can be read only when the run one before that the Pod
                    // status points to is the remembered run.
                    let readable = container.previous.is_some() && container.previous == known;
                    // Not a single line of the remembered run was sent. It was not opened, or the
                    // opened stream closed without delivering anything. In the latter case, unless
                    // that run wrote nothing, the opened stream already belonged to the next run.
                    let opened_empty = positions.len() > 1 && positions.first() == Some(&mark);
                    sent.forget_before(container.started);
                    let was_unopened = std::mem::replace(&mut unopened, true);
                    if unannounced.is_some() {
                        // It restarted again before the divider was sent. The previous run was not
                        // opened, and its lines were not read.
                        missed = true;
                        unannounced = Some((container.started, before));
                    } else if matches!(cut, Cut::Failed(_) | Cut::Idle | Cut::Moved)
                        || ahead(mark, container.started)
                    {
                        // The previous run's stream may have been cut off midway, or lines of the
                        // next run may be mixed into the sent lines (the kubelet had advanced to
                        // the next run after opening, but the Pod status still showed the previous
                        // run). Read the continuation of the sent lines from the previous run's
                        // log. If it cannot be read, report it with the next run's divider.
                        let lines = if readable {
                            recover(
                                &mut source,
                                pace,
                                from,
                                &positions,
                                container.started,
                                false,
                            )
                            .await
                        } else {
                            None
                        };
                        let last = lines.as_ref().and_then(|lines| lines.last);
                        if !send_recovered(&mut send, lines, &mut missed) {
                            return;
                        }
                        // Lines of the next run may already have been sent, so send the divider
                        // before opening. The UI inserts the divider at the position of its time,
                        // so it sorts before the lines even if it arrives after them.
                        if !send(LogEvent::Restarted {
                            at: boundary(container.started, last).map(stamp),
                            missed: std::mem::take(&mut missed),
                            ended: ended_run(&ends, before.as_deref()),
                        }) {
                            return;
                        }
                    } else {
                        // A run with no lines sent is checked with the previous run's log. If
                        // empty, that run wrote nothing (runs that crash writing nothing are
                        // common, so empty is not treated as unreadable). If the previous run's log
                        // appears unreadable, report that an unopened run could not be read. A run
                        // whose opened stream closed without delivering anything usually wrote
                        // nothing, so it is not reported.
                        let mut last = None;
                        if (was_unopened || opened_empty) && readable {
                            let lines = recover(
                                &mut source,
                                pace,
                                from,
                                &positions,
                                container.started,
                                true,
                            )
                            .await;
                            last = lines.as_ref().and_then(|lines| lines.last);
                            if !send_recovered(&mut send, lines, &mut missed) {
                                return;
                            }
                        } else if was_unopened {
                            missed = true;
                        }
                        unannounced = Some((boundary(container.started, last), before));
                    }
                    // Read even for a waiting run. A stopped run's log can be read, and it closes
                    // once read to the end. A CrashLoopBackOff run stops in about 1 second, so
                    // waiting for it to be running would mean that run's lines can never be shown.
                    Next::Open
                } else {
                    match (container.state, cut) {
                        // If the run becomes known for the first time while waiting, read that run.
                        // Some runs stop right away without writing lines.
                        (_, Cut::Waited | Cut::Refused(_)) if learned => Next::Open,
                        // Unless it would start if waited for (permissions, a wrong container name
                        // and so on), end with the reason it could not be opened.
                        (State::Running | State::Finished, Cut::Refused(error)) => {
                            send(LogEvent::End { error: Some(error) });
                            return;
                        }
                        // When cut off midway, whether stopped or waiting, re-read from the
                        // continuation and read the remaining lines to the end. Whether to end or
                        // wait is decided after it has been read to the end and the stream closes.
                        (_, Cut::Failed(error)) => Next::Reconnect(error),
                        (_, Cut::Idle) => Next::Open,
                        (_, Cut::Moved) => Next::Open,
                        (State::Finished, _) => {
                            send(LogEvent::End { error: None });
                            return;
                        }
                        // The same run is running. The API server side just closed, so re-read
                        // without reporting. Right after a container stops, the Pod status may not
                        // have caught up yet. In that case, re-reading reads the remaining lines
                        // and closes right away, and at the next check it ends or waits.
                        (State::Running, Cut::Closed) => {
                            failures += 1;
                            source.pause(delay(pace, failures)).await;
                            paused = true;
                            Next::Open
                        }
                        // The waiting container started running.
                        (State::Running, Cut::Waited) => Next::Open,
                        (State::Waiting(reason), Cut::Closed | Cut::Waited | Cut::Refused(_)) => {
                            if waiting.as_ref() != Some(&reason) {
                                if !send(LogEvent::Waiting {
                                    reason: reason.clone(),
                                }) {
                                    return;
                                }
                                waiting = Some(reason);
                                interrupted = true;
                            }
                            failures += 1;
                            source.pause(delay(pace, failures)).await;
                            Next::Check(Cut::Waited)
                        }
                    }
                }
            }
        };
    }
}

/// Reads the log of the run before the restart just once and passes notices to send. If send
/// returns false (the UI closed), stop. After reading to the end, if the current run is running,
/// send a divider (it goes after the previous run's lines, at the position where the current run
/// started); if it is not running, send how the run that was read ended, and finish. It does not
/// follow, so it does not re-read or tell runs apart.
pub async fn read_previous(mut source: impl Source, mut send: impl FnMut(LogEvent) -> bool) {
    // If it restarts during the read, the lines read and lastState belong to different runs. Read
    // the status before opening too and match them.
    let before = expecting(404, "already gone", source.container()).await;
    if before.as_ref().is_err_and(Failure::is_replaced) {
        send(LogEvent::End { error: None });
        return;
    }
    let mut chunks = match source.open_previous(LogFrom::Tail).await {
        Ok(chunks) => chunks,
        Err(failure) => {
            send(LogEvent::End {
                error: Some(failure.message),
            });
            return;
        }
    };
    let (mut skip, mut mark) = (None, None);
    while let Some(chunk) = chunks.next().await {
        let (lines, error) = split_chunk(chunk, |line| take(line, &mut skip, &mut mark));
        if !lines.is_empty() && !send(LogEvent::Lines { lines }) {
            return;
        }
        if let Some(cause) = error {
            send(LogEvent::End {
                error: Some(plain(error_chain(&cause))),
            });
            return;
        }
    }
    drop(chunks);
    // If the earlier read failed in a way that retrying cannot fix (no permission to read pods and
    // so on), do not read afterwards either.
    if matches!(&before, Err(failure) if !failure.retryable()) {
        send(LogEvent::End { error: None });
        return;
    }
    // If the status cannot be read, end without a divider.
    if let Ok(now) = source.container().await {
        let before = before.ok();
        // If the run one before is the same before and after, the lines read belong to that run.
        let moved = before
            .as_ref()
            .is_some_and(|before| before.previous != now.previous);
        let ended = match &before {
            Some(_) if !moved => ended_run(&now.ends, now.previous.as_deref()),
            _ => None,
        };
        let last = mark.map(|mark| mark.time);
        let event = if now.state == State::Running {
            Some(LogEvent::Restarted {
                at: boundary(now.started, last).map(stamp),
                missed: moved,
                ended,
            })
        } else {
            ended.map(|ended| {
                // The end time is only to the second, so if it is before the last line, place it
                // after the last line.
                let finished = ended.finished_at.as_deref().and_then(|at| at.parse().ok());
                LogEvent::Exited {
                    at: boundary(finished, last).or(last).map(stamp),
                    ended,
                }
            })
        };
        if let Some(event) = event
            && !send(event)
        {
            return;
        }
    }
    send(LogEvent::End { error: None });
}

/// Whether the last line sent is at or after started (the time the next run started). If so, lines
/// of the next run may have been sent. startedAt is truncated to seconds, so if the previous run's
/// last line is in the same second, even a previous-run line is at or after (in that case recover
/// finds the sent line within the previous run's log and learns that it was a previous-run line).
fn ahead(mark: Option<Mark>, started: Option<Timestamp>) -> bool {
    matches!((mark, started), (Some(mark), Some(started)) if mark.time >= started)
}

/// Time at which to place the divider. The UI orders lines and dividers by time, but startedAt is
/// truncated to seconds, so on restarting right after a crash it comes before the previous run's
/// last line. Do not place it before last (the time of the last line of the previous run's log).
pub(crate) fn boundary(started: Option<Timestamp>, last: Option<Timestamp>) -> Option<Timestamp> {
    started.map(|started| last.map_or(started, |last| last.max(started)))
}

/// The previous run's log read by recover.
struct Recovered {
    /// Continuation of the sent lines.
    lines: Vec<LogLine>,
    /// Time of the last line of that log. None if there are no lines.
    last: Option<Timestamp>,
}

/// Sends the previous run's lines read by recover. If they could not be read (None), report it with
/// the next divider. false if the UI is closed.
fn send_recovered(
    send: &mut impl FnMut(LogEvent) -> bool,
    recovered: Option<Recovered>,
    missed: &mut bool,
) -> bool {
    match recovered {
        Some(Recovered { lines, .. }) if !lines.is_empty() => send(LogEvent::Lines { lines }),
        Some(_) => true,
        None => {
            *missed = true;
            true
        }
    }
}

/// Reads the previous run's log from from and returns the continuation of the sent lines. sent is
/// the candidates for positions sent since starting to read that run (oldest first). If the kubelet
/// writes the Pod status late, the later part of the lines sent as the previous run may have been
/// next-run lines. startedAt is truncated to seconds and time alone cannot tell them apart, so take
/// as the last sent line of that run the newest candidate for which the previous run's log has as
/// many lines of the same time as were sent, and return the lines after it. If none is found,
/// return all the lines.
/// Returns None, meaning unreadable, in the following cases:
/// - It cannot be opened, fails midway, or stalls
/// - It is larger than RECOVER_LIMIT. A line can be of any length, so the API's limit on the number
///   of lines alone does not limit the memory used
/// - There is a line without a time. When the previous run's log has been cleaned up, the kubelet
///   returns a message "unable to retrieve container logs for ..." as the body (confirmed on the
///   development cluster). We asked with timestamps, so a line without a time is not a log line.
/// - There is a line at or after next (the time the next run started). The run advanced again while
///   opening, and the previous run's log became that of a different run (lines within 1 second of
///   next are regarded as previous-run lines if there are also lines before next).
/// - There is not a single line. It cannot be told whether that run wrote nothing or it is the
///   empty log of a different run. However, with may_be_empty, regard it as having written nothing
///   and return an empty list (used when no status showing that the run advanced has been seen).
async fn recover(
    source: &mut impl Source,
    pace: Pace,
    from: LogFrom,
    sent: &[Option<Mark>],
    next: Option<Timestamp>,
    may_be_empty: bool,
) -> Option<Recovered> {
    let open = source.open_previous(from);
    let mut chunks = expecting(404, "already gone", open).await.ok()?;
    let mut read = Vec::new();
    let mut size = 0;
    loop {
        match tokio::time::timeout(pace.idle, chunks.next()).await {
            Err(_) => return None,
            Ok(None) => break,
            Ok(Some(chunk)) => {
                for line in chunk {
                    let line = line.ok()?;
                    size += line.len();
                    if size > RECOVER_LIMIT {
                        return None;
                    }
                    read.push(line);
                }
            }
        }
    }
    drop(chunks);
    let times = read
        .iter()
        .map(|line| split_time(line.clone()).0)
        .collect::<Option<Vec<_>>>()?;
    if times.is_empty() && !may_be_empty {
        return None;
    }
    // Lines at or after next are normally lines of a different run. However, startedAt is truncated
    // to seconds, so the previous run's last lines can also be within 1 second of next. Regard them
    // as previous-run lines only when there are also lines before next (a later run's log has no
    // lines before next). If there is a line 1 second or more later, it is decided to be a
    // different run's log.
    if let Some(next) = next {
        let anchored = times.iter().any(|time| *time < next);
        // Compare the difference. Adding to a time from the cluster panics near the upper limit.
        if times.iter().any(|time| {
            time.duration_since(next) >= SignedDuration::from_secs(1)
                || (*time >= next && !anchored)
        }) {
            return None;
        }
    }
    let last = sent
        .iter()
        .rev()
        .flatten()
        .find(|mark| times.iter().filter(|time| **time == mark.time).count() >= mark.count);
    let (mut skip, mut mark) = (last.copied(), None);
    Some(Recovered {
        lines: read
            .into_iter()
            .filter_map(|line| take(line, &mut skip, &mut mark))
            .collect(),
        last: times.into_iter().max(),
    })
}

/// How long to wait after failures consecutive failures. Doubled from first_delay, capped at
/// max_delay.
fn delay(pace: Pace, failures: u32) -> Duration {
    (pace.first_delay * (1u32 << failures.saturating_sub(1).min(5))).min(pace.max_delay)
}

/// Form of the time sent to the UI. UTC, with fractional seconds aligned to 9 digits.
pub(crate) fn stamp(time: Timestamp) -> String {
    format!("{time:.9}")
}

/// Splits an arrived batch into lines to send and a failure midway.
fn split_chunk(
    chunk: Vec<std::io::Result<String>>,
    mut take: impl FnMut(String) -> Option<LogLine>,
) -> (Vec<LogLine>, Option<std::io::Error>) {
    let mut lines = Vec::with_capacity(chunk.len());
    let mut error = None;
    for line in chunk {
        match line {
            Ok(line) => lines.extend(take(line)),
            Err(cause) => error = Some(cause),
        }
    }
    (lines, error)
}

/// Separates the time from an arrived line. In recover, which reads the previous run's log, None
/// (skip) for the lines up to the sent one.
fn take(line: String, skip: &mut Option<Mark>, mark: &mut Option<Mark>) -> Option<LogLine> {
    let (time, text) = split_time(line);
    if let (Some(until), Some(time)) = (skip.as_mut(), time) {
        if time < until.time {
            return None;
        }
        if time == until.time && until.count > 0 {
            until.count -= 1;
            return None;
        }
    }
    // A line whose time cannot be read is sent so that nothing is missed. It gives no clue to the
    // position, though, so the mark is kept. Clearing the mark would send again already-sent lines
    // of the same time that arrive afterwards, and would also throw off the record of the number of
    // lines of the same time.
    if time.is_some() {
        // Read past the sent lines.
        *skip = None;
    }
    Some(send_line(time, text, mark))
}

/// take for a followed stream. None (skip) if resent says the line was sent before or comes before
/// the lines sent. A line without a time gives no clue, so it is always sent.
fn take_followed(
    line: String,
    resent: &mut Option<Resent>,
    sent: &mut Sent,
    mark: &mut Option<Mark>,
) -> Option<LogLine> {
    let (time, text) = split_time(line);
    if let Some(time) = time {
        if resent
            .as_mut()
            .is_some_and(|resent| resent.skips(time, &text))
        {
            return None;
        }
        sent.record(time, &text);
    }
    Some(send_line(time, text, mark))
}

/// The line to send, advancing the mark to it.
fn send_line(time: Option<Timestamp>, text: String, mark: &mut Option<Mark>) -> LogLine {
    if let Some(time) = time {
        *mark = Some(match *mark {
            Some(last) if last.time == time => Mark {
                time,
                count: last.count + 1,
            },
            _ => Mark { time, count: 1 },
        });
    }
    LogLine {
        time: time.map(stamp),
        text,
    }
}

/// Separates the time at the start of a line (added by the API server) from the rest of the text.
/// If the time cannot be read, returns the line as is.
pub(crate) fn split_time(line: String) -> (Option<Timestamp>, String) {
    let (head, rest) = line.split_once(' ').unwrap_or((line.as_str(), ""));
    match head.parse::<Timestamp>() {
        Ok(time) => {
            let rest = rest.to_owned();
            (Some(time), rest)
        }
        Err(_) => (None, line),
    }
}

#[cfg(test)]
mod tests {
    use std::collections::VecDeque;
    use std::sync::{Arc, Mutex};

    use super::*;

    const T1: &str = "2026-12-06T10:00:01.5Z";
    const T2: &str = "2026-12-06T10:00:02.25Z";
    const T3: &str = "2026-12-06T10:00:03Z";
    const T4: &str = "2026-12-06T10:00:04Z";
    const T5: &str = "2026-12-06T10:00:05Z";
    /// Whole seconds before T1 and T2, where re-reading starts.
    const SEC0: &str = "2026-12-06T10:00:00Z";
    const SEC1: &str = "2026-12-06T10:00:01Z";

    const FAST: Pace = Pace {
        idle: Duration::from_millis(50),
        first_delay: Duration::from_millis(1),
        max_delay: Duration::from_millis(4),
    };

    fn time(text: &str) -> Timestamp {
        text.parse().unwrap()
    }

    /// Lines to stream when opened, and what happens afterwards.
    struct Opened {
        lines: Vec<std::io::Result<String>>,
        /// If true, after streaming the lines it stalls with nothing arriving. If false it closes.
        hang: bool,
    }

    fn opened(lines: &[&str], hang: bool) -> Result<Opened, Failure> {
        Ok(Opened {
            lines: lines.iter().map(|line| Ok(line.to_string())).collect(),
            hang,
        })
    }

    fn failure(code: Option<u16>, message: &str) -> Failure {
        Failure {
            code,
            message: message.to_owned(),
        }
    }

    fn running(run: &str, started: Option<&str>) -> Result<Container, Failure> {
        Ok(Container {
            run: Some(run.to_owned()),
            started: started.map(time),
            previous: None,
            state: State::Running,
            restarts: 0,
            ends: Vec::new(),
        })
    }

    fn waiting(
        run: Option<&str>,
        started: Option<&str>,
        reason: &str,
    ) -> Result<Container, Failure> {
        Ok(Container {
            run: run.map(str::to_owned),
            started: started.map(time),
            previous: None,
            state: State::Waiting(reason.to_owned()),
            restarts: 0,
            ends: Vec::new(),
        })
    }

    fn finished(run: &str) -> Result<Container, Failure> {
        Ok(Container {
            run: Some(run.to_owned()),
            started: None,
            previous: None,
            state: State::Finished,
            restarts: 0,
            ends: Vec::new(),
        })
    }

    /// Failure when opening a container that has not started yet.
    fn not_started() -> Result<Opened, Failure> {
        Err(failure(
            Some(400),
            "container \"app\" in pod \"web\" is waiting to start: ContainerCreating",
        ))
    }

    fn gone() -> Result<Container, Failure> {
        Err(failure(Some(404), "pods \"web\" not found"))
    }

    /// A fake source. Returns the prepared results in order each time it is opened and each time
    /// the status is asked.
    #[derive(Default)]
    struct Fake {
        opens: VecDeque<Result<Opened, Failure>>,
        containers: VecDeque<Result<Container, Failure>>,
        /// Positions passed when opened for following (opening the previous run is not recorded).
        from: Arc<Mutex<Vec<LogFrom>>>,
        /// Positions passed when the previous run is opened.
        previous_from: Arc<Mutex<Vec<LogFrom>>>,
        /// Time to wait per delivered line. Used to make a stream in which lines keep arriving.
        pause: Duration,
        /// Whether the Pod is determined by uid.
        pinned: bool,
    }

    impl Fake {
        fn next_open(&mut self) -> Result<LogChunks, Failure> {
            let opened = self
                .opens
                .pop_front()
                .expect("opened more times than prepared")?;
            // Deliver line by line. A failure midway comes after the lines that arrived.
            let chunks = opened.lines.into_iter().map(|line| vec![line]);
            let pause = self.pause;
            let stream =
                futures::stream::iter(chunks.collect::<Vec<_>>()).then(move |chunk| async move {
                    tokio::time::sleep(pause).await;
                    chunk
                });
            Ok(if opened.hang {
                Box::pin(stream.chain(futures::stream::pending()))
            } else {
                Box::pin(stream)
            })
        }
    }

    impl Source for Fake {
        async fn open(&mut self, from: LogFrom) -> Result<LogChunks, Failure> {
            self.from.lock().unwrap().push(from);
            self.next_open()
        }

        async fn open_previous(&mut self, from: LogFrom) -> Result<LogChunks, Failure> {
            self.previous_from.lock().unwrap().push(from);
            self.next_open()
        }

        async fn open_current(&mut self, _: LogFrom) -> Result<LogChunks, Failure> {
            unreachable!("following and the previous run never read the current run only once")
        }

        async fn container(&mut self) -> Result<Container, Failure> {
            self.containers
                .pop_front()
                .expect("asked the status more times than prepared")
        }

        fn pinned(&self) -> bool {
            self.pinned
        }
    }

    /// Run with the clock paused. Waits are skipped over, so even if delayed by overlapping tests,
    /// the order of lines and statuses does not change.
    fn block_on<T>(future: impl Future<Output = T>) -> T {
        tokio::runtime::Builder::new_current_thread()
            .enable_time()
            .start_paused(true)
            .build()
            .unwrap()
            .block_on(future)
    }

    /// Follows the fake source and returns the notices sent and the positions on open.
    fn run(fake: Fake) -> (Vec<LogEvent>, Vec<LogFrom>) {
        run_at(FAST, fake)
    }

    fn run_at(pace: Pace, fake: Fake) -> (Vec<LogEvent>, Vec<LogFrom>) {
        let from = fake.from.clone();
        let mut events = vec![];
        block_on(follow_at(pace, fake, |event| {
            events.push(event);
            true
        }));
        let from = from.lock().unwrap().clone();
        (events, from)
    }

    /// Reads the previous run from the fake source and returns the notices sent and the positions
    /// opened for following.
    fn run_previous(fake: Fake) -> (Vec<LogEvent>, Vec<LogFrom>) {
        let from = fake.from.clone();
        let mut events = vec![];
        block_on(read_previous(fake, |event| {
            events.push(event);
            true
        }));
        let from = from.lock().unwrap().clone();
        (events, from)
    }

    fn lines(lines: &[(&str, &str)]) -> LogEvent {
        LogEvent::Lines {
            lines: lines
                .iter()
                .map(|(time, text)| LogLine {
                    time: Some(stamp(self::time(time))),
                    text: text.to_string(),
                })
                .collect(),
        }
    }

    fn restarted(at: &str) -> LogEvent {
        LogEvent::Restarted {
            at: Some(stamp(time(at))),
            missed: false,
            ended: None,
        }
    }

    fn waiting_for(reason: &str) -> LogEvent {
        LogEvent::Waiting {
            reason: reason.to_owned(),
        }
    }

    #[test]
    fn when_cut_off_midway_re_reads_from_before_the_newest_line_skips_sent_lines_and_continues() {
        let fake = Fake {
            opens: VecDeque::from([
                Ok(Opened {
                    lines: vec![
                        Ok(format!("{T1} a")),
                        Ok(format!("{T2} b")),
                        Ok(format!("{T2} c")),
                        Err(std::io::Error::other("connection reset")),
                    ],
                    hang: false,
                }),
                // It re-reads truncated to seconds, so sent lines arrive too. Even at the same
                // time, lines beyond the number sent are new.
                opened(
                    &[
                        &format!("{T1} a"),
                        &format!("{T2} b"),
                        &format!("{T2} c"),
                        &format!("{T2} d"),
                        &format!("{T3} e"),
                    ],
                    false,
                ),
            ]),
            // The status is asked before opening, after being cut off and after closing.
            containers: VecDeque::from([running("c1", None), running("c1", None), finished("c1")]),
            ..Default::default()
        };
        let (events, from) = run(fake);
        assert_eq!(
            events,
            [
                lines(&[(T1, "a")]),
                lines(&[(T2, "b")]),
                lines(&[(T2, "c")]),
                LogEvent::Reconnecting {
                    error: "connection reset".to_owned()
                },
                LogEvent::Resumed,
                lines(&[(T2, "d")]),
                lines(&[(T3, "e")]),
                LogEvent::End { error: None },
            ]
        );
        assert_eq!(from, [LogFrom::Tail, LogFrom::After(time(SEC1))]);
    }

    #[test]
    fn on_close_re_reads_silently_for_the_same_run_else_sends_a_divider_and_reads_from_its_start() {
        let fake = Fake {
            opens: VecDeque::from([
                opened(&[&format!("{T1} a")], false),
                opened(&[&format!("{T1} a"), &format!("{T3} b")], false),
                opened(&[&format!("{T4} c")], false),
            ]),
            containers: VecDeque::from([
                running("c1", Some("2026-12-06T09:00:00Z")),
                // The same run is running.
                running("c1", Some("2026-12-06T09:00:00Z")),
                // It restarted.
                running("c2", Some(T4)),
                // After opening, check that the run is still the same.
                running("c2", Some(T4)),
                finished("c2"),
            ]),
            ..Default::default()
        };
        let (events, from) = run(fake);
        assert_eq!(
            events,
            [
                lines(&[(T1, "a")]),
                lines(&[(T3, "b")]),
                restarted(T4),
                lines(&[(T4, "c")]),
                LogEvent::End { error: None },
            ]
        );
        assert_eq!(
            from,
            [
                LogFrom::Tail,
                LogFrom::After(time(SEC0)),
                LogFrom::Start(time(T4))
            ]
        );
    }

    // In a StatefulSet update, a Pod with the same name is recreated at a new version. Its lines
    // are not sent as lines of the previous Pod.
    #[test]
    fn when_replaced_by_a_same_named_pod_ends_without_sending_its_lines_or_failing() {
        let end = LogEvent::End { error: None };
        let replaced = || Err(Failure::replaced());
        let pinned = |opens, containers| Fake {
            opens: VecDeque::from(opens),
            containers: VecDeque::from(containers),
            pinned: true,
            ..Default::default()
        };
        // It was replaced from the start. Do not open.
        assert_eq!(
            run(pinned(vec![], vec![replaced()])).0,
            std::slice::from_ref(&end)
        );
        assert_eq!(
            run_previous(pinned(vec![], vec![replaced()])).0,
            std::slice::from_ref(&end)
        );
        // Learned after the stream closed.
        let closed = pinned(
            vec![opened(&[&format!("{T1} a")], false)],
            vec![running("c1", None), replaced()],
        );
        assert_eq!(run(closed).0, [lines(&[(T1, "a")]), end.clone()]);
        // It was replaced while waiting to reconnect, and the new Pod's stream could be opened.
        let reopened = pinned(
            vec![
                opened(&[&format!("{T1} a")], false),
                Err(failure(None, "connection refused")),
                opened(&[&format!("{T4} new")], false),
            ],
            vec![
                running("c1", None),
                running("c1", None),
                // After the first pause, it has not opened, so it is not checked. Learned after it
                // opens the second time.
                replaced(),
            ],
        );
        assert_eq!(
            run(reopened).0,
            [
                lines(&[(T1, "a")]),
                LogEvent::Reconnecting {
                    error: "connection refused".to_owned()
                },
                end.clone(),
            ]
        );
        // The new Pod's container had not started yet, and opening gave 400.
        let not_ready = pinned(
            vec![opened(&[&format!("{T1} a")], false), not_started()],
            vec![running("c1", None), running("c1", None), replaced()],
        );
        assert_eq!(run(not_ready).0, [lines(&[(T1, "a")]), end.clone()]);
        // It was replaced before the restart divider was sent.
        let restarting = pinned(
            vec![
                opened(&[&format!("{T1} a")], false),
                opened(&[&format!("{T4} new")], false),
            ],
            vec![
                running("c1", Some(T1)),
                running_after("c2", T3, "c1"),
                replaced(),
            ],
        );
        assert_eq!(run(restarting).0, [lines(&[(T1, "a")]), end]);
    }

    // The status is read additionally on each open after a pause only when determined by uid.
    #[test]
    fn if_still_the_same_pod_sends_the_continuation_after_checking() {
        let fake = Fake {
            opens: VecDeque::from([
                opened(&[&format!("{T1} a")], false),
                opened(&[&format!("{T1} a"), &format!("{T3} b")], false),
            ]),
            containers: VecDeque::from([
                running("c1", None),
                running("c1", None),
                running("c1", None),
                finished("c1"),
            ]),
            pinned: true,
            ..Default::default()
        };
        assert_eq!(
            run(fake).0,
            [
                lines(&[(T1, "a")]),
                lines(&[(T3, "b")]),
                LogEvent::End { error: None },
            ]
        );
    }

    /// A running run and the run one before it.
    fn running_after(run: &str, started: &str, previous: &str) -> Result<Container, Failure> {
        Ok(Container {
            previous: Some(previous.to_owned()),
            ..running(run, Some(started))?
        })
    }

    fn restarted_missed(at: &str) -> LogEvent {
        LogEvent::Restarted {
            at: Some(stamp(time(at))),
            missed: true,
            ended: None,
        }
    }

    #[test]
    fn next_run_during_reopen_drops_the_stream_reads_previous_log_and_sends_1_divider_per_run() {
        let fake = Fake {
            opens: VecDeque::from([
                opened(&[&format!("{T1} a")], false),
                // Opened from the start of run c2, but c3 is already running and c3's lines arrive.
                // Discard them.
                opened(&[&format!("{T4} b")], false),
                // c2's lines are read as the previous run's log.
                opened(&[&format!("{T3} x")], false),
                opened(&[&format!("{T4} b")], false),
            ]),
            containers: VecDeque::from([
                running("c1", Some(T1)),
                running("c2", Some(T3)),
                // Checking after opening shows it has advanced to the next run.
                running_after("c3", T4, "c2"),
                running_after("c3", T4, "c2"),
                finished("c3"),
            ]),
            ..Default::default()
        };
        let previous_from = fake.previous_from.clone();
        let (events, from) = run(fake);
        assert_eq!(
            events,
            [
                lines(&[(T1, "a")]),
                restarted(T3),
                lines(&[(T3, "x")]),
                restarted(T4),
                lines(&[(T4, "b")]),
                LogEvent::End { error: None },
            ]
        );
        assert_eq!(
            from,
            [
                LogFrom::Tail,
                LogFrom::Start(time(T3)),
                LogFrom::Start(time(T4))
            ]
        );
        assert_eq!(*previous_from.lock().unwrap(), [LogFrom::Start(time(T3))]);
    }

    #[test]
    fn if_the_next_run_also_ended_and_previous_is_unreadable_reports_it_with_the_next_divider() {
        let fake = Fake {
            opens: VecDeque::from([
                opened(&[&format!("{T1} a")], false),
                opened(&[&format!("{T5} c")], false),
                opened(&[&format!("{T5} c")], false),
            ]),
            containers: VecDeque::from([
                running("c1", Some(T1)),
                running("c2", Some(T3)),
                // c3, after c2, has ended too and c4 is running. The previous run's log is c3's,
                // and c2's lines cannot be read.
                running_after("c4", T5, "c3"),
                running_after("c4", T5, "c3"),
                finished("c4"),
            ]),
            ..Default::default()
        };
        let previous_from = fake.previous_from.clone();
        let (events, from) = run(fake);
        assert_eq!(
            events,
            [
                lines(&[(T1, "a")]),
                restarted_missed(T5),
                lines(&[(T5, "c")]),
                LogEvent::End { error: None },
            ]
        );
        assert_eq!(
            from,
            [
                LogFrom::Tail,
                LogFrom::Start(time(T3)),
                LogFrom::Start(time(T5))
            ]
        );
        assert!(previous_from.lock().unwrap().is_empty());
    }

    #[test]
    fn a_cleaned_up_previous_log_message_without_time_is_not_shown_but_reported_as_unreadable() {
        let fake = Fake {
            opens: VecDeque::from([
                opened(&[&format!("{T1} a")], false),
                opened(&[&format!("{T4} b")], false),
                opened(
                    &["unable to retrieve container logs for containerd://c2"],
                    false,
                ),
                opened(&[&format!("{T4} b")], false),
            ]),
            containers: VecDeque::from([
                running("c1", Some(T1)),
                running("c2", Some(T3)),
                running_after("c3", T4, "c2"),
                running_after("c3", T4, "c2"),
                finished("c3"),
            ]),
            ..Default::default()
        };
        let (events, _) = run(fake);
        assert_eq!(
            events,
            [
                lines(&[(T1, "a")]),
                restarted_missed(T4),
                lines(&[(T4, "b")]),
                LogEvent::End { error: None },
            ]
        );
    }

    #[test]
    fn advancing_before_opening_a_run_whose_divider_is_unsent_reports_it_with_the_next_divider() {
        let fake = Fake {
            opens: VecDeque::from([
                opened(&[&format!("{T1} a")], false),
                // Tried to open c2, but it had not started yet.
                not_started(),
                opened(&[&format!("{T4} b")], false),
            ]),
            containers: VecDeque::from([
                running("c1", Some(T1)),
                waiting(Some("c2"), Some(T3), "ContainerCreating"),
                // Reading the status shows c3 running before c2 could be opened.
                running("c3", Some(T4)),
                running("c3", Some(T4)),
                finished("c3"),
            ]),
            ..Default::default()
        };
        let (events, _) = run(fake);
        assert_eq!(
            events,
            [
                lines(&[(T1, "a")]),
                restarted_missed(T4),
                lines(&[(T4, "b")]),
                LogEvent::End { error: None },
            ]
        );
    }

    #[test]
    fn previous_log_with_lines_after_the_next_run_start_reports_the_previous_run_as_unreadable() {
        let fake = Fake {
            opens: VecDeque::from([
                opened(&[&format!("{T1} a")], false),
                opened(&[&format!("{T4} b")], false),
                // The run advanced again after checking, and the previous run's log is no longer
                // c2's.
                opened(&[&format!("{T5} late")], false),
                opened(&[&format!("{T4} b")], false),
            ]),
            containers: VecDeque::from([
                running("c1", Some(T1)),
                running("c2", Some(T3)),
                running_after("c3", T4, "c2"),
                running_after("c3", T4, "c2"),
                finished("c3"),
            ]),
            ..Default::default()
        };
        let (events, _) = run(fake);
        assert_eq!(
            events,
            [
                lines(&[(T1, "a")]),
                restarted_missed(T4),
                lines(&[(T4, "b")]),
                LogEvent::End { error: None },
            ]
        );
    }

    #[test]
    fn a_run_that_crashed_without_lines_is_told_apart_by_container_id_and_gets_a_divider() {
        let fake = Fake {
            opens: VecDeque::from([
                // It stopped without writing anything.
                opened(&[], false),
                opened(&[&format!("{T4} up")], false),
            ]),
            containers: VecDeque::from([
                running("c1", Some(T1)),
                running("c2", Some(T4)),
                // After opening, check that the run is still the same.
                running("c2", Some(T4)),
                finished("c2"),
            ]),
            ..Default::default()
        };
        let (events, from) = run(fake);
        assert_eq!(
            events,
            [
                restarted(T4),
                lines(&[(T4, "up")]),
                LogEvent::End { error: None },
            ]
        );
        assert_eq!(from, [LogFrom::Tail, LogFrom::Start(time(T4))]);
    }

    /// A time partway through a second.
    const T3_5: &str = "2026-12-06T10:00:03.5Z";
    const T4_5: &str = "2026-12-06T10:00:04.5Z";

    #[test]
    fn restart_after_failure_or_silence_reads_the_rest_from_previous_and_divides_before_next() {
        let fake = Fake {
            opens: VecDeque::from([
                Ok(Opened {
                    lines: vec![
                        Ok(format!("{T1} a")),
                        Err(std::io::Error::other("connection reset")),
                    ],
                    hang: false,
                }),
                // Previous run's log of c1. a2, after the sent a, has not been read.
                opened(&[&format!("{T1} a"), &format!("{T2} a2")], false),
                opened(&[&format!("{T4} b")], true),
                // Previous run's log of c2. b2, written during the silence, has not been read.
                opened(&[&format!("{T4} b"), &format!("{T4_5} b2")], false),
                opened(&[&format!("{T5} c")], false),
            ]),
            containers: VecDeque::from([
                running("c1", Some(T1)),
                // After failing midway.
                running_after("c2", T4, "c1"),
                // After silence.
                running_after("c3", T5, "c2"),
                finished("c3"),
            ]),
            ..Default::default()
        };
        let previous_from = fake.previous_from.clone();
        let (events, from) = run(fake);
        assert_eq!(
            events,
            [
                lines(&[(T1, "a")]),
                lines(&[(T2, "a2")]),
                restarted(T4),
                lines(&[(T4, "b")]),
                lines(&[(T4_5, "b2")]),
                restarted(T5),
                lines(&[(T5, "c")]),
                LogEvent::End { error: None },
            ]
        );
        assert_eq!(
            from,
            [
                LogFrom::Tail,
                LogFrom::Start(time(T4)),
                LogFrom::Start(time(T5))
            ]
        );
        assert_eq!(
            *previous_from.lock().unwrap(),
            [LogFrom::Tail, LogFrom::Start(time(T4))]
        );
    }

    #[test]
    fn restart_after_a_cut_with_unreadable_previous_log_reports_it_with_the_divider() {
        let fake = Fake {
            opens: VecDeque::from([
                Ok(Opened {
                    lines: vec![
                        Ok(format!("{T1} a")),
                        Err(std::io::Error::other("connection reset")),
                    ],
                    hang: false,
                }),
                opened(&[&format!("{T4} b")], false),
            ]),
            containers: VecDeque::from([
                running("c1", Some(T1)),
                // The run one before is unknown, so the previous run's log is not read.
                running("c2", Some(T4)),
                finished("c2"),
            ]),
            ..Default::default()
        };
        let previous_from = fake.previous_from.clone();
        let (events, _) = run(fake);
        assert_eq!(
            events,
            [
                lines(&[(T1, "a")]),
                restarted_missed(T4),
                lines(&[(T4, "b")]),
                LogEvent::End { error: None },
            ]
        );
        assert!(previous_from.lock().unwrap().is_empty());
    }

    #[test]
    fn next_run_lines_sent_as_previous_due_to_status_lag_are_not_resent_after_previous_log() {
        let fake = Fake {
            opens: VecDeque::from([
                opened(&[&format!("{T1} a")], false),
                // Opened from the start of c2, but the kubelet is already running c3 and c3's lines
                // arrive.
                opened(&[&format!("{T4} b")], false),
                // c2's lines are read as the previous run's log.
                opened(&[&format!("{T3_5} x")], false),
                // Read from the continuation of the sent b.
                opened(&[&format!("{T4} b"), &format!("{T5} c")], false),
            ]),
            containers: VecDeque::from([
                running("c1", Some(T1)),
                running("c2", Some(T3)),
                // Even checking after opening, the status still points to c2.
                running("c2", Some(T3)),
                // After the stream closes, the status catches up to c3.
                running_after("c3", T4, "c2"),
                finished("c3"),
            ]),
            ..Default::default()
        };
        let previous_from = fake.previous_from.clone();
        let (events, from) = run(fake);
        assert_eq!(
            events,
            [
                lines(&[(T1, "a")]),
                restarted(T3),
                lines(&[(T4, "b")]),
                // The UI inserts dividers and lines at the position of their time, so the x and the
                // c3 divider sort before b.
                lines(&[(T3_5, "x")]),
                restarted(T4),
                lines(&[(T5, "c")]),
                LogEvent::End { error: None },
            ]
        );
        assert_eq!(
            from,
            [
                LogFrom::Tail,
                LogFrom::Start(time(T3)),
                LogFrom::After(time(T3))
            ]
        );
        assert_eq!(*previous_from.lock().unwrap(), [LogFrom::Start(time(T3))]);
    }

    #[test]
    fn if_a_stream_opened_as_previous_due_to_status_lag_closes_empty_reads_the_previous_log() {
        let fake = Fake {
            opens: VecDeque::from([
                opened(&[&format!("{T1} a")], false),
                // Opened from the start of c2, but it was already c3's stream, and c3 stops without
                // writing anything.
                opened(&[], false),
                // c2's lines are read as the previous run's log.
                opened(&[&format!("{T3_5} x")], false),
                opened(&[], false),
            ]),
            containers: VecDeque::from([
                running("c1", Some(T1)),
                running("c2", Some(T3)),
                running("c2", Some(T3)),
                running_after("c3", T4, "c2"),
                running_after("c3", T4, "c2"),
                finished("c3"),
            ]),
            ..Default::default()
        };
        let (events, _) = run(fake);
        assert_eq!(
            events,
            [
                lines(&[(T1, "a")]),
                restarted(T3),
                lines(&[(T3_5, "x")]),
                restarted(T4),
                LogEvent::End { error: None },
            ]
        );
    }

    #[test]
    fn a_run_that_crashes_without_writing_is_not_reported_unreadable_even_with_an_empty_log() {
        let fake = Fake {
            opens: VecDeque::from([
                opened(&[], false),
                // The previous run's log is empty too.
                opened(&[], false),
                opened(&[&format!("{T4} up")], false),
            ]),
            containers: VecDeque::from([
                running("c1", Some(T1)),
                running_after("c2", T4, "c1"),
                running_after("c2", T4, "c1"),
                finished("c2"),
            ]),
            ..Default::default()
        };
        let (events, _) = run(fake);
        assert_eq!(
            events,
            [
                restarted(T4),
                lines(&[(T4, "up")]),
                LogEvent::End { error: None },
            ]
        );
    }

    #[test]
    fn stale_running_status_reopened_as_next_run_sends_the_divider_later_without_duplicates() {
        let fake = Fake {
            opens: VecDeque::from([
                opened(&[&format!("{T1} a")], false),
                // c1 stopped but the status is still Running. Reopening from the continuation gives
                // c2's stream.
                opened(&[&format!("{T4_5} b")], false),
                // Previous run's log of c1. There are no lines after the sent a.
                opened(&[&format!("{T1} a")], false),
                opened(&[&format!("{T4_5} b"), &format!("{T5} c")], false),
            ]),
            containers: VecDeque::from([
                running("c1", Some(T1)),
                running("c1", Some(T1)),
                running_after("c2", T4, "c1"),
                finished("c2"),
            ]),
            ..Default::default()
        };
        let previous_from = fake.previous_from.clone();
        let (events, from) = run(fake);
        assert_eq!(
            events,
            [
                lines(&[(T1, "a")]),
                lines(&[(T4_5, "b")]),
                restarted(T4),
                lines(&[(T5, "c")]),
                LogEvent::End { error: None },
            ]
        );
        assert_eq!(
            from,
            [
                LogFrom::Tail,
                LogFrom::After(time(SEC0)),
                LogFrom::After(time(T3))
            ]
        );
        assert_eq!(*previous_from.lock().unwrap(), [LogFrom::Tail]);
    }

    #[test]
    fn while_lines_keep_arriving_re_reads_status_after_a_while_and_divides_if_next_run_stream() {
        let fake = Fake {
            opens: VecDeque::from([
                opened(&[&format!("{T1} a")], false),
                // Opened meaning c2, but it is c3's stream. Lines keep arriving (at the end it
                // stalls without closing).
                opened(
                    &[
                        &format!("{T4} b"),
                        &format!("{T4_5} b2"),
                        &format!("{T5} b3"),
                    ],
                    true,
                ),
                opened(&[&format!("{T3_5} x")], false),
                opened(&[&format!("{T4_5} b2"), &format!("{T5} b3")], false),
            ]),
            containers: VecDeque::from([
                running("c1", Some(T1)),
                running("c2", Some(T3)),
                // Even checking after opening, the status still points to c2.
                running("c2", Some(T3)),
                // Re-reading while lines keep arriving shows it has caught up to c3.
                running_after("c3", T4, "c2"),
                running_after("c3", T4, "c2"),
                // The reopened stream is also re-read after a while. Still c3.
                running_after("c3", T4, "c2"),
                finished("c3"),
            ]),
            // The gap between lines is shorter than idle, and the second line arrives after idle
            // since opening.
            pause: Duration::from_millis(120),
            ..Default::default()
        };
        let pace = Pace {
            idle: Duration::from_millis(200),
            ..FAST
        };
        let (events, from) = run_at(pace, fake);
        assert_eq!(
            events,
            [
                lines(&[(T1, "a")]),
                restarted(T3),
                lines(&[(T4, "b")]),
                lines(&[(T4_5, "b2")]),
                lines(&[(T3_5, "x")]),
                restarted(T4),
                lines(&[(T5, "b3")]),
                LogEvent::End { error: None },
            ]
        );
        assert_eq!(
            from,
            [
                LogFrom::Tail,
                LogFrom::Start(time(T3)),
                LogFrom::After(time(T3))
            ]
        );
    }

    #[test]
    fn previous_log_with_only_lines_in_the_next_start_second_is_reported_as_another_run_log() {
        let fake = Fake {
            opens: VecDeque::from([
                opened(&[&format!("{T1} a")], false),
                opened(&[&format!("{T4} b")], false),
                // The run advanced again, and the previous run's log is c3's. It has only lines
                // within the 1 second of the startedAt truncation.
                opened(&[&format!("{T4_5} late")], false),
                opened(&[&format!("{T4} b")], false),
            ]),
            containers: VecDeque::from([
                running("c1", Some(T1)),
                running("c2", Some(T3)),
                running_after("c3", T4, "c2"),
                running_after("c3", T4, "c2"),
                finished("c3"),
            ]),
            ..Default::default()
        };
        let (events, _) = run(fake);
        assert_eq!(
            events,
            [
                lines(&[(T1, "a")]),
                restarted_missed(T4),
                lines(&[(T4, "b")]),
                LogEvent::End { error: None },
            ]
        );
    }

    #[test]
    fn previous_log_whose_last_line_shares_the_next_start_second_is_read_as_previous() {
        let fake = Fake {
            opens: VecDeque::from([
                opened(&[&format!("{T1} a")], false),
                opened(&[&format!("{T4} b")], false),
                // c2's lines. The last line is in the same second as c3's startedAt (truncated to
                // seconds).
                opened(&[&format!("{T3_5} x"), &format!("{T4_5} y")], false),
                opened(&[&format!("{T5} b")], false),
            ]),
            containers: VecDeque::from([
                running("c1", Some(T1)),
                running("c2", Some(T3)),
                running_after("c3", T4, "c2"),
                running_after("c3", T4, "c2"),
                finished("c3"),
            ]),
            ..Default::default()
        };
        let (events, _) = run(fake);
        assert_eq!(
            events,
            [
                lines(&[(T1, "a")]),
                restarted(T3),
                lines(&[(T3_5, "x"), (T4_5, "y")]),
                // The UI orders by time, so the divider is not placed before the previous run's
                // last line.
                restarted(T4_5),
                lines(&[(T5, "b")]),
                LogEvent::End { error: None },
            ]
        );
    }

    #[test]
    fn a_next_run_start_at_the_upper_limit_still_reads_the_previous_log() {
        const LIMIT: &str = "9999-12-30T22:00:00Z";
        const LIMIT_5: &str = "9999-12-30T22:00:00.5Z";
        let fake = Fake {
            opens: VecDeque::from([
                opened(&[&format!("{T1} a")], false),
                opened(&[&format!("{LIMIT_5} b")], false),
                // c2's lines.
                opened(&[&format!("{T3_5} x"), &format!("{T4_5} y")], false),
                opened(&[&format!("{LIMIT_5} b")], false),
            ]),
            containers: VecDeque::from([
                running("c1", Some(T1)),
                running("c2", Some(T3)),
                running_after("c3", LIMIT, "c2"),
                running_after("c3", LIMIT, "c2"),
                finished("c3"),
            ]),
            ..Default::default()
        };
        let (events, _) = run(fake);
        assert_eq!(
            events,
            [
                lines(&[(T1, "a")]),
                restarted(T3),
                lines(&[(T3_5, "x"), (T4_5, "y")]),
                restarted(LIMIT),
                lines(&[(LIMIT_5, "b")]),
                LogEvent::End { error: None },
            ]
        );
    }

    #[test]
    fn a_previous_log_that_is_too_large_is_reported_as_unreadable() {
        let long = format!("{T2} {}", "x".repeat(64 * 1024));
        let fake = Fake {
            opens: VecDeque::from([
                Ok(Opened {
                    lines: vec![
                        Ok(format!("{T1} a")),
                        Err(std::io::Error::other("connection reset")),
                    ],
                    hang: false,
                }),
                // Previous run's log of c1.
                opened(&vec![long.as_str(); RECOVER_LIMIT / (64 * 1024) + 1], false),
                opened(&[&format!("{T4} b")], false),
            ]),
            containers: VecDeque::from([
                running("c1", Some(T1)),
                running_after("c2", T4, "c1"),
                finished("c2"),
            ]),
            ..Default::default()
        };
        let (events, _) = run(fake);
        // Not assert_eq, which would print all the lines on failure.
        assert!(
            events
                == [
                    lines(&[(T1, "a")]),
                    restarted_missed(T4),
                    lines(&[(T4, "b")]),
                    LogEvent::End { error: None },
                ]
        );
    }

    #[test]
    fn a_restart_in_the_same_second_as_the_crash_aligns_the_divider_time_to_the_crash_line() {
        let fake = Fake {
            opens: VecDeque::from([
                opened(&[&format!("{T3} a"), &format!("{T4_5} panic")], false),
                // Previous run's log.
                opened(&[&format!("{T3} a"), &format!("{T4_5} panic")], false),
                opened(&[&format!("{T5} b")], false),
            ]),
            containers: VecDeque::from([
                running("c1", Some(T1)),
                running_after("c2", T4, "c1"),
                finished("c2"),
            ]),
            ..Default::default()
        };
        let (events, _) = run(fake);
        assert_eq!(
            events,
            [
                lines(&[(T3, "a")]),
                lines(&[(T4_5, "panic")]),
                restarted(T4_5),
                lines(&[(T5, "b")]),
                LogEvent::End { error: None },
            ]
        );

        // The same when reading only the previous run.
        let fake = Fake {
            opens: VecDeque::from([opened(&[&format!("{T4_5} panic")], false)]),
            containers: VecDeque::from([
                running_after("c2", T4, "c1"),
                running_after("c2", T4, "c1"),
            ]),
            ..Default::default()
        };
        assert_eq!(
            run_previous(fake).0,
            [
                lines(&[(T4_5, "panic")]),
                restarted(T4_5),
                LogEvent::End { error: None },
            ]
        );
    }

    #[test]
    fn advancing_before_opening_a_run_whose_divider_was_sent_reports_it_with_the_next_divider() {
        let fake = Fake {
            opens: VecDeque::from([
                Ok(Opened {
                    lines: vec![
                        Ok(format!("{T1} a")),
                        Err(std::io::Error::other("connection reset")),
                    ],
                    hang: false,
                }),
                // c2's divider was sent, but on opening it had not started yet.
                not_started(),
                opened(&[&format!("{T4} b")], false),
            ]),
            containers: VecDeque::from([
                running("c1", Some(T1)),
                // After being cut off midway, it had advanced to c2. The run one before is unknown,
                // so the rest of c1 cannot be read.
                waiting(Some("c2"), Some(T3), "ContainerCreating"),
                // c3 is running before c2 could be opened. The run one before is unknown, so c2's
                // lines cannot be read.
                running("c3", Some(T4)),
                running("c3", Some(T4)),
                finished("c3"),
            ]),
            ..Default::default()
        };
        let (events, _) = run(fake);
        assert_eq!(
            events,
            [
                lines(&[(T1, "a")]),
                restarted_missed(T3),
                restarted_missed(T4),
                lines(&[(T4, "b")]),
                LogEvent::End { error: None },
            ]
        );
    }

    #[test]
    fn next_run_during_reopen_with_empty_previous_log_sends_no_divider_and_reports_with_next() {
        let fake = Fake {
            opens: VecDeque::from([
                opened(&[&format!("{T1} a")], false),
                opened(&[&format!("{T4} b")], false),
                // The previous run's log is empty. It cannot be told whether c2 wrote nothing or
                // the run advanced again and it is the empty log of a different run.
                opened(&[], false),
                opened(&[&format!("{T4} b")], false),
            ]),
            containers: VecDeque::from([
                running("c1", Some(T1)),
                running("c2", Some(T3)),
                running_after("c3", T4, "c2"),
                running_after("c3", T4, "c2"),
                finished("c3"),
            ]),
            ..Default::default()
        };
        let previous_from = fake.previous_from.clone();
        let (events, _) = run(fake);
        assert_eq!(
            events,
            [
                lines(&[(T1, "a")]),
                restarted_missed(T4),
                lines(&[(T4, "b")]),
                LogEvent::End { error: None },
            ]
        );
        assert_eq!(*previous_from.lock().unwrap(), [LogFrom::Start(time(T3))]);
    }

    #[test]
    fn if_nothing_arrives_for_a_while_checks_status_and_re_reads_without_reporting() {
        let fake = Fake {
            opens: VecDeque::from([
                opened(&[&format!("{T1} a")], true),
                opened(&[&format!("{T1} a"), &format!("{T2} b")], false),
            ]),
            containers: VecDeque::from([running("c1", None), running("c1", None), finished("c1")]),
            ..Default::default()
        };
        let (events, from) = run(fake);
        assert_eq!(
            events,
            [
                lines(&[(T1, "a")]),
                lines(&[(T2, "b")]),
                LogEvent::End { error: None },
            ]
        );
        assert_eq!(from, [LogFrom::Tail, LogFrom::After(time(SEC0))]);
    }

    #[test]
    fn on_retryable_failures_such_as_no_response_reconnects_after_a_pause() {
        let fake = Fake {
            opens: VecDeque::from([
                Err(failure(
                    None,
                    "no response from the cluster within 30 seconds",
                )),
                Err(failure(Some(503), "service unavailable")),
                Err(failure(Some(429), "too many requests")),
                opened(&[&format!("{T1} a")], false),
            ]),
            // Asking the status after closing shows the Pod is gone.
            containers: VecDeque::from([running("c1", None), gone()]),
            ..Default::default()
        };
        let (events, from) = run(fake);
        assert_eq!(
            events,
            [
                LogEvent::Reconnecting {
                    error: "no response from the cluster within 30 seconds".to_owned()
                },
                LogEvent::Reconnecting {
                    error: "service unavailable".to_owned()
                },
                LogEvent::Reconnecting {
                    error: "too many requests".to_owned()
                },
                LogEvent::Resumed,
                lines(&[(T1, "a")]),
                LogEvent::End { error: None },
            ]
        );
        assert_eq!(from, [LogFrom::Tail; 4]);
    }

    #[test]
    fn ends_on_unfixable_failures_and_a_pod_gone_while_reconnecting_is_not_a_failure() {
        // If it cannot be opened at first with 400 and the container is running or stopped, give
        // the reason.
        for container in [running("c1", None), finished("c1")] {
            let fake = Fake {
                opens: VecDeque::from([Err(failure(Some(400), "refused"))]),
                containers: VecDeque::from([running("c1", None), container]),
                ..Default::default()
            };
            assert_eq!(
                run(fake).0,
                [LogEvent::End {
                    error: Some("refused".to_owned())
                }]
            );
        }
        // 4xx other than 400 do not succeed by waiting, so give the reason without checking the
        // status (even for 404, even for a waiting container).
        for code in [401, 403, 404] {
            let fake = Fake {
                opens: VecDeque::from([Err(failure(Some(code), "refused"))]),
                containers: VecDeque::from([waiting(Some("c1"), None, "CrashLoopBackOff")]),
                ..Default::default()
            };
            assert_eq!(
                run(fake).0,
                [LogEvent::End {
                    error: Some("refused".to_owned())
                }]
            );
        }
        // If the status cannot be read either after failing to open, give the reason it could not
        // be opened.
        let fake = Fake {
            opens: VecDeque::from([Err(failure(Some(400), "refused"))]),
            containers: VecDeque::from([running("c1", None), gone()]),
            ..Default::default()
        };
        assert_eq!(
            run(fake).0,
            [LogEvent::End {
                error: Some("refused".to_owned())
            }]
        );
        // A 404 when reconnecting means the Pod disappeared.
        let fake = Fake {
            opens: VecDeque::from([
                Ok(Opened {
                    lines: vec![
                        Ok(format!("{T1} a")),
                        Err(std::io::Error::other("connection reset")),
                    ],
                    hang: false,
                }),
                Err(failure(Some(404), "pods \"web\" not found")),
            ]),
            containers: VecDeque::from([running("c1", None), running("c1", None)]),
            ..Default::default()
        };
        assert_eq!(
            run(fake).0,
            [
                lines(&[(T1, "a")]),
                LogEvent::Reconnecting {
                    error: "connection reset".to_owned()
                },
                LogEvent::End { error: None },
            ]
        );
        // When permission is lost, give the reason.
        let fake = Fake {
            opens: VecDeque::from([
                opened(&[&format!("{T1} a")], false),
                Err(failure(Some(403), "forbidden")),
            ]),
            containers: VecDeque::from([running("c1", None), running("c1", None)]),
            ..Default::default()
        };
        assert_eq!(
            run(fake).0.last(),
            Some(&LogEvent::End {
                error: Some("forbidden".to_owned())
            })
        );
    }

    #[test]
    fn reading_status_first_ends_with_a_reason_if_the_pod_is_missing() {
        // Opening it panics on an unprepared call.
        let fake = Fake {
            containers: VecDeque::from([gone()]),
            ..Default::default()
        };
        let (events, from) = run(fake);
        assert_eq!(
            events,
            [LogEvent::End {
                error: Some("pods \"web\" not found".to_owned())
            }]
        );
        assert!(from.is_empty());
    }

    #[test]
    fn without_status_permission_at_first_follows_without_knowing_the_run() {
        let fake = Fake {
            opens: VecDeque::from([
                opened(&[&format!("{T1} a")], false),
                opened(&[&format!("{T1} a"), &format!("{T2} b")], false),
            ]),
            containers: VecDeque::from([
                Err(failure(Some(403), "forbidden")),
                // The run learned for the first time cannot be compared, so no divider is sent.
                running("c1", None),
                finished("c1"),
            ]),
            ..Default::default()
        };
        let (events, from) = run(fake);
        assert_eq!(
            events,
            [
                lines(&[(T1, "a")]),
                lines(&[(T2, "b")]),
                LogEvent::End { error: None },
            ]
        );
        assert_eq!(from, [LogFrom::Tail, LogFrom::After(time(SEC0))]);
    }

    #[test]
    fn without_status_permission_continues_after_silence_or_failure_and_ends_after_close() {
        let forbidden = || Err(failure(Some(403), "forbidden"));
        let fake = Fake {
            opens: VecDeque::from([
                opened(&[&format!("{T1} a")], true),
                Ok(Opened {
                    lines: vec![
                        Ok(format!("{T1} a")),
                        Ok(format!("{T2} b")),
                        Err(std::io::Error::other("connection reset")),
                    ],
                    hang: false,
                }),
                opened(&[&format!("{T2} b"), &format!("{T3} c")], false),
            ]),
            containers: VecDeque::from([forbidden(), forbidden(), forbidden(), forbidden()]),
            ..Default::default()
        };
        let (events, from) = run(fake);
        assert_eq!(
            events,
            [
                lines(&[(T1, "a")]),
                lines(&[(T2, "b")]),
                LogEvent::Reconnecting {
                    error: "connection reset".to_owned()
                },
                LogEvent::Resumed,
                lines(&[(T3, "c")]),
                // It cannot be decided whether it stopped or would start if waited for.
                LogEvent::End {
                    error: Some("forbidden".to_owned())
                },
            ]
        );
        assert_eq!(
            from,
            [
                LogFrom::Tail,
                LogFrom::After(time(SEC0)),
                LogFrom::After(time(SEC1))
            ]
        );
    }

    #[test]
    fn waits_for_a_container_not_yet_started_and_reads_without_a_divider_once_it_runs() {
        let fake = Fake {
            opens: VecDeque::from([not_started(), opened(&[&format!("{T1} a")], false)]),
            containers: VecDeque::from([
                waiting(None, None, "ContainerCreating"),
                waiting(None, None, "ContainerCreating"),
                // The same reason is not sent again.
                waiting(None, None, "ContainerCreating"),
                // It had never started, so the first run is not made a divider.
                running("c1", Some(T1)),
                finished("c1"),
            ]),
            ..Default::default()
        };
        let (events, from) = run(fake);
        assert_eq!(
            events,
            [
                waiting_for("ContainerCreating"),
                LogEvent::Resumed,
                lines(&[(T1, "a")]),
                LogEvent::End { error: None },
            ]
        );
        assert_eq!(from, [LogFrom::Tail, LogFrom::Tail]);
    }

    #[test]
    fn even_if_a_container_started_while_waiting_writes_nothing_the_resumed_notice_arrives() {
        let fake = Fake {
            opens: VecDeque::from([not_started(), opened(&[], false)]),
            containers: VecDeque::from([
                waiting(None, None, "ContainerCreating"),
                waiting(None, None, "ContainerCreating"),
                running("c1", None),
                finished("c1"),
            ]),
            ..Default::default()
        };
        assert_eq!(
            run(fake).0,
            [
                waiting_for("ContainerCreating"),
                LogEvent::Resumed,
                LogEvent::End { error: None },
            ]
        );
    }

    #[test]
    fn sends_the_waiting_notice_only_when_the_reason_changes() {
        let fake = Fake {
            opens: VecDeque::from([not_started()]),
            containers: VecDeque::from([
                waiting(None, None, "ContainerCreating"),
                waiting(None, None, "ContainerCreating"),
                waiting(None, None, "ContainerCreating"),
                waiting(None, None, "ImagePullBackOff"),
                waiting(None, None, "ImagePullBackOff"),
                gone(),
            ]),
            ..Default::default()
        };
        assert_eq!(
            run(fake).0,
            [
                waiting_for("ContainerCreating"),
                waiting_for("ImagePullBackOff"),
                // It is after the waiting status could be read, so the Pod disappearing is not a
                // failure.
                LogEvent::End { error: None },
            ]
        );
    }

    #[test]
    fn a_container_waiting_to_restart_on_open_that_runs_as_another_run_gets_a_divider() {
        let fake = Fake {
            opens: VecDeque::from([
                // While waiting, it returns the previous run's log and closes.
                opened(&[&format!("{T1} a")], false),
                opened(&[&format!("{T4} b")], false),
            ]),
            containers: VecDeque::from([
                waiting(Some("c1"), Some(T1), "CrashLoopBackOff"),
                waiting(Some("c1"), Some(T1), "CrashLoopBackOff"),
                running("c2", Some(T4)),
                // After opening, check that the run is still the same.
                running("c2", Some(T4)),
                finished("c2"),
            ]),
            ..Default::default()
        };
        let (events, from) = run(fake);
        assert_eq!(
            events,
            [
                lines(&[(T1, "a")]),
                waiting_for("CrashLoopBackOff"),
                restarted(T4),
                LogEvent::Resumed,
                lines(&[(T4, "b")]),
                LogEvent::End { error: None },
            ]
        );
        assert_eq!(from, [LogFrom::Tail, LogFrom::Start(time(T4))]);
    }

    #[test]
    fn a_waiting_different_run_also_gets_a_divider_and_is_read_from_its_start() {
        let fake = Fake {
            opens: VecDeque::from([
                opened(&[], false),
                // A stopped run's log can be read too.
                opened(&[&format!("{T4} boom")], false),
            ]),
            containers: VecDeque::from([
                waiting(Some("c1"), Some(T1), "CrashLoopBackOff"),
                waiting(Some("c1"), Some(T1), "CrashLoopBackOff"),
                // The next run also stopped without ever being seen running.
                waiting(Some("c2"), Some(T4), "CrashLoopBackOff"),
                // After opening, check that the run is still the same.
                waiting(Some("c2"), Some(T4), "CrashLoopBackOff"),
                waiting(Some("c2"), Some(T4), "CrashLoopBackOff"),
                gone(),
            ]),
            ..Default::default()
        };
        let (events, from) = run(fake);
        assert_eq!(
            events,
            [
                waiting_for("CrashLoopBackOff"),
                restarted(T4),
                LogEvent::Resumed,
                lines(&[(T4, "boom")]),
                // After it has opened, the same reason is reported again.
                waiting_for("CrashLoopBackOff"),
                LogEvent::End { error: None },
            ]
        );
        assert_eq!(from, [LogFrom::Tail, LogFrom::Start(time(T4))]);
    }

    #[test]
    fn if_the_run_is_first_known_while_waiting_reads_it_without_a_divider() {
        let fake = Fake {
            opens: VecDeque::from([not_started(), opened(&[&format!("{T4} boom")], false)]),
            containers: VecDeque::from([
                waiting(None, None, "ContainerCreating"),
                waiting(None, None, "ContainerCreating"),
                // The first run stopped without ever being seen running.
                waiting(Some("c1"), Some(T4), "CrashLoopBackOff"),
                waiting(Some("c1"), Some(T4), "CrashLoopBackOff"),
                gone(),
            ]),
            ..Default::default()
        };
        let (events, from) = run(fake);
        assert_eq!(
            events,
            [
                waiting_for("ContainerCreating"),
                LogEvent::Resumed,
                lines(&[(T4, "boom")]),
                waiting_for("CrashLoopBackOff"),
                LogEvent::End { error: None },
            ]
        );
        assert_eq!(from, [LogFrom::Tail, LogFrom::Tail]);
    }

    #[test]
    fn if_the_container_stopped_after_a_cut_reads_the_remaining_lines_before_waiting() {
        let fake = Fake {
            opens: VecDeque::from([
                Ok(Opened {
                    lines: vec![
                        Ok(format!("{T1} a")),
                        Err(std::io::Error::other("connection reset")),
                    ],
                    hang: false,
                }),
                opened(&[&format!("{T1} a"), &format!("{T2} b")], false),
            ]),
            containers: VecDeque::from([
                running("c1", None),
                waiting(Some("c1"), None, "Terminated"),
                waiting(Some("c1"), None, "CrashLoopBackOff"),
                gone(),
            ]),
            ..Default::default()
        };
        let (events, from) = run(fake);
        assert_eq!(
            events,
            [
                lines(&[(T1, "a")]),
                LogEvent::Reconnecting {
                    error: "connection reset".to_owned()
                },
                LogEvent::Resumed,
                lines(&[(T2, "b")]),
                waiting_for("CrashLoopBackOff"),
                LogEvent::End { error: None },
            ]
        );
        assert_eq!(from, [LogFrom::Tail, LogFrom::After(time(SEC0))]);
    }

    #[test]
    fn if_the_ui_closes_while_waiting_stops_reading_the_status() {
        // Continuing to ask the status panics on an unprepared call.
        let fake = Fake {
            opens: VecDeque::from([not_started()]),
            containers: VecDeque::from([
                waiting(None, None, "ContainerCreating"),
                waiting(None, None, "ContainerCreating"),
            ]),
            ..Default::default()
        };
        let mut events = vec![];
        block_on(follow_at(FAST, fake, |event| {
            events.push(event);
            false
        }));
        assert_eq!(events, [waiting_for("ContainerCreating")]);
    }

    #[test]
    fn if_the_ui_closes_stops_reconnecting() {
        let fake = Fake {
            opens: VecDeque::from([Err(failure(None, "connection refused"))]),
            containers: VecDeque::from([running("c1", None)]),
            ..Default::default()
        };
        let from = fake.from.clone();
        block_on(follow_at(FAST, fake, |_| false));
        assert_eq!(from.lock().unwrap().len(), 1);
    }

    #[test]
    fn if_status_is_unreadable_after_close_with_a_retryable_failure_reports_and_re_reads() {
        let fake = Fake {
            opens: VecDeque::from([
                opened(&[&format!("{T1} a")], false),
                opened(&[&format!("{T1} a"), &format!("{T2} b")], false),
            ]),
            containers: VecDeque::from([
                running("c1", None),
                Err(failure(Some(503), "service unavailable")),
                finished("c1"),
            ]),
            ..Default::default()
        };
        let (events, from) = run(fake);
        assert_eq!(
            events,
            [
                lines(&[(T1, "a")]),
                LogEvent::Reconnecting {
                    error: "service unavailable".to_owned()
                },
                LogEvent::Resumed,
                lines(&[(T2, "b")]),
                LogEvent::End { error: None },
            ]
        );
        assert_eq!(from, [LogFrom::Tail, LogFrom::After(time(SEC0))]);
    }

    #[test]
    fn if_the_ui_is_closed_when_a_line_is_sent_stops_reading() {
        // Asking the status or reopening panics on an unprepared call.
        let fake = Fake {
            opens: VecDeque::from([opened(&[&format!("{T1} a")], false)]),
            containers: VecDeque::from([running("c1", None)]),
            ..Default::default()
        };
        let from = fake.from.clone();
        let mut events = vec![];
        block_on(follow_at(FAST, fake, |event| {
            events.push(event);
            false
        }));
        assert_eq!(events, [lines(&[(T1, "a")])]);
        assert_eq!(from.lock().unwrap().len(), 1);
    }

    #[test]
    fn if_the_ui_is_closed_when_the_resumed_notice_is_sent_stops_reading() {
        let fake = Fake {
            opens: VecDeque::from([
                Err(failure(None, "connection refused")),
                opened(&[&format!("{T1} a")], false),
            ]),
            containers: VecDeque::from([running("c1", None)]),
            ..Default::default()
        };
        let from = fake.from.clone();
        let mut events = vec![];
        block_on(follow_at(FAST, fake, |event| {
            let open = !matches!(event, LogEvent::Resumed);
            events.push(event);
            open
        }));
        assert_eq!(
            events,
            [
                LogEvent::Reconnecting {
                    error: "connection refused".to_owned()
                },
                LogEvent::Resumed,
            ]
        );
        assert_eq!(from.lock().unwrap().len(), 2);
    }

    #[test]
    fn after_reading_the_previous_run_sends_a_divider_and_ends_if_the_current_run_is_running() {
        let fake = Fake {
            opens: VecDeque::from([opened(&[&format!("{T1} a"), &format!("{T2} b")], false)]),
            containers: VecDeque::from([running("c2", Some(T4)), running("c2", Some(T4))]),
            ..Default::default()
        };
        let (events, from) = run_previous(fake);
        assert_eq!(
            events,
            [
                lines(&[(T1, "a")]),
                lines(&[(T2, "b")]),
                restarted(T4),
                LogEvent::End { error: None },
            ]
        );
        // The follow way of opening is not used.
        assert!(from.is_empty());
    }

    #[test]
    fn previous_run_sends_no_divider_if_current_is_not_running_or_status_is_unreadable() {
        for containers in [
            vec![
                waiting(Some("c2"), Some(T4), "CrashLoopBackOff"),
                waiting(Some("c2"), Some(T4), "CrashLoopBackOff"),
            ],
            vec![finished("c2"), finished("c2")],
            // For a failure that retrying cannot fix, the status is not asked after reading.
            vec![Err(failure(Some(403), "forbidden"))],
        ] {
            let fake = Fake {
                opens: VecDeque::from([opened(&[&format!("{T1} a")], false)]),
                containers: VecDeque::from(containers),
                ..Default::default()
            };
            assert_eq!(
                run_previous(fake).0,
                [lines(&[(T1, "a")]), LogEvent::End { error: None }]
            );
        }
    }

    #[test]
    fn if_the_previous_run_cannot_be_opened_or_fails_midway_ends_with_a_reason_without_re_read() {
        // Re-reading or asking the status a second time panics on an unprepared call.
        let fake = Fake {
            containers: VecDeque::from([running("c1", None)]),
            opens: VecDeque::from([Err(failure(
                Some(400),
                "previous terminated container \"app\" in pod \"web\" not found",
            ))]),
            ..Default::default()
        };
        assert_eq!(
            run_previous(fake).0,
            [LogEvent::End {
                error: Some(
                    "previous terminated container \"app\" in pod \"web\" not found".to_owned()
                )
            }]
        );
        let fake = Fake {
            opens: VecDeque::from([Ok(Opened {
                lines: vec![
                    Ok(format!("{T1} a")),
                    Err(std::io::Error::other("connection reset")),
                ],
                hang: false,
            })]),
            containers: VecDeque::from([running("c1", None)]),
            ..Default::default()
        };
        assert_eq!(
            run_previous(fake).0,
            [
                lines(&[(T1, "a")]),
                LogEvent::End {
                    error: Some("connection reset".to_owned())
                }
            ]
        );
    }

    #[test]
    fn stops_if_the_ui_closes_while_reading_the_previous_run() {
        let fake = Fake {
            opens: VecDeque::from([opened(&[&format!("{T1} a"), &format!("{T2} b")], false)]),
            containers: VecDeque::from([running("c1", None)]),
            ..Default::default()
        };
        let mut events = vec![];
        block_on(read_previous(fake, |event| {
            events.push(event);
            false
        }));
        assert_eq!(events, [lines(&[(T1, "a")])]);
    }

    #[test]
    fn a_line_without_time_right_after_a_re_read_is_sent_and_the_skip_mark_is_kept() {
        let mut skip = Some(Mark {
            time: time(T2),
            count: 1,
        });
        let mut mark = skip;
        // A line whose time cannot be read is sent so that nothing is missed. It gives no clue to
        // the position, so the mark is kept.
        let line = take("plain line".to_owned(), &mut skip, &mut mark);
        assert_eq!(
            line,
            Some(LogLine {
                time: None,
                text: "plain line".to_owned(),
            })
        );
        assert_eq!(
            skip,
            Some(Mark {
                time: time(T2),
                count: 1,
            })
        );
        // Skips the already-sent lines that follow (T1, and the 1st line of T2) and sends from the
        // 2nd line of T2.
        let mut texts = |lines: &[String]| -> Vec<String> {
            lines
                .iter()
                .filter_map(|line| take(line.clone(), &mut skip, &mut mark))
                .map(|line| line.text)
                .collect()
        };
        let sent = texts(&[
            format!("{T1} old"),
            format!("{T2} sent"),
            format!("{T2} new"),
        ]);
        assert_eq!(sent, ["new"]);
        // The number of lines of the same time matches the number actually sent (1 line of the
        // previous round and 1 line now).
        assert_eq!(
            mark,
            Some(Mark {
                time: time(T2),
                count: 2,
            })
        );
        assert_eq!(skip, None);
    }

    /// Follows one running run whose stream closes after each of reads, and returns the texts of
    /// the lines sent.
    fn texts_over_reads(reads: &[&[&str]]) -> Vec<String> {
        let running = || running("c1", None);
        let fake = Fake {
            opens: reads.iter().map(|lines| opened(lines, false)).collect(),
            containers: std::iter::repeat_with(running)
                .take(reads.len())
                .chain([finished("c1")])
                .collect(),
            ..Default::default()
        };
        run(fake)
            .0
            .into_iter()
            .flat_map(|event| match event {
                LogEvent::Lines { lines } => lines,
                _ => Vec::new(),
            })
            .map(|line| line.text)
            .collect()
    }

    #[test]
    fn lines_out_of_time_order_are_sent_once_over_repeated_re_reads() {
        let both: &[&str] = &[
            "2026-12-06T10:00:01.500000200Z out",
            "2026-12-06T10:00:01.500000100Z err",
        ];
        assert_eq!(texts_over_reads(&[both, both, both, both]), ["out", "err"]);
    }

    #[test]
    fn an_unsent_line_older_than_the_last_sent_line_is_sent_on_re_read() {
        let out = "2026-12-06T10:00:01.500000200Z out";
        let err = "2026-12-06T10:00:01.500000100Z err";
        assert_eq!(texts_over_reads(&[&[out], &[out, err]]), ["out", "err"]);
    }

    #[test]
    fn lines_out_of_order_across_a_second_are_neither_repeated_nor_dropped() {
        let out = "2026-12-06T10:00:02.000000100Z out";
        let err = "2026-12-06T10:00:01.999999900Z err";
        let texts = texts_over_reads(&[&[out], &[out, err], &[out, err]]);
        assert_eq!(texts, ["out", "err"]);
    }

    #[test]
    fn only_the_lines_beyond_the_number_sent_with_the_same_time_are_sent() {
        let x = format!("{T1} x");
        let y = format!("{T1} y");
        let z = format!("{T1} z");
        let texts = texts_over_reads(&[&[&x, &y], &[&x, &y, &z], &[&x, &y, &z]]);
        assert_eq!(texts, ["x", "y", "z"]);
    }

    #[test]
    fn older_lines_cut_off_from_the_first_read_do_not_appear_on_re_read() {
        let first = format!("{T1} first");
        let second = format!("{T2} second");
        let again: &[&str] = &[
            "2026-12-06T10:00:01.2Z older",
            &format!("{T1} same time as the first"),
            "2026-12-06T10:00:01.7Z newer than the first",
            &first,
            &second,
            &format!("{T3} third"),
        ];
        let texts = texts_over_reads(&[&[&first, &second], again, again]);
        assert_eq!(texts, ["first", "second", "third"]);
    }

    #[test]
    fn older_lines_do_not_appear_after_the_first_line_sent_leaves_the_re_read_range() {
        let first = format!("{T1} first");
        let second = "2026-12-06T10:00:03.2Z second";
        let again = ["2026-12-06T10:00:02.5Z hidden", second];
        let texts = texts_over_reads(&[&[&first, second], &again]);
        assert_eq!(texts, ["first", "second"]);
    }

    // The first line sent is not replaced by a later one, which can have the same time as a line
    // that comes before it in the log.
    #[test]
    fn a_new_line_is_sent_after_the_first_line_sent_leaves_the_re_read_range() {
        let first = format!("{T1} first");
        let early = "2026-12-06T10:00:02.5Z early";
        let newest = "2026-12-06T10:00:03.8Z newest";
        let late = "2026-12-06T10:00:02.5Z late";
        let new = "2026-12-06T10:00:02.5Z new";
        let texts =
            texts_over_reads(&[&[&first, early, newest, late], &[early, newest, late, new]]);
        assert_eq!(texts, ["first", "early", "newest", "late", "new"]);
    }

    #[test]
    fn a_sent_line_older_than_the_re_read_position_is_not_sent_again_if_delivered() {
        let newest = "2026-12-06T10:00:03.8Z newest";
        let older = format!("{T1} older");
        let both: &[&str] = &[newest, &older];
        assert_eq!(texts_over_reads(&[both, both]), ["newest", "older"]);
    }

    #[test]
    fn newer_lines_are_sent_when_the_first_line_sent_is_gone_from_the_log() {
        let first = format!("{T1} first");
        let second = format!("{T2} second");
        let third = format!("{T3} third");
        let texts = texts_over_reads(&[&[&first, &second], &[&second, &third]]);
        assert_eq!(texts, ["first", "second", "third"]);
    }

    #[test]
    fn a_line_without_time_in_a_re_read_is_sent() {
        let first = format!("{T1} first");
        let texts = texts_over_reads(&[&[&first], &["plain line", &first]]);
        assert_eq!(texts, ["first", "plain line"]);
    }

    #[test]
    fn a_line_at_the_lower_limit_of_time_is_re_read_without_panicking() {
        let line = format!("{} first", Timestamp::MIN);
        assert_eq!(texts_over_reads(&[&[&line], &[&line]]), ["first"]);
    }

    #[test]
    fn the_record_of_sent_lines_stays_within_the_re_read_range() {
        let (mut sent, mut mark) = (Sent::default(), None);
        let start = time(T1).as_millisecond();
        // 100 lines per second, then the node's clock is set back by an hour.
        for offset in [0, -3_600_000] {
            for index in 0..1_000 {
                let at = Timestamp::from_millisecond(start + offset + index * 10).unwrap();
                let line = format!("{at} text");
                assert!(take_followed(line, &mut None, &mut sent, &mut mark).is_some());
                // At most the 1 second before the newest second, and that second.
                assert!(sent.counts.len() <= 200, "{}", sent.counts.len());
            }
        }
    }

    #[test]
    fn next_run_lines_in_the_same_second_as_the_previous_run_end_are_sent_once() {
        let last = "2026-12-06T10:00:04.3Z last";
        let first = format!("{T1} first");
        let next: &[&str] = &[&format!("{T4_5} b"), &format!("{T5} c")];
        let fake = Fake {
            opens: VecDeque::from([
                opened(&[&first, last], false),
                // Previous run's log of c1.
                opened(&[&first, last], false),
                opened(next, false),
                opened(next, false),
            ]),
            containers: VecDeque::from([
                running("c1", Some(T1)),
                running_after("c2", T4, "c1"),
                running_after("c2", T4, "c1"),
                finished("c2"),
            ]),
            ..Default::default()
        };
        let (events, from) = run(fake);
        assert_eq!(
            events,
            [
                lines(&[(T1, "first")]),
                lines(&[("2026-12-06T10:00:04.3Z", "last")]),
                restarted("2026-12-06T10:00:04.3Z"),
                lines(&[(T4_5, "b")]),
                lines(&[(T5, "c")]),
                LogEvent::End { error: None },
            ]
        );
        assert_eq!(
            from,
            [
                LogFrom::Tail,
                LogFrom::After(time(T3)),
                LogFrom::After(time(T4))
            ]
        );
    }

    // The start time of the run in between was unknown, so the record was still kept.
    #[test]
    fn a_run_change_found_after_opening_forgets_the_lines_before_the_next_run() {
        let fake = Fake {
            opens: VecDeque::from([
                opened(&[&format!("{T1} a")], false),
                // Opened meaning c2, but c3 is already running.
                opened(&[&format!("{T4} b")], false),
                // Previous run's log of c2.
                opened(&[&format!("{T3} x")], false),
                opened(&[&format!("{T4} b")], false),
            ]),
            containers: VecDeque::from([
                running("c1", Some(T1)),
                running("c2", None),
                running_after("c3", T4, "c2"),
                running_after("c3", T4, "c2"),
                finished("c3"),
            ]),
            ..Default::default()
        };
        let (_, from) = run(fake);
        assert_eq!(
            from,
            [
                LogFrom::Tail,
                LogFrom::After(time(SEC0)),
                LogFrom::Start(time(T4))
            ]
        );
    }

    #[test]
    fn splits_off_the_leading_time_aligned_to_utc_with_9_fraction_digits() {
        let mut skip = None;
        let mut mark = None;
        let line = take(
            "2026-12-06T19:00:00.5+09:00 hello world".to_owned(),
            &mut skip,
            &mut mark,
        );
        assert_eq!(
            line,
            Some(LogLine {
                time: Some("2026-12-06T10:00:00.500000000Z".to_owned()),
                text: "hello world".to_owned(),
            })
        );
        // An empty line.
        assert_eq!(
            split_time(format!("{T3} ")),
            (Some(time(T3)), String::new())
        );
        // A line without a time is kept as is.
        assert_eq!(
            split_time("plain line".to_owned()),
            (None, "plain line".to_owned())
        );
        assert_eq!(split_time(String::new()), (None, String::new()));
    }

    #[test]
    fn the_wait_doubles_and_is_capped() {
        let waits: Vec<u64> = (1..=7).map(|n| delay(PACE, n).as_secs()).collect();
        assert_eq!(waits, [1, 2, 4, 8, 16, 30, 30]);
    }

    #[test]
    fn retries_everything_but_4xx_plus_408_and_429() {
        for (code, retry) in [
            (None, true),
            (Some(500), true),
            (Some(503), true),
            (Some(408), true),
            (Some(429), true),
            (Some(400), false),
            (Some(401), false),
            (Some(403), false),
            (Some(404), false),
        ] {
            assert_eq!(failure(code, "").retryable(), retry, "{code:?}");
        }
    }

    /// One entry of the status list. state and lastState are passed as JSON.
    fn status(
        name: &str,
        id: &str,
        state: serde_json::Value,
        last: serde_json::Value,
    ) -> serde_json::Value {
        serde_json::json!({
            "name": name, "image": "", "imageID": "", "ready": false, "restartCount": 0,
            "containerID": id, "state": state, "lastState": last,
        })
    }

    fn pod(value: serde_json::Value) -> Pod {
        serde_json::from_value(value).unwrap()
    }

    /// How the run given by run ended.
    fn end_of(run: &str) -> EndedRun {
        EndedRun {
            run: run.to_owned(),
            reason: Some("OOMKilled".to_owned()),
            exit_code: 137,
            started_at: Some(T1.to_owned()),
            finished_at: Some(T2.to_owned()),
        }
    }

    /// Adds restartCount and the known ended runs to a status.
    fn with_ends(
        container: Result<Container, Failure>,
        restarts: i32,
        runs: &[&str],
    ) -> Result<Container, Failure> {
        Ok(Container {
            restarts,
            ends: runs.iter().map(|run| end_of(run)).collect(),
            ..container?
        })
    }

    /// containerID of the previous run attached to the divider (empty if it cannot be matched).
    fn ended_runs(events: &[LogEvent]) -> Vec<String> {
        events
            .iter()
            .filter_map(|event| match event {
                LogEvent::Restarted { ended, .. } => Some(
                    ended
                        .as_ref()
                        .map(|ended| ended.run.clone())
                        .unwrap_or_default(),
                ),
                _ => None,
            })
            .collect()
    }

    #[test]
    fn run_before_divider_is_from_last_state_or_the_remembered_run_after_exactly_1_restart() {
        let now = |run: &str, previous: Option<&str>, restarts| Container {
            run: Some(run.to_owned()),
            started: None,
            previous: previous.map(str::to_owned),
            state: State::Running,
            restarts,
            ends: Vec::new(),
        };
        // The next run is running. lastState is the previous run.
        assert_eq!(
            run_before(&now("c3", Some("c2"), 2), Some("c1"), 0).as_deref(),
            Some("c2")
        );
        // While waiting to restart, run and lastState point to the run after the divider, so use
        // the remembered run.
        assert_eq!(
            run_before(&now("c2", Some("c2"), 1), Some("c1"), 0).as_deref(),
            Some("c1")
        );
        // If there is another run in between, the remembered run is not the previous run.
        assert_eq!(run_before(&now("c3", Some("c3"), 2), Some("c1"), 0), None);
    }

    #[test]
    fn if_restarted_after_close_attaches_how_the_previous_run_ended_to_the_divider() {
        // Noticed after seeing the previous run's stopped status, while waiting for the next run
        // (run and lastState are the next run).
        let fake = Fake {
            opens: VecDeque::from([
                opened(&[&format!("{T1} a")], false),
                opened(&[&format!("{T4} b")], false),
            ]),
            containers: VecDeque::from([
                running("c1", Some(T1)),
                with_ends(
                    waiting(Some("c1"), Some(T1), "CrashLoopBackOff"),
                    0,
                    &["c1"],
                ),
                with_ends(
                    Ok(Container {
                        previous: Some("c2".to_owned()),
                        ..running("c2", Some(T3)).unwrap()
                    }),
                    1,
                    &["c2"],
                ),
                finished("c2"),
                finished("c2"),
            ]),
            ..Default::default()
        };
        let (events, _) = run(fake);
        assert_eq!(ended_runs(&events), ["c1"]);
    }

    #[test]
    fn after_missing_2_or_more_restarts_while_waiting_the_run_before_the_divider_is_unknown() {
        let fake = Fake {
            opens: VecDeque::from([
                opened(&[&format!("{T1} a")], false),
                opened(&[&format!("{T4} b")], false),
            ]),
            containers: VecDeque::from([
                with_ends(running("c1", Some(T1)), 0, &[]),
                with_ends(
                    Ok(Container {
                        previous: Some("c3".to_owned()),
                        ..waiting(Some("c3"), Some(T3), "CrashLoopBackOff").unwrap()
                    }),
                    2,
                    &["c3"],
                ),
                finished("c3"),
                finished("c3"),
            ]),
            ..Default::default()
        };
        let (events, _) = run(fake);
        assert_eq!(ended_runs(&events), [""]);
    }

    #[test]
    fn attaches_the_ending_to_the_divider_unless_restarted_mid_read_else_reports_unreadable() {
        let after = |previous: &str| with_ends(running_after("c3", T4, previous), 1, &[previous]);
        let previous_run = |before: Result<Container, Failure>, now: Result<Container, Failure>| {
            let fake = Fake {
                opens: VecDeque::from([opened(&[&format!("{T1} a")], false)]),
                containers: VecDeque::from([before, now]),
                ..Default::default()
            };
            run_previous(fake).0[1].clone()
        };
        assert_eq!(
            previous_run(after("c2"), after("c2")),
            LogEvent::Restarted {
                at: Some(stamp(time(T4))),
                missed: false,
                ended: Some(end_of("c2")),
            }
        );
        assert_eq!(previous_run(after("c1"), after("c2")), restarted_missed(T4));
        // If the earlier read failed in a retryable way, it only cannot be matched.
        assert_eq!(
            previous_run(Err(failure(Some(500), "boom")), after("c2")),
            restarted(T4)
        );
    }

    #[test]
    fn after_reading_previous_with_current_not_running_sends_how_the_run_read_ended() {
        let crashed = || {
            with_ends(
                Ok(Container {
                    previous: Some("c2".to_owned()),
                    ..waiting(Some("c2"), Some(T1), "CrashLoopBackOff").unwrap()
                }),
                1,
                &["c2"],
            )
        };
        let fake = Fake {
            opens: VecDeque::from([opened(&[&format!("{T2} a")], false)]),
            containers: VecDeque::from([crashed(), crashed()]),
            ..Default::default()
        };
        assert_eq!(
            run_previous(fake).0,
            [
                lines(&[(T2, "a")]),
                LogEvent::Exited {
                    at: Some(stamp(time(T2))),
                    ended: end_of("c2"),
                },
                LogEvent::End { error: None },
            ]
        );
    }

    #[test]
    fn ended_runs_in_status_are_read_from_state_and_last_state_terminated() {
        let pod = pod(serde_json::json!({
            "status": {
                "phase": "Running",
                "containerStatuses": [
                    status("app", "containerd://c2",
                        serde_json::json!({"terminated": {
                            "exitCode": 1, "reason": "Error", "containerID": "containerd://c2",
                        }}),
                        serde_json::json!({"terminated": {
                            "exitCode": 137, "reason": "OOMKilled", "containerID": "containerd://c1",
                            "startedAt": "2026-12-06T09:00:00Z", "finishedAt": "2026-12-06T09:04:12Z",
                        }}))
                ]
            }
        }));
        assert_eq!(
            state_of(&pod, Some("app")).ends,
            [
                EndedRun {
                    run: "containerd://c2".to_owned(),
                    reason: Some("Error".to_owned()),
                    exit_code: 1,
                    started_at: None,
                    finished_at: None,
                },
                EndedRun {
                    run: "containerd://c1".to_owned(),
                    reason: Some("OOMKilled".to_owned()),
                    exit_code: 137,
                    started_at: Some("2026-12-06T09:00:00Z".to_owned()),
                    finished_at: Some("2026-12-06T09:04:12Z".to_owned()),
                },
            ]
        );
    }

    #[test]
    fn represents_the_run_one_before_by_the_last_state_container_id() {
        let pod = pod(serde_json::json!({
            "status": {
                "phase": "Running",
                "containerStatuses": [
                    status("app", "containerd://c2",
                        serde_json::json!({"running": {"startedAt": "2026-12-06T09:00:00Z"}}),
                        serde_json::json!({"terminated": {"exitCode": 1, "containerID": "containerd://c1"}})),
                    status("fresh", "containerd://c3",
                        serde_json::json!({"running": {"startedAt": "2026-12-06T09:00:00Z"}}),
                        serde_json::json!({}))
                ]
            }
        }));
        assert_eq!(
            state_of(&pod, Some("app")).previous.as_deref(),
            Some("containerd://c1")
        );
        assert_eq!(state_of(&pod, Some("fresh")).previous, None);
    }

    #[test]
    fn finds_container_status_by_name_and_represents_the_run_by_container_id() {
        let pod = pod(serde_json::json!({
            "status": {
                "phase": "Running",
                "containerStatuses": [
                    status("app", "containerd://c1",
                        serde_json::json!({"running": {"startedAt": "2026-12-06T09:00:00Z"}}),
                        serde_json::json!({})),
                    // While waiting to restart, the ID of the previous run and the time that run
                    // started.
                    status("crash", "containerd://c2",
                        serde_json::json!({"waiting": {"reason": "CrashLoopBackOff"}}),
                        serde_json::json!({"terminated": {"exitCode": 1, "startedAt": "2026-12-06T09:30:00Z"}})),
                    // Never started.
                    status("pull", "",
                        serde_json::json!({"waiting": {"reason": "ImagePullBackOff"}}),
                        serde_json::json!({})),
                    status("bare", "", serde_json::json!({}), serde_json::json!({})),
                    // restartPolicy is the default Always, so it restarts even if it stopped with
                    // exit code 0.
                    status("done", "containerd://c3",
                        serde_json::json!({"terminated": {"exitCode": 0, "reason": "Completed", "startedAt": "2026-12-06T09:40:00Z"}}),
                        serde_json::json!({}))
                ]
            }
        }));
        let at = |text: &str| Some(time(text));
        let container = |run: Option<&str>, started, state| Container {
            run: run.map(str::to_owned),
            started,
            previous: None,
            state,
            restarts: 0,
            ends: Vec::new(),
        };
        assert_eq!(
            state_of(&pod, Some("app")),
            container(
                Some("containerd://c1"),
                at("2026-12-06T09:00:00Z"),
                State::Running
            )
        );
        assert_eq!(state_of(&pod, None), state_of(&pod, Some("app")));
        assert_eq!(
            state_of(&pod, Some("crash")),
            container(
                Some("containerd://c2"),
                at("2026-12-06T09:30:00Z"),
                State::Waiting("CrashLoopBackOff".to_owned())
            )
        );
        assert_eq!(
            state_of(&pod, Some("pull")),
            container(None, None, State::Waiting("ImagePullBackOff".to_owned()))
        );
        assert_eq!(
            state_of(&pod, Some("bare")),
            container(None, None, State::Waiting("Waiting".to_owned()))
        );
        assert_eq!(
            state_of(&pod, Some("done")),
            container(
                Some("containerd://c3"),
                at("2026-12-06T09:40:00Z"),
                State::Waiting(
                    "Terminated (Completed, exit code 0), waiting for a restart".to_owned()
                )
            )
        );
        // If there is merely no status yet, wait.
        assert_eq!(
            state_of(&pod, Some("missing")),
            container(None, None, State::Waiting("Running".to_owned()))
        );
        assert_eq!(
            state_of(&Pod::default(), None),
            container(None, None, State::Waiting("Pending".to_owned()))
        );
        // A name not in the spec never starts however long you wait, so it is over (such as a Pod
        // of an old ReplicaSet that does not have the chosen container). If it is in the spec and
        // merely has no status yet, wait.
        let declared = self::pod(serde_json::json!({
            "spec": {"containers": [{"name": "app"}], "initContainers": [{"name": "init"}]},
            "status": {"phase": "Pending"}
        }));
        assert_eq!(state_of(&declared, Some("other")).state, State::Finished);
        assert_eq!(
            state_of(&declared, Some("app")).state,
            State::Waiting("Pending".to_owned())
        );
        assert_eq!(
            state_of(&declared, Some("init")).state,
            State::Waiting("Pending".to_owned())
        );
    }

    #[test]
    fn regards_a_stopped_container_that_will_not_restart_as_over() {
        let terminated = |code: i32| serde_json::json!({"terminated": {"exitCode": code}});
        let state = |pod: &Pod, name: &str| state_of(pod, Some(name)).state;

        // If the Pod has ended, it is over whether waiting or stopped. It is over even if the name
        // is not found.
        for phase in ["Succeeded", "Failed"] {
            let ended = pod(serde_json::json!({
                "status": {
                    "phase": phase,
                    "containerStatuses": [
                        status("app", "containerd://c1", terminated(1), serde_json::json!({})),
                        status("wait", "", serde_json::json!({"waiting": {}}), serde_json::json!({}))
                    ]
                }
            }));
            assert_eq!(state(&ended, "app"), State::Finished, "{phase}");
            assert_eq!(state(&ended, "wait"), State::Finished, "{phase}");
            assert_eq!(state(&ended, "missing"), State::Finished, "{phase}");
        }

        // With restartPolicy Never, it is over regardless of exit code.
        let never = pod(serde_json::json!({
            "spec": {"restartPolicy": "Never", "containers": []},
            "status": {"phase": "Running", "containerStatuses": [
                status("app", "containerd://c1", terminated(1), serde_json::json!({}))
            ]}
        }));
        assert_eq!(state(&never, "app"), State::Finished);

        // With OnFailure, only exit code 0 is over.
        let on_failure = pod(serde_json::json!({
            "spec": {"restartPolicy": "OnFailure", "containers": []},
            "status": {"phase": "Running", "containerStatuses": [
                status("ok", "containerd://c1", terminated(0), serde_json::json!({})),
                status("ng", "containerd://c2", terminated(1), serde_json::json!({}))
            ]}
        }));
        assert_eq!(state(&on_failure, "ok"), State::Finished);
        assert_eq!(
            state(&on_failure, "ng"),
            State::Waiting("Terminated (exit code 1), waiting for a restart".to_owned())
        );

        // An init container is over with exit code 0. A sidecar with restartPolicy Always restarts,
        // so wait. An ephemeral container does not restart.
        let init = pod(serde_json::json!({
            "spec": {"containers": [], "initContainers": [
                {"name": "setup"}, {"name": "retry"}, {"name": "proxy", "restartPolicy": "Always"}
            ]},
            "status": {
                "phase": "Pending",
                "initContainerStatuses": [
                    status("setup", "containerd://i1", terminated(0), serde_json::json!({})),
                    status("retry", "containerd://i2", terminated(1), serde_json::json!({})),
                    status("proxy", "containerd://i3", terminated(0), serde_json::json!({}))
                ],
                "ephemeralContainerStatuses": [
                    status("debug", "containerd://e1", terminated(1), serde_json::json!({}))
                ]
            }
        }));
        assert_eq!(state(&init, "setup"), State::Finished);
        assert_eq!(
            state(&init, "retry"),
            State::Waiting("Terminated (exit code 1), waiting for a restart".to_owned())
        );
        assert_eq!(
            state(&init, "proxy"),
            State::Waiting("Terminated (exit code 0), waiting for a restart".to_owned())
        );
        assert_eq!(state(&init, "debug"), State::Finished);
        // Even if the Pod has not ended, a name not in the spec is over without waiting (waiting
        // for a name in the spec is checked in another test).
        assert_eq!(state(&init, "missing"), State::Finished);
    }

    #[test]
    fn shape_of_notices_sent_to_the_ui() {
        let sent = |event: LogEvent| serde_json::to_value(event).unwrap();
        assert_eq!(
            sent(lines(&[(T3, "a")])),
            serde_json::json!({
                "kind": "lines",
                "lines": [{"time": "2026-12-06T10:00:03.000000000Z", "text": "a"}],
            })
        );
        assert_eq!(
            sent(LogEvent::Reconnecting {
                error: "lost".to_owned()
            }),
            serde_json::json!({"kind": "reconnecting", "error": "lost"})
        );
        assert_eq!(
            sent(LogEvent::Resumed),
            serde_json::json!({"kind": "resumed"})
        );
        assert_eq!(
            sent(restarted(T4)),
            serde_json::json!({"kind": "restarted", "at": "2026-12-06T10:00:04.000000000Z", "missed": false, "ended": null})
        );
        assert_eq!(
            sent(LogEvent::Restarted {
                at: None,
                missed: true,
                ended: None,
            }),
            serde_json::json!({"kind": "restarted", "at": null, "missed": true, "ended": null})
        );
        // The containerID used for matching is not sent to the UI.
        assert_eq!(
            sent(LogEvent::Exited {
                at: None,
                ended: end_of("c1"),
            }),
            serde_json::json!({"kind": "exited", "at": null, "ended": {
                "reason": "OOMKilled", "exitCode": 137,
                "startedAt": T1, "finishedAt": T2,
            }})
        );
        assert_eq!(
            sent(waiting_for("CrashLoopBackOff")),
            serde_json::json!({"kind": "waiting", "reason": "CrashLoopBackOff"})
        );
        assert_eq!(
            sent(LogEvent::End { error: None }),
            serde_json::json!({"kind": "end", "error": null})
        );
    }

    #[tokio::test(start_paused = true)]
    async fn reconnecting_the_connection_while_waiting_reopens_without_waiting_out_the_pause() {
        let renewed = watch::Sender::new(());
        let seen = renewed.clone();
        let config = kube::Config::new("http://127.0.0.1:9".parse().unwrap());
        let client = Client::try_from(config).unwrap();
        let mut source = Cluster::new(
            move || Ok((client.clone(), seen.subscribe())),
            "default".to_owned(),
            "web".to_owned(),
            None,
        )
        .unwrap();
        // An earlier notification has no effect on a Client obtained afterwards.
        renewed.send_replace(());
        source.client().unwrap();
        let began = tokio::time::Instant::now();
        source.pause(Duration::from_secs(30)).await;
        assert_eq!(began.elapsed().as_secs(), 30);

        source.client().unwrap();
        // A notification between failing and starting to wait is not missed either.
        renewed.send_replace(());
        let began = tokio::time::Instant::now();
        source.pause(Duration::from_secs(30)).await;
        assert_eq!(began.elapsed().as_secs(), 0);
    }

    #[test]
    fn if_the_connection_is_gone_ends_without_retrying() {
        tauri::async_runtime::block_on(async {
            let source = Cluster::new(
                || Err("connection not found".to_owned()),
                "default".to_owned(),
                "web".to_owned(),
                None,
            )
            .unwrap();
            let mut sent = Vec::new();
            follow(source, |event| {
                sent.push(event);
                true
            })
            .await;
            assert_eq!(
                sent,
                [LogEvent::End {
                    error: Some("connection not found".to_owned())
                }]
            );
        });
    }

    #[test]
    #[ignore = "requires the development cluster started with make up"]
    fn on_the_development_cluster_reads_with_timestamps_and_skips_sent_lines_on_re_read() {
        tauri::async_runtime::block_on(async {
            let (client, _) = crate::cluster::connect(
                &crate::cluster::KubeconfigSource::Default,
                crate::cluster::DEV_CONTEXT,
                &Arc::default(),
            )
            .await
            .unwrap();
            let pods = Api::<Pod>::namespaced(client.clone(), "kube-system");
            let listed = pods
                .list(&kube::api::ListParams::default().labels("k8s-app=kube-dns"))
                .await
                .unwrap();
            let name = listed.items[0].metadata.name.clone().unwrap();
            let mut source = Cluster::new(
                move || Ok((client.clone(), watch::channel(()).1)),
                "kube-system".to_owned(),
                name,
                None,
            )
            .unwrap();

            // Reads arriving lines until nothing arrives for a while.
            async fn drain(chunks: LogChunks) -> Vec<String> {
                let mut chunks = chunks;
                let mut raw = vec![];
                while let Ok(Some(chunk)) =
                    tokio::time::timeout(Duration::from_secs(3), chunks.next()).await
                {
                    raw.extend(chunk.into_iter().map(Result::unwrap));
                }
                raw
            }

            // The startup line arrives with a timestamp.
            let raw = drain(source.open(LogFrom::Tail).await.unwrap()).await;
            assert!(raw.len() >= 2, "there are at least 2 coredns lines");
            let (mut skip, mut mark) = (None, None);
            let all: Vec<LogLine> = raw
                .iter()
                .filter_map(|line| take(line.clone(), &mut skip, &mut mark))
                .collect();
            assert!(all.iter().all(|line| line.time.is_some()));

            // Re-reading as if up to the 1st line had been sent, lines arrive from the 2nd.
            let (mut sent, mut mark) = (Sent::default(), None);
            take_followed(raw[0].clone(), &mut None, &mut sent, &mut mark);
            let (from, mut resent) = sent.reopen(LogFrom::Tail);
            let again = drain(source.open(from).await.unwrap()).await;
            let resumed: Vec<LogLine> = again
                .into_iter()
                .filter_map(|line| take_followed(line, &mut resent, &mut sent, &mut mark))
                .collect();
            assert_eq!(resumed.first(), all.get(1));

            // A running container's run is identified by containerID.
            let container = source.container().await.unwrap();
            assert_eq!(container.state, State::Running);
            assert!(container.run.is_some());
        });
    }

    #[test]
    #[ignore = "requires the development cluster started with make up"]
    fn on_the_development_cluster_reads_restarting_runs_by_container_id_and_opens_from_start() {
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
            // Creates in default a Pod that writes 1 line, runs for 5 seconds, ends and keeps
            // restarting, and deletes it at the end.
            let pods: Api<Pod> = Api::namespaced(client.clone(), "default");
            let name = format!("stelaro-logs-crashloop-{}", std::process::id());
            let pod: Pod = serde_json::from_value(serde_json::json!({
                "metadata": { "name": name },
                "spec": {
                    "terminationGracePeriodSeconds": 0,
                    "containers": [{
                        "name": "app", "image": "busybox", "imagePullPolicy": "IfNotPresent",
                        "command": ["sh", "-c", "echo stelaro-run; sleep 5; exit 1"]
                    }]
                }
            }))
            .unwrap();
            pods.create(&PostParams::default(), &pod).await.unwrap();
            // Delete the check Pod even if it fails while waiting or checking.
            let checked = std::panic::AssertUnwindSafe(async {
                let current = client.clone();
                let mut source = Cluster::new(
                    move || Ok((current.clone(), watch::channel(()).1)),
                    "default".to_owned(),
                    name.clone(),
                    None,
                )
                .unwrap();
                // Remember the first run seen and wait until the next run is running and the first
                // run has become the previous run (lastState). Once the next run also stops, the
                // kubelet may clean up the first run's log, so check while the next run is running.
                let mut first = None;
                let mut container = None;
                for _ in 0..90 {
                    let now = source.container().await.unwrap();
                    match &first {
                        None if now.run.is_some() && now.started.is_some() => first = Some(now),
                        Some(seen) if now.state == State::Running && now.previous == seen.run => {
                            container = Some(now);
                            break;
                        }
                        _ => {}
                    }
                    tokio::time::sleep(Duration::from_secs(1)).await;
                }
                let first = first.expect("the run is known");
                let container = container.expect("the first run becomes the previous run");
                assert!(container.run.is_some(), "{container:?}");
                assert!(container.started.is_some(), "{container:?}");
                let started = first.started.unwrap();
                // Reads arriving lines until it closes.
                let read_all = |mut chunks: LogChunks| async move {
                    let (mut skip, mut mark) = (None, None);
                    let mut lines = Vec::new();
                    loop {
                        let chunk = tokio::time::timeout(Duration::from_secs(10), chunks.next())
                            .await
                            .expect("closes within 10 seconds");
                        let Some(chunk) = chunk else { break };
                        let (read, error) =
                            split_chunk(chunk, |line| take(line, &mut skip, &mut mark));
                        assert!(error.is_none(), "{error:?}");
                        lines.extend(read);
                    }
                    lines
                };
                // The previous run's log can be read from the start of that run (a request
                // combining previous, sinceTime and tailLines). follow_at uses it to read the lines
                // of a skipped run when the next run starts while reopening. Read before the next
                // run stops (within 5 seconds).
                let lines =
                    read_all(source.open_previous(LogFrom::Start(started)).await.unwrap()).await;
                assert_eq!(
                    lines
                        .iter()
                        .map(|line| line.text.as_str())
                        .collect::<Vec<_>>(),
                    ["stelaro-run"]
                );
                let at = stamp(started);
                assert!(
                    lines
                        .iter()
                        .all(|line| line.time.as_deref() >= Some(at.as_str())),
                    "{lines:?}"
                );
                // The position is used for the previous run's log too. Reading from after that
                // run's only line, nothing arrives (reading without looking at the position, the
                // line arrives again).
                let written: Timestamp = lines[0].time.as_deref().unwrap().parse().unwrap();
                let after = LogFrom::After(written + SignedDuration::from_secs(2));
                let later = read_all(source.open_previous(after).await.unwrap()).await;
                assert!(later.is_empty(), "{later:?}");
                // It can be opened from the start of the current run. The run writes 1 line and
                // stops after 5 seconds, so only that line arrives and it closes.
                let from = container.started.map_or(LogFrom::Tail, LogFrom::Start);
                let lines = read_all(source.open(from).await.unwrap()).await;
                assert!(!lines.is_empty());
                assert!(
                    lines.iter().all(|line| line.text == "stelaro-run"),
                    "{lines:?}"
                );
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
        });
    }
}
