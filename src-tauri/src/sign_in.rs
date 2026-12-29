//! A layer that keeps auth command failures from repeating in the background.
//! kube refreshes an expired token on every request and keeps no state even when it fails. While
//! list refreshes and log following continue, the auth command (which may open a sign-in page) runs
//! each time, so once it fails, or does not finish within the time limit, requests of that Client
//! are rejected without being sent. This is lifted only when the Client is rebuilt (Reconnect), or
//! when a command still running past the limit later succeeds.

use std::fmt::Display;
use std::future::{Future, poll_fn};
use std::pin::Pin;
use std::sync::Arc;
use std::task::{Context, Poll};
use std::time::Duration;

use http::header::AUTHORIZATION;
use http::{HeaderValue, Request, Response};
use kube::client::{AuthError, Body};
use tokio::sync::{Mutex, oneshot, watch};
use tokio::time::Instant;
use tower_layer::Layer;
use tower_service::Service;

use crate::auth_exec::OutputFn;
use crate::cluster::{auth_message, auth_output};
use crate::connect_failure::{Cause, auth_cause};
use crate::operations::{BoxError, Purpose, StatusFn};
use crate::retry::ThrottleFn;

type BoxFuture<T> = Pin<Box<dyn Future<Output = Result<T, BoxError>> + Send>>;

/// The reason requests are stopped. Readable as the text shown in the UI (Deref).
/// What the auth command wrote to stderr may contain secrets, so it is shown only in the UI and
/// recorded is kept in records.
#[derive(Clone, Debug, PartialEq)]
pub(crate) struct Reason {
    shown: Arc<str>,
    recorded: Arc<str>,
    /// The last part of stderr.
    output: Option<Arc<str>>,
    /// The kind of failure. None if it simply has not finished yet.
    cause: Option<Cause>,
}

impl Reason {
    fn new(recorded: String, output: Option<String>, cause: Option<Cause>) -> Self {
        let shown = match &output {
            Some(output) => format!("{recorded}: {}", short(output)).into(),
            None => recorded.as_str().into(),
        };
        Self {
            shown,
            recorded: recorded.into(),
            output: output.map(Into::into),
            cause,
        }
    }
}

impl From<String> for Reason {
    fn from(reason: String) -> Self {
        Self::new(reason, None, None)
    }
}

impl std::ops::Deref for Reason {
    type Target = str;

    fn deref(&self) -> &str {
        &self.shown
    }
}

/// The length (in characters) of stderr shown after the reason text. The reason is often near the
/// end, so the end is kept.
const SHOWN_OUTPUT_LIMIT: usize = 500;

fn short(output: &str) -> &str {
    let from = output
        .char_indices()
        .rev()
        .nth(SHOWN_OUTPUT_LIMIT - 1)
        .map_or(0, |(from, _)| from);
    &output[from..]
}

/// A failure representing that the request was rejected without being sent because the auth command
/// failed or does not finish. The text is the reason shown in the UI.
#[derive(Debug)]
pub(crate) struct SignInRequired(Reason);

impl SignInRequired {
    /// A reason that may be kept in the Operation Log.
    pub(crate) fn recorded(&self) -> &str {
        &self.0.recorded
    }

    pub(crate) fn output(&self) -> Option<&str> {
        self.0.output.as_deref()
    }

    pub(crate) fn cause(&self) -> Option<Cause> {
        self.0.cause.clone()
    }
}

impl Display for SignInRequired {
    fn fmt(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        formatter.write_str(&self.0)
    }
}

impl std::error::Error for SignInRequired {}

/// Per Client, whether requests are stopped because of an auth command failure, and why. Created
/// together with the Client and replaced together on reconnect.
pub(crate) struct SignIn {
    stopped: watch::Sender<Option<Reason>>,
    /// Called when stopped, when lifted and when the reason changes.
    on_change: Box<dyn Fn() + Send + Sync>,
    /// Tells those spacing out before resending a failed request that they may send without
    /// waiting.
    renewed: watch::Sender<()>,
}

impl SignIn {
    pub(crate) fn new(on_change: impl Fn() + Send + Sync + 'static) -> Arc<Self> {
        Arc::new(Self {
            stopped: watch::Sender::new(None),
            on_change: Box::new(on_change),
            renewed: watch::Sender::new(()),
        })
    }

    /// The mark that changes when the stop is lifted or this Client is replaced on reconnect.
    pub(crate) fn renewal(&self) -> watch::Receiver<()> {
        self.renewed.subscribe()
    }

    /// Wakes those waiting at intervals.
    pub(crate) fn renew(&self) {
        self.renewed.send_replace(());
    }

    /// The reason for stopping. None if not stopped.
    pub(crate) fn reason(&self) -> Option<Reason> {
        self.stopped.borrow().clone()
    }

