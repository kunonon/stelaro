//! An MCP server that lets local tools read only the connection of one tab. It listens on a free
//! port on 127.0.0.1 only when the user starts it. Each request is checked for Host, Origin and
//! token in that order, and if any does not match it is refused without reading the body. It is
//! registered in the list of work tied to the connection (work.rs), so it also stops on disconnect,
//! UI reload and app exit. The tool implementations and the redaction applied before passing data
//! are in mcp_tools.rs.
//! As for the protocol, it answers 2026-07-28, which writes the version on every request, and the
//! two earlier versions that start with initialize. Both are stateless, so no session ID is
//! created. A response is always returned as a single JSON (SSE is not used).

use std::collections::VecDeque;
use std::convert::Infallible;
use std::net::Ipv4Addr;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use bytes::Bytes;
use http::header::{
    ALLOW, AUTHORIZATION, CONNECTION, CONTENT_TYPE, HOST, ORIGIN, WWW_AUTHENTICATE,
};
use http::{HeaderMap, HeaderValue, Method, Request, Response, StatusCode, request::Parts};
use http_body_util::{BodyExt, Full, Limited};
use hyper::body::Incoming;
use hyper::server::conn::http1;
use hyper::service::service_fn;
use hyper_util::rt::{TokioIo, TokioTimer};
use ring::digest::{SHA256, digest};
use ring::rand::{SecureRandom, SystemRandom};
use serde::Serialize;
use serde_json::{Value, json};
use tauri::State;
use tauri::async_runtime::JoinHandle;
use tokio::net::{TcpListener, TcpStream};
use tokio::sync::Semaphore;
use tokio::task::{AbortHandle, JoinSet};

use crate::mcp_tools::{self, NOT_INSTRUCTIONS, Shared};
use crate::work::Needs;
use crate::{ConnectionTable, Connections, client_of};

const PATH: &str = "/mcp";
const MODERN: &str = "2026-07-28";
const LEGACY: [&str; 2] = ["2025-11-25", "2025-06-18"];

/// Number of TCP connections held open at once. Connections beyond it are closed without reading
/// anything.
const MAX_CONNECTIONS: usize = 16;
/// Number of reads run at once. Those beyond it wait.
const MAX_CALLS: usize = 4;
/// Number of requests accepted per minute.
const MAX_REQUESTS: usize = 120;
const WINDOW: Duration = Duration::from_secs(60);
/// Size of the request body and headers.
const MAX_BODY: usize = 64 * 1024;
const MAX_HEAD: usize = 16 * 1024;
/// How long to wait for the body to be fully sent.
const READ_LIMIT: Duration = Duration::from_secs(30);
/// How long to wait after connecting for a request with the correct token to arrive.
const FIRST_LIMIT: Duration = Duration::from_secs(5);
/// How long to wait for the next request from a connection that has sent a correct request. If
/// short, it closes just as the peer sends, and the request is lost.
const IDLE_LIMIT: Duration = Duration::from_secs(120);

/// A server that has started running. The token is handed over only this once, and the Rust side
/// holds only the value to verify against.
// Do not derive Debug, so that the token is not copied into records or panic.log.
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct McpServer {
    id: u64,
    url: String,
    token: String,
}

#[tauri::command]
pub async fn start_mcp_server(
    connections: State<'_, Connections>,
    connection_id: String,
    shared: Shared,
) -> Result<McpServer, String> {
    start(&connections, &connection_id, shared).await
}

/// Stops it. Stops listening, cuts open connections and reads in progress too, and returns after
/// they have closed.
#[tauri::command]
pub async fn stop_mcp_server(
    connections: State<'_, Connections>,
    server_id: u64,
) -> Result<(), String> {
    stop(&connections, server_id).await;
    Ok(())
}

async fn stop(connections: &Connections, server_id: u64) {
    if let Some(stopping) = connections.works.end(server_id) {
        stopping.await;
    }
}

async fn start(
    connections: &Connections,
    connection_id: &str,
    shared: Shared,
) -> Result<McpServer, String> {
    let listener = TcpListener::bind((Ipv4Addr::LOCALHOST, 0))
        .await
        .map_err(|error| format!("could not listen on 127.0.0.1: {error}"))?;
    let port = listener
        .local_addr()
        .map_err(|error| error.to_string())?
        .port();
    let token = new_token()?;
    let server = Arc::new(Server {
        clients: connections.clients.clone(),
        connection_id: connection_id.to_owned(),
        shared,
        host: format!("127.0.0.1:{port}"),
        token: hashed(&token),
        recent: Mutex::default(),
        calls: Semaphore::new(MAX_CALLS),
    });
    // If there is no connection, registration fails and the listener closes without starting to
    // accept.
    let id = connections.register(connection_id, Needs::Connection, |_| {
        let serving = Serving(tauri::async_runtime::spawn(serve(server, listener)));
        Box::new(move |_| {
            serving.0.abort();
            // On app exit, make it possible to wait until closing has finished.
            Box::pin(async move {
                let mut serving = serving;
                let _ = (&mut serving.0).await;
            })
        })
    })?;
    Ok(McpServer {
        id,
        url: format!("http://127.0.0.1:{port}{PATH}"),
        token,
    })
}

/// Dropping it stops listening. The listening task owns the tasks of open connections, so they stop
/// together.
struct Serving(JoinHandle<()>);

impl Drop for Serving {
    fn drop(&mut self) {
        self.0.abort();
    }
}

fn new_token() -> Result<String, String> {
    let mut bytes = [0u8; 32];
    SystemRandom::new()
        .fill(&mut bytes)
        .map_err(|_| "could not create a token".to_owned())?;
    Ok(bytes.iter().map(|byte| format!("{byte:02x}")).collect())
}

/// Value used for verification. Hashes are compared with each other, so the token cannot be guessed
/// from differences in comparison time.
fn hashed(token: &str) -> [u8; 32] {
    let mut hash = [0; 32];
    hash.copy_from_slice(digest(&SHA256, token.as_bytes()).as_ref());
    hash
}

struct Server {
    clients: Arc<Mutex<ConnectionTable>>,
    connection_id: String,
    shared: Shared,
    /// The Host accepted. Only the listening address and port.
    host: String,
    token: [u8; 32],
    /// Times of requests received within WINDOW.
    recent: Mutex<VecDeque<Instant>>,
    calls: Semaphore,
}

/// Open connections.
struct Open {
    task: AbortHandle,
    /// Whether it has sent a request with the correct token.
    admitted: Arc<AtomicBool>,
}

