//! The layer that waits and retries reads only.
//! The default kube retry retries 429, 503 and 504 without looking at the method. It applies to
//! writes too, so they could be sent even after switching to Read-only. So kube's retry is turned
//! off (build_client), and only reads that are known to be safe to deliver once are retried here.
//! Receiving a 429 is reported outward for both reads and writes. A 429 on Pod eviction, however,
//! means the PodDisruptionBudget does not allow it rather than congestion, so it is not reported.

use std::future::{Future, poll_fn};
use std::pin::Pin;
use std::sync::Arc;
use std::task::{Context, Poll};
use std::time::Duration;

use http::header::RETRY_AFTER;
use http::{Method, Request, Response, StatusCode};
use kube::client::Body;
use tokio::sync::Mutex;
use tokio::time::Instant;
use tower_layer::Layer;
use tower_service::Service;

use crate::operations::{BoxError, runs_in_pod};

// The count and first interval are the same as kube's defaults.
const MAX_RETRIES: u32 = 15;
const FIRST_DELAY: Duration = Duration::from_millis(5);

// The time after which retrying is given up when an aggregated API is down.
const SOON_LIMIT: Duration = Duration::from_secs(2);

/// The function called each time a 429 is received.
pub(crate) type ThrottleFn = Arc<dyn Fn() + Send + Sync>;

/// The layer placed innermost (just outside the kube layer, inside the auth layer).
#[derive(Clone)]
pub(crate) struct RetryReads {
    pub on_throttled: ThrottleFn,
    /// If waiting would exceed this from the first send, returns the received response without
    /// retrying.
    /// It is shorter than the request timeout so that the reason the API server returned (the 429
    /// message and so on) is not hidden behind the timeout message.
    pub limit: Duration,
}

impl<S> Layer<S> for RetryReads {
    type Service = Retrying<S>;

    fn layer(&self, inner: S) -> Retrying<S> {
        Retrying {
            inner: Arc::new(Mutex::new(inner)),
            retry: self.clone(),
        }
    }
}

pub(crate) struct Retrying<S> {
    /// The kube service cannot be cloned. It is shared so it can be called again after waiting, and
    /// locked only while obtaining the response future.
    inner: Arc<Mutex<S>>,
    retry: RetryReads,
}

/// A copy of the request if it may be retried. exec and attach are GET, but the command in the
/// container could run twice, so they are excluded.
fn repeat(request: &Request<Body>) -> Option<Request<Body>> {
    if request.method() != Method::GET || runs_in_pod(request.uri().path()) {
        return None;
    }
    let mut copy = Request::new(request.body().try_clone()?);
    *copy.uri_mut() = request.uri().clone();
    *copy.version_mut() = request.version();
    *copy.headers_mut() = request.headers().clone();
    *copy.extensions_mut() = request.extensions().clone();
    Some(copy)
}

/// Whether this is a read that should not wait long on 503 and 504 while an aggregated API is down:
/// the version list of a group (/apis/<group>/<version>) and usage (metrics.k8s.io). Waiting on one
/// group that is down would hold up the whole kind list and the sections shown based on it. Both
/// show the reason when they cannot be read and can be re-read later.
fn gives_up_soon(path: &str) -> bool {
    // An API server behind a proxy has another path in front.
    path.split_once("/apis/").is_some_and(|(_, rest)| {
        rest.trim_end_matches('/').split('/').count() == 2 || rest.starts_with("metrics.k8s.io/")
    })
}

/// The wait the response asked for. A date-form Retry-After is not read (the API server returns
/// seconds).
fn retry_after<B>(response: &Response<B>) -> Option<Duration> {
    let seconds = response.headers().get(RETRY_AFTER)?.to_str().ok()?;
    seconds.trim().parse().ok().map(Duration::from_secs)
}

impl<S, B> Service<Request<Body>> for Retrying<S>
where
    S: Service<Request<Body>, Response = Response<B>> + Send + 'static,
    S::Future: Send + 'static,
    S::Error: Into<BoxError>,
    B: Send + 'static,
{
    type Response = Response<B>;
    type Error = BoxError;
    type Future = Pin<Box<dyn Future<Output = Result<Response<B>, BoxError>> + Send>>;

    fn poll_ready(&mut self, _: &mut Context<'_>) -> Poll<Result<(), BoxError>> {
        // The inner readiness is awaited inside call on each send.
        Poll::Ready(Ok(()))
    }

    fn call(&mut self, mut request: Request<Body>) -> Self::Future {
        let inner = self.inner.clone();
        let RetryReads {
            on_throttled,
            limit,
        } = self.retry.clone();
        let evicting = request.uri().path().ends_with("/eviction");
        Box::pin(async move {
            let started = Instant::now();
            let soon = gives_up_soon(request.uri().path());
            // ponytail: no jitter in the interval. Add it if many requests rejected at once start
            // moving in step.
            let mut delay = FIRST_DELAY;
            let mut retries = 0;
            loop {
                let next = repeat(&request);
                let response = {
                    let mut inner = inner.lock().await;
                    poll_fn(|context| inner.poll_ready(context))
                        .await
                        .map_err(Into::into)?;
                    inner.call(request)
                };
                let response = response.await.map_err(Into::into)?;
                let status = response.status();
                if status == StatusCode::TOO_MANY_REQUESTS && !evicting {
                    on_throttled();
                }
                let busy = matches!(
                    status,
                    StatusCode::TOO_MANY_REQUESTS
                        | StatusCode::SERVICE_UNAVAILABLE
                        | StatusCode::GATEWAY_TIMEOUT
                );
                let limit = if soon && status != StatusCode::TOO_MANY_REQUESTS {
                    limit.min(SOON_LIMIT)
                } else {
                    limit
                };
                let wait = retry_after(&response).map_or(delay, |asked| asked.max(delay));
                let Some(next) = next.filter(|_| {
                    busy && retries < MAX_RETRIES && wait <= limit.saturating_sub(started.elapsed())
                }) else {
                    return Ok(response);
                };
                drop(response);
                tokio::time::sleep(wait).await;
                delay *= 2;
                retries += 1;
                request = next;
            }
        })
    }
}

