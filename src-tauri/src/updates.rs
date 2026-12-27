//! Reads the latest published version from the GitHub Releases. It sends only when the user
//! presses, and at startup for those who enabled it in settings (at most once every 24 hours).
//! The request contains nothing about the user, the clusters or the current version. The proxy
//! follows environment variables, as for connecting.

use std::path::{Path, PathBuf};
use std::pin::Pin;
use std::sync::Arc;
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use http::{HeaderMap, StatusCode};
use http_body::Body as _;
use k8s_openapi::jiff::Timestamp;
use kube::client::{Body, ClientBuilder};
use kube::config::{AuthInfo, Kubeconfig};
use kube::{Client, Config};
use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Manager, State};

use crate::cluster::context_config;
use crate::connect_failure::{ConnectFailure, Stage};
use crate::operations::{OperationKind, OperationLog, error_chain, origin};

// Same as the destination that the UI (src/domain/update.ts) shows before pressing.
const SERVER: &str = "https://api.github.com";
const PATH: &str = "/repos/kunonon/stelaro/releases/latest";
const LIMIT: Duration = Duration::from_secs(15);
const MAX_BYTES: usize = 1024 * 1024;
/// The name of the saved last check (location is app_cache_dir). Losing it only means checking
/// again at the next start.
const LAST_CHECK: &str = "update-check.json";
/// Even if reopened at every start, do not send until this much time has passed since the last
/// check.
const STARTUP_INTERVAL_MS: u64 = 24 * 60 * 60 * 1000;

/// The latest published version. tag and notes are the text written on GitHub as is
/// (alias is the name used when re-reading the saved copy).
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
#[serde(rename_all(serialize = "camelCase"))]
pub struct Release {
    #[serde(rename(deserialize = "tag_name"), alias = "tag")]
    tag: String,
    #[serde(alias = "publishedAt")]
    published_at: Option<String>,
    #[serde(rename(deserialize = "body"), alias = "notes")]
    notes: Option<String>,
}

/// The result of the last check. Written to the saved file in this form too.
#[derive(Serialize, Deserialize, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct LastCheck {
    /// The time it was sent (UNIX milliseconds).
    checked_at: u64,
    /// The version read. null if unreadable, with the reason in error.
    release: Option<Release>,
    error: Option<String>,
}

impl LastCheck {
    fn of(checked_at: u64, answer: &Result<Release, String>) -> Self {
        Self {
            checked_at,
            release: answer.as_ref().ok().cloned(),
            error: answer.as_ref().err().cloned(),
        }
    }
}

fn last_check_path(app: &AppHandle) -> Result<PathBuf, String> {
    let directory = app
        .path()
        .app_cache_dir()
        .map_err(|error| error.to_string())?;
    Ok(directory.join(LAST_CHECK))
}

fn now_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_or(0, |elapsed| elapsed.as_millis() as u64)
}

/// The check when the user presses. The result is also saved so the next start does not show an old
/// one (the result is returned even if it cannot be written).
#[tauri::command]
pub async fn latest_release(
    app: AppHandle,
    log: State<'_, Arc<OperationLog>>,
) -> Result<Release, String> {
    let checked_at = now_ms();
    let answer = read(SERVER, LIMIT, log.inner()).await;
    if let Ok(path) = last_check_path(&app) {
        let _ = keep(&path, &LastCheck::of(checked_at, &answer), &log);
    }
    answer
}

/// The check at startup. The UI calls it only at startup for those who enabled it in settings.
#[tauri::command]
pub async fn startup_release(
    app: AppHandle,
    log: State<'_, Arc<OperationLog>>,
) -> Result<LastCheck, String> {
    let path = last_check_path(&app)?;
    Ok(at_startup(&path, now_ms(), SERVER, log.inner()).await)
}