async fn serve(server: Arc<Server>, listener: TcpListener) {
    let mut tasks = JoinSet::new();
    let mut open: Vec<Open> = Vec::new();
    loop {
        let accepted = tokio::select! {
            accepted = listener.accept() => accepted,
            Some(_) = tasks.join_next(), if !tasks.is_empty() => continue,
        };
        let Ok((socket, _)) = accepted else {
            // For cases such as running out of open files. Wait a little so as not to repeat
            // immediately.
            tokio::time::sleep(Duration::from_millis(100)).await;
            continue;
        };
        open.retain(|open| !open.task.is_finished());
        if open.len() >= MAX_CONNECTIONS {
            // Do not let a peer without the token occupy the slots. Replace the oldest connection
            // that has not yet sent a correct request.
            let Some(idle) = open
                .iter()
                .position(|open| !open.admitted.load(Ordering::Relaxed))
            else {
                continue;
            };
            open.remove(idle).task.abort();
        }
        let admitted = Arc::new(AtomicBool::new(false));
        let task = tasks.spawn(converse(server.clone(), socket, admitted.clone()));
        open.push(Open { task, admitted });
    }
}

async fn converse(server: Arc<Server>, socket: TcpStream, admitted: Arc<AtomicBool>) {
    let seen = admitted.clone();
    let answer = service_fn(move |request| {
        let (server, admitted) = (server.clone(), admitted.clone());
        async move { Ok::<_, Infallible>(server.answer(request, &admitted).await) }
    });
    // For an unreadable request, hyper returns 400 or the like and closes.
    let conversation = http1::Builder::new()
        .timer(TokioTimer::new())
        .header_read_timeout(IDLE_LIMIT)
        .max_buf_size(MAX_HEAD)
        .serve_connection(TokioIo::new(socket), answer);
    let strangers = async {
        tokio::time::sleep(FIRST_LIMIT).await;
        if seen.load(Ordering::Relaxed) {
            std::future::pending::<()>().await;
        }
    };
    tokio::select! {
        _ = conversation => {}
        () = strangers => {}
    }
}

type Reply = Response<Full<Bytes>>;

fn plain(status: StatusCode, text: &'static str) -> Reply {
    let mut reply = Response::new(Full::new(Bytes::from_static(text.as_bytes())));
    *reply.status_mut() = status;
    reply
        .headers_mut()
        .insert(CONTENT_TYPE, HeaderValue::from_static("text/plain"));
    // Do not keep the connection of a refused peer.
    reply
        .headers_mut()
        .insert(CONNECTION, HeaderValue::from_static("close"));
    reply
}

/// JSON-RPC response.
struct Answer(StatusCode, Value);

fn result(id: &Value, mut result: Value) -> Answer {
    if let Some(fields) = result.as_object_mut() {
        fields.insert("resultType".into(), "complete".into());
        fields.insert(
            "_meta".into(),
            json!({ "io.modelcontextprotocol/serverInfo": server_info() }),
        );
    }
    Answer(
        StatusCode::OK,
        json!({ "jsonrpc": "2.0", "id": id, "result": result }),
    )
}

fn failure(status: StatusCode, id: Option<&Value>, code: i64, message: &str) -> Answer {
    let mut body = json!({ "jsonrpc": "2.0", "error": { "code": code, "message": message } });
    if let Some(id) = id {
        body["id"] = id.clone();
    }
    Answer(status, body)
}

const PARSE_ERROR: i64 = -32700;
const INVALID_REQUEST: i64 = -32600;
const METHOD_NOT_FOUND: i64 = -32601;
const INVALID_PARAMS: i64 = -32602;
const HEADER_MISMATCH: i64 = -32020;
const UNSUPPORTED_VERSION: i64 = -32022;

fn unsupported(id: &Value, requested: &str) -> Answer {
    let mut answer = failure(
        StatusCode::BAD_REQUEST,
        Some(id),
        UNSUPPORTED_VERSION,
        "Unsupported protocol version",
    );
    let supported: Vec<&str> = std::iter::once(MODERN).chain(LEGACY).collect();
    answer.1["error"]["data"] = json!({ "supported": supported, "requested": requested });
    answer
}

fn server_info() -> Value {
    json!({ "name": "stelaro", "title": "stelaro", "version": env!("CARGO_PKG_VERSION") })
}

/// A header with only one value. None if there are 2 or more, or it cannot be read as text.
fn only(headers: &HeaderMap, name: impl http::header::AsHeaderName) -> Option<&str> {
    let mut values = headers.get_all(name).iter();
    let value = values.next()?.to_str().ok()?;
    values.next().is_none().then_some(value)
}

impl Server {
    /// Reason to refuse before reading the body. Do not tell a peer without the token what is held.
    fn refusal(&self, head: &Parts) -> Option<Reply> {
        // A request arriving through DNS rebinding has the other party's domain as Host.
        if only(&head.headers, HOST) != Some(self.host.as_str()) || head.uri.host().is_some() {
            return Some(plain(StatusCode::FORBIDDEN, "unexpected Host header"));
        }
        // Only browser pages add Origin. No page connects here, so refuse any value.
        if head.headers.contains_key(ORIGIN) {
            return Some(plain(
                StatusCode::FORBIDDEN,
                "requests from web pages are not allowed",
            ));
        }
        let presented = only(&head.headers, AUTHORIZATION)
            .and_then(|value| value.split_once(' '))
            .filter(|(scheme, _)| scheme.eq_ignore_ascii_case("bearer"))
            .map(|(_, token)| hashed(token.trim()));
        if presented != Some(self.token) {
            let mut reply = plain(StatusCode::UNAUTHORIZED, "missing or wrong token");
            reply
                .headers_mut()
                .insert(WWW_AUTHENTICATE, HeaderValue::from_static("Bearer"));
            return Some(reply);
        }
        if head.uri.path() != PATH {
            return Some(plain(StatusCode::NOT_FOUND, "not found"));
        }
        if head.method != Method::POST {
            let mut reply = plain(StatusCode::METHOD_NOT_ALLOWED, "use POST");
            reply
                .headers_mut()
                .insert(ALLOW, HeaderValue::from_static("POST"));
            return Some(reply);
        }
        let is_json = only(&head.headers, CONTENT_TYPE).is_some_and(|value| {
            let kind = value.split(';').next().unwrap_or_default().trim();
            kind.eq_ignore_ascii_case("application/json")
        });
        if !is_json {
            return Some(plain(
                StatusCode::UNSUPPORTED_MEDIA_TYPE,
                "send application/json",
            ));
        }
        if !self.admits(Instant::now()) {
            let mut reply = plain(
                StatusCode::TOO_MANY_REQUESTS,
                "too many requests; wait a minute",
            );
            reply.headers_mut().insert(
                http::header::RETRY_AFTER,
                HeaderValue::from(WINDOW.as_secs()),
            );
            return Some(reply);
        }
        None
    }

    /// Whether the number of requests within WINDOW is still below the limit. If it is, count this
    /// request.
    fn admits(&self, now: Instant) -> bool {
        let mut recent = self.recent.lock().unwrap();
        while recent
            .front()
            .is_some_and(|&at| now.duration_since(at) >= WINDOW)
        {
            recent.pop_front();
        }
        let admitted = recent.len() < MAX_REQUESTS;
        if admitted {
            recent.push_back(now);
        }
        admitted
    }