#[cfg(test)]
mod tests {
    use std::sync::Mutex as StdMutex;
    use std::sync::atomic::{AtomicUsize, Ordering};

    use super::*;

    const LIMIT: Duration = Duration::from_secs(25);

    /// Returns the predetermined responses in order, and keeps returning the last one once they run
    /// out. Records arrival times.
    struct Busy {
        answers: Vec<(u16, Option<&'static str>)>,
        calls: Arc<StdMutex<Vec<Instant>>>,
    }

    impl Service<Request<Body>> for Busy {
        type Response = Response<&'static str>;
        type Error = BoxError;
        type Future = std::future::Ready<Result<Self::Response, BoxError>>;

        fn poll_ready(&mut self, _: &mut Context<'_>) -> Poll<Result<(), BoxError>> {
            Poll::Ready(Ok(()))
        }

        fn call(&mut self, _: Request<Body>) -> Self::Future {
            let mut calls = self.calls.lock().unwrap();
            let at = calls.len().min(self.answers.len() - 1);
            calls.push(Instant::now());
            let (code, after) = self.answers[at];
            let mut response = Response::builder().status(code);
            if let Some(after) = after {
                response = response.header(RETRY_AFTER, after);
            }
            std::future::ready(Ok(response.body("answer").unwrap()))
        }
    }

