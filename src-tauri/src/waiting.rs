//! Waits for one resource to finish (fully rolled out, completed, ready). When a window or tab is
//! hidden the UI clock lags or stops, so both reading and deciding happen here rather than in the
//! UI.

use std::sync::{Arc, Mutex};
use std::time::Duration;

use serde::Serialize;
use serde_json::Value;
use tauri::State;
use tauri::ipc::Channel;
use tokio::time::Instant;

use crate::cluster::{self, ResourceRef};
use crate::read;
use crate::work::{Needs, StopReason};
use crate::{ConnectionTable, Connections, client_of};

const INTERVAL: Duration = Duration::from_secs(10);
/// Give up after failures that might succeed on retry (such as communication failures) continue
/// this long.
const GIVE_UP: Duration = Duration::from_secs(5 * 60);

#[derive(Serialize, Clone, Copy, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub enum Outcome {
    Done,
    /// Failure is final.
    Failed,
    /// Stopped as configured (paused, OnDelete) and will not progress as is.
    Held,
    /// Disappeared.
    Gone,
    /// Recreated as another object with the same name.
    Replaced,
    /// Became unreadable. text is the reason.
    Unreadable,
    /// Authentication expired and requests can no longer be sent.
    SignIn,
    /// The tab was closed and the connection cut.
    Disconnected,
}

/// text is the text shown in the UI. Except for Unreadable, it is built only from numbers and
/// reason words (ProgressDeadlineExceeded and so on).
#[derive(Serialize, Clone, Debug, PartialEq)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum WaitEvent {
    /// Not finished yet. Sent only when the text changes.
    Waiting { text: String },
    /// Finished. Nothing is sent after this. first means it was already finished when waiting
    /// started.
    End {
        outcome: Outcome,
        text: String,
        first: bool,
    },
}

#[derive(Debug, PartialEq)]
enum Progress {
    Waiting(String),
    End(Outcome, String),
}

/// Starts waiting and returns the ID used to stop (stop_watch). It does not change the cluster, so
/// it continues even on Read-only.
#[tauri::command]
pub fn wait_for_done(
    connections: State<'_, Connections>,
    connection_id: String,
    target: ResourceRef,
    uid: String,
    on_event: Channel<WaitEvent>,
) -> Result<u64, String> {
    start(&connections, &connection_id, target, uid, move |event| {
        on_event.send(event).is_ok()
    })
}

fn start(
    connections: &Connections,
    connection_id: &str,
    target: ResourceRef,
    uid: String,
    send: impl Fn(WaitEvent) -> bool + Send + Sync + 'static,
) -> Result<u64, String> {
    /// Dropping it stops reading.
    struct Reading(tauri::async_runtime::JoinHandle<()>);
    impl Drop for Reading {
        fn drop(&mut self) {
            self.0.abort();
        }
    }
    if uid.is_empty() {
        return Err("this resource has no UID yet".to_owned());
    }
    let clients = connections.clients.clone();
    let works = connections.works.clone();
    let owner = connection_id.to_owned();
    let send = Arc::new(send);
    connections.register(connection_id, Needs::Connection, |id| {
        let events = send.clone();
        let reading = Reading(tauri::async_runtime::spawn(async move {
            follow(&clients, &owner, &target, &uid, &*events).await;
            works.finish(id);
        }));
        Box::new(move |reason| {
            drop(reading);
            if reason == StopReason::Disconnected {
                send(WaitEvent::End {
                    outcome: Outcome::Disconnected,
                    text: String::new(),
                    first: false,
                });
            }
            Box::pin(async {})
        })
    })
}