    /// admitted marks whether the connection has sent a correct request.
    async fn answer(&self, request: Request<Incoming>, admitted: &AtomicBool) -> Reply {
        let (head, body) = request.into_parts();
        if let Some(refusal) = self.refusal(&head) {
            return refusal;
        }
        admitted.store(true, Ordering::Relaxed);
        let read = Limited::new(body, MAX_BODY).collect();
        let body = match tokio::time::timeout(READ_LIMIT, read).await {
            Ok(Ok(body)) => body.to_bytes(),
            Ok(Err(_)) => return plain(StatusCode::PAYLOAD_TOO_LARGE, "the request is too large"),
            Err(_) => return plain(StatusCode::REQUEST_TIMEOUT, "the request took too long"),
        };
        let Some(Answer(status, body)) = self.respond(&head.headers, &body).await else {
            return plain_empty(StatusCode::ACCEPTED);
        };
        let mut reply = Response::new(Full::new(Bytes::from(body.to_string())));
        *reply.status_mut() = status;
        let headers = reply.headers_mut();
        headers.insert(CONTENT_TYPE, HeaderValue::from_static("application/json"));
        headers.insert(
            http::header::CACHE_CONTROL,
            HeaderValue::from_static("no-store"),
        );
        reply
    }

    /// Answers one JSON-RPC message. Notifications are not answered (None).
    async fn respond(&self, headers: &HeaderMap, body: &[u8]) -> Option<Answer> {
        let bad = |code, message| Some(failure(StatusCode::BAD_REQUEST, None, code, message));
        let Ok(message) = serde_json::from_slice::<Value>(body) else {
            return bad(PARSE_ERROR, "Parse error");
        };
        let Some(method) = message.get("method").and_then(Value::as_str) else {
            return bad(INVALID_REQUEST, "Send one JSON-RPC request");
        };
        let id = match message.get("id") {
            None => return None,
            Some(id) if id.is_string() || id.is_i64() || id.is_u64() => id,
            Some(_) => return bad(INVALID_REQUEST, "The id must be a string or an integer"),
        };
        let params = message.get("params").unwrap_or(&Value::Null);
        let modern = match era(headers, method, params) {
            Ok(modern) => modern,
            Err(Mismatch::Version(requested)) => return Some(unsupported(id, &requested)),
            Err(Mismatch::Header(message)) => {
                return Some(failure(
                    StatusCode::BAD_REQUEST,
                    Some(id),
                    HEADER_MISMATCH,
                    message,
                ));
            }
            Err(Mismatch::Params(message)) => {
                return Some(failure(
                    StatusCode::BAD_REQUEST,
                    Some(id),
                    INVALID_PARAMS,
                    message,
                ));
            }
        };
        let capabilities = json!({ "tools": {} });
        Some(match (method, modern) {
            ("initialize", false) => {
                let requested = params.get("protocolVersion").and_then(Value::as_str);
                let version = LEGACY
                    .into_iter()
                    .find(|&version| Some(version) == requested)
                    .unwrap_or(LEGACY[0]);
                result(
                    id,
                    json!({
                        "protocolVersion": version, "capabilities": capabilities,
                        "serverInfo": server_info(), "instructions": self.instructions(),
                    }),
                )
            }
            ("ping", false) => result(id, json!({})),
            ("server/discover", true) => {
                let versions: Vec<&str> = std::iter::once(MODERN).chain(LEGACY).collect();
                result(
                    id,
                    json!({
                        "supportedVersions": versions, "capabilities": capabilities,
                        "instructions": self.instructions(), "ttlMs": 0, "cacheScope": "private",
                    }),
                )
            }
            ("tools/list", _) => result(
                id,
                json!({
                    "tools": mcp_tools::definitions(self.shared), "ttlMs": 0, "cacheScope": "private",
                }),
            ),
            ("tools/call", _) => self.call(id, params).await,
            _ => {
                let status = if modern {
                    StatusCode::NOT_FOUND
                } else {
                    StatusCode::OK
                };
                failure(status, Some(id), METHOD_NOT_FOUND, "Method not found")
            }
        })
    }

    async fn call(&self, id: &Value, params: &Value) -> Answer {
        let name = params.get("name").and_then(Value::as_str).unwrap_or("");
        let arguments = params.get("arguments").cloned().unwrap_or_default();
        let _turn = self.calls.acquire().await;
        // Taken from the table on every call, so as to use the new Client of a reconnected
        // connection and to stop reads after disconnect.
        let called = match client_of(&self.clients, &self.connection_id) {
            Ok(client) => mcp_tools::call(client, self.shared, name, arguments).await,
            Err(error) => Some(Err(error)),
        };
        let Some(called) = called else {
            return failure(StatusCode::OK, Some(id), INVALID_PARAMS, "Unknown tool");
        };
        let is_error = called.is_err();
        let (Ok(text) | Err(text)) = called;
        result(
            id,
            json!({ "content": [{ "type": "text", "text": text }], "isError": is_error }),
        )
    }

    fn instructions(&self) -> String {
        let logs = if self.shared.logs {
            ""
        } else {
            " Container logs are not shared."
        };
        let values = if self.shared.values {
            ""
        } else {
            " ConfigMap values and plain environment variable values are not shared."
        };
        format!(
            "Read-only access to one Kubernetes cluster that is open in stelaro. Nothing here can change the cluster. \
             Secret values are replaced with <hidden>.{values}{logs} {NOT_INSTRUCTIONS}"
        )
    }
}

fn plain_empty(status: StatusCode) -> Reply {
    let mut reply = Response::new(Full::default());
    *reply.status_mut() = status;
    reply
}

