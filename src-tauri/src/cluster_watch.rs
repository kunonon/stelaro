//! Watches hidden tabs. At intervals of about 60 seconds, reads only the kinds that decide the
//! state of map rows (workloads and Pods) and passes them to the UI. The UI decides which are
//! failing by the same rules as the map (cluster-map.ts). When it can no longer read, it sends the
//! reason and stops.

use std::sync::Mutex;
use std::time::Duration;

use serde::Serialize;
use serde_json::Value;
use tauri::State;
use tauri::ipc::Channel;

use crate::map::{self, KindRefusal, MapFailure};
use crate::waiting::signed_out;
use crate::work::Needs;
use crate::{ConnectionTable, Connections, client_of};

const INTERVAL: Duration = Duration::from_secs(60);
/// Upper limit on requests per minute. On a cluster where one read exceeds this, the interval is
/// lengthened.
const REQUESTS_PER_MINUTE: usize = 20;
/// Number of items per page in cluster.rs.
const PAGE_SIZE: usize = 500;

/// Kinds needed to decide failures.
const WATCHED: [&str; 7] = [
    "Deployment",
    "StatefulSet",
    "DaemonSet",
    "ReplicaSet",
    "Job",
    "CronJob",
    "Pod",
];
/// Kinds the map reads but the watch does not. API groups are not read, so Argo CD, Gateway API and
/// HPA are not read either.
const SKIPPED: [&str; 5] = [
    "Service",
    "Ingress",
    "NetworkPolicy",
    "EndpointSlice",
    map::API_GROUPS,
];
const NAMESPACE: &str = "Namespace";

#[derive(Serialize, Clone, Debug, PartialEq)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum WatchEvent {
    /// Read. When some kinds could not be read, they go into failed, as in the map.
    Read { map: Value },
    /// Nothing could be read this time. Wait a while and read again.
    Failed { error: String },
    /// Stopped. Nothing is sent after this. sign_in means authentication expired.
    #[serde(rename_all = "camelCase")]
    Stopped { error: String, sign_in: bool },
}

/// Starts a watch and returns the ID used to stop it (stop_watch). It only reads, so it continues
/// even when made Read-only. If a namespace is passed, reads only inside it.
#[tauri::command]
pub fn watch_cluster(
    connections: State<'_, Connections>,
    connection_id: String,
    namespace: Option<String>,
    on_event: Channel<WatchEvent>,
) -> Result<u64, String> {
    /// Dropping it stops the reading.
    struct Watching(tauri::async_runtime::JoinHandle<()>);
    impl Drop for Watching {
        fn drop(&mut self) {
            self.0.abort();
        }
    }
    let clients = connections.clients.clone();
    let works = connections.works.clone();
    let owner = connection_id.clone();
    connections.register(&connection_id, Needs::Connection, |id| {
        let watching = Watching(tauri::async_runtime::spawn(async move {
            follow(&clients, &owner, namespace.as_deref(), &|event| {
                on_event.send(event).is_ok()
            })
            .await;
            works.finish(id);
        }));
        Box::new(move |_| {
            drop(watching);
            Box::pin(async {})
        })
    })
}