/// Keeps reading until it finishes. Stops when it can no longer send (no screen).
/// The Client is obtained anew on each read, so after reconnecting it continues with the new
/// credentials.
async fn follow(
    clients: &Mutex<ConnectionTable>,
    connection_id: &str,
    target: &ResourceRef,
    uid: &str,
    send: &(impl Fn(WaitEvent) -> bool + ?Sized),
) {
    let mut first = true;
    let mut failing: Option<Instant> = None;
    let mut told = None;
    loop {
        let Ok(client) = client_of(clients, connection_id) else {
            // In the middle of disconnecting. Ending here would remove it from the list before the
            // stop function is called, so the end could not be reported. Wait to be stopped.
            std::future::pending::<()>().await;
            return;
        };
        let progress = match read::resource(&client, target).await {
            Ok(object) => {
                failing = None;
                let same = object.pointer("/metadata/uid").and_then(Value::as_str) == Some(uid);
                if same {
                    judge(target, &object)
                } else {
                    Progress::End(Outcome::Replaced, String::new())
                }
            }
            Err(refusal) if refusal.code == Some(404) => {
                Progress::End(Outcome::Gone, String::new())
            }
            Err(refusal) => {
                let since = *failing.get_or_insert_with(Instant::now);
                if signed_out(clients, connection_id) {
                    Progress::End(Outcome::SignIn, String::new())
                } else if !cluster::retryable(refusal.code) || since.elapsed() >= GIVE_UP {
                    Progress::End(Outcome::Unreadable, refusal.error)
                } else {
                    Progress::Waiting("Could not read it just now. Trying again.".to_owned())
                }
            }
        };
        match progress {
            Progress::End(outcome, text) => {
                send(WaitEvent::End {
                    outcome,
                    text,
                    first: first
                        && matches!(outcome, Outcome::Done | Outcome::Failed | Outcome::Held),
                });
                return;
            }
            Progress::Waiting(text) => {
                if told.as_ref() != Some(&text) {
                    if !send(WaitEvent::Waiting { text: text.clone() }) {
                        return;
                    }
                    told = Some(text);
                }
            }
        }
        if failing.is_none() {
            first = false;
        }
        tokio::time::sleep(INTERVAL).await;
    }
}

/// Whether that connection's credentials are unusable (rejected with 401, auth command failed).
pub(crate) fn signed_out(clients: &Mutex<ConnectionTable>, connection_id: &str) -> bool {
    clients
        .lock()
        .unwrap()
        .connections
        .get(connection_id)
        .is_some_and(|connection| connection.problem().is_some())
}

fn count(object: &Value, pointer: &str) -> i64 {
    object.pointer(pointer).and_then(Value::as_i64).unwrap_or(0)
}

fn condition<'a>(object: &'a Value, kind: &str) -> Option<&'a Value> {
    object
        .pointer("/status/conditions")?
        .as_array()?
        .iter()
        .find(|condition| condition["type"] == kind)
}

fn is(condition: Option<&Value>, status: &str) -> bool {
    condition.is_some_and(|condition| condition["status"] == status)
}

/// The reason word. It goes into notifications, so it is used only if it is a single word in the
/// fixed form (CamelCase).
fn reason(value: Option<&Value>) -> String {
    value
        .and_then(Value::as_str)
        .filter(|word| {
            word.len() <= 64 && word.chars().all(|letter| letter.is_ascii_alphanumeric())
        })
        .unwrap_or_default()
        .to_owned()
}

fn with_reason(text: &str, reason: String) -> String {
    if reason.is_empty() {
        text.to_owned()
    } else {
        format!("{text}: {reason}")
    }
}

fn judge(target: &ResourceRef, object: &Value) -> Progress {
    match (target.group.as_str(), target.plural.as_str()) {
        ("apps", "deployments" | "statefulsets" | "daemonsets") => rollout(&target.plural, object),
        ("batch", "jobs") => job(object),
        ("", "pods") => pod(object),
        _ => Progress::End(
            Outcome::Unreadable,
            "this kind has no finished state to wait for".to_owned(),
        ),
    }
}