    /// Replaces the reason and notifies only when it changes. The notified side reads reason, so
    /// call it after releasing the value lock.
    pub(crate) fn set(&self, reason: Option<Reason>) {
        let resolved = reason.is_none();
        let changed = self.stopped.send_if_modified(|current| {
            let changed = *current != reason;
            *current = reason;
            changed
        });
        if changed {
            (self.on_change)();
            if resolved {
                self.renew();
            }
        }
    }
}

/// Where events inside the Client (auth state, congestion) are reported to the UI side.
pub(crate) struct AuthHooks {
    /// Where the response status code is passed (the 401 mark).
    pub on_status: StatusFn,
    pub sign_in: Arc<SignIn>,
    /// Where it is reported that the API server rejected because it was busy (429).
    pub on_throttled: ThrottleFn,
    /// The ID of the connection using this Client. Attached to operation records.
    pub connection_id: String,
    /// Where the stderr of the auth command that runs when building the Client is passed.
    /// Background refreshes are not passed.
    pub on_output: Option<OutputFn>,
}

/// The source of the Authorization value. Each call is one authentication, refreshing if the token
/// has expired.
pub(crate) type Source = Box<dyn FnMut() -> BoxFuture<HeaderValue> + Send>;

/// A service placed inside the auth layer that returns the request as is. It returns the request
/// headers in the response headers.
#[derive(Clone)]
pub(crate) struct Echo;

impl Service<Request<Body>> for Echo {
    type Response = Response<()>;
    type Error = BoxError;
    type Future = std::future::Ready<Result<Response<()>, BoxError>>;

    fn poll_ready(&mut self, _: &mut Context<'_>) -> Poll<Result<(), BoxError>> {
        Poll::Ready(Ok(()))
    }

    fn call(&mut self, request: Request<Body>) -> Self::Future {
        let mut response = Response::new(());
        *response.headers_mut() = request.into_parts().0.headers;
        std::future::ready(Ok(response))
    }
}

/// Passes an empty request through the auth layer kube built from the settings
/// (ConfigExt::auth_layer) and receives only the attached Authorization value.
pub(crate) fn layer_source<L>(layer: &L) -> Source
where
    L: Layer<Echo>,
    L::Service: Service<Request<Body>, Response = Response<()>, Error = BoxError> + Send + 'static,
    <L::Service as Service<Request<Body>>>::Future: Send + 'static,
{
    let mut service = layer.layer(Echo);
    // Echo can always accept, so poll_ready is not awaited.
    Box::new(move || {
        let response = service.call(Request::new(Body::empty()));
        Box::pin(async move {
            let mut response = response.await?;
            let header = response.headers_mut().remove(AUTHORIZATION);
            header.ok_or_else(|| "the auth layer returned no credentials".into())
        })
    })
}

/// Something that runs authentication in a way that can be stopped.
#[derive(Clone)]
pub(crate) struct Authorizer {
    /// Authentication is done one at a time. If it is stopped while waiting, waiting requests are
    /// rejected without running the command.
    source: Arc<Mutex<Source>>,
    sign_in: Arc<SignIn>,
    /// The masked command placed in the failure message.
    command: Arc<str>,
    limit: Duration,
    /// The last value the command returned, and its time. Only MCP server reads reuse it.
    latest: Arc<std::sync::Mutex<Option<(Instant, HeaderValue)>>>,
}

/// How long MCP server reads reuse the value the command returned. Local tools read continuously,
/// so this keeps a command returning quickly expiring tokens (which may open a sign-in page) from
/// running on every read.
const REUSE: Duration = Duration::from_secs(60);

impl Authorizer {
    /// limit is the maximum time requests are kept waiting. It is shorter than the request timeout
    /// to tell it apart from a slow API server.
    pub(crate) fn new(
        source: Source,
        sign_in: Arc<SignIn>,
        command: &str,
        limit: Duration,
    ) -> Self {
        Self {
            source: Arc::new(Mutex::new(source)),
            sign_in,
            command: command.into(),
            limit,
            latest: Arc::default(),
        }
    }