async fn follow(
    clients: &Mutex<ConnectionTable>,
    connection_id: &str,
    namespace: Option<&str>,
    send: &(dyn Fn(WatchEvent) -> bool + Sync),
) {
    // Kinds that are not read are kept from being requested by the same path as refused kinds. When
    // reading only one namespace, also read Namespace to check that it exists.
    let skipped = SKIPPED
        .into_iter()
        .chain(namespace.is_none().then_some(NAMESPACE));
    let mut refused: Vec<KindRefusal> = skipped
        .map(|kind| KindRefusal {
            kind: kind.to_owned(),
            reason: String::new(),
        })
        .collect();
    loop {
        let Ok(client) = client_of(clients, connection_id) else {
            return;
        };
        let items = Mutex::new(Vec::new());
        let read = map::cluster_map(
            &client,
            namespace,
            &refused,
            &|steps| {
                *items.lock().unwrap() = steps
                    .iter()
                    .filter(|step| WATCHED.contains(&step.name.as_str()))
                    .map(|step| step.items)
                    .collect();
            },
            None,
        )
        .await;
        let event = match read {
            Err(error) => WatchEvent::Stopped {
                error,
                sign_in: false,
            },
            Ok(map) if map.missing => WatchEvent::Stopped {
                error: format!("Namespace {} was not found", namespace.unwrap_or_default()),
                sign_in: false,
            },
            Ok(mut map) => {
                map.failed
                    .retain(|failure| WATCHED.contains(&failure.kind.as_str()));
                // A refused kind is not requested again until asked (by restarting the watch or
                // reconnecting).
                for failure in map.failed.iter().filter(|failure| failure.refused) {
                    if !refused.iter().any(|known| known.kind == failure.kind) {
                        refused.push(KindRefusal {
                            kind: failure.kind.clone(),
                            reason: failure.reason.clone(),
                        });
                    }
                }
                let lost = nothing_read(&map.failed);
                if lost.is_some() && signed_out(clients, connection_id) {
                    WatchEvent::Stopped {
                        error: String::new(),
                        sign_in: true,
                    }
                } else if let Some(error) = lost {
                    if map.failed.iter().all(|failure| failure.refused) {
                        WatchEvent::Stopped {
                            error,
                            sign_in: false,
                        }
                    } else {
                        WatchEvent::Failed { error }
                    }
                } else {
                    match serde_json::to_value(&map) {
                        Ok(map) => WatchEvent::Read { map },
                        Err(error) => WatchEvent::Failed {
                            error: error.to_string(),
                        },
                    }
                }
            }
        };
        let over = matches!(event, WatchEvent::Stopped { .. });
        if !send(event) || over {
            return;
        }
        let items = items.into_inner().unwrap();
        tokio::time::sleep(wait_after(&items)).await;
    }
}

/// Why nothing at all could be read. None if even one kind was read.
fn nothing_read(failed: &[MapFailure]) -> Option<String> {
    let whole: Vec<&MapFailure> = failed.iter().filter(|failure| !failure.partial).collect();
    // Show the reason for this time's failure (such as a communication failure) before that of
    // refused kinds.
    let first = whole
        .iter()
        .find(|failure| !failure.refused)
        .or(whole.first())?;
    (whole.len() == WATCHED.len()).then(|| format!("{}: {}", first.kind, first.reason))
}

/// How long to wait before the next read. items is the number of items read per kind.
fn wait_after(items: &[usize]) -> Duration {
    let requests: usize = items
        .iter()
        .map(|count| count.div_ceil(PAGE_SIZE).max(1))
        .sum();
    INTERVAL * requests.div_ceil(REQUESTS_PER_MINUTE).max(1) as u32
}

#[cfg(test)]
mod tests {
    use std::sync::Arc;
    use std::task::{Context, Poll};

    use serde_json::json;

    use super::*;

    /// An API server that returns empty tables for lists and refuses only the requests refuse
    /// decides on. Records the paths received.
    #[derive(Clone)]
    struct Lists {
        paths: Arc<Mutex<Vec<String>>>,
        refuse: fn(&str, usize) -> Option<u16>,
    }

    impl tower_service::Service<http::Request<kube::client::Body>> for Lists {
        type Response = http::Response<kube::client::Body>;
        type Error = std::convert::Infallible;
        type Future = std::future::Ready<Result<Self::Response, Self::Error>>;

        fn poll_ready(&mut self, _: &mut Context<'_>) -> Poll<Result<(), Self::Error>> {
            Poll::Ready(Ok(()))
        }

        fn call(&mut self, request: http::Request<kube::client::Body>) -> Self::Future {
            let path = request.uri().path().to_owned();
            let mut paths = self.paths.lock().unwrap();
            let before = paths.iter().filter(|seen| **seen == path).count();
            paths.push(path.clone());
            let (code, body) = match (self.refuse)(&path, before) {
                Some(code) => (
                    code,
                    json!({ "kind": "Status", "status": "Failure", "message": "no", "reason": "x", "code": code }),
                ),
                None if path == "/api/v1/namespaces/shop" => {
                    (200, json!({ "metadata": { "name": "shop", "uid": "n1" } }))
                }
                None => (
                    200,
                    json!({ "metadata": {}, "items": [], "columnDefinitions": [], "rows": [] }),
                ),
            };
            std::future::ready(Ok(http::Response::builder()
                .status(code)
                .body(kube::client::Body::from(body.to_string().into_bytes()))
                .unwrap()))
        }
    }