/// Whether the update has fully rolled out. Looks in the same order as rolloutStatus in the UI's
/// rollout.ts. The difference is that failing to create Pods (ReplicaFailure) alone does not end
/// it: it may become possible again when quota frees up and so on. If there is no progress, the
/// deadline passes (Progressing=False).
fn rollout(plural: &str, object: &Value) -> Progress {
    let waiting = |text: String| Progress::Waiting(text);
    let daemon = plural == "daemonsets";
    let deployment = plural == "deployments";
    let observed =
        count(object, "/metadata/generation") <= count(object, "/status/observedGeneration");
    let paused = deployment && object.pointer("/spec/paused") == Some(&Value::Bool(true));
    let progressing = condition(object, "Progressing");
    if deployment && is(progressing, "False") {
        let why = reason(progressing.and_then(|condition| condition.get("reason")));
        // A deadline exceeded before the latest change has been read belongs to the previous
        // version. The exception is while the new ReplicaSet cannot be created, when
        // observedGeneration does not advance.
        let current = if observed {
            !paused
        } else {
            why == "ReplicaSetCreateError"
        };
        if current {
            return Progress::End(Outcome::Failed, with_reason("Rollout stalled", why));
        }
    }
    if !observed {
        return waiting("Waiting for the controller to observe the latest change".to_owned());
    }
    let (desired, created, updated, available) = if daemon {
        (
            count(object, "/status/desiredNumberScheduled"),
            count(object, "/status/currentNumberScheduled"),
            count(object, "/status/updatedNumberScheduled"),
            count(object, "/status/numberAvailable"),
        )
    } else {
        // StatefulSets on old API servers have no availableReplicas.
        let available = if deployment || object.pointer("/status/availableReplicas").is_some() {
            "/status/availableReplicas"
        } else {
            "/status/readyReplicas"
        };
        (
            object
                .pointer("/spec/replicas")
                .and_then(Value::as_i64)
                .unwrap_or(1),
            count(object, "/status/replicas"),
            count(object, "/status/updatedReplicas"),
            count(object, available),
        )
    };
    let old = (created - updated).max(0);
    if desired == 0 {
        return if created > 0 {
            waiting(format!("Scaling to zero: {created} remaining"))
        } else {
            Progress::End(
                Outcome::Done,
                if daemon {
                    "No pods desired"
                } else {
                    "Scaled to zero"
                }
                .to_owned(),
            )
        };
    }
    if paused {
        return Progress::End(
            Outcome::Held,
            format!("Paused: {updated} of {desired} updated"),
        );
    }
    let strategy = object
        .pointer("/spec/updateStrategy/type")
        .and_then(Value::as_str);
    if strategy == Some("OnDelete") && old > 0 {
        return Progress::End(
            Outcome::Held,
            format!("Update strategy is OnDelete: {updated} of {desired} updated"),
        );
    }
    let partition = if plural == "statefulsets" && matches!(strategy, None | Some("RollingUpdate"))
    {
        count(object, "/spec/updateStrategy/rollingUpdate/partition")
    } else {
        0
    };
    let wanted = (desired - partition).max(0);
    let held = wanted < desired && old > 0 && updated >= wanted;
    if updated < wanted {
        return waiting(format!("{updated} of {wanted} updated"));
    }
    if old > 0 && !held {
        return waiting(format!("All pods are updated, {old} old remaining"));
    }
    if available < desired {
        return waiting(format!("{available} of {desired} available"));
    }
    Progress::End(
        Outcome::Done,
        if held {
            format!("Partition {partition}: {wanted} of {wanted} updated as configured")
        } else {
            format!("Up to date: {desired} of {desired} available")
        },
    )
}

fn job(object: &Value) -> Progress {
    let failed = condition(object, "Failed");
    if is(failed, "True") {
        let why = reason(failed.and_then(|condition| condition.get("reason")));
        return Progress::End(Outcome::Failed, with_reason("Job failed", why));
    }
    let succeeded = count(object, "/status/succeeded");
    // A Job without completions completes when any one Pod succeeds.
    let total = object
        .pointer("/spec/completions")
        .and_then(Value::as_i64)
        .map_or_else(String::new, |total| format!(" of {total}"));
    let done = format!("{succeeded}{total} completed");
    if is(condition(object, "Complete"), "True") {
        return Progress::End(Outcome::Done, done);
    }
    Progress::Waiting(
        if object.pointer("/spec/suspend") == Some(&Value::Bool(true)) {
            format!("Suspended: {done}")
        } else {
            done
        },
    )
}

/// Pods that keep being recreated (restartPolicy Always) are finished when ready; Pods meant to
/// finish are finished when complete.
/// CrashLoopBackOff and the like may run again, so they are not called failures.
fn pod(object: &Value) -> Progress {
    let phase = object
        .pointer("/status/phase")
        .and_then(Value::as_str)
        .unwrap_or("Unknown");
    match phase {
        "Succeeded" => return Progress::End(Outcome::Done, "Completed".to_owned()),
        "Failed" => {
            let why = reason(object.pointer("/status/reason"));
            return Progress::End(Outcome::Failed, with_reason("Pod failed", why));
        }
        _ => {}
    }
    let policy = object
        .pointer("/spec/restartPolicy")
        .and_then(Value::as_str)
        .unwrap_or("Always");
    if policy == "Always" && is(condition(object, "Ready"), "True") {
        return Progress::End(Outcome::Done, "Ready".to_owned());
    }
    let what = if policy == "Always" {
        "not ready yet"
    } else {
        "not completed yet"
    };
    Progress::Waiting(format!(
        "{}, {what}",
        with_reason("Phase", reason(object.pointer("/status/phase")))
    ))
}