    /// Obtains the Authorization value. If the token has expired, the command runs here.
    /// Even if the request is dropped midway, another task waits for the started command to the end
    /// so that the next request does not run it again.
    /// With reuse, a value the command returned within REUSE is used if there is one. The second
    /// value says whether it was reused.
    async fn header(&self, reuse: bool) -> Result<(HeaderValue, bool), BoxError> {
        let mut stopped = self.sign_in.stopped.subscribe();
        let mut source = tokio::select! {
            biased;
            // The value wait_for returns holds a read lock. Reading reason while holding it would
            // deadlock with set waiting to write, so release it first.
            () = async { drop(stopped.wait_for(Option::is_some).await) } => return Err(self.refusal()),
            source = self.source.clone().lock_owned() => source,
        };
        if self.sign_in.reason().is_some() {
            return Err(self.refusal());
        }
        if reuse
            && let Some((at, header)) = &*self.latest.lock().unwrap()
            && at.elapsed() < REUSE
        {
            return Ok((header.clone(), true));
        }
        let mut attempt = source();
        // If the token is valid, finish right there. A task is created only when waiting for the
        // command.
        if let Poll::Ready(result) = futures::poll!(&mut attempt) {
            return self.settle(result).map(|header| (header, false));
        }
        let (answer, answered) = oneshot::channel();
        let authorizer = self.clone();
        tokio::spawn(async move {
            let mut answer = Some(answer);
            let result = match tokio::time::timeout(authorizer.limit, &mut attempt).await {
                Ok(result) => result,
                Err(_) => {
                    authorizer.sign_in.set(Some(authorizer.unfinished()));
                    if let Some(answer) = answer.take() {
                        let _ = answer.send(Err(authorizer.refusal()));
                    }
                    // The command cannot be stopped. If it later succeeds, the stop is lifted.
                    attempt.await
                }
            };
            let result = authorizer.settle(result);
            if let Ok(header) = &result {
                *authorizer.latest.lock().unwrap() = Some((Instant::now(), header.clone()));
            }
            drop(source);
            if let Some(answer) = answer {
                let _ = answer.send(result);
            }
        });
        let answer = answered.await.unwrap_or_else(|_| Err(self.refusal()));
        answer.map(|header| (header, false))
    }

    /// The reused value was rejected, so discard it. If another request refreshed it while waiting,
    /// keep that value.
    fn discard(&self, refused: &HeaderValue) {
        let mut latest = self.latest.lock().unwrap();
        if latest.as_ref().is_some_and(|(_, header)| header == refused) {
            *latest = None;
        }
    }

    /// Decides from the authentication result whether to stop or lift. A failure is turned into the
    /// reason shown in the UI and returned.
    fn settle(&self, result: Result<HeaderValue, BoxError>) -> Result<HeaderValue, BoxError> {
        match result {
            Ok(header) => {
                self.sign_in.set(None);
                Ok(header)
            }
            Err(error) => {
                // kube messages may contain env values and stdout, so reword them into text that
                // can be shown in the UI and records before keeping them.
                let auth = error.downcast_ref::<AuthError>();
                let reason = auth
                    .and_then(|auth| auth_message(auth, Some(&self.command)))
                    .unwrap_or_else(|| error.to_string());
                self.sign_in.set(Some(Reason::new(
                    reason,
                    auth.and_then(auth_output),
                    auth.and_then(auth_cause),
                )));
                Err(self.refusal())
            }
        }
    }

    fn refusal(&self) -> BoxError {
        let reason = self.sign_in.reason();
        Box::new(SignInRequired(reason.unwrap_or_else(|| self.unfinished())))
    }

    fn unfinished(&self) -> Reason {
        format!(
            "auth exec command `{}` did not finish within {} seconds. \
             Finish signing in if it is waiting for you, or reconnect to run it again",
            self.command,
            self.limit.as_secs()
        )
        .into()
    }
}

/// The innermost layer. Attaches Authorization before passing to kube. Passes through if there is
/// no Authorizer.
#[derive(Clone)]
pub(crate) struct Authorize(pub Option<Authorizer>);

impl<S> Layer<S> for Authorize {
    type Service = Authorized<S>;

    fn layer(&self, inner: S) -> Authorized<S> {
        Authorized {
            inner: Arc::new(Mutex::new(inner)),
            authorizer: self.0.clone(),
        }
    }
}

pub(crate) struct Authorized<S> {
    /// The kube service cannot be cloned. It is shared so it can be called after waiting for
    /// authentication, and locked only while obtaining the response future.
    inner: Arc<Mutex<S>>,
    authorizer: Option<Authorizer>,
}

impl<S, B, R> Service<Request<B>> for Authorized<S>
where
    S: Service<Request<B>, Response = Response<R>> + Send + 'static,
    S::Future: Send + 'static,
    S::Error: Into<BoxError>,
    B: Send + 'static,
    R: 'static,
{
    type Response = S::Response;
    type Error = BoxError;
    type Future = BoxFuture<S::Response>;

    fn poll_ready(&mut self, _: &mut Context<'_>) -> Poll<Result<(), BoxError>> {
        // The inner readiness is awaited inside call after authentication.
        Poll::Ready(Ok(()))
    }

    fn call(&mut self, mut request: Request<B>) -> Self::Future {
        let inner = self.inner.clone();
        let authorizer = self.authorizer.clone();
        Box::pin(async move {
            let mut used = None;
            if let Some(authorizer) = authorizer {
                let reuse = request.extensions().get::<Purpose>() == Some(&Purpose::Mcp);
                let (header, reused) = authorizer.header(reuse).await?;
                if reused {
                    used = Some((authorizer, header.clone()));
                }
                request.headers_mut().insert(AUTHORIZATION, header);
            }
            let response = {
                let mut inner = inner.lock().await;
                poll_fn(|context| inner.poll_ready(context))
                    .await
                    .map_err(Into::into)?;
                inner.call(request)
            };
            let mut response = response.await.map_err(Into::into)?;
            if response.status() == http::StatusCode::UNAUTHORIZED
                && let Some((authorizer, header)) = used
            {
                authorizer.discard(&header);
                response.extensions_mut().insert(Reused);
            }
            Ok(response)
        })
    }
}

