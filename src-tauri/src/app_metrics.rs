//! Reads metrics. A Pod's /metrics goes through the port-forward tunnel, and Prometheus and
//! dcgm-exporter are read through the API server proxy. All of them only read, so they can be used
//! while readonly.

use k8s_openapi::api::core::v1::{Pod, Service};
use kube::{Client, Resource};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use tauri::{State, Url};

use crate::Connections;
use crate::cluster::{path_segment, within_code};
use crate::exposition::{Exposition, Sample, parse};
use crate::operations::{Batch, Purpose, grouped};
use crate::pod_http::{Answer, PodPort, get_from_pod, read_body, redirect_target};
use crate::read::ReadOutcome;

/// Size of the body and number of values read at a time.
const BODY_LIMIT: usize = 4 * 1024 * 1024;
const SAMPLE_LIMIT: usize = 10_000;
const ACCEPT: &str = "text/plain;version=0.0.4,*/*;q=0.1";

/// A failure that the target app answered with. Sending it again gives the same result, so do not
/// retry.
fn answered<T>(error: String) -> ReadOutcome<T> {
    ReadOutcome::Refused {
        code: None,
        error,
        retryable: false,
    }
}

#[derive(Serialize, Debug, PartialEq)]
pub(crate) struct AppMetrics {
    samples: Vec<Sample>,
    truncated: bool,
}

/// Sends one GET to a port of one Pod and reads the response in the Prometheus format.
#[tauri::command]
#[allow(clippy::too_many_arguments)]
pub(crate) async fn pod_app_metrics(
    connections: State<'_, Connections>,
    connection_id: String,
    namespace: String,
    pod: String,
    uid: String,
    port: u16,
    path: String,
    batch: Batch,
) -> Result<ReadOutcome<AppMetrics>, String> {
    let client = grouped(
        connections.client(&connection_id)?,
        Purpose::PortForward,
        batch,
    );
    let to = PodPort {
        namespace: &namespace,
        pod: &pod,
        uid: &uid,
        port,
    };
    let host = format!("localhost:{port}");
    Ok(
        match get_from_pod(&client, &to, &host, &path, ACCEPT, BODY_LIMIT).await {
            Ok(answer) => app_metrics(answer),
            // A target that expects TLS either returns an alert that is not HTTP or closes
            // silently.
            Err(error) if error.contains("invalid HTTP") => answered(format!(
                "the port did not answer in HTTP; it may expect HTTPS, which cannot be read here ({error})"
            )),
            Err(error) => answered(error),
        },
    )
}

fn app_metrics(answer: Answer) -> ReadOutcome<AppMetrics> {
    let status = answer.status;
    if status != 200 {
        let text = String::from_utf8_lossy(&answer.body);
        return answered(match status {
            401 | 403 => {
                format!(
                    "the app asked for authentication (HTTP {status}); no credentials are sent to pods"
                )
            }
            400 if text.contains("HTTPS") => {
                "the port expects HTTPS, which cannot be read here".to_owned()
            }
            300..=399 => {
                let to = redirect_target(&answer.headers)
                    .unwrap_or_else(|| "an unknown address".to_owned());
                format!("the app answered HTTP {status}, a redirect to {to}, which is not followed")
            }
            _ => format!("the app answered HTTP {status}"),
        });
    }
    let Exposition { samples, truncated } = exposition(&answer);
    if samples.is_empty() && !answer.body.trim_ascii().is_empty() {
        return answered("the answer is not in the Prometheus text format".to_owned());
    }
    ReadOutcome::of(Ok(()), |()| AppMetrics { samples, truncated })
}

/// Reads the response body. If it was cut off at the size limit, the unfinished last line is not
/// used.
fn exposition(answer: &Answer) -> Exposition {
    let text = String::from_utf8_lossy(&answer.body);
    if !answer.truncated {
        return parse(&text, SAMPLE_LIMIT);
    }
    let whole = text.rfind('\n').map_or("", |end| &text[..end]);
    Exposition {
        truncated: true,
        ..parse(whole, SAMPLE_LIMIT)
    }
}