#[cfg(test)]
mod tests {
    use std::collections::VecDeque;
    use std::task::{Context, Poll};

    use serde_json::json;

    use super::*;

    fn target(group: &str, plural: &str) -> ResourceRef {
        ResourceRef {
            group: group.to_owned(),
            version: "v1".to_owned(),
            plural: plural.to_owned(),
            namespace: Some("shop".to_owned()),
            name: "web".to_owned(),
        }
    }

    fn deployment(spec: Value, status: Value) -> Value {
        json!({ "metadata": { "uid": "u1", "generation": 2 }, "spec": spec, "status": status })
    }

    fn end(outcome: Outcome, text: &str) -> Progress {
        Progress::End(outcome, text.to_owned())
    }

    fn waiting(text: &str) -> Progress {
        Progress::Waiting(text.to_owned())
    }

    #[test]
    fn deployment_finishes_when_fully_rolled_out_and_fails_only_on_deadline() {
        let of = |spec: Value, status: Value| {
            judge(&target("apps", "deployments"), &deployment(spec, status))
        };
        let up = json!({ "observedGeneration": 2, "replicas": 3, "updatedReplicas": 3, "availableReplicas": 3 });
        assert_eq!(
            of(json!({ "replicas": 3 }), up.clone()),
            end(Outcome::Done, "Up to date: 3 of 3 available")
        );
        // If the latest change has not been read yet, do not decide from the previous version's
        // numbers and deadline.
        let expired = json!([{ "type": "Progressing", "status": "False", "reason": "ProgressDeadlineExceeded" }]);
        assert_eq!(
            of(
                json!({ "replicas": 3 }),
                json!({ "observedGeneration": 1, "replicas": 3, "updatedReplicas": 3, "availableReplicas": 3, "conditions": expired })
            ),
            waiting("Waiting for the controller to observe the latest change")
        );
        assert_eq!(
            of(
                json!({ "replicas": 3 }),
                json!({ "observedGeneration": 2, "replicas": 4, "updatedReplicas": 1, "availableReplicas": 3, "conditions": expired })
            ),
            end(Outcome::Failed, "Rollout stalled: ProgressDeadlineExceeded")
        );
        // Old Pods remain, not yet available.
        assert_eq!(
            of(
                json!({ "replicas": 3 }),
                json!({ "observedGeneration": 2, "replicas": 4, "updatedReplicas": 3, "availableReplicas": 3 })
            ),
            waiting("All pods are updated, 1 old remaining")
        );
        assert_eq!(
            of(
                json!({}),
                json!({ "observedGeneration": 2, "replicas": 1, "updatedReplicas": 1 })
            ),
            waiting("0 of 1 available")
        );
        // Merely failing to create Pods is not called a failure.
        assert_eq!(
            of(
                json!({ "replicas": 1 }),
                json!({ "observedGeneration": 2, "conditions": [{ "type": "ReplicaFailure", "status": "True", "reason": "FailedCreate" }] })
            ),
            waiting("0 of 1 updated")
        );
        // A pause is not a failure even if an exceeded deadline remains.
        assert_eq!(
            of(
                json!({ "replicas": 3, "paused": true }),
                json!({ "observedGeneration": 2, "replicas": 3, "updatedReplicas": 1, "availableReplicas": 3, "conditions": expired })
            ),
            end(Outcome::Held, "Paused: 1 of 3 updated")
        );
        assert_eq!(
            of(
                json!({ "replicas": 0 }),
                json!({ "observedGeneration": 2, "replicas": 1 })
            ),
            waiting("Scaling to zero: 1 remaining")
        );
        assert_eq!(
            of(json!({ "replicas": 0 }), json!({ "observedGeneration": 2 })),
            end(Outcome::Done, "Scaled to zero")
        );
    }