    /// Sends one request. Returns the last status code, the arrival times (elapsed from the start)
    /// and the number of 429 reports.
    async fn send(
        method: Method,
        path: &str,
        answers: Vec<(u16, Option<&'static str>)>,
    ) -> (u16, Vec<Duration>, usize) {
        let calls = Arc::new(StdMutex::new(Vec::new()));
        let throttled = Arc::new(AtomicUsize::new(0));
        let counted = throttled.clone();
        let retry = RetryReads {
            on_throttled: Arc::new(move || {
                counted.fetch_add(1, Ordering::SeqCst);
            }),
            limit: LIMIT,
        };
        let mut service = retry.layer(Busy {
            answers,
            calls: calls.clone(),
        });
        let request = Request::builder()
            .method(method)
            .uri(path)
            .body(Body::empty())
            .unwrap();
        let started = Instant::now();
        let status = service.call(request).await.unwrap().status().as_u16();
        let calls = calls.lock().unwrap();
        (
            status,
            calls.iter().map(|at| at.duration_since(started)).collect(),
            throttled.load(Ordering::SeqCst),
        )
    }

    const PODS: &str = "/api/v1/namespaces/shop/pods";

    #[tokio::test(start_paused = true)]
    async fn writes_exec_and_attach_are_sent_only_once_even_when_busy() {
        for code in [429, 503, 504] {
            for method in [Method::POST, Method::PUT, Method::PATCH, Method::DELETE] {
                let (status, calls, throttled) =
                    send(method.clone(), PODS, vec![(code, Some("1")), (200, None)]).await;
                assert_eq!((status, calls.len()), (code, 1), "{method} {code}");
                assert_eq!(throttled, usize::from(code == 429));
            }
            for run in ["exec?command=tar", "attach"] {
                let path = format!("{PODS}/web/{run}");
                let (status, calls, _) =
                    send(Method::GET, &path, vec![(code, None), (200, None)]).await;
                assert_eq!((status, calls.len()), (code, 1), "{run} {code}");
            }
        }
    }

    #[tokio::test]
    async fn a_429_for_an_eviction_refused_by_a_pdb_is_not_reported_as_busy() {
        let path = format!("{PODS}/web-1/eviction");
        let (status, calls, throttled) = send(Method::POST, &path, vec![(429, None)]).await;
        assert_eq!((status, calls.len(), throttled), (429, 1, 0));
    }

    #[tokio::test(start_paused = true)]
    async fn reads_retry_on_429_503_and_504_and_report_each_429() {
        let busy = vec![(429, None), (503, None), (504, None), (429, None)];
        let (status, calls, throttled) =
            send(Method::GET, PODS, [busy, vec![(200, None)]].concat()).await;
        assert_eq!((status, calls.len(), throttled), (200, 5, 2));
        // Other failures are not retried.
        for code in [400, 403, 500, 502] {
            let (status, calls, _) = send(Method::GET, PODS, vec![(code, None), (200, None)]).await;
            assert_eq!((status, calls.len()), (code, 1));
        }
    }

    #[tokio::test(start_paused = true)]
    async fn version_list_and_usage_of_a_down_aggregated_api_give_up_quickly() {
        for path in [
            "/apis/example.com/v1",
            "/k8s/clusters/c1/apis/example.com/v1",
            "/apis/metrics.k8s.io/v1beta1/pods",
        ] {
            let (status, calls, _) = send(Method::GET, path, vec![(503, None)]).await;
            assert_eq!(status, 503);
            assert!(calls.len() > 1, "{path}");
            assert!(*calls.last().unwrap() <= SOON_LIMIT, "{path}");
            // A 429 that is just congestion is waited for as before.
            let (_, calls, _) = send(Method::GET, path, vec![(429, None)]).await;
            assert!(*calls.last().unwrap() > SOON_LIMIT, "{path}");
        }
        let (_, calls, _) = send(Method::GET, "/apis/apps/v1/deployments", vec![(503, None)]).await;
        assert!(*calls.last().unwrap() > SOON_LIMIT);
    }

    #[tokio::test(start_paused = true)]
    async fn waits_as_long_as_retry_after_says_or_uses_own_interval_when_unreadable() {
        let (_, calls, _) = send(
            Method::GET,
            PODS,
            vec![(429, Some("3")), (429, Some("soon")), (200, None)],
        )
        .await;
        assert_eq!(calls[1], Duration::from_secs(3));
        assert!(
            calls[2] - calls[1] < Duration::from_millis(20),
            "{:?}",
            calls[2]
        );
    }

    #[tokio::test(start_paused = true)]
    async fn returns_the_received_reason_without_waiting_when_it_would_exceed_the_limit() {
        for after in ["26", "18446744073709551615"] {
            let (status, calls, _) = send(Method::GET, PODS, vec![(429, Some(after))]).await;
            assert_eq!((status, calls), (429, vec![Duration::ZERO]), "{after}");
        }
        // Even if rejected continuously, it finishes within the limit.
        let (status, calls, throttled) = send(Method::GET, PODS, vec![(429, None)]).await;
        assert_eq!(status, 429);
        assert_eq!(throttled, calls.len());
        assert!((10..=16).contains(&calls.len()), "{}", calls.len());
        assert!(*calls.last().unwrap() <= LIMIT);
    }

    // That kube's default retry is off is verified with the same layer stack as production and real
    // HTTP.
    #[cfg(unix)]
    #[tokio::test]
    async fn production_client_sends_writes_once_retries_reads_and_keeps_one_record() {
        use crate::cluster::build_client;
        use crate::operations::{OperationLog, Recorder};
        use crate::sign_in::SignIn;
        use crate::sign_in::tests::ApiServer;

        for code in [429, 503, 504] {
            let reads = AtomicUsize::new(0);
            let server = ApiServer::start(move |target| {
                if target == "GET /api" && reads.fetch_add(1, Ordering::SeqCst) >= 2 {
                    return (200, "{}".to_owned());
                }
                (code, format!(r#"{{"message":"busy","code":{code}}}"#))
            });
            let config = kube::Config::new(server.url.parse().unwrap());
            let log = Arc::new(OperationLog::default());
            let recorder = Recorder::new(log.clone(), "c", &config.cluster_url);
            let throttled = Arc::new(AtomicUsize::new(0));
            let counted = throttled.clone();
            let client = build_client(
                config,
                None,
                &recorder,
                &SignIn::new(|| {}),
                LIMIT,
                Arc::new(move || {
                    counted.fetch_add(1, Ordering::SeqCst);
                }),
                None,
            )
            .await
            .unwrap();
            let exec = format!("{PODS}/web/exec");
            let once = [
                ("POST", PODS),
                ("PUT", PODS),
                ("PATCH", PODS),
                ("DELETE", PODS),
                ("GET", exec.as_str()),
            ];
            for (method, path) in once {
                let request = Request::builder().method(method).uri(path);
                let response = client.send(request.body(Body::empty()).unwrap()).await;
                assert_eq!(response.unwrap().status(), code);
            }
            let read = Request::get("/api").body(Body::empty()).unwrap();
            assert_eq!(client.send(read).await.unwrap().status(), 200);

            let received = server.requests();
            for (method, path) in once {
                let line = format!("{method} {path} none");
                let count = received.iter().filter(|sent| **sent == line).count();
                assert_eq!(count, 1, "{line}: {received:?}");
            }
            assert_eq!(received.len(), once.len() + 3);
            assert_eq!(log.entries().len(), once.len() + 1);
            let notices = if code == 429 { once.len() + 2 } else { 0 };
            assert_eq!(throttled.load(Ordering::SeqCst), notices);
        }
    }
}