/// Sends a GET through the API server proxy. Failures are split into those the API server rejected
/// (code and reason) and those the target answered. A code is not attached to what the target
/// answered (so that it is not confused with a 403 that is remembered and not resent).
async fn proxied(client: &Client, path: String, accept: &str) -> Result<Answer, ReadOutcome<()>> {
    let request = http::Request::get(path)
        .header(http::header::ACCEPT, accept)
        .body(kube::client::Body::empty())
        .map_err(|error| answered(error.to_string()))?;
    let answer = within_code(async {
        let (parts, body) = client.send(request).await?.into_parts();
        let (body, truncated) = read_body(body, BODY_LIMIT).await?;
        Ok(Answer {
            status: parts.status.as_u16(),
            headers: parts.headers,
            body,
            truncated,
            head_after: Default::default(),
        })
    })
    .await
    .map_err(|failure| ReadOutcome::of(Err::<(), _>(failure), |()| ()))?;
    if answer.status < 300 {
        return Ok(answer);
    }
    let status: Value = serde_json::from_slice(&answer.body).unwrap_or_default();
    if status["kind"] == "Status" && status["apiVersion"] == "v1" {
        let message = status["message"].as_str().unwrap_or_default().to_owned();
        return Err(ReadOutcome::of(
            Err::<(), _>((Some(answer.status), message)),
            |()| (),
        ));
    }
    Err(answered(match answer.status {
        401 | 403 => format!(
            "it asked for authentication (HTTP {}); no credentials are sent to it",
            answer.status
        ),
        // Prometheus returns the reason as JSON.
        code => match status["error"].as_str() {
            Some(reason) => format!("it answered HTTP {code}: {reason}"),
            None => format!("it answered HTTP {code}"),
        },
    }))
}

/// Turns a proxy failure into a result of another value type.
fn refused<T>(outcome: ReadOutcome<()>) -> ReadOutcome<T> {
    match outcome {
        ReadOutcome::Refused {
            code,
            error,
            retryable,
        } => ReadOutcome::Refused {
            code,
            error,
            retryable,
        },
        ReadOutcome::Read { .. } => answered("no reason was given".to_owned()),
    }
}

/// Port of the Prometheus Service to query.
#[derive(Deserialize)]
pub(crate) struct PrometheusService {
    namespace: String,
    name: String,
    port: u16,
    https: bool,
}

/// UNIX time in seconds, and the interval (seconds).
#[derive(Deserialize)]
pub(crate) struct Range {
    start: u64,
    end: u64,
    step: u64,
}

#[derive(Serialize, Debug, PartialEq)]
pub(crate) struct PrometheusSeries {
    /// The query_range result as is (a list of metric and values pairs).
    series: Value,
}

/// Sends one range query to Prometheus through the Service proxy.
#[tauri::command]
pub(crate) async fn prometheus_range(
    connections: State<'_, Connections>,
    connection_id: String,
    service: PrometheusService,
    query: String,
    range: Range,
) -> Result<ReadOutcome<PrometheusSeries>, String> {
    let path = range_path(&service, &query, &range)?;
    let client = connections.client(&connection_id)?;
    Ok(match proxied(&client, path, "application/json").await {
        Ok(answer) => series(&answer),
        Err(refusal) => refused(refusal),
    })
}

fn range_path(service: &PrometheusService, query: &str, range: &Range) -> Result<String, String> {
    let scheme = if service.https { "https:" } else { "" };
    let mut url = Url::parse("http://api").map_err(|error| error.to_string())?;
    url.query_pairs_mut()
        .append_pair("query", query)
        .append_pair("start", &range.start.to_string())
        .append_pair("end", &range.end.to_string())
        .append_pair("step", &range.step.to_string());
    Ok(format!(
        "{}/{scheme}{}:{}/proxy/api/v1/query_range?{}",
        Service::url_path(&(), Some(path_segment(&service.namespace)?)),
        path_segment(&service.name)?,
        service.port,
        url.query().unwrap_or_default(),
    ))
}

fn series(answer: &Answer) -> ReadOutcome<PrometheusSeries> {
    if answer.truncated {
        return answered(format!(
            "the answer was larger than {} MiB",
            BODY_LIMIT / 1024 / 1024
        ));
    }
    let mut body: Value = serde_json::from_slice(&answer.body).unwrap_or_default();
    match body.pointer_mut("/data/result").map(Value::take) {
        Some(series @ Value::Array(_)) if body["status"] == "success" => {
            ReadOutcome::of(Ok(()), |()| PrometheusSeries { series })
        }
        _ => answered("the answer is not from the Prometheus API".to_owned()),
    }
}

