//! Checks whether a subresource (such as pods/resize) exists on the API server. The kind lists
//! (listKinds, listApiResources) are for laying out in tables, so they return without subresources.

use http::Request;
use k8s_openapi::apimachinery::pkg::apis::meta::v1::APIResourceList;
use kube::Client;
use tauri::State;

use crate::Connections;
use crate::cluster::{group_version_path, within_code};

/// Whether name (`pods/resize`) exists in the group and version (`v1` or `<group>/<version>`).
/// When it could not be read, it does not answer "no" but returns the reason. It only reads, so it
/// can be used in read-only mode too.
#[tauri::command]
pub(crate) async fn has_subresource(
    connections: State<'_, Connections>,
    connection_id: String,
    group_version: String,
    name: String,
) -> Result<bool, String> {
    serves(&connections.client(&connection_id)?, &group_version, &name).await
}

async fn serves(client: &Client, group_version: &str, name: &str) -> Result<bool, String> {
    let request = Request::get(group_version_path(group_version)?)
        .body(Vec::new())
        .map_err(|error| error.to_string())?;
    let list = within_code(client.request::<APIResourceList>(request))
        .await
        .map_err(|(_, reason)| reason)?;
    Ok(list.resources.iter().any(|resource| resource.name == name))
}

#[cfg(test)]
mod tests {
    use std::convert::Infallible;
    use std::future::{Ready, ready};
    use std::sync::Arc;
    use std::task::{Context, Poll};
    use std::time::Duration;

    use kube::client::Body;
    use serde_json::{Value, json};
    use tower_service::Service;

    use super::*;
    use crate::change::{Change, ChangeOutcome, ChangeTarget, change_with};

    /// Answers every request with the same code and body.
    #[derive(Clone)]
    struct Server(u16, Value);

    impl Service<Request<Body>> for Server {
        type Response = http::Response<Body>;
        type Error = Infallible;
        type Future = Ready<Result<Self::Response, Infallible>>;

        fn poll_ready(&mut self, _: &mut Context<'_>) -> Poll<Result<(), Infallible>> {
            Poll::Ready(Ok(()))
        }

        fn call(&mut self, _: Request<Body>) -> Self::Future {
            let body = Body::from(self.1.to_string().into_bytes());
            ready(Ok(http::Response::builder()
                .status(self.0)
                .body(body)
                .unwrap()))
        }
    }

    #[tokio::test]
    async fn answers_whether_the_subresource_exists_and_returns_a_reason_when_unreadable() {
        let resource = |name: &str| json!({ "name": name, "singularName": "", "namespaced": true, "kind": "Pod", "verbs": [] });
        let list = Client::new(
            Server(
                200,
                json!({
                    "kind": "APIResourceList", "groupVersion": "v1",
                    "resources": [resource("pods"), resource("pods/log")]
                }),
            ),
            "default",
        );
        assert_eq!(serves(&list, "v1", "pods/log").await, Ok(true));
        assert_eq!(serves(&list, "v1", "pods/resize").await, Ok(false));
        assert!(serves(&list, "../v1", "pods/log").await.is_err());

        let refused = Client::new(
            Server(
                403,
                json!({ "kind": "Status", "status": "Failure", "code": 403, "message": "not allowed" }),
            ),
            "default",
        );
        let reason = serves(&refused, "v1", "pods/resize").await.unwrap_err();
        assert!(reason.contains("not allowed"), "{reason}");
    }

