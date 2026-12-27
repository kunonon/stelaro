//! Pod eviction. Deletes a Pod while honoring PodDisruptionBudgets. Only the API server decides
//! whether to allow it. A rejected request is also sent only once (the UI decides whether to
//! retry).

use kube::api::{DeleteParams, EvictParams, Preconditions};
use kube::core::Request;
use tauri::State;

use crate::Connections;
use crate::change::{ChangeOutcome, ChangeTarget, delete_through, mark_batch};
use crate::cluster::{collection_path, path_segment};
use crate::operations::{Batch, Purpose};

/// Evicts one Pod. Does not send if the connection cannot write to the destination. If it is
/// already gone it counts as done, and nothing is sent to a different recreated Pod (same as
/// delete_object).
#[tauri::command]
pub(crate) async fn evict_pod(
    connections: State<'_, Connections>,
    connection_id: String,
    target: ChangeTarget,
    batch: Option<Batch>,
) -> Result<ChangeOutcome, String> {
    evict_with(&connections, &connection_id, &target, batch.as_ref()).await
}

async fn evict_with(
    connections: &Connections,
    connection_id: &str,
    target: &ChangeTarget,
    batch: Option<&Batch>,
) -> Result<ChangeOutcome, String> {
    let mut request = evict_request(target)?;
    mark_batch(&mut request, batch);
    let client = connections.writable_client(connection_id, &target.destination())?;
    delete_through(&client, target, request, Purpose::Evict).await
}

fn evict_request(target: &ChangeTarget) -> Result<http::Request<Vec<u8>>, String> {
    target.check_uid()?;
    let resource = target.resource();
    let namespace = resource.namespace.as_deref();
    if (resource.group.as_str(), resource.plural.as_str()) != ("", "pods") || namespace.is_none() {
        return Err("only a pod can be evicted".to_owned());
    }
    let pods = collection_path("", &resource.version, "pods", namespace)?;
    let params = EvictParams {
        delete_options: Some(DeleteParams {
            preconditions: Some(Preconditions {
                uid: Some(target.uid().to_owned()),
                resource_version: None,
            }),
            ..DeleteParams::default()
        }),
        ..EvictParams::default()
    };
    Request::new(pods)
        .evict(path_segment(&resource.name)?, &params)
        .map_err(|error| error.to_string())
}

#[cfg(test)]
mod tests {
    use std::sync::{Arc, Mutex};
    use std::task::{Context, Poll};

    use kube::Client;
    use kube::client::Body;
    use serde_json::{Value, json};
    use tower_layer::Layer;
    use tower_service::Service;

    use super::*;
    use crate::operations::{BoxError, Operation, OperationLog, Recorder};

    /// A fake API server that returns status to the eviction (POST) and a Pod with uid-2 to the
    /// re-read (GET).
    #[derive(Clone)]
    struct Server {
        status: (u16, Value),
        received: Arc<Mutex<Vec<(String, Value)>>>,
    }

    impl Service<http::Request<Body>> for Server {
        type Response = http::Response<Body>;
        type Error = BoxError;
        type Future = futures::future::BoxFuture<'static, Result<Self::Response, BoxError>>;

        fn poll_ready(&mut self, _: &mut Context<'_>) -> Poll<Result<(), BoxError>> {
            Poll::Ready(Ok(()))
        }

        fn call(&mut self, request: http::Request<Body>) -> Self::Future {
            let server = self.clone();
            Box::pin(async move {
                let line = format!("{} {}", request.method(), request.uri());
                let (code, answer) = match *request.method() {
                    http::Method::GET => (200, json!({ "metadata": { "uid": "uid-2" } })),
                    _ => server.status,
                };
                let body = request.into_body().collect_bytes().await?;
                let body = serde_json::from_slice(&body).unwrap_or_default();
                server.received.lock().unwrap().push((line, body));
                Ok(http::Response::builder()
                    .status(code)
                    .body(Body::from(answer.to_string().into_bytes()))
                    .unwrap())
            })
        }
    }

    fn target(extra: Value) -> ChangeTarget {
        let mut target = json!({
            "group": "", "version": "v1", "plural": "pods",
            "namespace": "shop", "name": "web-1", "uid": "uid-1"
        });
        let extra = extra.as_object().unwrap().clone();
        target.as_object_mut().unwrap().extend(extra);
        serde_json::from_value(target).unwrap()
    }

    fn refusal(code: u16, message: &str, details: Value) -> (u16, Value) {
        let status = json!({
            "kind": "Status", "apiVersion": "v1", "status": "Failure",
            "message": message, "code": code, "details": details
        });
        (code, status)
    }

    type Evicted = (
        Result<ChangeOutcome, String>,
        Vec<(String, Value)>,
        Vec<Operation>,
    );