/// Sends if enough time has passed since the last check; otherwise returns the previous result
/// without sending.
async fn at_startup(path: &Path, now: u64, server: &str, log: &Arc<OperationLog>) -> LastCheck {
    // After the clock is set back, the saved time is in the future. Then check again.
    let last = std::fs::read(path)
        .ok()
        .and_then(|bytes| serde_json::from_slice::<LastCheck>(&bytes).ok())
        .filter(|last| last.checked_at <= now && now - last.checked_at < STARTUP_INTERVAL_MS);
    if let Some(last) = last {
        return last;
    }
    // Write before sending so that exiting while waiting for the answer does not cause sending on
    // every reopen. If it cannot be written, the frequency cannot be guaranteed, so do not send.
    let started = LastCheck::of(
        now,
        &Err("The app was closed before GitHub answered.".to_owned()),
    );
    if let Err(error) = keep(path, &started, log) {
        return LastCheck::of(
            now,
            &Err(format!(
                "Nothing was sent, because the time of the check could not be saved: {error}"
            )),
        );
    }
    let check = LastCheck::of(now, &read(server, LIMIT, log).await);
    let _ = keep(path, &check, log);
    check
}

fn keep(path: &Path, check: &LastCheck, log: &OperationLog) -> Result<(), String> {
    let target = path.display().to_string();
    log.record(OperationKind::File, None, "write", target, || {
        if let Some(directory) = path.parent() {
            std::fs::create_dir_all(directory).map_err(|error| error.to_string())?;
        }
        let contents = serde_json::to_vec(check).map_err(|error| error.to_string())?;
        std::fs::write(path, contents).map_err(|error| error.to_string())
    })
}

/// Failures are returned as text shown in the UI as is.
async fn read(server: &str, limit: Duration, log: &Arc<OperationLog>) -> Result<Release, String> {
    let answer = async {
        tokio::time::timeout(limit, request(server))
            .await
            .unwrap_or_else(|_| {
                Err(format!(
                    "GitHub did not answer within {} seconds.",
                    limit.as_secs()
                ))
            })
    };
    let target = format!("{server}{PATH}");
    log.record_async(OperationKind::Web, None, "GET", target, false, answer)
        .await
}

async fn request(server: &str) -> Result<Release, String> {
    // Built the same way as connecting (context_config), so that proxy environment variables and
    // NO_PROXY are read in one way.
    let place: Kubeconfig = serde_json::from_value(serde_json::json!({
        "clusters": [{ "name": "github", "cluster": { "server": server } }],
        "users": [{ "name": "none", "user": {} }],
        "contexts": [{ "name": "github", "context": { "cluster": "github", "user": "none" } }],
    }))
    .map_err(|error| error.to_string())?;
    let config = context_config(place, "github", "default".to_owned()).await?;
    let proxy = config.proxy_url.as_ref().map(origin);
    let client = client(config)?;
    let request = http::Request::get(PATH)
        // GitHub rejects requests without a User-Agent. The version is not written.
        .header(http::header::USER_AGENT, "stelaro")
        .header(http::header::ACCEPT, "application/vnd.github+json")
        .header("X-GitHub-Api-Version", "2022-11-28")
        .body(Body::empty())
        .map_err(|error| error.to_string())?;
    let response = client
        .send(request)
        .await
        .map_err(|error| unreachable_text(&error, proxy))?;
    if response.status() != StatusCode::OK {
        return Err(refusal(response.status(), response.headers()));
    }
    let body = read_body(response.into_body()).await?;
    serde_json::from_slice(&body)
        .map_err(|error| format!("The answer from GitHub could not be read: {error}"))
}

/// A Client that attaches no credentials and sends only once.
fn client(mut config: Config) -> Result<Client, String> {
    config.auth_info = AuthInfo::default();
    config.default_retry = false;
    let proxy = config.proxy_url.as_ref().map(origin);
    let builder = ClientBuilder::try_from(config).map_err(|error| match proxy {
        // kube messages include the proxy URL with its credentials.
        Some(proxy) => format!(
            "The proxy {proxy} from the environment cannot be used. Only http://, https://, and socks5:// proxies are supported."
        ),
        None => error.to_string(),
    })?;
    Ok(builder.build())
}