    /// Watches until something has been sent `reads` times or it stops. Returns what was sent and
    /// the request paths.
    async fn watched(
        namespace: Option<&str>,
        reads: usize,
        refuse: fn(&str, usize) -> Option<u16>,
    ) -> (Vec<WatchEvent>, Vec<String>) {
        let connections = Connections::default();
        let paths = Arc::new(Mutex::new(Vec::new()));
        let service = Lists {
            paths: paths.clone(),
            refuse,
        };
        connections.insert("1", kube::Client::new(service, "default"), true);
        let sent = Mutex::new(Vec::new());
        follow(&connections.clients, "1", namespace, &|event| {
            let mut sent = sent.lock().unwrap();
            sent.push(event);
            sent.len() < reads
        })
        .await;
        let paths = paths.lock().unwrap().clone();
        (sent.into_inner().unwrap(), paths)
    }

    #[tokio::test(start_paused = true)]
    async fn reads_only_the_7_kinds_that_decide_failures_every_60_seconds() {
        let start = tokio::time::Instant::now();
        let (sent, mut paths) = watched(None, 2, |_, _| None).await;
        assert!(
            sent.iter().all(
                |event| matches!(event, WatchEvent::Read { map } if map["failed"] == json!([]))
            ),
            "{sent:?}"
        );
        assert_eq!(start.elapsed().as_secs(), 60);
        assert_eq!(paths.len(), 14, "{paths:?}");
        paths.sort();
        paths.dedup();
        assert_eq!(
            paths,
            [
                "/api/v1/pods",
                "/apis/apps/v1/daemonsets",
                "/apis/apps/v1/deployments",
                "/apis/apps/v1/replicasets",
                "/apis/apps/v1/statefulsets",
                "/apis/batch/v1/cronjobs",
                "/apis/batch/v1/jobs",
            ]
        );
    }

    #[tokio::test(start_paused = true)]
    async fn does_not_re_read_refused_kinds_and_stops_with_a_reason_when_all_are_refused() {
        let (sent, paths) = watched(Some("shop"), 2, |path, _| {
            path.ends_with("/jobs").then_some(403)
        })
        .await;
        assert_eq!(sent.len(), 2);
        assert!(
            matches!(&sent[1], WatchEvent::Read { map } if map["failed"][0]["kind"] == "Job"),
            "{sent:?}"
        );
        assert_eq!(
            paths.iter().filter(|path| path.ends_with("/jobs")).count(),
            1
        );
        assert!(paths.iter().all(|path| path.contains("/namespaces/shop")));

        let (sent, _) = watched(None, 5, |_, _| Some(403)).await;
        assert!(
            matches!(&sent[..], [WatchEvent::Stopped { sign_in: false, error }] if error.contains("no")),
            "{sent:?}"
        );
        let (sent, _) = watched(Some("shop"), 5, |_, _| Some(404)).await;
        assert_eq!(
            sent,
            vec![WatchEvent::Stopped {
                error: "Namespace shop was not found".to_owned(),
                sign_in: false
            }]
        );
    }

    #[tokio::test(start_paused = true)]
    async fn does_not_stop_on_communication_failures_and_re_reads_after_a_wait() {
        let (sent, _) = watched(None, 2, |_, before| (before == 0).then_some(503)).await;
        assert!(
            matches!(
                &sent[..],
                [WatchEvent::Failed { .. }, WatchEvent::Read { .. }]
            ),
            "{sent:?}"
        );
    }

    #[test]
    fn on_large_clusters_lengthens_the_interval_to_stay_within_20_requests_per_minute() {
        assert_eq!(wait_after(&[0; 7]), INTERVAL);
        assert_eq!(wait_after(&[5_000, 0, 0, 0, 0, 0, 0]), INTERVAL);
        assert_eq!(wait_after(&[5_000, 5_000, 0, 0, 0, 0, 0]), INTERVAL * 2);
    }
}