    /// Sends an eviction to a server that answers with status, and returns the result, the requests
    /// received and the Operation Log.
    async fn evicted(status: (u16, Value), target: ChangeTarget, read_only: bool) -> Evicted {
        let server = Server {
            status,
            received: Arc::default(),
        };
        let log = Arc::new(OperationLog::default());
        let url = "https://k3s:6443".parse().unwrap();
        let recorder = Recorder::new(log.clone(), "stelaro-dev", &url);
        let connections = Connections::default();
        // As in production, put the Recorder on kube's Client.
        let client = Client::new(recorder.layer(server.clone()), "default");
        connections.insert("1", client, read_only);
        let batch = serde_json::from_value(json!({ "id": "b1", "label": "Drain worker-1" }));
        let outcome = evict_with(&connections, "1", &target, Some(&batch.unwrap())).await;
        let received = server.received.lock().unwrap().clone();
        (outcome, received, log.entries())
    }

    #[tokio::test]
    async fn eviction_is_sent_to_eviction_with_a_uid_check_and_records_kind_and_batch() {
        let done = (201, json!({ "kind": "Status", "status": "Success" }));
        let (outcome, received, log) = evicted(done, target(json!({})), false).await;
        assert!(
            matches!(outcome, Ok(ChangeOutcome::Done { .. })),
            "{outcome:?}"
        );
        let [(line, body)] = received.try_into().unwrap();
        assert_eq!(
            line.trim_end_matches('?'),
            "POST /api/v1/namespaces/shop/pods/web-1/eviction"
        );
        assert_eq!(body["metadata"], json!({ "name": "web-1" }));
        assert_eq!(
            body["deleteOptions"]["preconditions"],
            json!({ "uid": "uid-1" })
        );
        let [entry] = log.try_into().unwrap();
        assert_eq!(entry.purpose, Some(Purpose::Evict));
        assert_eq!(entry.batch.unwrap().label, "Drain worker-1");
    }

    #[tokio::test]
    async fn when_rejected_by_a_pdb_returns_the_structured_reason_without_retrying() {
        let message = "Cannot evict pod as it would violate the pod's disruption budget.";
        let needs = "The disruption budget web needs 2 healthy pods and has 2 currently";
        let causes = json!({ "causes": [{ "reason": "DisruptionBudget", "message": needs }] });
        let refused = refusal(429, message, causes);
        let (outcome, received, _) = evicted(refused, target(json!({})), false).await;
        assert_eq!(
            serde_json::to_value(outcome.unwrap()).unwrap(),
            json!({
                "kind": "rejected", "code": 429, "error": message, "conflict": false,
                "replaced": false, "changed": false,
                "causes": [{ "reason": "DisruptionBudget", "field": "", "message": needs }]
            })
        );
        assert_eq!(received.len(), 1);
    }

    #[tokio::test]
    async fn an_already_gone_pod_counts_as_done_and_a_recreated_one_is_reported_as_recreated() {
        let gone = refusal(
            404,
            "pods \"web-1\" not found",
            json!({ "name": "web-1", "kind": "pods" }),
        );
        let (outcome, _, log) = evicted(gone, target(json!({})), false).await;
        assert!(
            matches!(outcome, Ok(ChangeOutcome::Done { .. })),
            "{outcome:?}"
        );
        assert_eq!(log[0].expected.as_deref(), Some("already gone"));

        let other = refusal(409, "the UID in the precondition does not match", json!({}));
        let (outcome, _, _) = evicted(other, target(json!({})), false).await;
        assert!(
            matches!(outcome, Ok(ChangeOutcome::Rejected { replaced: true, .. })),
            "{outcome:?}"
        );
    }

    #[tokio::test]
    async fn sends_nothing_to_unwritable_connections_targets_without_uid_or_non_pods() {
        for (extra, read_only) in [
            (json!({}), true),
            (json!({ "uid": "" }), false),
            (json!({ "group": "apps", "plural": "deployments" }), false),
            (json!({ "plural": "nodes", "namespace": null }), false),
            (json!({ "namespace": null }), false),
            (json!({ "name": "../web" }), false),
        ] {
            let done = (201, json!({}));
            let (outcome, received, _) = evicted(done, target(extra.clone()), read_only).await;
            assert!(outcome.is_err(), "{extra}: {outcome:?}");
            assert!(received.is_empty(), "{extra}");
        }
    }