fn unreachable_text(error: &kube::Error, proxy: Option<String>) -> String {
    let failure = ConnectFailure::request(Some(error), String::new(), proxy);
    let place = match (&failure.proxy, failure.stage) {
        (Some(proxy), _) if failure.at_proxy => format!("Could not get through the proxy {proxy}"),
        (_, Some(Stage::Dns)) => "Could not find the address of api.github.com".to_owned(),
        (_, Some(Stage::Tcp)) => "Could not connect to api.github.com".to_owned(),
        (_, Some(Stage::Tls)) => "Could not make a secure connection to api.github.com".to_owned(),
        _ => "Could not reach api.github.com".to_owned(),
    };
    format!("{place}: {}", error_chain(error))
}

/// The reason for a non-200 response.
fn refusal(status: StatusCode, headers: &HeaderMap) -> String {
    let header = |name: &str| headers.get(name).and_then(|value| value.to_str().ok());
    let limited = status == StatusCode::TOO_MANY_REQUESTS
        || (status == StatusCode::FORBIDDEN && header("x-ratelimit-remaining") == Some("0"));
    if limited {
        let reset = header("x-ratelimit-reset")
            .and_then(|seconds| Timestamp::from_second(seconds.parse().ok()?).ok())
            .map(|time| format!(" after {}", time.strftime("%H:%M UTC")))
            .unwrap_or_else(|| " later".to_owned());
        return format!(
            "GitHub is limiting requests from this network (HTTP {}). Try again{reset}.",
            status.as_u16()
        );
    }
    if status == StatusCode::NOT_FOUND {
        // GitHub returns the same 404 for no Release and for a repository it cannot show.
        return "GitHub shows no published release (HTTP 404). Either none has been published yet, or the repository is private.".to_owned();
    }
    if status.is_redirection() {
        return format!(
            "The repository seems to have moved (HTTP {}).",
            status.as_u16()
        );
    }
    format!("GitHub answered with HTTP {}.", status.as_u16())
}

async fn read_body(mut body: Body) -> Result<Vec<u8>, String> {
    let mut bytes = Vec::new();
    while let Some(frame) =
        std::future::poll_fn(|context| Pin::new(&mut body).poll_frame(context)).await
    {
        let frame =
            frame.map_err(|error| format!("The answer from GitHub was cut off: {error}"))?;
        if let Ok(data) = frame.into_data() {
            bytes.extend_from_slice(&data);
        }
        if bytes.len() > MAX_BYTES {
            return Err("The answer from GitHub is too large to read.".to_owned());
        }
    }
    Ok(bytes)
}

#[cfg(test)]
mod tests {
    use tokio::io::{AsyncReadExt, AsyncWriteExt};

    use super::*;

    /// A fake GitHub that answers only once. The second returned value is the full text of the
    /// received request.
    async fn github(answer: String) -> (String, tokio::task::JoinHandle<String>) {
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let server = format!("http://{}", listener.local_addr().unwrap());
        let received = tokio::spawn(async move {
            let (mut stream, _) = listener.accept().await.unwrap();
            let mut request = Vec::new();
            while !request.ends_with(b"\r\n\r\n") {
                request.push(stream.read_u8().await.unwrap());
            }
            let _ = stream.write_all(answer.as_bytes()).await;
            String::from_utf8(request).unwrap()
        });
        (server, received)
    }

    fn answer(status: &str, headers: &str, body: &str) -> String {
        format!(
            "HTTP/1.1 {status}\r\n{headers}content-length: {}\r\nconnection: close\r\n\r\n{body}",
            body.len()
        )
    }

    async fn failure(status: &str, headers: &str, body: &str) -> String {
        let (server, _) = github(answer(status, headers, body)).await;
        read(&server, LIMIT, &Arc::default()).await.unwrap_err()
    }