    // Actually connects to the development cluster (the compose k3s). Changes only within its own
    // namespace, and deletes it at the end.
    #[tokio::test]
    #[ignore = "requires the development cluster"]
    async fn on_the_dev_cluster_resizes_a_running_pod_and_is_rejected_on_recreate_or_qos_change() {
        use crate::cluster::{ApplyMode, DEV_CONTEXT, KubeconfigSource, apply, connect};
        use futures::FutureExt;

        let (client, _) = connect(&KubeconfigSource::Default, DEV_CONTEXT, &Arc::default())
            .await
            .unwrap();
        assert_eq!(serves(&client, "v1", "pods/resize").await, Ok(true));
        let connections = Connections::default();
        connections.insert("1", client.clone(), false);
        connections.insert("2", client.clone(), true);
        let namespace = format!("idea-b-resize-{}", std::process::id());
        let create = async |manifest: Value| match apply(
            &client,
            &manifest,
            ApplyMode::Create,
            false,
            None,
            |_| Ok(()),
        )
        .await
        {
            Ok(ChangeOutcome::Done { object, .. }) => object,
            other => panic!("{other:?}"),
        };
        create(json!({
            "apiVersion": "v1", "kind": "Namespace", "metadata": { "name": namespace }
        }))
        .await;

        let checked = std::panic::AssertUnwindSafe(async {
            let created = create(json!({
                "apiVersion": "v1", "kind": "Pod",
                "metadata": { "name": "web", "namespace": namespace },
                "spec": {
                    "terminationGracePeriodSeconds": 0,
                    "containers": [{
                        "name": "app", "image": "busybox:1.36", "command": ["sleep", "3600"],
                        "resources": {
                            "requests": { "cpu": "20m", "memory": "16Mi" },
                            "limits": { "cpu": "100m", "memory": "32Mi" }
                        }
                    }]
                }
            }))
            .await;
            let uid = created["metadata"]["uid"].as_str().unwrap();
            let target = |uid: &str| -> ChangeTarget {
                serde_json::from_value(json!({
                    "group": "", "version": "v1", "plural": "pods",
                    "namespace": namespace, "name": "web", "uid": uid
                }))
                .unwrap()
            };
            // The form the UI (resizeChange in src/domain/pod-resize.ts) sends.
            let resize = |resources: Value| -> Change {
                serde_json::from_value(json!({
                    "subresource": "resize", "purpose": "patch",
                    "patch": { "type": "strategic", "body": {
                        "spec": { "containers": [{ "name": "app", "resources": resources }] }
                    } }
                }))
                .unwrap()
            };
            let now = async || -> Value {
                let path = format!("/api/v1/namespaces/{namespace}/pods/web");
                let request = Request::get(path).body(Vec::new()).unwrap();
                client.request(request).await.unwrap()
            };
            let status = "/status/containerStatuses/0";
            let mut running = false;
            for _ in 0..60 {
                running = now()
                    .await
                    .pointer(&format!("{status}/state/running"))
                    .is_some();
                if running {
                    break;
                }
                tokio::time::sleep(Duration::from_secs(1)).await;
            }
            assert!(running, "does not start running");

            let up =
                || resize(json!({ "requests": { "cpu": "30m" }, "limits": { "cpu": "150m" } }));
            // Another object's uid is rejected, and it is recognized as recreated.
            let other = "00000000-0000-0000-0000-000000000000";
            let refused = change_with(&connections, "1", &target(other), &up()).await;
            assert!(
                matches!(refused, Ok(ChangeOutcome::Rejected { replaced: true, .. })),
                "{refused:?}"
            );
            // Not sent on a read-only connection.
            assert!(
                change_with(&connections, "2", &target(uid), &up())
                    .await
                    .is_err()
            );
            // Values that change the QoS class are rejected (making requests and limits equal gives
            // Guaranteed).
            let guaranteed = resize(json!({ "requests": { "cpu": "100m", "memory": "32Mi" } }));
            let refused = change_with(&connections, "1", &target(uid), &guaranteed).await;
            match refused {
                Ok(ChangeOutcome::Rejected {
                    code: 422,
                    replaced: false,
                    error,
                    ..
                }) => {
                    assert!(error.contains("QOS") || error.contains("QoS"), "{error}");
                }
                other => panic!("{other:?}"),
            }
            assert_eq!(
                now().await["spec"]["containers"][0]["resources"]["limits"]["cpu"],
                "100m"
            );

            // With values that pass, the effective values change too without restarting the
            // container.
            let sent = change_with(&connections, "1", &target(uid), &up()).await;
            assert!(matches!(sent, Ok(ChangeOutcome::Done { .. })), "{sent:?}");
            let mut applied = Value::Null;
            for _ in 0..60 {
                let pod = now().await;
                applied = pod.pointer(status).cloned().unwrap_or_default();
                if applied["resources"]["limits"]["cpu"] == "150m" {
                    break;
                }
                tokio::time::sleep(Duration::from_secs(1)).await;
            }
            assert_eq!(applied["resources"]["limits"]["cpu"], "150m");
            assert_eq!(applied["resources"]["requests"]["cpu"], "30m");
            assert_eq!(applied["resources"]["limits"]["memory"], "32Mi");
            assert_eq!(applied["restartCount"], 0);
        })
        .catch_unwind()
        .await;

        let request = Request::delete(format!("/api/v1/namespaces/{namespace}"))
            .body(Vec::new())
            .unwrap();
        client.request::<Value>(request).await.unwrap();
        checked.unwrap();
    }
}