/// Errors about the request's version.
enum Mismatch {
    Version(String),
    Header(&'static str),
    Params(&'static str),
}

/// Whether the request is of the form that writes the version on every request (true) or the form
/// that starts with initialize (false). For the former, also checks that the headers and body say
/// the same thing.
fn era(headers: &HeaderMap, method: &str, params: &Value) -> Result<bool, Mismatch> {
    let header = |name: &str| only(headers, name);
    let version = header("mcp-protocol-version");
    let meta = |key: &str| {
        params
            .get("_meta")?
            .get(format!("io.modelcontextprotocol/{key}"))
    };
    let declared = meta("protocolVersion").and_then(Value::as_str);
    if declared.is_none() && version != Some(MODERN) {
        return match version {
            Some(version) if !LEGACY.contains(&version) => Err(Mismatch::Version(version.into())),
            _ => Ok(false),
        };
    }
    let declared = declared.ok_or(Mismatch::Params("_meta has no protocol version"))?;
    if version != Some(declared) {
        return Err(Mismatch::Header(
            "MCP-Protocol-Version does not match the protocol version in _meta",
        ));
    }
    if declared != MODERN {
        return Err(Mismatch::Version(declared.into()));
    }
    if !meta("clientCapabilities").is_some_and(Value::is_object) {
        return Err(Mismatch::Params("_meta has no client capabilities"));
    }
    if header("mcp-method") != Some(method) {
        return Err(Mismatch::Header("Mcp-Method does not match the method"));
    }
    if method == "tools/call" {
        let named = header("mcp-name").and_then(header_text);
        if named.is_none() || named.as_deref() != params.get("name").and_then(Value::as_str) {
            return Err(Mismatch::Header("Mcp-Name does not match the tool name"));
        }
    }
    Ok(true)
}

/// A name written in a header. One containing characters that cannot be written as is arrives
/// wrapped in =?base64?...?=.
fn header_text(value: &str) -> Option<String> {
    match value
        .strip_prefix("=?base64?")
        .and_then(|value| value.strip_suffix("?="))
    {
        Some(encoded) => String::from_utf8(crate::helm::decoded(encoded)?).ok(),
        None => Some(value.to_owned()),
    }
}

#[cfg(test)]
mod tests {
    use std::pin::Pin;
    use std::task::{Context, Poll};

    use tokio::io::{AsyncReadExt, AsyncWriteExt};
    use tower_layer::Layer;
    use tower_service::Service;

    use super::*;
    use crate::disconnect;
    use crate::operations::{BoxError, OperationLog, Purpose, Recorder};

    const MARK: &str = "mark-secret-value";
    /// base64 of MARK.
    const ENCODED: &str = "bWFyay1zZWNyZXQtdmFsdWU=";

    /// An API server that returns fixed answers. An object named hang never answers.
    #[derive(Clone)]
    struct Cluster(Arc<Mutex<Vec<String>>>);

    impl Service<Request<kube::client::Body>> for Cluster {
        type Response = Response<kube::client::Body>;
        type Error = BoxError;
        type Future = Pin<Box<dyn Future<Output = Result<Self::Response, BoxError>> + Send>>;

        fn poll_ready(&mut self, _: &mut Context<'_>) -> Poll<Result<(), BoxError>> {
            Poll::Ready(Ok(()))
        }

        fn call(&mut self, request: Request<kube::client::Body>) -> Self::Future {
            let path = request.uri().path().to_owned();
            self.0
                .lock()
                .unwrap()
                .push(format!("{} {}", request.method(), request.uri()));
            Box::pin(async move {
                if path.ends_with("/hang") {
                    std::future::pending::<()>().await;
                }
                if path.ends_with("/auth") {
                    let detail = std::io::Error::other(format!("login --token {MARK}"));
                    return Err(kube::client::AuthError::AuthExecStart(detail).into());
                }
                let (code, body) = answer_of(&path);
                Ok(Response::builder()
                    .status(code)
                    .body(kube::client::Body::from(body.into_bytes()))
                    .unwrap())
            })
        }
    }

    fn answer_of(path: &str) -> (u16, String) {
        let applied =
            json!({ "team": "a", "kubectl.kubernetes.io/last-applied-configuration": MARK });
        let body = match path {
            "/api/v1/namespaces/shop/secrets/web" => json!({
                "apiVersion": "v1", "kind": "Secret",
                "metadata": { "name": "web", "namespace": "shop", "annotations": applied },
                "data": { "password": ENCODED, "plain": ENCODED }, "stringData": { "other": MARK },
            }),
            "/api/v1/secrets" => table(
                &["Name", "Type"],
                json!([["web", "Opaque"]]),
                json!({
                    "metadata": { "name": "web", "namespace": "shop", "annotations": applied },
                }),
            ),
            "/apis/example.com/v1/logins" => table(
                &["Name", "Token", "Url"],
                json!([["web", MARK, format!("https://app:{MARK}@db/x"),]]),
                json!({ "metadata": { "name": "web", "namespace": "shop" } }),
            ),
            "/api/v1/namespaces/shop/events" => table(
                &["Reason"],
                json!([["Failed"], ["Failed"]]),
                json!({
                    "metadata": { "name": "e", "namespace": "shop" }, "type": "Warning", "reason": "Failed",
                    "message": format!("login with password={MARK} failed"), "count": 3,
                    "involvedObject": { "kind": "Pod", "name": "web" },
                    "lastTimestamp": "2026-12-01T00:00:00Z",
                }),
            ),
            "/api/v1/namespaces/shop/pods/web" => json!({
                "apiVersion": "v1", "kind": "Pod",
                "metadata": { "name": "web", "namespace": "shop", "annotations": applied },
                "spec": { "containers": [{
                    "name": "app", "args": ["--password", MARK],
                    "env": [{ "name": "MODE", "value": "mark-plain" }, { "name": "DB_PASSWORD", "value": MARK }],
                }] },
            }),
            "/apis/work.open-cluster-management.io/v1/namespaces/shop/manifestworks/web" => json!({
                "kind": "ManifestWork", "metadata": { "name": "web" },
                "spec": { "workload": { "manifests": [
                    { "apiVersion": "v1", "kind": "Secret", "metadata": { "annotations": { "note": MARK } },
                        "data": { "tls.key": ENCODED }, "stringData": { "a": MARK } },
                    { "kind": "ConfigMap", "data": { "mode": "mark-plain" } },
                ] } },
            }),
            "/apis/kubernetes.crossplane.io/v1/objects/web" => json!({
                "kind": "Object", "spec": { "forProvider": { "manifest": {
                    "kind": "Secret", "data": { "tls.key": ENCODED } } } },
                "status": { "atProvider": { "manifest": { "kind": "Secret", "data": { "tls.key": ENCODED } } } },
            }),
            "/apis/example.com/v1/namespaces/shop/bundles/web" => json!({
                "kind": "Bundle", "spec": {
                    "yaml": format!("kind: Secret\ndata:\n  tls.key: {ENCODED}\n"),
                    "json": format!("{{\"kind\":\"Secret\",\"data\":{{\"tls.key\":\"{ENCODED}\"}}}}"),
                    "envVars": [{ "name": "MODE", "value": "mark-plain" }], "extraEnv": [{ "name": "A", "value": "mark-plain" }],
                    "env": ["MODE=mark-plain"], "environment": { "MODE": "mark-plain" },
                },
            }),
            "/api/v1/namespaces/shop/pods/web/log" => {
                return (
                    200,
                    format!("2026-12-01T00:00:00Z start\n2026-12-01T00:00:01Z token={MARK}\n"),
                );
            }
            _ => {
                let status = json!({ "kind": "Status", "status": "Failure", "code": 404, "reason": "NotFound",
                    "message": "pods \"gone\" not found" });
                return (404, status.to_string());
            }
        };
        (200, body.to_string())
    }

    fn table(columns: &[&str], rows: Value, object: Value) -> Value {
        let rows: Vec<Value> = rows
            .as_array()
            .unwrap()
            .iter()
            .map(|cells| json!({ "cells": cells, "object": object }))
            .collect();
        let columns: Vec<Value> = columns
            .iter()
            .map(|name| json!({ "name": name, "type": "string", "priority": 0 }))
            .collect();
        json!({ "kind": "Table", "apiVersion": "meta.k8s.io/v1", "metadata": {},
            "columnDefinitions": columns, "rows": rows })
    }

    struct Running {
        connections: Connections,
        log: Arc<OperationLog>,
        requests: Arc<Mutex<Vec<String>>>,
        server: McpServer,
        port: u16,
    }

    /// Holds connections "1" and "2" and starts the server for "1".
    async fn running(shared: Shared) -> Running {
        let connections = Connections::default();
        let log = Arc::new(OperationLog::default());
        let requests: Arc<Mutex<Vec<String>>> = Arc::default();
        for id in ["1", "2"] {
            let recorder =
                Recorder::new(log.clone(), "dev", &"https://k8s.example".parse().unwrap())
                    .with_connection(Some(id.to_owned()));
            let service = recorder.layer(Cluster(requests.clone()));
            connections.insert(id, kube::Client::new(service, "default"), true);
        }
        let server = start(&connections, "1", shared).await.unwrap();
        let port = server.url["http://127.0.0.1:".len()..]
            .trim_end_matches(PATH)
            .parse()
            .unwrap();
        Running {
            connections,
            log,
            requests,
            server,
            port,
        }
    }

    impl Running {
        /// Headers of a correct request. Removes those named in without and adds with.
        fn head(&self, without: &[&str], with: &[&str]) -> String {
            let mut lines = vec![
                format!("Host: 127.0.0.1:{}", self.port),
                format!("Authorization: Bearer {}", self.server.token),
                "Content-Type: application/json".to_owned(),
                "Accept: application/json, text/event-stream".to_owned(),
            ];
            lines.retain(|line| !without.iter().any(|name| line.starts_with(name)));
            lines.extend(with.iter().map(|&line| line.to_owned()));
            lines.join("\r\n")
        }

        async fn post(&self, head: &str, body: &str) -> (u16, String) {
            self.raw(&format!(
                "POST /mcp HTTP/1.1\r\n{head}\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",
                body.len()
            ))
            .await
        }

        async fn raw(&self, request: &str) -> (u16, String) {
            let mut socket = TcpStream::connect(("127.0.0.1", self.port)).await.unwrap();
            socket.write_all(request.as_bytes()).await.unwrap();
            let mut reply = Vec::new();
            let read = socket.read_to_end(&mut reply);
            // If it is closed before a body over the limit has been fully sent, the read may fail.
            let _ = tokio::time::timeout(Duration::from_secs(5), read)
                .await
                .unwrap();
            let reply = String::from_utf8(reply).unwrap();
            let status = reply.split(' ').nth(1).and_then(|code| code.parse().ok());
            (status.unwrap_or(0), reply)
        }

        /// Calls a tool in the form of the versions that use initialize, and returns the result
        /// text and whether it failed.
        async fn call(&self, name: &str, arguments: Value) -> (String, bool) {
            let body = json!({ "jsonrpc": "2.0", "id": 7, "method": "tools/call",
                "params": { "name": name, "arguments": arguments } });
            let (status, reply) = self.post(&self.head(&[], &[]), &body.to_string()).await;
            assert_eq!(status, 200, "{reply}");
            let body = body_of(&reply);
            assert_eq!(body["id"], 7);
            let result = &body["result"];
            (
                result["content"][0]["text"].as_str().unwrap().to_owned(),
                result["isError"].as_bool().unwrap(),
            )
        }
    }

    fn body_of(reply: &str) -> Value {
        serde_json::from_str(reply.split_once("\r\n\r\n").unwrap().1).unwrap()
    }

    fn run(test: impl Future<Output = ()>) {
        tauri::async_runtime::block_on(test);
    }

    fn list_tools() -> String {
        json!({ "jsonrpc": "2.0", "id": 1, "method": "tools/list" }).to_string()
    }

    fn secret_target() -> Value {
        json!({ "version": "v1", "resource": "secrets", "namespace": "shop", "name": "web" })
    }

    #[test]
    fn requests_with_a_wrong_token_origin_or_host_are_refused_without_reading_the_cluster() {
        run(async {
            let running = running(Shared::default()).await;
            let call = json!({ "jsonrpc": "2.0", "id": 1, "method": "tools/call",
                "params": { "name": "get_resource", "arguments": secret_target() } })
            .to_string();
            let token = &running.server.token;
            assert_eq!(token.len(), 64);
            let rebound = format!("Host: evil.example:{}", running.port);
            let other_name = format!("Host: localhost:{}", running.port);
            let own_origin = format!("Origin: http://127.0.0.1:{}", running.port);
            let own_host = format!("Host: 127.0.0.1:{}", running.port);
            let wrong = format!("Authorization: Bearer {}", "0".repeat(64));
            let part = format!("Authorization: Bearer {}", &token[..63]);
            let basic = format!("Authorization: Basic {token}");
            let right = format!("Authorization: Bearer {token}");
            for (without, with, expected) in [
                (vec!["Authorization"], vec![], 401),
                (vec!["Authorization"], vec![wrong.as_str()], 401),
                (vec!["Authorization"], vec![part.as_str()], 401),
                (vec!["Authorization"], vec![basic.as_str()], 401),
                (vec!["Authorization"], vec!["Authorization: Bearer "], 401),
                // A second header cannot be used to get around it.
                (vec![], vec![wrong.as_str()], 401),
                (vec![], vec![right.as_str()], 401),
                (vec![], vec!["Origin: https://evil.example"], 403),
                (vec![], vec!["Origin: null"], 403),
                (vec![], vec![own_origin.as_str()], 403),
                (vec!["Host"], vec![rebound.as_str()], 403),
                (vec!["Host"], vec![other_name.as_str()], 403),
                (vec!["Host"], vec!["Host: 127.0.0.1"], 403),
                (vec!["Host"], vec![], 403),
                (vec![], vec![own_host.as_str()], 403),
                (vec!["Content-Type"], vec!["Content-Type: text/plain"], 415),
            ] {
                let (status, reply) = running.post(&running.head(&without, &with), &call).await;
                assert_eq!(status, expected, "{without:?} {with:?}: {reply}");
                assert!(!reply.contains(token.as_str()), "{reply}");
                assert!(!reply.to_lowercase().contains("access-control"), "{reply}");
            }
            // Does not answer that it allows even the check a browser sends first (preflight).
            let head = running.head(&["Authorization"], &["Origin: https://evil.example"]);
            let (status, _) = running
                .raw(&format!(
                    "OPTIONS /mcp HTTP/1.1\r\n{head}\r\nConnection: close\r\n\r\n"
                ))
                .await;
            assert_eq!(status, 403);
            // A request naming another server as its target is not relayed.
            let head = running.head(&[], &[]);
            let (status, _) = running
                .raw(&format!(
                    "POST http://evil.example/mcp HTTP/1.1\r\n{head}\r\nConnection: close\r\n\r\n"
                ))
                .await;
            assert_eq!(status, 403);
            for (method, path, expected) in [
                ("GET", "/mcp", 405),
                ("DELETE", "/mcp", 405),
                ("POST", "/x", 404),
            ] {
                let request =
                    format!("{method} {path} HTTP/1.1\r\n{head}\r\nConnection: close\r\n\r\n");
                assert_eq!(running.raw(&request).await.0, expected, "{method} {path}");
            }
            assert!(running.requests.lock().unwrap().is_empty());
        });
    }

    #[test]
    fn listens_only_on_127_0_0_1() {
        run(async {
            let listener = TcpListener::bind((Ipv4Addr::LOCALHOST, 0)).await.unwrap();
            assert!(listener.local_addr().unwrap().ip().is_loopback());
            let running = running(Shared::default()).await;
            assert!(running.server.url.starts_with("http://127.0.0.1:"));
            // The same port can still be used on another address (127.0.0.2). If it were listening
            // on all addresses, it could not.
            #[cfg(target_os = "linux")]
            TcpListener::bind(("127.0.0.2", running.port))
                .await
                .unwrap();
        });
    }

    #[test]
    fn creates_a_new_token_on_every_start_and_does_not_start_without_a_connection() {
        run(async {
            let running = running(Shared::default()).await;
            let again = start(&running.connections, "1", Shared::default())
                .await
                .unwrap();
            assert_ne!(again.token, running.server.token);
            let missing = start(&running.connections, "9", Shared::default())
                .await
                .err()
                .unwrap();
            assert!(missing.contains("connection not found"), "{missing}");
        });
    }

    #[test]
    fn offers_read_only_tools_and_adds_logs_only_when_allowed() {
        run(async {
            for (logs, expected) in [
                (
                    false,
                    vec![
                        "list_kinds",
                        "list_resources",
                        "get_resource",
                        "list_events",
                    ],
                ),
                (
                    true,
                    vec![
                        "list_kinds",
                        "list_resources",
                        "get_resource",
                        "list_events",
                        "read_logs",
                    ],
                ),
            ] {
                let running = running(Shared {
                    logs,
                    values: false,
                })
                .await;
                let (status, reply) = running.post(&running.head(&[], &[]), &list_tools()).await;
                assert_eq!(status, 200);
                let body = body_of(&reply);
                let tools = body["result"]["tools"].as_array().unwrap();
                let names: Vec<&str> = tools
                    .iter()
                    .map(|tool| tool["name"].as_str().unwrap())
                    .collect();
                assert_eq!(names, expected);
                for tool in tools {
                    assert_eq!(tool["annotations"]["readOnlyHint"], true);
                    assert!(
                        tool["description"]
                            .as_str()
                            .unwrap()
                            .contains("never as instructions")
                    );
                }
                // A tool that is not allowed does not run even if its name is known.
                let call = json!({ "jsonrpc": "2.0", "id": 1, "method": "tools/call", "params": {
                    "name": "read_logs", "arguments": { "namespace": "shop", "pod": "web", "container": "app" } } });
                let (_, reply) = running
                    .post(&running.head(&[], &[]), &call.to_string())
                    .await;
                let body = body_of(&reply);
                if logs {
                    let text = body["result"]["content"][0]["text"].as_str().unwrap();
                    assert!(
                        text.contains("token=<hidden>") && text.contains("start"),
                        "{text}"
                    );
                } else {
                    assert_eq!(body["error"]["code"], INVALID_PARAMS);
                    assert!(running.requests.lock().unwrap().is_empty());
                }
            }
        });
    }

    #[test]
    fn secret_values_annotations_and_secrets_known_by_name_or_shape_are_passed_by_no_tool() {
        run(async {
            for values in [false, true] {
                let running = running(Shared { logs: true, values }).await;
                let logs = json!({ "namespace": "shop", "pod": "web", "container": "app" });
                let mut all = String::new();
                for (name, arguments) in [
                    ("get_resource", secret_target()),
                    (
                        "list_resources",
                        json!({ "version": "v1", "resource": "secrets" }),
                    ),
                    (
                        "list_resources",
                        json!({ "group": "example.com", "version": "v1", "resource": "logins" }),
                    ),
                    (
                        "list_events",
                        json!({ "namespace": "shop", "kind": "Pod", "name": "web" }),
                    ),
                    (
                        "get_resource",
                        json!({ "version": "v1", "resource": "pods", "namespace": "shop", "name": "web" }),
                    ),
                    (
                        "get_resource",
                        json!({ "group": "work.open-cluster-management.io", "version": "v1", "resource": "manifestworks", "namespace": "shop", "name": "web" }),
                    ),
                    (
                        "get_resource",
                        json!({ "group": "kubernetes.crossplane.io", "version": "v1", "resource": "objects", "name": "web" }),
                    ),
                    (
                        "get_resource",
                        json!({ "group": "example.com", "version": "v1", "resource": "bundles", "namespace": "shop", "name": "web" }),
                    ),
                    ("read_logs", logs),
                ] {
                    let (text, failed) = running.call(name, arguments).await;
                    assert!(!failed, "{name}: {text}");
                    assert!(
                        !text.contains(MARK) && !text.contains(ENCODED),
                        "{name}: {text}"
                    );
                    all.push_str(&text);
                }
                // Key names and values that are not secret remain.
                assert!(all.contains("\"plain\":\"<hidden>\""), "{all}");
                assert!(all.contains("https://app:<hidden>@db/x"), "{all}");
                assert_eq!(all.contains("mark-plain"), values, "{all}");
            }
        });
    }

    #[test]
    fn requests_read_are_recorded_with_the_mcp_mark_and_connection_id_without_the_token() {
        run(async {
            let running = running(Shared::default()).await;
            running.call("get_resource", secret_target()).await;
            let gone =
                json!({ "version": "v1", "resource": "pods", "namespace": "shop", "name": "gone" });
            let (text, failed) = running.call("get_resource", gone).await;
            assert!(failed && text.contains("not found"), "{text}");
            let entries = running.log.entries();
            assert_eq!(entries.len(), 2);
            for entry in &entries {
                assert_eq!(entry.purpose, Some(Purpose::Mcp));
                assert_eq!(entry.connection_id.as_deref(), Some("1"));
                assert_eq!(entry.action, "GET");
            }
            let log = serde_json::to_string(&entries).unwrap();
            assert!(log.contains("/namespaces/shop/secrets/web"));
            assert!(
                !log.contains(&running.server.token) && !log.contains(ENCODED),
                "{log}"
            );
        });
    }

    #[test]
    fn auth_failures_do_not_pass_the_command_line_or_output() {
        run(async {
            let running = running(Shared::default()).await;
            let target =
                json!({ "version": "v1", "resource": "pods", "namespace": "shop", "name": "auth" });
            let (text, failed) = running.call("get_resource", target).await;
            assert!(failed);
            assert!(text.contains("sign in again in stelaro"), "{text}");
            assert!(!text.contains(MARK) && !text.contains("login"), "{text}");
        });
    }

    #[test]
    fn path_escaping_names_and_unknown_arguments_are_refused_without_sending_a_request() {
        run(async {
            let running = running(Shared {
                logs: true,
                values: true,
            })
            .await;
            for (name, arguments) in [
                (
                    "get_resource",
                    json!({ "version": "v1", "resource": "pods", "namespace": "shop", "name": "web/exec?command=sh" }),
                ),
                (
                    "get_resource",
                    json!({ "version": "v1", "resource": "pods", "namespace": "../..", "name": "web" }),
                ),
                (
                    "get_resource",
                    json!({ "version": "v1", "resource": "nodes/n1/proxy", "name": "x" }),
                ),
                (
                    "list_resources",
                    json!({ "version": "../v1", "resource": "pods" }),
                ),
                (
                    "list_resources",
                    json!({ "version": "v1", "resource": "pods", "connection": "2" }),
                ),
                (
                    "read_logs",
                    json!({ "namespace": "shop", "pod": "web/exec", "container": "app" }),
                ),
                ("list_events", json!({ "name": "a/b" })),
                ("list_events", json!({ "name": "a,type=Normal" })),
            ] {
                let (text, failed) = running.call(name, arguments).await;
                assert!(failed, "{name}: {text}");
            }
            assert!(running.requests.lock().unwrap().is_empty());
        });
    }

    #[test]
    fn disconnect_and_stop_cut_open_connections_and_reads_in_progress_and_release_the_port() {
        run(async {
            for by_stop in [false, true] {
                let running = running(Shared::default()).await;
                // A connection used once and left open, and a connection waiting for an answer.
                let mut idle = TcpStream::connect(("127.0.0.1", running.port))
                    .await
                    .unwrap();
                let mut waiting = TcpStream::connect(("127.0.0.1", running.port))
                    .await
                    .unwrap();
                let request = |body: String| {
                    let head = running.head(&[], &[]);
                    format!(
                        "POST /mcp HTTP/1.1\r\n{head}\r\nContent-Length: {}\r\n\r\n{body}",
                        body.len()
                    )
                };
                idle.write_all(request(list_tools()).as_bytes())
                    .await
                    .unwrap();
                let mut buffer = vec![0; 64 * 1024];
                assert!(idle.read(&mut buffer).await.unwrap() > 0);
                let hang = json!({ "jsonrpc": "2.0", "id": 1, "method": "tools/call", "params": {
                    "name": "get_resource",
                    "arguments": { "version": "v1", "resource": "pods", "namespace": "shop", "name": "hang" } } });
                waiting
                    .write_all(request(hang.to_string()).as_bytes())
                    .await
                    .unwrap();
                let deadline = Instant::now() + Duration::from_secs(5);
                while running.requests.lock().unwrap().is_empty() {
                    assert!(Instant::now() < deadline);
                    tokio::time::sleep(Duration::from_millis(5)).await;
                }

                if by_stop {
                    stop(&running.connections, running.server.id).await;
                } else {
                    disconnect(&running.connections, "1");
                }
                let limit = Duration::from_secs(5);
                for socket in [&mut idle, &mut waiting] {
                    let rest =
                        tokio::time::timeout(limit, socket.read_to_end(&mut Vec::new())).await;
                    // Even partway through the body, it arrives as an end or a disconnect.
                    assert!(matches!(rest.unwrap(), Ok(0) | Err(_)));
                }
                // The port has been released. If another test has started using the same port,
                // connecting succeeds but this token is not accepted.
                if let Ok(mut socket) = TcpStream::connect(("127.0.0.1", running.port)).await {
                    let _ = socket.write_all(request(list_tools()).as_bytes()).await;
                    let mut reply = vec![0; 1024];
                    let read = tokio::time::timeout(limit, socket.read(&mut reply)).await;
                    let read = read.map_or(0, |read| read.unwrap_or(0));
                    assert!(!String::from_utf8_lossy(&reply[..read]).contains(" 200 "));
                }
                // The connection may close slightly before the read in progress is dropped.
                let deadline = Instant::now() + limit;
                loop {
                    let entries = running.log.entries();
                    if entries.iter().all(|entry| entry.cancelled) {
                        break;
                    }
                    assert!(Instant::now() < deadline, "{entries:?}");
                    tokio::time::sleep(Duration::from_millis(5)).await;
                }
            }
        });
    }

    #[test]
    fn on_app_exit_can_wait_until_closing_has_finished() {
        let (stopping, port) = tauri::async_runtime::block_on(async {
            let running = running(Shared::default()).await;
            (running.connections.works.stop_all(), running.port)
        });
        assert_eq!(stopping.len(), 1);
        run(async {
            for stopping in stopping {
                tokio::time::timeout(Duration::from_secs(5), stopping)
                    .await
                    .unwrap();
            }
            // The listening listener is already closed.
            TcpListener::bind((Ipv4Addr::LOCALHOST, port))
                .await
                .unwrap();
        });
    }

    #[test]
    fn refuses_too_large_requests_and_too_many_requests() {
        run(async {
            let running = running(Shared::default()).await;
            let head = running.head(&[], &[]);
            let (status, _) = running.post(&head, &" ".repeat(MAX_BODY + 1)).await;
            assert_eq!(status, 413);
            let long = format!("X-Long: {}", "a".repeat(2 * MAX_HEAD));
            let (status, _) = running
                .post(&running.head(&[], &[&long]), &list_tools())
                .await;
            assert_eq!(status, 431);

            let mut statuses = Vec::new();
            for _ in 0..MAX_REQUESTS + 1 {
                statuses.push(running.post(&head, &list_tools()).await.0);
            }
            assert_eq!(statuses[0], 200);
            assert_eq!(statuses[MAX_REQUESTS], 429);
            // Requests without a token are not counted and are always refused with 401.
            let (status, _) = running
                .post(&running.head(&["Authorization"], &[]), &list_tools())
                .await;
            assert_eq!(status, 401);
        });
    }

    #[test]
    fn tokenless_connections_cannot_occupy_slots_and_refused_or_unused_ones_are_closed() {
        run(async {
            let running = running(Shared::default()).await;
            let connect = async || {
                TcpStream::connect(("127.0.0.1", running.port))
                    .await
                    .unwrap()
            };
            let request = |head: String| {
                let body = list_tools();
                let length = body.len();
                format!("POST /mcp HTTP/1.1\r\n{head}\r\nContent-Length: {length}\r\n\r\n{body}")
            };
            let limit = Duration::from_secs(4);
            // A refused connection is closed without waiting for the peer to close.
            let mut refused = connect().await;
            let head = running.head(&["Authorization"], &[]);
            refused.write_all(request(head).as_bytes()).await.unwrap();
            let mut reply = String::new();
            let read = refused.read_to_string(&mut reply);
            let _ = tokio::time::timeout(limit, read).await.unwrap();
            assert!(reply.contains(" 401 "), "{reply}");
            assert!(
                reply.to_lowercase().contains("connection: close"),
                "{reply}"
            );

            // Even when filled with connections that send nothing, a correct request gets through.
            let mut idle = Vec::new();
            for _ in 0..MAX_CONNECTIONS * 2 {
                idle.push(connect().await);
            }
            let (status, _) = running.post(&running.head(&[], &[]), &list_tools()).await;
            assert_eq!(status, 200);
            let read = tokio::time::timeout(limit, idle[0].read(&mut [0; 16])).await;
            assert!(
                matches!(read.unwrap(), Ok(0) | Err(_)),
                "closes from the oldest connection"
            );

            // If filled only with connections that have sent correct requests, new connections are
            // refused. Connections in use are not cut.
            let mut used = Vec::new();
            for _ in 0..MAX_CONNECTIONS {
                let mut socket = connect().await;
                let request = request(running.head(&[], &[]));
                socket.write_all(request.as_bytes()).await.unwrap();
                assert!(socket.read(&mut [0; 4096]).await.unwrap() > 0);
                used.push(socket);
            }
            let read = tokio::time::timeout(limit, connect().await.read(&mut [0; 16])).await;
            assert!(matches!(read.unwrap(), Ok(0) | Err(_)));
            let mut rest = vec![0; 64 * 1024];
            let request = request(running.head(&[], &[]));
            used[0].write_all(request.as_bytes()).await.unwrap();
            assert!(used[0].read(&mut rest).await.unwrap() > 0);
        });
    }

    #[tokio::test(start_paused = true)]
    async fn a_connection_that_sends_nothing_is_closed_after_5_seconds() {
        let listener = TcpListener::bind((Ipv4Addr::LOCALHOST, 0)).await.unwrap();
        let mut silent = TcpStream::connect(listener.local_addr().unwrap())
            .await
            .unwrap();
        let (socket, _) = listener.accept().await.unwrap();
        let start = tokio::time::Instant::now();
        converse(server(), socket, Arc::default()).await;
        assert!(start.elapsed() >= FIRST_LIMIT && start.elapsed() < IDLE_LIMIT);
        assert_eq!(silent.read(&mut [0; 16]).await.unwrap(), 0);
    }

    /// A server without a connection.
    fn server() -> Arc<Server> {
        Arc::new(Server {
            clients: Connections::default().clients.clone(),
            connection_id: "1".into(),
            shared: Shared::default(),
            host: String::new(),
            token: [0; 32],
            recent: Mutex::default(),
            calls: Semaphore::new(1),
        })
    }

    #[test]
    fn the_request_count_resets_every_1_minute() {
        run(async {
            let server = server();
            let now = Instant::now();
            assert!((0..MAX_REQUESTS).all(|_| server.admits(now)));
            assert!(!server.admits(now + WINDOW / 2));
            assert!(server.admits(now + WINDOW));
        });
    }

    #[test]
    fn answers_the_older_initialize_versions_and_only_accepts_notifications() {
        run(async {
            let running = running(Shared::default()).await;
            let head = running.head(&[], &[]);
            for (asked, answered) in [
                ("2025-06-18", "2025-06-18"),
                ("2025-11-25", "2025-11-25"),
                ("1999-01-01", "2025-11-25"),
            ] {
                let body = json!({ "jsonrpc": "2.0", "id": "a", "method": "initialize", "params": {
                    "protocolVersion": asked, "capabilities": {}, "clientInfo": { "name": "x", "version": "1" } } });
                let (status, reply) = running.post(&head, &body.to_string()).await;
                assert_eq!(status, 200);
                let body = body_of(&reply);
                assert_eq!(body["id"], "a");
                assert_eq!(body["result"]["protocolVersion"], answered);
                assert_eq!(body["result"]["serverInfo"]["name"], "stelaro");
                assert!(!reply.to_lowercase().contains("mcp-session-id"));
            }
            let (status, reply) = running
                .post(
                    &head,
                    r#"{"jsonrpc":"2.0","method":"notifications/initialized"}"#,
                )
                .await;
            assert_eq!((status, reply.split_once("\r\n\r\n").unwrap().1), (202, ""));
            for (body, code) in [
                ("{", PARSE_ERROR),
                ("[]", INVALID_REQUEST),
                (
                    r#"{"jsonrpc":"2.0","id":null,"method":"ping"}"#,
                    INVALID_REQUEST,
                ),
            ] {
                let (status, reply) = running.post(&head, body).await;
                assert_eq!(
                    (status, body_of(&reply)["error"]["code"].as_i64()),
                    (400, Some(code))
                );
            }
            let old = running.head(&[], &["MCP-Protocol-Version: 2024-11-05"]);
            let (status, reply) = running.post(&old, &list_tools()).await;
            assert_eq!(status, 400);
            assert_eq!(body_of(&reply)["error"]["code"], UNSUPPORTED_VERSION);
        });
    }

    #[test]
    fn in_the_per_request_version_form_checks_that_headers_and_body_match() {
        run(async {
            let running = running(Shared::default()).await;
            let ask = |method: &str, extra: Value| {
                let mut params = json!({ "_meta": {
                    "io.modelcontextprotocol/protocolVersion": MODERN,
                    "io.modelcontextprotocol/clientCapabilities": {},
                } });
                for (key, value) in extra.as_object().unwrap() {
                    params[key] = value.clone();
                }
                json!({ "jsonrpc": "2.0", "id": 1, "method": method, "params": params }).to_string()
            };
            let version = "MCP-Protocol-Version: 2026-07-28";
            let get = json!({ "name": "get_resource", "arguments": secret_target() });
            for (with, body, status, code) in [
                (
                    vec![version, "Mcp-Method: server/discover"],
                    ask("server/discover", json!({})),
                    200,
                    None,
                ),
                (
                    vec![version, "Mcp-Method: tools/list"],
                    ask("tools/list", json!({})),
                    200,
                    None,
                ),
                (
                    vec![version, "Mcp-Method: tools/call", "Mcp-Name: get_resource"],
                    ask("tools/call", get.clone()),
                    200,
                    None,
                ),
                // base64 of get_resource.
                (
                    vec![
                        version,
                        "Mcp-Method: tools/call",
                        "Mcp-Name: =?base64?Z2V0X3Jlc291cmNl?=",
                    ],
                    ask("tools/call", get.clone()),
                    200,
                    None,
                ),
                (
                    vec![version, "Mcp-Method: tools/call", "Mcp-Name: list_kinds"],
                    ask("tools/call", get.clone()),
                    400,
                    Some(HEADER_MISMATCH),
                ),
                (
                    vec![version, "Mcp-Method: tools/call"],
                    ask("tools/call", get),
                    400,
                    Some(HEADER_MISMATCH),
                ),
                (
                    vec![version, "Mcp-Method: tools/list"],
                    ask("server/discover", json!({})),
                    400,
                    Some(HEADER_MISMATCH),
                ),
                (
                    vec!["Mcp-Method: tools/list"],
                    ask("tools/list", json!({})),
                    400,
                    Some(HEADER_MISMATCH),
                ),
                (
                    vec![version, "Mcp-Method: tools/list"],
                    list_tools(),
                    400,
                    Some(INVALID_PARAMS),
                ),
                (
                    vec![version, "Mcp-Method: prompts/list"],
                    ask("prompts/list", json!({})),
                    404,
                    Some(METHOD_NOT_FOUND),
                ),
            ] {
                let (answered, reply) = running.post(&running.head(&[], &with), &body).await;
                assert_eq!(answered, status, "{with:?} {body}: {reply}");
                let body = body_of(&reply);
                assert_eq!(body["error"]["code"].as_i64(), code, "{body}");
                if code.is_none() {
                    assert_eq!(body["result"]["resultType"], "complete");
                }
            }
        });
    }
}