    #[test]
    fn statefulset_and_daemonset_never_fail_and_do_not_wait_for_old_pods_kept_by_config() {
        let set = |strategy: Value, updated: i64, available: i64| {
            judge(
                &target("apps", "statefulsets"),
                &deployment(
                    json!({ "replicas": 3, "updateStrategy": strategy }),
                    json!({
                        "observedGeneration": 2, "replicas": 3, "updatedReplicas": updated, "availableReplicas": available,
                        // StatefulSet Progressing is False even after a normal finish.
                        "conditions": [{ "type": "Progressing", "status": "False", "reason": "Recreate" }]
                    }),
                ),
            )
        };
        let rolling = json!({ "type": "RollingUpdate", "rollingUpdate": { "partition": 2 } });
        assert_eq!(set(json!({}), 1, 3), waiting("1 of 3 updated"));
        assert_eq!(set(rolling.clone(), 0, 3), waiting("0 of 1 updated"));
        assert_eq!(set(rolling.clone(), 1, 2), waiting("2 of 3 available"));
        assert_eq!(
            set(rolling, 1, 3),
            end(Outcome::Done, "Partition 2: 1 of 1 updated as configured")
        );
        assert_eq!(
            judge(
                &target("apps", "daemonsets"),
                &deployment(
                    json!({ "updateStrategy": { "type": "OnDelete" } }),
                    json!({ "observedGeneration": 2, "desiredNumberScheduled": 2, "currentNumberScheduled": 2, "updatedNumberScheduled": 1, "numberAvailable": 2 }),
                ),
            ),
            end(Outcome::Held, "Update strategy is OnDelete: 1 of 2 updated")
        );
    }

    #[test]
    fn job_and_pod_end_on_final_completion_or_failure_using_only_fixed_form_reason_words() {
        let of = |plural: &str, object: Value| {
            judge(
                &target(if plural == "jobs" { "batch" } else { "" }, plural),
                &object,
            )
        };
        assert_eq!(
            of(
                "jobs",
                json!({ "spec": { "completions": 3 }, "status": { "succeeded": 1 } })
            ),
            waiting("1 of 3 completed")
        );
        assert_eq!(
            of(
                "jobs",
                json!({ "status": { "succeeded": 1, "conditions": [{ "type": "Complete", "status": "True" }] } })
            ),
            end(Outcome::Done, "1 completed")
        );
        assert_eq!(
            of(
                "jobs",
                json!({ "status": { "conditions": [{ "type": "Failed", "status": "True", "reason": "BackoffLimitExceeded", "message": "token=abc" }] } })
            ),
            end(Outcome::Failed, "Job failed: BackoffLimitExceeded")
        );
        // Readiness decides only for Pods that keep running.
        let ready = json!([{ "type": "Ready", "status": "True" }]);
        assert_eq!(
            of(
                "pods",
                json!({ "status": { "phase": "Running", "conditions": ready } })
            ),
            end(Outcome::Done, "Ready")
        );
        assert_eq!(
            of(
                "pods",
                json!({ "spec": { "restartPolicy": "Never" }, "status": { "phase": "Running", "conditions": ready } })
            ),
            waiting("Phase: Running, not completed yet")
        );
        assert_eq!(
            of(
                "pods",
                json!({ "status": { "phase": "Failed", "reason": "password is hunter2" } })
            ),
            end(Outcome::Failed, "Pod failed")
        );
    }

    /// An API server that returns predetermined responses in order. Once they run out, keeps
    /// returning the last one.
    #[derive(Clone)]
    struct Replies(Arc<Mutex<VecDeque<(u16, Value)>>>);

    impl tower_service::Service<http::Request<kube::client::Body>> for Replies {
        type Response = http::Response<kube::client::Body>;
        type Error = std::convert::Infallible;
        type Future = std::future::Ready<Result<Self::Response, Self::Error>>;

        fn poll_ready(&mut self, _: &mut Context<'_>) -> Poll<Result<(), Self::Error>> {
            Poll::Ready(Ok(()))
        }

        fn call(&mut self, _: http::Request<kube::client::Body>) -> Self::Future {
            let mut replies = self.0.lock().unwrap();
            let (code, body) = if replies.len() > 1 {
                replies.pop_front().unwrap()
            } else {
                replies[0].clone()
            };
            std::future::ready(Ok(http::Response::builder()
                .status(code)
                .body(kube::client::Body::from(body.to_string().into_bytes()))
                .unwrap()))
        }
    }

    fn connections(replies: Vec<(u16, Value)>) -> Connections {
        let connections = Connections::default();
        let service = Replies(Arc::new(Mutex::new(replies.into())));
        connections.insert("1", kube::Client::new(service, "default"), true);
        connections
    }