/// A mark put on a 401 response to a reused value. The value may just be old and reading may work
/// after refreshing, so it cannot be judged as expired authentication.
#[derive(Clone)]
pub(crate) struct Reused;

/// The outermost layer (outside Recorder). Requests while stopped are not sent, so they are not
/// kept in the Operation Log either (the request that triggered the stop fails inside Recorder and
/// therefore remains).
#[derive(Clone)]
pub(crate) struct Refuse(pub Arc<SignIn>);

impl<S> Layer<S> for Refuse {
    type Service = Refusing<S>;

    fn layer(&self, inner: S) -> Refusing<S> {
        Refusing {
            inner,
            sign_in: self.0.clone(),
        }
    }
}

pub(crate) struct Refusing<S> {
    inner: S,
    sign_in: Arc<SignIn>,
}

impl<S, Req> Service<Req> for Refusing<S>
where
    S: Service<Req>,
    S::Response: Send + 'static,
    S::Future: Send + 'static,
    S::Error: Into<BoxError>,
{
    type Response = S::Response;
    type Error = BoxError;
    type Future = BoxFuture<S::Response>;

    fn poll_ready(&mut self, context: &mut Context<'_>) -> Poll<Result<(), BoxError>> {
        self.inner.poll_ready(context).map_err(Into::into)
    }

    fn call(&mut self, request: Req) -> Self::Future {
        if let Some(reason) = self.sign_in.reason() {
            return Box::pin(std::future::ready(Err(
                Box::new(SignInRequired(reason)) as BoxError
            )));
        }
        let response = self.inner.call(request);
        Box::pin(async move { response.await.map_err(Into::into) })
    }
}

