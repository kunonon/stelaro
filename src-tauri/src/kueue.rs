//! Reads the order of Kueue's pending queue. The visibility API has only subresources and does not
//! appear among the listable kinds, so it cannot be read by the other read paths (read_objects,
//! read_object). The preferred version from /apis is used.

use kube::Client;
use serde::Serialize;
use serde_json::Value;
use tauri::State;

use crate::Connections;
use crate::cluster;
use crate::operations::expecting;
use crate::read::ReadOutcome;

const GROUP: &str = "visibility.kueue.x-k8s.io";
/// Number of pending entries read at once. The order beyond this is unknown, and the UI says so.
const LIMIT: u32 = 1000;

#[derive(Serialize, Debug, PartialEq)]
pub struct PendingWorkload {
    name: String,
    /// Position in the LocalQueue. Counts from 0 (the UI adds 1 to show it).
    position: u64,
}

#[derive(Serialize, Debug, PartialEq)]
pub struct PendingWorkloads {
    items: Vec<PendingWorkload>,
}

/// Order of the Workloads waiting for quota in a LocalQueue. It only reads, so it can be used while
/// readonly.
#[tauri::command]
pub async fn kueue_pending_workloads(
    connections: State<'_, Connections>,
    connection_id: String,
    namespace: String,
    local_queue: String,
) -> Result<ReadOutcome<PendingWorkloads>, String> {
    let client = connections.client(&connection_id)?;
    pending(&client, &namespace, &local_queue).await
}

async fn pending(
    client: &Client,
    namespace: &str,
    local_queue: &str,
) -> Result<ReadOutcome<PendingWorkloads>, String> {
    // A "/" or ".." in a name would point elsewhere, so refuse before sending a request.
    let namespace = cluster::path_segment(namespace)?;
    let local_queue = cluster::path_segment(local_queue)?;
    let group = get(client, format!("/apis/{GROUP}")).await?;
    let version = match group {
        Ok(group) => group["preferredVersion"]["version"]
            .as_str()
            .unwrap_or_default()
            .to_owned(),
        Err((code, error)) => {
            let error = match code {
                Some(404) => "the cluster does not serve the Kueue visibility API".to_owned(),
                _ => error,
            };
            return Ok(ReadOutcome::of(Err::<Value, _>((code, error)), items));
        }
    };
    let version = cluster::path_segment(&version)?;
    let path = format!(
        "/apis/{GROUP}/{version}/namespaces/{namespace}/localqueues/{local_queue}/pendingworkloads?limit={LIMIT}"
    );
    Ok(ReadOutcome::of(get(client, path).await?, items))
}

/// 404 means there is no API or LocalQueue, so it is not a failure in the Operation Log.
async fn get(
    client: &Client,
    path: String,
) -> Result<Result<Value, (Option<u16>, String)>, String> {
    let request = http::Request::get(path)
        .body(Vec::new())
        .map_err(|error| error.to_string())?;
    Ok(cluster::within_code(expecting(
        404,
        "not found",
        client.request::<Value>(request),
    ))
    .await)
}

fn items(summary: Value) -> PendingWorkloads {
    let items = summary["items"]
        .as_array()
        .into_iter()
        .flatten()
        .filter_map(|item| {
            Some(PendingWorkload {
                name: item["metadata"]["name"].as_str()?.to_owned(),
                position: item["positionInLocalQueue"].as_u64()?,
            })
        })
        .collect();
    PendingWorkloads { items }
}

#[cfg(test)]
mod tests {
    use std::sync::{Arc, Mutex};
    use std::task::{Context, Poll};

    use serde_json::json;
    use tower_service::Service;

    use super::*;
    use crate::operations::BoxError;

    type Answer = fn(&str) -> Result<Value, u16>;

    /// An API server that decides the answer from the URL and records the URLs received.
    #[derive(Clone)]
    struct Server(Answer, Arc<Mutex<Vec<String>>>);

    impl Service<http::Request<kube::client::Body>> for Server {
        type Response = http::Response<kube::client::Body>;
        type Error = BoxError;
        type Future = std::future::Ready<Result<Self::Response, BoxError>>;

        fn poll_ready(&mut self, _: &mut Context<'_>) -> Poll<Result<(), BoxError>> {
            Poll::Ready(Ok(()))
        }

        fn call(&mut self, request: http::Request<kube::client::Body>) -> Self::Future {
            let uri = request.uri().to_string();
            self.1.lock().unwrap().push(uri.clone());
            let (code, body) = match (self.0)(&uri) {
                Ok(body) => (200, body),
                Err(code) => (
                    code,
                    json!({
                        "kind": "Status", "status": "Failure", "code": code,
                        "message": "no"
                    }),
                ),
            };
            std::future::ready(Ok(http::Response::builder()
                .status(code)
                .body(kube::client::Body::from(body.to_string().into_bytes()))
                .unwrap()))
        }
    }

    fn read(
        answer: Answer,
        local_queue: &str,
    ) -> (Result<ReadOutcome<PendingWorkloads>, String>, Vec<String>) {
        let requests = Arc::new(Mutex::new(Vec::new()));
        let read = tauri::async_runtime::block_on(async {
            let client = Client::new(Server(answer, requests.clone()), "default");
            pending(&client, "shop", local_queue).await
        });
        let requests = requests.lock().unwrap().clone();
        (read, requests)
    }

    #[test]
    fn reads_the_order_with_the_preferred_version_and_omits_entries_without_name_or_order() {
        let (read, requests) = read(
            |uri| {
                Ok(match uri {
                    "/apis/visibility.kueue.x-k8s.io" => {
                        json!({"preferredVersion": {"version": "v1beta2"}})
                    }
                    _ => json!({"items": [
                        {"metadata": {"name": "job-load-1"}, "positionInLocalQueue": 2},
                        {"metadata": {}, "positionInLocalQueue": 3},
                    ]}),
                })
            },
            "team-a",
        );
        let Ok(ReadOutcome::Read { value, .. }) = read else {
            panic!("{read:?}");
        };
        assert_eq!(
            value.items,
            [PendingWorkload {
                name: "job-load-1".to_owned(),
                position: 2
            }]
        );
        assert_eq!(
            requests[1],
            "/apis/visibility.kueue.x-k8s.io/v1beta2/namespaces/shop/localqueues/team-a/pendingworkloads?limit=1000"
        );
    }

    #[test]
    fn refuses_with_a_reason_showing_the_api_is_missing_and_returns_the_reason_if_unreadable() {
        let (missing, requests) = read(|_| Err(404), "team-a");
        assert_eq!(
            missing,
            Ok(ReadOutcome::Refused {
                code: Some(404),
                error: "the cluster does not serve the Kueue visibility API".to_owned(),
                retryable: false,
            })
        );
        assert_eq!(requests.len(), 1);
        let (denied, _) = read(
            |uri| match uri {
                "/apis/visibility.kueue.x-k8s.io" => {
                    Ok(json!({"preferredVersion": {"version": "v1beta1"}}))
                }
                _ => Err(403),
            },
            "team-a",
        );
        assert!(
            matches!(
                denied,
                Ok(ReadOutcome::Refused {
                    code: Some(403),
                    ..
                })
            ),
            "{denied:?}"
        );
    }

    #[test]
    fn refuses_names_pointing_elsewhere_without_sending_a_request() {
        let (read, requests) = read(|_| Ok(json!({})), "../secrets");
        assert!(read.is_err(), "{read:?}");
        assert!(requests.is_empty());
    }
}