    // Actually connects to the development cluster (the k3s of compose). Changes only inside its
    // own namespace and deletes it at the end.
    #[tokio::test]
    #[ignore = "requires the development cluster"]
    async fn development_cluster_tells_allowed_rejected_and_multiple_pdb_eviction_failures_apart() {
        use futures::FutureExt;

        let (client, _) = crate::cluster::connect(
            &crate::cluster::KubeconfigSource::Default,
            crate::cluster::DEV_CONTEXT,
            &Arc::default(),
        )
        .await
        .unwrap();
        let connections = Connections::default();
        connections.insert("1", client.clone(), false);
        let namespace = format!("idea-b-evict-{}", std::process::id());
        let create = async |manifest: Value| {
            let mode = crate::cluster::ApplyMode::Create;
            match crate::cluster::apply(&client, &manifest, mode, false, None, |_| Ok(())).await {
                Ok(ChangeOutcome::Done { object, .. }) => object,
                other => panic!("{other:?}"),
            }
        };
        let get = async |path: String| {
            let request = http::Request::get(path).body(Vec::new()).unwrap();
            client.request::<Value>(request).await
        };
        let space = create(json!({
            "apiVersion": "v1", "kind": "Namespace", "metadata": { "name": namespace }
        }))
        .await;

        let checked = std::panic::AssertUnwindSafe(async {
            let within = &namespace;
            // One Pod per app. One PodDisruptionBudget for blocked, two for twice.
            let mut uids = std::collections::HashMap::new();
            for app in ["free", "blocked", "twice"] {
                let pod = create(json!({
                    "apiVersion": "v1", "kind": "Pod",
                    "metadata": { "name": app, "namespace": within, "labels": { "app": app } },
                    "spec": {
                        "terminationGracePeriodSeconds": 1,
                        "containers": [{
                            "name": "app", "image": "busybox:1.36", "imagePullPolicy": "IfNotPresent",
                            "command": ["sleep", "3600"]
                        }]
                    }
                }))
                .await;
                uids.insert(app, pod["metadata"]["uid"].as_str().unwrap().to_owned());
            }
            for (name, app) in [("one", "blocked"), ("first", "twice"), ("second", "twice")] {
                create(json!({
                    "apiVersion": "policy/v1", "kind": "PodDisruptionBudget",
                    "metadata": { "name": name, "namespace": within },
                    "spec": { "minAvailable": 1, "selector": { "matchLabels": { "app": app } } }
                }))
                .await;
            }
            // Wait until they start running and have been counted. A Pending Pod is evicted without
            // checking PodDisruptionBudgets.
            let budgets = format!("/apis/policy/v1/namespaces/{within}/poddisruptionbudgets");
            let mut ready = false;
            for _ in 0..60 {
                let pods = get(format!("/api/v1/namespaces/{within}/pods")).await.unwrap();
                let counted = get(budgets.clone()).await.unwrap();
                let running = pods["items"].as_array().unwrap().iter().all(|pod| {
                    pod["status"]["containerStatuses"][0]["ready"] == json!(true)
                });
                // With multiple PodDisruptionBudgets matching one Pod, only one of them may be
                // recounted.
                let healthy = counted["items"].as_array().unwrap().iter().any(|budget| {
                    budget["metadata"]["name"] == "one"
                        && budget["status"]["currentHealthy"] == json!(1)
                });
                ready = running && healthy;
                if ready {
                    break;
                }
                tokio::time::sleep(std::time::Duration::from_secs(1)).await;
            }
            assert!(ready, "the Pod does not start running");

            let evict = async |app: &str, uid: &str| {
                let target = ChangeTarget::pod(within, app, uid);
                evict_with(&connections, "1", &target, None).await.unwrap()
            };
            let other = "00000000-0000-0000-0000-000000000000";
            let replaced = evict("free", other).await;
            assert!(
                matches!(
                    replaced,
                    ChangeOutcome::Rejected { code: 409, replaced: true, .. }
                ),
                "{replaced:?}"
            );
            let done = evict("free", &uids["free"]).await;
            assert!(matches!(done, ChangeOutcome::Done { .. }), "{done:?}");

            let refused = serde_json::to_value(evict("blocked", &uids["blocked"]).await).unwrap();
            assert_eq!(refused["code"], 429, "{refused}");
            assert_eq!(refused["causes"][0]["reason"], "DisruptionBudget", "{refused}");
            let twice = serde_json::to_value(evict("twice", &uids["twice"]).await).unwrap();
            assert_eq!(twice["code"], 500, "{twice}");
            // The message the UI (MULTIPLE_BUDGETS in src/domain/eviction.ts) recognizes.
            assert!(
                twice["error"].as_str().unwrap().contains("more than one PodDisruptionBudget"),
                "{twice}"
            );
            for app in ["blocked", "twice"] {
                let pod = get(format!("/api/v1/namespaces/{within}/pods/{app}")).await.unwrap();
                assert_eq!(pod["metadata"]["deletionTimestamp"], Value::Null);
            }
        })
        .catch_unwind()
        .await;

        let space = target(json!({
            "plural": "namespaces", "namespace": null, "name": namespace,
            "uid": space["metadata"]["uid"]
        }));
        let removed = crate::change::clean_up(&client, &space).await;
        if let Err(panic) = checked {
            std::panic::resume_unwind(panic);
        }
        assert!(
            matches!(removed, Ok(ChangeOutcome::Done { .. })),
            "{removed:?}"
        );
    }
}