/// Values for one GPU (with MIG, one of its partitions). A value the exporter does not provide is
/// None. Memory is in MiB.
#[derive(Serialize, Debug, Default, PartialEq)]
pub(crate) struct Gpu {
    gpu: String,
    /// MIG partition number. Empty if there is none.
    instance: String,
    model: String,
    container: String,
    utilization: Option<f64>,
    used: Option<f64>,
    free: Option<f64>,
}

#[derive(Serialize, Debug, PartialEq)]
pub(crate) struct GpuUsage {
    /// Whether there was at least one utilization or memory metric.
    found: bool,
    /// Whether the metrics carried which Pod they belong to.
    mapped: bool,
    gpus: Vec<Gpu>,
}

/// The Pod whose values to see.
#[derive(Deserialize)]
pub(crate) struct PodName {
    namespace: String,
    name: String,
}

/// Reads /metrics of a dcgm-exporter Pod through the proxy and returns only the GPUs of the owner's
/// Pods (those of other Pods are not passed to the UI).
#[tauri::command]
pub(crate) async fn gpu_usage(
    connections: State<'_, Connections>,
    connection_id: String,
    exporter: PodName,
    port: u16,
    owner: PodName,
) -> Result<ReadOutcome<GpuUsage>, String> {
    let path = format!(
        "{}/{}:{port}/proxy/metrics",
        Pod::url_path(&(), Some(path_segment(&exporter.namespace)?)),
        path_segment(&exporter.name)?
    );
    let client = connections.client(&connection_id)?;
    Ok(match proxied(&client, path, ACCEPT).await {
        Ok(answer) => ReadOutcome::of(Ok(()), |()| {
            gpus_of(&exposition(&answer).samples, &owner.namespace, &owner.name)
        }),
        Err(refusal) => refused(refusal),
    })
}

fn gpus_of(samples: &[Sample], namespace: &str, pod: &str) -> GpuUsage {
    const UTILIZATION: [&str; 2] = ["DCGM_FI_DEV_GPU_UTIL", "DCGM_FI_PROF_GR_ENGINE_ACTIVE"];
    const USED: &str = "DCGM_FI_DEV_FB_USED";
    const FREE: &str = "DCGM_FI_DEV_FB_FREE";
    let mut usage = GpuUsage {
        found: false,
        mapped: false,
        gpus: Vec::new(),
    };
    for sample in samples {
        let name = sample.name.as_str();
        if !UTILIZATION.contains(&name) && name != USED && name != FREE {
            continue;
        }
        usage.found = true;
        // Older versions of the exporter write it like pod_name.
        let label = |keys: [&str; 2]| {
            keys.iter()
                .find_map(|key| sample.labels.iter().find(|(name, _)| name == key))
                .map_or("", |(_, value)| value.as_str())
        };
        let owner = label(["pod", "pod_name"]);
        usage.mapped |= !owner.is_empty();
        if owner != pod || label(["namespace", "pod_namespace"]) != namespace {
            continue;
        }
        let gpu = label(["gpu", "gpu"]);
        let instance = label(["GPU_I_ID", "GPU_I_ID"]);
        let container = label(["container", "container_name"]);
        let known = usage.gpus.iter().position(|entry| {
            (
                entry.gpu.as_str(),
                entry.instance.as_str(),
                entry.container.as_str(),
            ) == (gpu, instance, container)
        });
        let at = known.unwrap_or_else(|| {
            usage.gpus.push(Gpu {
                gpu: gpu.to_owned(),
                instance: instance.to_owned(),
                model: label(["modelName", "modelName"]).to_owned(),
                container: container.to_owned(),
                ..Gpu::default()
            });
            usage.gpus.len() - 1
        });
        let value = sample
            .value
            .parse::<f64>()
            .ok()
            .filter(|value| value.is_finite() && *value >= 0.0);
        let entry = &mut usage.gpus[at];
        match name {
            USED => entry.used = value,
            FREE => entry.free = value,
            // The one reported as a ratio from 0 to 1 is used only when there is no GPU_UTIL (MIG
            // and the like).
            name if name == UTILIZATION[1] => {
                entry.utilization = entry.utilization.or(value.map(|ratio| ratio * 100.0));
            }
            _ => entry.utilization = value.or(entry.utilization),
        }
    }
    usage
}