    #[tokio::test]
    async fn reads_the_latest_version_without_sending_user_or_cluster_info_and_records_it() {
        let body = r#"{"tag_name":"v0.7.0","published_at":"2026-12-20T00:00:00Z","body":"<b>Notes</b>","html_url":"https://example.com"}"#;
        let (server, received) = github(answer("200 OK", "", body)).await;
        let log = Arc::new(OperationLog::default());
        let release = read(&server, LIMIT, &log).await.unwrap();
        assert_eq!(
            serde_json::to_value(&release).unwrap(),
            serde_json::json!({
                "tag": "v0.7.0",
                "publishedAt": "2026-12-20T00:00:00Z",
                "notes": "<b>Notes</b>",
            })
        );

        let request = received.await.unwrap();
        let mut lines = request.trim_end().lines();
        assert_eq!(lines.next(), Some(&*format!("GET {PATH} HTTP/1.1")));
        let mut headers: Vec<_> = lines
            .filter(|line| !line.starts_with("host: ") && !line.starts_with("accept-encoding: "))
            .collect();
        headers.sort_unstable();
        assert_eq!(
            headers,
            [
                "accept: application/vnd.github+json",
                "user-agent: stelaro",
                "x-github-api-version: 2022-11-28",
            ]
        );

        let [operation] = log.entries().try_into().unwrap();
        assert_eq!(operation.kind, OperationKind::Web);
        assert_eq!(operation.context, None);
        assert_eq!(operation.target, format!("{server}{PATH}"));
        assert_eq!(operation.error, None);
        assert!(operation.duration_ms.is_some());
    }