    async fn events(replies: Vec<(u16, Value)>) -> Vec<WaitEvent> {
        let connections = connections(replies);
        let sent = Mutex::new(Vec::new());
        follow(
            &connections.clients,
            "1",
            &target("apps", "deployments"),
            "u1",
            &|event| {
                sent.lock().unwrap().push(event);
                true
            },
        )
        .await;
        sent.into_inner().unwrap()
    }

    fn going(updated: i64) -> (u16, Value) {
        (
            200,
            deployment(
                json!({ "replicas": 2 }),
                json!({ "observedGeneration": 2, "replicas": 2, "updatedReplicas": updated, "availableReplicas": 2 }),
            ),
        )
    }

    fn refused(code: u16, message: &str) -> (u16, Value) {
        (
            code,
            json!({ "kind": "Status", "status": "Failure", "message": message, "reason": "x", "code": code }),
        )
    }

    fn ended(outcome: Outcome, text: &str, first: bool) -> WaitEvent {
        WaitEvent::End {
            outcome,
            text: text.to_owned(),
            first,
        }
    }

    #[tokio::test(start_paused = true)]
    async fn keeps_reading_until_finished_and_sends_the_result_once() {
        assert_eq!(
            events(vec![going(1), going(1), refused(503, "busy"), going(2)]).await,
            vec![
                WaitEvent::Waiting {
                    text: "1 of 2 updated".to_owned()
                },
                WaitEvent::Waiting {
                    text: "Could not read it just now. Trying again.".to_owned()
                },
                ended(Outcome::Done, "Up to date: 2 of 2 available", false),
            ]
        );
        // Already finished when waiting started.
        assert_eq!(
            events(vec![going(2)]).await,
            vec![ended(Outcome::Done, "Up to date: 2 of 2 available", true)]
        );
    }

    #[tokio::test(start_paused = true)]
    async fn tells_disappeared_recreated_and_unreadable_apart_when_ending() {
        assert_eq!(
            events(vec![
                going(1),
                refused(404, "deployments.apps \"web\" not found")
            ])
            .await[1],
            ended(Outcome::Gone, "", false)
        );
        let mut other = going(2);
        other.1["metadata"]["uid"] = json!("u2");
        assert_eq!(
            events(vec![other]).await,
            vec![ended(Outcome::Replaced, "", false)]
        );
        // When there is no permission, do not retry.
        let sent = events(vec![refused(403, "forbidden")]).await;
        assert!(
            matches!(&sent[..], [WaitEvent::End { outcome: Outcome::Unreadable, text, first: false }] if text.contains("forbidden")),
            "{sent:?}"
        );
        // A 404 where the kind itself does not exist is not called "disappeared".
        let sent = events(vec![refused(404, "the server could not find it")]).await;
        assert!(
            matches!(
                sent.last(),
                Some(WaitEvent::End {
                    outcome: Outcome::Unreadable,
                    ..
                })
            ),
            "{sent:?}"
        );
        // If the no-response state continues, report it instead of waiting forever.
        let start = Instant::now();
        let sent = events(vec![refused(503, "busy")]).await;
        assert_eq!(sent.len(), 2, "{sent:?}");
        assert!(matches!(
            sent[1],
            WaitEvent::End {
                outcome: Outcome::Unreadable,
                ..
            }
        ));
        assert!(start.elapsed() >= GIVE_UP);
    }

    #[test]
    fn disconnect_reports_the_end_and_removes_it_and_stopping_sends_nothing() {
        for cut in [true, false] {
            // Building a Client needs an async runtime.
            let connections = tauri::async_runtime::block_on(async { connections(vec![going(1)]) });
            let sent = Arc::new(Mutex::new(Vec::new()));
            let log = sent.clone();
            let id = start(
                &connections,
                "1",
                target("apps", "deployments"),
                "u1".to_owned(),
                move |event| {
                    log.lock().unwrap().push(event);
                    true
                },
            )
            .unwrap();
            if cut {
                crate::disconnect(&connections, "1");
            } else {
                connections.works.finish(id);
            }
            let ends = sent
                .lock()
                .unwrap()
                .iter()
                .filter(|event| matches!(event, WaitEvent::End { .. }))
                .count();
            assert_eq!(ends, usize::from(cut));
        }
    }
}