#[cfg(test)]
mod tests {
    use std::sync::{Arc, Mutex};
    use std::task::{Context, Poll};

    use serde_json::json;
    use tower_layer::Layer;
    use tower_service::Service as TowerService;

    use super::*;
    use crate::operations::{BoxError, OperationLog, Recorder};

    /// An API server that returns the same response to every request and records the URLs it
    /// receives.
    #[derive(Clone)]
    struct Server(u16, String, Arc<Mutex<Vec<String>>>);

    impl TowerService<http::Request<kube::client::Body>> for Server {
        type Response = http::Response<kube::client::Body>;
        type Error = BoxError;
        type Future = std::future::Ready<Result<Self::Response, BoxError>>;

        fn poll_ready(&mut self, _: &mut Context<'_>) -> Poll<Result<(), BoxError>> {
            Poll::Ready(Ok(()))
        }

        fn call(&mut self, request: http::Request<kube::client::Body>) -> Self::Future {
            self.2.lock().unwrap().push(request.uri().to_string());
            std::future::ready(Ok(http::Response::builder()
                .status(self.0)
                .body(kube::client::Body::from(self.1.clone().into_bytes()))
                .unwrap()))
        }
    }

    fn proxy(status: u16, body: &str) -> Result<Answer, ReadOutcome<()>> {
        tauri::async_runtime::block_on(async {
            let client = Client::new(Server(status, body.to_owned(), Arc::default()), "default");
            proxied(
                &client,
                "/api/v1/namespaces/m/services/p:9090/proxy/".into(),
                "*/*",
            )
            .await
        })
    }

    fn reason<T>(outcome: ReadOutcome<T>) -> (Option<u16>, String, bool) {
        match outcome {
            ReadOutcome::Refused {
                code,
                error,
                retryable,
            } => (code, error, retryable),
            ReadOutcome::Read { .. } => panic!("was read"),
        }
    }

    fn answer(status: u16, body: &str) -> Answer {
        Answer {
            status,
            headers: http::HeaderMap::new(),
            body: body.as_bytes().to_vec(),
            truncated: false,
            head_after: Default::default(),
        }
    }

    #[test]
    fn reads_values_from_the_app_response_and_turns_an_unreadable_response_into_a_reason() {
        match app_metrics(answer(200, "up 1\n")) {
            ReadOutcome::Read { value, .. } => {
                assert_eq!((value.samples.len(), value.truncated), (1, false));
            }
            other => panic!("{other:?}"),
        }
        assert!(matches!(
            app_metrics(answer(200, "\n")),
            ReadOutcome::Read { .. }
        ));
        for (status, body, expected) in [
            (200, "<html>", "not in the Prometheus text format"),
            (401, "", "asked for authentication (HTTP 401)"),
            (
                400,
                "Client sent an HTTP request to an HTTPS server.",
                "expects HTTPS",
            ),
            (
                302,
                "",
                "a redirect to an unknown address, which is not followed",
            ),
            (404, "no", "answered HTTP 404"),
        ] {
            let (code, error, retryable) = reason(app_metrics(answer(status, body)));
            assert!(error.contains(expected), "{error}");
            assert_eq!((code, retryable), (None, false));
        }
    }

    #[test]
    fn a_response_cut_off_by_size_drops_the_partial_line_and_reports_the_truncation() {
        let cut = Answer {
            truncated: true,
            ..answer(200, "a 1\nb 12")
        };
        let found = exposition(&cut);
        assert_eq!((found.samples.len(), found.truncated), (1, true));
    }

    #[test]
    fn splits_proxy_failures_into_api_server_ones_and_target_ones() {
        let forbidden = json!({
            "kind": "Status", "apiVersion": "v1", "code": 403,
            "message": "services \"p\" is forbidden"
        });
        assert_eq!(
            reason(proxy(403, &forbidden.to_string()).unwrap_err()),
            (Some(403), "services \"p\" is forbidden".into(), false)
        );
        let (code, error, _) = reason(proxy(401, "Unauthorized").unwrap_err());
        assert_eq!(code, None);
        assert!(error.contains("asked for authentication (HTTP 401)"));
        let bad = r#"{"status":"error","errorType":"bad_data","error":"parse error"}"#;
        assert_eq!(
            reason(proxy(400, bad).unwrap_err()).1,
            "it answered HTTP 400: parse error"
        );
        assert_eq!(proxy(200, "ok").unwrap().body, b"ok");
    }