#[cfg(all(test, unix))]
pub(crate) mod tests {
    use std::io::{BufRead, BufReader, Write};
    use std::path::PathBuf;
    use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};

    use k8s_openapi::api::core::v1::Pod;
    use k8s_openapi::jiff::{SignedDuration, Timestamp};
    use kube::api::{Api, PostParams};
    use kube::config::{KubeConfigOptions, Kubeconfig};
    use kube::{Client, Config};

    use super::*;
    use crate::cluster::{DEV_CONTEXT, KubeconfigSource, build_client, within, within_write};
    use crate::operations::{OperationLog, Recorder};

    /// An auth command that counts its runs and can switch between answering and failing midway.
    pub(crate) struct Plugin(PathBuf);

    impl Plugin {
        pub(crate) fn new() -> Self {
            static NEXT: AtomicUsize = AtomicUsize::new(0);
            let name = format!(
                "stelaro-plugin-{}-{}",
                std::process::id(),
                NEXT.fetch_add(1, Ordering::SeqCst)
            );
            let dir = std::env::temp_dir().join(name);
            std::fs::create_dir_all(&dir).unwrap();
            // Does not finish while hold exists. Fails if there is no answer.
            let script = r#"cd "$(dirname "$0")"
echo run >> runs
while [ -e hold ]; do sleep 0.02; done
if [ -e answer ]; then cat answer; exit 0; fi
echo SECRET-STDOUT
echo session expired >&2
exit 3
"#;
            std::fs::write(dir.join("plugin.sh"), script).unwrap();
            Self(dir)
        }

        /// From the next run, returns an ExecCredential with this status. It is replaced so that
        /// partial contents are never read.
        fn answer_status(&self, status: serde_json::Value) {
            let credential = serde_json::json!({
                "apiVersion": "client.authentication.k8s.io/v1",
                "kind": "ExecCredential",
                "status": status,
            });
            std::fs::write(self.0.join("next"), credential.to_string()).unwrap();
            std::fs::rename(self.0.join("next"), self.0.join("answer")).unwrap();
        }

        /// From the next run, returns a token with a long time until expiry.
        pub(crate) fn answer(&self, token: &str) {
            self.answer_status(serde_json::json!({
                "token": token, "expirationTimestamp": "2999-01-01T00:00:00Z",
            }));
        }

        /// From the next run, returns an already expired token. kube runs the command on every
        /// request.
        pub(crate) fn answer_expired(&self, token: &str) {
            let expired = Timestamp::now() - SignedDuration::from_secs(1);
            self.answer_status(serde_json::json!({
                "token": token, "expirationTimestamp": expired.to_string(),
            }));
        }

        /// Fails from the next run.
        pub(crate) fn fail(&self) {
            std::fs::remove_file(self.0.join("answer")).unwrap();
        }

        fn hold(&self) {
            std::fs::write(self.0.join("hold"), "").unwrap();
        }

        fn release(&self) {
            std::fs::remove_file(self.0.join("hold")).unwrap();
        }

        /// The number of runs.
        pub(crate) fn runs(&self) -> usize {
            std::fs::read_to_string(self.0.join("runs")).map_or(0, |runs| runs.lines().count())
        }

        /// A kubeconfig for context "c" using this command. cluster is the JSON of the cluster
        /// entry.
        pub(crate) fn kubeconfig(&self, cluster: serde_json::Value) -> String {
            serde_json::json!({
                "apiVersion": "v1",
                "kind": "Config",
                "clusters": [{ "name": "c", "cluster": cluster }],
                "contexts": [{ "name": "c", "context": { "cluster": "c", "user": "u" } }],
                "users": [{ "name": "u", "user": { "exec": {
                    "apiVersion": "client.authentication.k8s.io/v1",
                    "command": "sh",
                    "args": [self.0.join("plugin.sh")],
                    "interactiveMode": "Never",
                    "env": [{ "name": "PLUGIN_SECRET", "value": "SECRET-ENV-VALUE" }],
                } } }],
            })
            .to_string()
        }
    }

    impl Drop for Plugin {
        fn drop(&mut self) {
            // Do not leave a command kept waiting.
            let _ = std::fs::remove_file(self.0.join("hold"));
            let _ = std::fs::remove_dir_all(&self.0);
        }
    }

    /// A local API server. Accumulates the received requests (method, path, Authorization) and
    /// returns the status code and body that answer returns.
    pub(crate) struct ApiServer {
        pub(crate) url: String,
        requests: Arc<std::sync::Mutex<Vec<String>>>,
    }

    impl ApiServer {
        pub(crate) fn start(
            answer: impl Fn(&str) -> (u16, String) + Send + Sync + 'static,
        ) -> Self {
            let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
            let url = format!("http://{}", listener.local_addr().unwrap());
            let requests = Arc::new(std::sync::Mutex::new(Vec::new()));
            let (answer, received) = (Arc::new(answer), requests.clone());
            std::thread::spawn(move || {
                for stream in listener.incoming() {
                    let (mut stream, answer) = (stream.unwrap(), answer.clone());
                    let received = received.clone();
                    std::thread::spawn(move || {
                        let mut lines = BufReader::new(stream.try_clone().unwrap()).lines();
                        let mut head = Vec::new();
                        while let Some(Ok(line)) = lines.next() {
                            if line.is_empty() {
                                break;
                            }
                            head.push(line);
                        }
                        let Some(first) = head.first() else { return };
                        let target = first.trim_end_matches(" HTTP/1.1").to_owned();
                        let token = head
                            .iter()
                            .find_map(|line| line.strip_prefix("authorization: "))
                            .unwrap_or("none");
                        received.lock().unwrap().push(format!("{target} {token}"));
                        let (status, body) = answer(&target);
                        let _ = write!(
                            stream,
                            "HTTP/1.1 {status} X\r\ncontent-type: application/json\r\n\
                             content-length: {}\r\nconnection: close\r\n\r\n{body}",
                            body.len()
                        );
                    });
                }
            });
            Self { url, requests }
        }

        pub(crate) fn requests(&self) -> Vec<String> {
            self.requests.lock().unwrap().clone()
        }
    }

    const VERSION: &str = r#"{"major":"1","minor":"37","gitVersion":"v1.37.0","gitCommit":"","gitTreeState":"","buildDate":"","goVersion":"","compiler":"","platform":""}"#;

    fn versions() -> ApiServer {
        ApiServer::start(|_| (200, VERSION.to_owned()))
    }

    async fn config(kubeconfig: &str) -> Config {
        let options = KubeConfigOptions {
            context: Some("c".to_owned()),
            ..Default::default()
        };
        Config::from_custom_kubeconfig(Kubeconfig::from_yaml(kubeconfig).unwrap(), &options)
            .await
            .unwrap()
    }

    /// A Client with the same layers as production.
    async fn client(kubeconfig: &str, limit: Duration) -> (Client, Arc<SignIn>, Arc<OperationLog>) {
        let config = config(kubeconfig).await;
        let log = Arc::new(OperationLog::default());
        let recorder = Recorder::new(log.clone(), "c", &config.cluster_url);
        let sign_in = SignIn::new(|| {});
        let throttled = Arc::new(|| {});
        let client = build_client(
            config,
            Some("plugin"),
            &recorder,
            &sign_in,
            limit,
            throttled,
            None,
        )
        .await
        .unwrap();
        (client, sign_in, log)
    }

    async fn connected(
        plugin: &Plugin,
        server: &ApiServer,
        limit: Duration,
    ) -> (Client, Arc<SignIn>, Arc<OperationLog>) {
        let cluster = serde_json::json!({ "server": server.url });
        client(&plugin.kubeconfig(cluster), limit).await
    }

    const LONG: Duration = Duration::from_secs(20);

    /// Waits until the condition is met.
    pub(crate) async fn until(what: &str, mut done: impl FnMut() -> bool) {
        for _ in 0..1500 {
            if done() {
                return;
            }
            tokio::time::sleep(Duration::from_millis(20)).await;
        }
        panic!("never became {what}");
    }

    #[tokio::test]
    async fn command_returning_a_token_runs_once_when_connecting_and_not_while_valid() {
        let (plugin, server) = (Plugin::new(), versions());
        plugin.answer("one");
        let (client, sign_in, _) = connected(&plugin, &server, LONG).await;
        assert_eq!(plugin.runs(), 1);

        within(client.apiserver_version()).await.unwrap();
        within(client.apiserver_version()).await.unwrap();
        assert_eq!(plugin.runs(), 1);
        assert_eq!(sign_in.reason(), None);
        assert_eq!(server.requests(), ["GET /version Bearer one"; 2]);
    }

    #[tokio::test]
    async fn command_returning_a_certificate_runs_once_and_passes_it_like_kubeconfig() {
        let (plugin, server) = (Plugin::new(), versions());
        plugin.answer_status(serde_json::json!({
            "clientCertificateData": "CERT", "clientKeyData": "KEY",
        }));
        let cluster = serde_json::json!({ "server": server.url });
        let mut config = config(&plugin.kubeconfig(cluster)).await;
        assert!(
            crate::auth_exec::take(&mut config.auth_info, None)
                .await
                .unwrap()
                .is_none()
        );
        assert_eq!(plugin.runs(), 1);
        // If exec remains in the settings passed to kube, kube runs it again.
        assert!(config.auth_info.exec.is_none());
        let auth = serde_json::to_value(&config.auth_info).unwrap();
        assert_eq!(auth["client-certificate-data"], "Q0VSVA==");
        assert_eq!(auth["client-key-data"], "S0VZ");
    }

    #[tokio::test]
    async fn attaches_and_sends_a_token_without_expiry() {
        let (plugin, server) = (Plugin::new(), versions());
        plugin.answer_status(serde_json::json!({ "token": "forever" }));
        let (client, _, _) = connected(&plugin, &server, LONG).await;
        within(client.apiserver_version()).await.unwrap();
        assert_eq!(plugin.runs(), 1);
        assert_eq!(server.requests(), ["GET /version Bearer forever"]);
    }

    #[tokio::test]
    async fn continued_mcp_reads_do_not_run_the_auth_command_repeatedly() {
        let (plugin, server) = (Plugin::new(), versions());
        plugin.answer_expired("one");
        let (client, sign_in, _) = connected(&plugin, &server, LONG).await;
        let reading = crate::mcp_tools::reading(client.clone());
        let read = async || {
            let request = Request::get("/api").body(Vec::new()).unwrap();
            within(reading.request_text(request)).await
        };
        let before = plugin.runs();
        // A command that succeeds but returns quickly expiring tokens.
        for _ in 0..5 {
            read().await.unwrap();
        }
        assert_eq!(plugin.runs(), before + 1);
        // UI requests refresh as before.
        within(client.apiserver_version()).await.unwrap();
        assert_eq!(plugin.runs(), before + 2);

        // After a failure, it is not run even once until the user retries.
        plugin.fail();
        assert!(within(client.apiserver_version()).await.is_err());
        for _ in 0..5 {
            let error = read().await.unwrap_err();
            assert_eq!(
                error,
                "signing in to the cluster failed; sign in again in stelaro"
            );
        }
        assert_eq!(plugin.runs(), before + 3);
        assert!(sign_in.reason().is_some());
    }

    #[tokio::test]
    async fn mcp_read_discards_a_rejected_value_and_does_not_report_a_reused_values_401_to_the_tab()
    {
        let plugin = Plugin::new();
        let refusing = Arc::new(AtomicBool::new(false));
        let refused = refusing.clone();
        let server = ApiServer::start(move |_| match refused.load(Ordering::SeqCst) {
            true => (401, "{}".to_owned()),
            false => (200, VERSION.to_owned()),
        });
        plugin.answer_expired("one");
        let config = config(&plugin.kubeconfig(serde_json::json!({ "server": server.url }))).await;
        let statuses = Arc::new(std::sync::Mutex::new(Vec::new()));
        let seen = statuses.clone();
        let recorder = Recorder::new(Arc::default(), "c", &config.cluster_url).with_status(Some(
            Arc::new(move |status| seen.lock().unwrap().push(status)),
        ));
        let sign_in = SignIn::new(|| {});
        let client = build_client(
            config,
            Some("plugin"),
            &recorder,
            &sign_in,
            LONG,
            Arc::new(|| {}),
            None,
        )
        .await
        .unwrap();
        let reading = crate::mcp_tools::reading(client.clone());
        let read = async || {
            let request = Request::get("/api").body(Vec::new()).unwrap();
            within(reading.request_text(request)).await
        };
        read().await.unwrap();
        let runs = plugin.runs();

        // When a reused value is rejected, discard it without marking the tab, and refresh just
        // once on the next read.
        refusing.store(true, Ordering::SeqCst);
        plugin.answer_expired("two");
        assert!(read().await.is_err());
        assert!(!statuses.lock().unwrap().contains(&401));
        assert_eq!(plugin.runs(), runs);
        refusing.store(false, Ordering::SeqCst);
        read().await.unwrap();
        assert_eq!(plugin.runs(), runs + 1);
        assert_eq!(server.requests().last().unwrap(), "GET /api Bearer two");

        // If the freshly refreshed value is also rejected, notify the tab as before.
        refusing.store(true, Ordering::SeqCst);
        assert!(read().await.is_err());
        assert!(!statuses.lock().unwrap().contains(&401));
        assert!(read().await.is_err());
        assert!(statuses.lock().unwrap().contains(&401));
    }

    #[tokio::test]
    async fn after_one_failed_refresh_parallel_next_and_write_requests_get_the_reason_without_running()
     {
        let (plugin, server) = (Plugin::new(), versions());
        plugin.answer_expired("one");
        let (client, sign_in, log) = connected(&plugin, &server, LONG).await;
        within(client.apiserver_version()).await.unwrap();
        let (runs, sent) = (plugin.runs(), server.requests().len());

        plugin.fail();
        let results = futures::future::join_all(
            (0..5).map(|_| async { within(client.apiserver_version()).await.map(|_| ()) }),
        )
        .await;
        let reason = "auth exec command `plugin` failed with exit status: 3: session expired";
        for result in results {
            assert_eq!(result, Err(reason.to_owned()));
        }
        assert_eq!(plugin.runs(), runs + 1);
        assert_eq!(sign_in.reason().as_deref(), Some(reason));

        // The request that caused it remains in the record as a failure. Secrets and the stderr
        // text do not remain.
        let kept = "auth exec command `plugin` failed with exit status: 3";
        let recorded = log.entries();
        let failed: Vec<_> = recorded
            .iter()
            .filter_map(|entry| entry.error.as_deref())
            .collect();
        assert!(!failed.is_empty());
        assert!(failed.iter().all(|error| *error == kept), "{failed:?}");

        // Requests after the stop, reads and writes alike, are neither sent nor recorded. It does
        // not say a change may have been applied.
        assert_eq!(
            within(client.apiserver_version()).await.map(|_| ()),
            Err(reason.to_owned())
        );
        let pods = Api::<Pod>::namespaced(client.clone(), "default");
        let written = within_write(pods.create(&PostParams::default(), &Pod::default())).await;
        assert_eq!(written.map(|_| ()), Err((None, reason.to_owned())));
        assert_eq!(plugin.runs(), runs + 1);
        assert_eq!(log.entries().len(), recorded.len());
        assert_eq!(server.requests().len(), sent);
    }

    #[tokio::test]
    async fn stops_when_not_finished_by_the_limit_runs_nothing_for_waiters_and_lifts_on_later_success()
     {
        let (plugin, server) = (Plugin::new(), versions());
        plugin.answer_expired("one");
        let (client, sign_in, _) = connected(&plugin, &server, Duration::from_secs(1)).await;
        plugin.hold();
        let results = futures::future::join_all(
            (0..3).map(|_| async { within(client.apiserver_version()).await.map(|_| ()) }),
        )
        .await;
        for result in results {
            let message = result.unwrap_err();
            assert!(
                message.contains("`plugin` did not finish within 1 seconds"),
                "{message}"
            );
        }
        assert!(within(client.apiserver_version()).await.is_err());
        until("the second run", || plugin.runs() == 2).await;

        plugin.answer("two");
        plugin.release();
        until("state where the stop was lifted", || {
            sign_in.reason().is_none()
        })
        .await;
        within(client.apiserver_version()).await.unwrap();
        assert_eq!(plugin.runs(), 2);
        assert_eq!(server.requests(), ["GET /version Bearer two"]);
    }

    #[tokio::test]
    async fn failure_after_the_limit_replaces_the_reason_with_the_failure_reason() {
        let (plugin, server) = (Plugin::new(), versions());
        plugin.answer_expired("one");
        let (client, sign_in, _) = connected(&plugin, &server, Duration::from_millis(200)).await;
        plugin.hold();
        assert!(within(client.apiserver_version()).await.is_err());
        plugin.fail();
        plugin.release();
        until("reason for the failure", || {
            sign_in
                .reason()
                .is_some_and(|reason| reason.contains("session expired"))
        })
        .await;
        assert_eq!(plugin.runs(), 2);
    }

    #[tokio::test]
    async fn dropped_request_does_not_duplicate_the_command_and_the_next_one_uses_the_same_result()
    {
        let (plugin, server) = (Plugin::new(), versions());
        plugin.answer_expired("one");
        let (client, _, _) = connected(&plugin, &server, LONG).await;
        plugin.hold();
        for _ in 0..3 {
            let request = client.apiserver_version();
            assert!(
                tokio::time::timeout(Duration::from_millis(100), request)
                    .await
                    .is_err()
            );
        }
        until("the second run", || plugin.runs() == 2).await;
        plugin.answer("two");
        plugin.release();
        within(client.apiserver_version()).await.unwrap();
        assert_eq!(plugin.runs(), 2);
    }

    #[tokio::test]
    async fn a_merely_slow_api_server_does_not_stop_requests() {
        let plugin = Plugin::new();
        let server = ApiServer::start(|_| {
            std::thread::sleep(Duration::from_millis(600));
            (200, VERSION.to_owned())
        });
        plugin.answer("one");
        let (client, sign_in, _) = connected(&plugin, &server, Duration::from_millis(200)).await;
        within(client.apiserver_version()).await.unwrap();
        assert_eq!(sign_in.reason(), None);
    }

    // Actually connects to the development cluster (the compose k3s). Creates and changes nothing
    // (tokens are only issued and no resources remain).
    #[tokio::test]
    #[ignore = "requires the development cluster"]
    async fn on_the_dev_cluster_authenticates_with_command_token_and_certificate_and_stops_on_failure()
     {
        use k8s_openapi::ByteString;
        use k8s_openapi::api::authentication::v1::TokenRequest;
        use k8s_openapi::api::core::v1::ServiceAccount;

        let (admin, _) =
            crate::cluster::connect(&KubeconfigSource::Default, DEV_CONTEXT, &Arc::default())
                .await
                .unwrap();
        let kubeconfig = Kubeconfig::read().unwrap();
        let cluster = kubeconfig
            .clusters
            .iter()
            .find(|named| named.name == DEV_CONTEXT)
            .and_then(|named| named.cluster.as_ref())
            .map(|cluster| serde_json::to_value(cluster).unwrap())
            .unwrap();
        let user = kubeconfig
            .auth_infos
            .iter()
            .find(|named| named.name == DEV_CONTEXT)
            .map(|named| serde_json::to_value(&named.auth_info).unwrap())
            .unwrap();

        // A real token. The default ServiceAccount has no read permission, so the user name in the
        // 403 message shows that authentication succeeded.
        let token = Api::<ServiceAccount>::namespaced(admin, "default")
            .create_token_request("default", &PostParams::default(), &TokenRequest::default())
            .await
            .unwrap()
            .status
            .unwrap()
            .token
            .unwrap();
        let plugin = Plugin::new();
        plugin.answer_expired(&token);
        let (reader, sign_in, _) = client(&plugin.kubeconfig(cluster.clone()), LONG).await;
        assert_eq!(plugin.runs(), 1);
        let pods = Api::<Pod>::namespaced(reader, "default");
        let refused = within(pods.get("missing")).await.unwrap_err();
        assert!(
            refused.contains("system:serviceaccount:default:default"),
            "{refused}"
        );
        plugin.fail();
        for _ in 0..3 {
            let stopped = within(pods.get("missing")).await.unwrap_err();
            assert!(stopped.contains("session expired"), "{stopped}");
        }
        assert_eq!(plugin.runs(), 3);
        assert!(sign_in.reason().is_some());

        // A command that returns a certificate also runs only once when building, and not
        // afterwards.
        let pem = |key: &str| {
            let bytes: ByteString = serde_json::from_value(user[key].clone()).unwrap();
            String::from_utf8(bytes.0).unwrap()
        };
        let plugin = Plugin::new();
        plugin.answer_status(serde_json::json!({
            "clientCertificateData": pem("client-certificate-data"),
            "clientKeyData": pem("client-key-data"),
        }));
        let (owner, _, _) = client(&plugin.kubeconfig(cluster), LONG).await;
        assert_eq!(plugin.runs(), 1);
        within(Api::<Pod>::namespaced(owner, "default").list(&Default::default()))
            .await
            .unwrap();
        assert_eq!(plugin.runs(), 1);
    }
}