    fn temporary(name: &str) -> PathBuf {
        let directory =
            std::env::temp_dir().join(format!("stelaro-updates-{name}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&directory);
        directory
    }

    fn requests(log: &OperationLog) -> usize {
        log.entries()
            .iter()
            .filter(|operation| operation.kind == OperationKind::Web)
            .count()
    }

    #[tokio::test]
    async fn startup_check_sends_once_per_24_hours_and_returns_the_previous_result_meanwhile() {
        let directory = temporary("daily");
        let path = directory.join("cache").join(LAST_CHECK);
        let log = Arc::new(OperationLog::default());
        let body = r#"{"tag_name":"v0.7.0","published_at":"2026-12-20T00:00:00Z","body":"Notes"}"#;
        let (server, _received) = github(answer("200 OK", "", body)).await;
        let now = 1_798_000_000_000;
        let first = at_startup(&path, now, &server, &log).await;
        assert_eq!(first.checked_at, now);
        assert_eq!(first.release.as_ref().unwrap().tag, "v0.7.0");
        assert_eq!(requests(&log), 1);

        // The fake GitHub answers only once. If it had sent, this would fail.
        let again = at_startup(&path, now + STARTUP_INTERVAL_MS - 1, &server, &log).await;
        assert_eq!(again, first);
        assert_eq!(requests(&log), 1);

        let gone = "http://127.0.0.1:1";
        let next_day = now + STARTUP_INTERVAL_MS;
        let failed = at_startup(&path, next_day, gone, &log).await;
        assert_eq!(requests(&log), 2);
        assert_eq!(failed.release, None);
        assert!(
            failed
                .error
                .as_ref()
                .unwrap()
                .starts_with("Could not connect to api.github.com: ")
        );
        // Even after a failure, it does not send on every reopen.
        assert_eq!(at_startup(&path, next_day + 1, gone, &log).await, failed);
        assert_eq!(requests(&log), 2);
        // After the clock is set back, the saved time is in the future.
        at_startup(&path, now, gone, &log).await;
        assert_eq!(requests(&log), 3);
        std::fs::remove_dir_all(directory).unwrap();
    }

    #[tokio::test]
    async fn returns_a_reason_without_sending_when_the_send_time_cannot_be_written() {
        let directory = temporary("unwritable");
        std::fs::create_dir_all(&directory).unwrap();
        // The parent of the location is a file.
        let file = directory.join("file");
        std::fs::write(&file, "x").unwrap();
        let log = Arc::new(OperationLog::default());
        let check = at_startup(
            &file.join(LAST_CHECK),
            1_798_000_000_000,
            "http://127.0.0.1:1",
            &log,
        )
        .await;
        assert_eq!(requests(&log), 0);
        assert!(check.error.unwrap().starts_with("Nothing was sent, "));
        std::fs::remove_dir_all(directory).unwrap();
    }

    #[tokio::test]
    async fn gives_a_different_reason_per_response_for_a_failed_check() {
        let missing = failure("404 Not Found", "", "{}").await;
        assert!(missing.contains("none has been published yet, or the repository is private"));
        assert_eq!(
            failure(
                "403 Forbidden",
                "x-ratelimit-remaining: 0\r\nx-ratelimit-reset: 1798000000\r\n",
                "{}"
            )
            .await,
            "GitHub is limiting requests from this network (HTTP 403). Try again after 04:26 UTC."
        );
        assert_eq!(
            failure("429 Too Many Requests", "", "{}").await,
            "GitHub is limiting requests from this network (HTTP 429). Try again later."
        );
        assert_eq!(
            failure("403 Forbidden", "x-ratelimit-remaining: 12\r\n", "{}").await,
            "GitHub answered with HTTP 403."
        );
        assert_eq!(
            failure("301 Moved Permanently", "location: /x\r\n", "").await,
            "The repository seems to have moved (HTTP 301)."
        );
        assert_eq!(
            failure("502 Bad Gateway", "", "").await,
            "GitHub answered with HTTP 502."
        );
        assert!(
            failure("200 OK", "", "<html>sign in</html>")
                .await
                .starts_with("The answer from GitHub could not be read: ")
        );
        assert_eq!(
            failure("200 OK", "", &"x".repeat(MAX_BYTES + 1)).await,
            "The answer from GitHub is too large to read."
        );
    }

    #[tokio::test]
    async fn connection_failure_and_no_answer_give_a_reason_and_are_recorded_as_failures() {
        let log = Arc::new(OperationLog::default());
        let refused = read("http://127.0.0.1:1", LIMIT, &log).await.unwrap_err();
        assert!(
            refused.starts_with("Could not connect to api.github.com: "),
            "{refused}"
        );
        assert_eq!(log.entries()[0].error, Some(refused));

        let silent = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let server = format!("http://{}", silent.local_addr().unwrap());
        assert_eq!(
            read(&server, Duration::from_millis(50), &log)
                .await
                .unwrap_err(),
            "GitHub did not answer within 0 seconds."
        );
    }

    #[tokio::test]
    async fn does_not_show_proxy_credentials_in_the_failure_message() {
        // An unusable kind of proxy.
        let mut config = Config::new(SERVER.parse().unwrap());
        config.proxy_url = Some("socks4://someone:hidden@proxy:1080".parse().unwrap());
        let unusable = client(config).err().unwrap();
        assert!(unusable.starts_with("The proxy socks4://proxy:1080 from the environment"));

        // A proxy that cannot be connected to. Nothing is sent to the destination (GitHub).
        let proxy: http::Uri = "http://someone:hidden@127.0.0.1:1".parse().unwrap();
        let mut config = Config::new(SERVER.parse().unwrap());
        config.proxy_url = Some(proxy.clone());
        let request = http::Request::get(PATH).body(Body::empty()).unwrap();
        let error = client(config).unwrap().send(request).await.unwrap_err();
        let unreachable = unreachable_text(&error, Some(origin(&proxy)));
        assert!(unreachable.starts_with("Could not get through the proxy http://127.0.0.1:1: "));
        for text in [unusable, unreachable] {
            assert!(
                !text.contains("hidden") && !text.contains("someone"),
                "{text}"
            );
        }
    }
}