    #[test]
    fn a_401_from_beyond_the_proxy_does_not_expire_the_connection_auth() {
        let seen: Arc<Mutex<Vec<u16>>> = Arc::default();
        let into = seen.clone();
        let recorder = Recorder::new(
            Arc::new(OperationLog::default()),
            "dev",
            &"http://api".parse().unwrap(),
        )
        .with_status(Some(Arc::new(move |status| {
            into.lock().unwrap().push(status)
        })));
        tauri::async_runtime::block_on(async {
            for path in [
                "/api/v1/namespaces/m/services/p:9090/proxy/api/v1/query_range",
                "/api/v1/namespaces/m/services/p",
            ] {
                let server = Server(401, String::new(), Arc::default());
                let client = Client::new(recorder.layer(server), "default");
                let request = http::Request::get(path)
                    .body(kube::client::Body::empty())
                    .unwrap();
                client.send(request).await.unwrap();
            }
        });
        assert_eq!(*seen.lock().unwrap(), [401]);
    }

    #[test]
    fn builds_the_range_query_url_and_extracts_the_series_from_the_response() {
        let service = |name: &str| PrometheusService {
            namespace: "monitoring".into(),
            name: name.into(),
            port: 9090,
            https: true,
        };
        let range = Range {
            start: 10,
            end: 20,
            step: 5,
        };
        assert_eq!(
            range_path(&service("prom"), "up{a=\"b&c\"}", &range).unwrap(),
            "/api/v1/namespaces/monitoring/services/https:prom:9090/proxy/api/v1/query_range?query=up%7Ba%3D%22b%26c%22%7D&start=10&end=20&step=5"
        );
        assert!(range_path(&service("a/b"), "up", &range).is_err());

        let body = json!({
            "status": "success",
            "data": { "resultType": "matrix", "result": [{ "metric": {}, "values": [[10, "1"]] }] }
        });
        match series(&answer(200, &body.to_string())) {
            ReadOutcome::Read { value, .. } => {
                assert_eq!(value.series[0]["values"][0][1], "1");
            }
            other => panic!("{other:?}"),
        }
        assert!(
            reason(series(&answer(200, "<html>")))
                .1
                .contains("not from the Prometheus API")
        );
    }

    #[test]
    fn returns_only_the_gpus_of_its_own_pods_grouped() {
        let text = concat!(
            "DCGM_FI_DEV_GPU_UTIL{gpu=\"0\",modelName=\"A100\",container=\"c\",namespace=\"ml\",pod=\"train\"} 87\n",
            "DCGM_FI_DEV_FB_USED{gpu=\"0\",modelName=\"A100\",container=\"c\",namespace=\"ml\",pod=\"train\"} 100\n",
            "DCGM_FI_DEV_FB_FREE{gpu=\"0\",modelName=\"A100\",container=\"c\",namespace=\"ml\",pod=\"train\"} 300\n",
            "DCGM_FI_PROF_GR_ENGINE_ACTIVE{gpu=\"0\",container=\"c\",namespace=\"ml\",pod=\"train\"} 0.5\n",
            "DCGM_FI_PROF_GR_ENGINE_ACTIVE{gpu=\"1\",GPU_I_ID=\"3\",container=\"c\",namespace=\"ml\",pod=\"train\"} 0.25\n",
            "DCGM_FI_DEV_GPU_UTIL{gpu=\"2\",container=\"c\",namespace=\"other\",pod=\"train\"} 5\n",
        );
        let usage = gpus_of(&parse(text, 100).samples, "ml", "train");
        assert!(usage.found && usage.mapped);
        assert_eq!(usage.gpus.len(), 2);
        assert_eq!(usage.gpus[0].utilization, Some(87.0));
        assert_eq!(
            (usage.gpus[0].used, usage.gpus[0].free),
            (Some(100.0), Some(300.0))
        );
        assert_eq!(
            (usage.gpus[1].instance.as_str(), usage.gpus[1].utilization),
            ("3", Some(25.0))
        );

        let plain = parse("DCGM_FI_DEV_GPU_UTIL{gpu=\"0\"} 1\n", 10).samples;
        let usage = gpus_of(&plain, "ml", "train");
        assert!(usage.found && !usage.mapped && usage.gpus.is_empty());
    }
}
