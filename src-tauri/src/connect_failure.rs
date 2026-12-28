//! When a connection fails, decides which stage it stopped at from the kind of error returned. Does
//! not probe again with another connection, because running the auth command again reopens the
//! login screen and the result of the probe can differ from the original failure. If it cannot be
//! decided, it is Unknown and the original message is shown.

use std::error::Error;
use std::io::ErrorKind;

use kube::client::AuthError;
use rustls::CertificateError;
use serde::Serialize;

use crate::auth_exec::Missing;
use crate::sign_in::SignInRequired;

#[derive(Serialize, Clone, Copy, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub enum Stage {
    AuthCommand,
    Dns,
    Tcp,
    Tls,
    ApiServer,
    /// Communication started, but the stage it stopped at cannot be determined.
    Unknown,
}

/// Kind of reason for stopping, used to choose the next step.
#[derive(Serialize, Clone, Debug, PartialEq)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum Cause {
    CommandNotFound {
        command: Box<str>,
        /// The PATH searched. None if a path was written in the name and nothing was searched.
        path: Option<Box<str>>,
    },
    /// It ran but ended with a failing exit code.
    CommandFailed,
    /// It could not be started (no execute permission, incomplete kubeconfig specification and so
    /// on; CommandNotFound when it is not found).
    CommandNotStarted,
    /// It finished running, but no credentials could be read from the output.
    CommandOutputInvalid,
    Refused,
    /// Timed out before connecting.
    TimedOut,
    /// No response arrived after connecting.
    NoResponse,
    UnknownIssuer,
    ServerCertificateExpired,
    NameMismatch,
    Unauthorized,
    /// Connected to the proxy, but it would not connect onward.
    ProxyRefused,
    ProxyLogin,
    ProxyUnreachable,
}

/// A connect or reconnect failure. Sent to the UI as is.
#[derive(Serialize, Clone, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct ConnectFailure {
    /// None for failures before communication starts (such as a kubeconfig error).
    pub stage: Option<Stage>,
    /// A message that can also be kept in records. Does not include the standard error of the auth
    /// command.
    pub message: String,
    pub cause: Option<Cause>,
    /// The last few lines of the auth command's standard error. Shown only in the UI.
    pub output: Option<Box<str>>,
    /// URL of the proxy that was used (with credentials removed).
    pub proxy: Option<Box<str>>,
    /// Whether what it stopped at is the proxy rather than the API server.
    pub at_proxy: bool,
    /// Whether waiting for it to become reachable might let it connect.
    pub retry_when_reachable: bool,
}

impl std::fmt::Display for ConnectFailure {
    fn fmt(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        formatter.write_str(&self.message)
    }
}

impl From<&str> for ConnectFailure {
    fn from(message: &str) -> Self {
        message.to_owned().into()
    }
}

impl From<String> for ConnectFailure {
    fn from(message: String) -> Self {
        Self {
            stage: None,
            message,
            cause: None,
            output: None,
            proxy: None,
            at_proxy: false,
            retry_when_reachable: false,
        }
    }
}

/// Number of lines of standard error shown in the UI.
const OUTPUT_LINES: usize = 10;

fn last_lines(output: &str) -> String {
    let lines: Vec<_> = output.trim_end().lines().collect();
    lines[lines.len().saturating_sub(OUTPUT_LINES)..].join("\n")
}

impl From<Missing> for Cause {
    fn from(Missing { command, path }: Missing) -> Self {
        Self::CommandNotFound {
            command: command.into(),
            path: path.map(Into::into),
        }
    }
}

/// Kind of auth command failure. None if it cannot be determined to be a command failure.
pub(crate) fn auth_cause(error: &AuthError) -> Option<Cause> {
    match error {
        AuthError::AuthExecRun { .. } => Some(Cause::CommandFailed),
        AuthError::AuthExecStart(_)
        | AuthError::AuthExecSerialize(_)
        | AuthError::MissingCommand
        | AuthError::ExecMissingClusterInfo => Some(Cause::CommandNotStarted),
        AuthError::AuthExecParse(_)
        | AuthError::AuthExec(_)
        | AuthError::ExecPluginFailed
        | AuthError::MalformedTokenExpirationDate(_)
        | AuthError::InvalidBearerToken(_)
        | AuthError::UnrefreshableTokenResponse => Some(Cause::CommandOutputInvalid),
        _ => None,
    }
}

impl ConnectFailure {
    /// An auth command failure. output is the tail of standard error.
    pub(crate) fn auth(message: String, output: Option<&str>, cause: Option<Cause>) -> Self {
        Self {
            stage: Some(Stage::AuthCommand),
            cause,
            output: output.map(|output| last_lines(output).into()),
            ..message.into()
        }
    }

    /// A request failure. error is the error received (None if it was cut off by timeout), message
    /// is its text.
    pub(crate) fn request(
        error: Option<&kube::Error>,
        message: String,
        proxy: Option<String>,
    ) -> Self {
        let place = match error {
            None => Place::api(Some(Cause::NoResponse)),
            Some(kube::Error::Service(inner)) => {
                if let Some(stopped) = inner.downcast_ref::<SignInRequired>() {
                    return Self::auth(
                        stopped.recorded().to_owned(),
                        stopped.output(),
                        stopped.cause(),
                    );
                }
                if let Some(auth) = inner.downcast_ref::<AuthError>() {
                    return Self::auth(message, None, auth_cause(auth));
                }
                place_of(&**inner)
            }
            Some(kube::Error::HyperError(inner)) => place_of(inner),
            Some(kube::Error::Api(status)) if status.code == 401 => {
                Place::api(Some(Cause::Unauthorized))
            }
            Some(_) => Place::api(None),
        };
        let retry_when_reachable = place.can_wait();
        Self {
            stage: Some(place.stage),
            cause: place.cause,
            // For a connection through a proxy, the DNS and TCP peer is always the proxy.
            at_proxy: proxy.is_some()
                && (place.at_proxy || matches!(place.stage, Stage::Dns | Stage::Tcp)),
            proxy: proxy.map(Into::into),
            retry_when_reachable,
            ..message.into()
        }
    }
}

/// Fixed messages of libraries (rustls, tokio-rustls, hyper, tungstenite) meaning the connection
/// was cut without announcing the end. Messages sent by the peer and messages of other causes
/// (refusal, timeout, certificate and so on) are not included.
const CUT_TEXTS: [&str; 5] = [
    "tls handshake eof",
    "peer closed connection without sending TLS close_notify",
    "unexpected EOF during chunk size line",
    "connection closed before message completed",
    "Connection reset without closing handshake",
];
// As with other failure messages, no period (the UI appends text after it).
const CUT: &str = "The connection to the cluster closed unexpectedly";

fn is_cut(text: &str) -> bool {
    CUT_TEXTS.iter().any(|cut| text.contains(cut))
}

/// Message for a communication failure with the cluster. When the connection was cut without any
/// notice, replaces it with one sentence the user can understand. Otherwise returns it as is. The
/// original message remains in the Operation Log of that request. Not used for communication with
/// peers other than the cluster.
pub(crate) fn plain(text: String) -> String {
    if is_cut(&text) { CUT.to_owned() } else { text }
}

/// Message for a failure after switching to WebSocket. The Operation Log records only up to the
/// switch, so the original message is appended as a second line. The UI splits this shape in
/// domain/error-text.ts and shows the second line only when expanded.
pub(crate) fn plain_with_details(text: String) -> String {
    if is_cut(&text) {
        format!("{CUT}\nDetails: {text}")
    } else {
        text
    }
}

/// Where it stopped, as decided from the error.
pub(crate) struct Place {
    stage: Stage,
    cause: Option<Cause>,
    at_proxy: bool,
    /// Cut off during the handshake without giving a reason.
    cut: bool,
}

impl Place {
    fn at(stage: Stage, cause: Option<Cause>) -> Self {
        Self {
            stage,
            cause,
            at_proxy: false,
            cut: false,
        }
    }

    fn api(cause: Option<Cause>) -> Self {
        Self::at(Stage::ApiServer, cause)
    }

    /// Whether it can change if waited for. This decides both whether to show the wait button and
    /// whether to consider it reached.
    pub(crate) fn can_wait(&self) -> bool {
        match (&self.stage, &self.cause) {
            // A peer with a mismatched certificate or one that rejected TLS does not change by
            // waiting. If the handshake was cut off partway, it could be a problem along the path.
            (Stage::Tls, _) => self.cut,
            (Stage::ApiServer, cause) => *cause == Some(Cause::NoResponse),
            (_, cause) => *cause != Some(Cause::ProxyLogin),
        }
    }
}

/// Windows name resolution failure numbers (WSAHOST_NOT_FOUND to WSANO_DATA).
const WINDOWS_DNS_ERRORS: std::ops::RangeInclusive<i32> = 11001..=11004;

/// Walks the error chain from the outside and decides the stage. Decides by OS error numbers and
/// rustls types, and uses fixed library messages only where types cannot tell (Unix name
/// resolution, proxies). If the messages change, the tests below fail.
pub(crate) fn place_of(error: &(dyn Error + 'static)) -> Place {
    let sent = error.to_string() == "client error (SendRequest)";
    let (mut handshake, mut at_proxy) = (false, false);
    let mut next = Some(error);
    let mut found = None;
    while let Some(error) = next {
        next = error.source();
        if let Some(tls) = error.downcast_ref::<rustls::Error>() {
            found = Some(tls_place(tls));
            break;
        }
        if let Some(io) = error.downcast_ref::<std::io::Error>() {
            if let Some(inner) = io.get_ref() {
                // hyper-rustls wraps a handshake failure (io::Error) once more in io::Error.
                handshake |= inner.is::<std::io::Error>();
                next = Some(inner);
            }
            if let Some(code) = io.raw_os_error() {
                let cause = match io.kind() {
                    ErrorKind::ConnectionRefused => Some(Cause::Refused),
                    ErrorKind::TimedOut => Some(Cause::TimedOut),
                    _ => None,
                };
                let stage = if handshake {
                    Stage::Tls
                } else if cfg!(windows) && WINDOWS_DNS_ERRORS.contains(&code) {
                    Stage::Dns
                } else {
                    Stage::Tcp
                };
                found = Some(Place {
                    cut: handshake,
                    ..Place::at(stage, cause)
                });
                break;
            }
            // kube counts name resolution through TLS with a single clock.
            if io.kind() == ErrorKind::TimedOut {
                found = Some(Place::at(Stage::Unknown, Some(Cause::TimedOut)));
                break;
            }
            continue;
        }
        let text = error.to_string();
        if text == "dns error" {
            found = Some(Place::at(Stage::Dns, None));
            break;
        }
        let cause = match text.as_str() {
            "tunnel error: failed to create underlying connection" => {
                at_proxy = true;
                continue;
            }
            "tunnel error: proxy authorization required" => Cause::ProxyLogin,
            // The inner error cannot be extracted, so it is unknown whether it was name resolution
            // or TCP.
            "SOCKS error: failed to create underlying connection" => Cause::ProxyUnreachable,
            text if text.starts_with("tunnel error: ") || text.starts_with("SOCKS error: ") => {
                Cause::ProxyRefused
            }
            _ => continue,
        };
        at_proxy = true;
        found = Some(Place::at(Stage::Unknown, Some(cause)));
        break;
    }
    let place = match found {
        Some(place) if !sent || place.stage == Stage::Tls => place,
        // Cut off after connecting.
        _ if sent => Place::api(None),
        _ if handshake => Place {
            cut: true,
            ..Place::at(Stage::Tls, None)
        },
        _ => Place::at(Stage::Unknown, None),
    };
    Place { at_proxy, ..place }
}

fn tls_place(error: &rustls::Error) -> Place {
    Place::at(Stage::Tls, certificate_cause(error))
}

/// Kind of reason for not trusting the peer's certificate. None if it is not a certificate error or
/// the kind cannot be determined.
pub(crate) fn certificate_cause(error: &rustls::Error) -> Option<Cause> {
    match error {
        rustls::Error::InvalidCertificate(error) => match error {
            CertificateError::UnknownIssuer => Some(Cause::UnknownIssuer),
            CertificateError::Expired | CertificateError::ExpiredContext { .. } => {
                Some(Cause::ServerCertificateExpired)
            }
            CertificateError::NotValidForName | CertificateError::NotValidForNameContext { .. } => {
                Some(Cause::NameMismatch)
            }
            _ => None,
        },
        _ => None,
    }
}

#[cfg(all(test, unix))]
pub(crate) mod tests {
    use std::io::{Read, Write};
    use std::net::{TcpListener, TcpStream};
    use std::sync::Arc;

    use rustls::pki_types::pem::PemObject;
    use rustls::pki_types::{CertificateDer, PrivateKeyDer};
    use serde_json::{Value, json};

    use super::*;
    use crate::cluster::{
        ConnectError, ConnectProof, KubeconfigSource, connect_shown, list_contexts,
    };
    use crate::operations::OperationLog;
    use crate::sign_in::tests::ApiServer;

    // A certificate and key generated with openssl only for tests. They are not used anywhere.
    const CA: &str = include_str!("../testdata/connect/ca.pem");
    const OTHER_CA: &str = include_str!("../testdata/certificate/issuer.pem");
    pub(crate) const SERVER: [&str; 2] = [
        include_str!("../testdata/connect/server.pem"),
        include_str!("../testdata/connect/server.key"),
    ];
    const NAMED: [&str; 2] = [
        include_str!("../testdata/connect/named.pem"),
        include_str!("../testdata/connect/named.key"),
    ];
    const EXPIRED: [&str; 2] = [
        include_str!("../testdata/connect/expired.pem"),
        include_str!("../testdata/connect/expired.key"),
    ];

    /// The kubeconfig of context "c" and the verification value for a manual connection.
    pub(crate) fn picked(cluster: Value, user: Value) -> (KubeconfigSource, ConnectProof) {
        let text = json!({
            "apiVersion": "v1",
            "kind": "Config",
            "clusters": [{ "name": "c", "cluster": cluster }],
            "contexts": [{ "name": "c", "context": { "cluster": "c", "user": "u" } }],
            "users": [{ "name": "u", "user": user }],
        })
        .to_string();
        let source = KubeconfigSource::Text { text };
        let listed = list_contexts(&source, &OperationLog::default(), None).unwrap();
        let [shown] = listed.contexts.try_into().unwrap();
        let definition_digest = shown.definition_digest.unwrap();
        (source, ConnectProof::Shown { definition_digest })
    }

    async fn failed(cluster: Value, user: Value) -> ConnectFailure {
        let (source, proof) = picked(cluster, user);
        match connect_shown(&source, "c", &proof, None, None, None, &Arc::default()).await {
            Err(ConnectError::Failed(failure)) => failure,
            Err(ConnectError::Changed) => panic!("the verification value should match"),
            Ok(_) => panic!("should not be able to connect"),
        }
    }

    fn token() -> Value {
        json!({ "token": "dummy" })
    }

    fn encoded(pem: &str) -> Value {
        json!(k8s_openapi::ByteString(pem.as_bytes().to_vec()))
    }

    #[test]
    fn replaces_with_a_clear_message_only_when_cut_off_without_any_notice() {
        let raw = "failed to receive a WebSocket message: IO error: peer closed connection without \
                   sending TLS close_notify: https://docs.rs/rustls/latest/rustls/manual/_03_howto/index.html#unexpected-eof";
        assert_eq!(plain(raw.to_owned()), CUT);
        assert_eq!(
            plain_with_details(raw.to_owned()),
            format!("{CUT}\nDetails: {raw}")
        );
        for other in [
            "client error (Connect): tcp connect error: Connection refused (os error 111)",
            "invalid peer certificate: UnknownIssuer",
            "no response within 30 seconds",
        ] {
            assert_eq!(plain(other.to_owned()), other);
            assert_eq!(plain_with_details(other.to_owned()), other);
        }
    }

    /// Whether the decided messages match the current libraries' messages.
    #[tokio::test]
    async fn cut_off_before_or_during_a_response_gives_a_clear_message_across_library_versions() {
        for answer in [
            "",
            "HTTP/1.1 200 OK\r\ntransfer-encoding: chunked\r\n\r\n5\r\nhello\r\n",
        ] {
            let port = listen(move |stream| reply(stream, answer));
            let config = kube::Config::new(format!("http://127.0.0.1:{port}").parse().unwrap());
            let client = kube::Client::try_from(config).unwrap();
            let request = http::Request::get("/version").body(Vec::new()).unwrap();
            let error = client.request_text(request).await.unwrap_err();
            assert_eq!(crate::cluster::message_of(error), CUT);
        }
        assert!(is_cut(
            &tokio_tungstenite::tungstenite::error::ProtocolError::ResetWithoutClosingHandshake
                .to_string()
        ));
    }

    /// A peer that calls serve on each connection. The returned value is the port.
    pub(crate) fn listen(serve: impl Fn(TcpStream) + Send + Sync + 'static) -> u16 {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let port = listener.local_addr().unwrap().port();
        std::thread::spawn(move || {
            for stream in listener.incoming() {
                serve(stream.unwrap());
            }
        });
        port
    }

    /// Reads the request head, returns reply and closes.
    pub(crate) fn reply(mut stream: TcpStream, reply: &str) {
        let _ = stream.read(&mut [0; 4096]);
        let _ = stream.write_all(reply.as_bytes());
    }

    /// A port with no listener. While the returned socket is held, listeners of parallel tests
    /// cannot take the same number. Linux refuses connections to it. macOS drops them, so
    /// connecting waits for the timeout. Use refusing_port to test a refusal.
    pub(crate) fn closed_port() -> (u16, tokio::net::TcpSocket) {
        let held = tokio::net::TcpSocket::new_v4().unwrap();
        held.bind(([127, 0, 0, 1], 0).into()).unwrap();
        (held.local_addr().unwrap().port(), held)
    }

    /// A port that refuses connections. macOS drops connections to a bound socket that does not
    /// listen instead of refusing them, so there it is a privileged port that nothing listens on.
    pub(crate) fn refusing_port() -> (u16, Option<tokio::net::TcpSocket>) {
        if cfg!(target_os = "macos") {
            return (1, None);
        }
        let (port, held) = closed_port();
        (port, Some(held))
    }

    pub(crate) fn tls_server([certificate, key]: [&str; 2]) -> u16 {
        let config = rustls::ServerConfig::builder()
            .with_no_client_auth()
            .with_single_cert(
                vec![CertificateDer::from_pem_slice(certificate.as_bytes()).unwrap()],
                PrivateKeyDer::from_pem_slice(key.as_bytes()).unwrap(),
            )
            .unwrap();
        let config = Arc::new(config);
        listen(move |stream| {
            let connection = rustls::ServerConnection::new(config.clone()).unwrap();
            let mut stream = rustls::StreamOwned::new(connection, stream);
            if stream.read(&mut [0; 4096]).is_ok() {
                let _ = stream.write_all(
                    b"HTTP/1.1 503 X\r\ncontent-length: 2\r\nconnection: close\r\n\r\n{}",
                );
            }
        })
    }

    /// cluster settings of an API server that returns a certificate of an untrusted CA.
    pub(crate) fn untrusted_server() -> Value {
        json!({
            "server": format!("https://127.0.0.1:{}", tls_server(SERVER)),
            "certificate-authority-data": encoded(OTHER_CA),
        })
    }

    fn at(failure: &ConnectFailure) -> (Option<Stage>, Option<Cause>, bool) {
        (
            failure.stage,
            failure.cause.clone(),
            failure.retry_when_reachable,
        )
    }

    #[tokio::test]
    async fn tells_name_resolution_and_tcp_failures_apart_and_both_can_be_waited_for() {
        let (port, _held) = refusing_port();
        // Listeners of parallel tests cannot take this number.
        assert!(TcpListener::bind(("127.0.0.1", port)).is_err());
        let refused = failed(
            json!({ "server": format!("https://127.0.0.1:{port}") }),
            token(),
        );
        assert_eq!(
            at(&refused.await),
            (Some(Stage::Tcp), Some(Cause::Refused), true)
        );
        let unknown = failed(json!({ "server": "https://no-such-host.invalid" }), token());
        assert_eq!(at(&unknown.await), (Some(Stage::Dns), None, true));
    }

    /// Pins the state that the Local Network advice in the UI depends on. It does not prove that
    /// macOS returns this number when it blocks a connection.
    #[test]
    fn an_os_error_without_a_known_kind_is_the_tcp_stage_with_no_cause() {
        // EHOSTUNREACH
        let code = if cfg!(target_os = "macos") { 65 } else { 113 };
        let place = place_of(&std::io::Error::from_raw_os_error(code));
        assert_eq!((&place.stage, &place.cause), (&Stage::Tcp, &None));
        assert!(place.can_wait());
    }

    #[tokio::test]
    async fn splits_tls_failures_by_certificate_error_kind_and_does_not_offer_waiting() {
        let connect = |certificate: [&'static str; 2], ca: &str| {
            let server = format!("https://127.0.0.1:{}", tls_server(certificate));
            let ca = encoded(ca);
            failed(
                json!({ "server": server, "certificate-authority-data": ca }),
                token(),
            )
        };
        for (certificate, ca, cause) in [
            (SERVER, OTHER_CA, Cause::UnknownIssuer),
            (EXPIRED, CA, Cause::ServerCertificateExpired),
            (NAMED, CA, Cause::NameMismatch),
        ] {
            let failure = connect(certificate, ca).await;
            assert_eq!(at(&failure), (Some(Stage::Tls), Some(cause), false));
        }
        // If the certificate matches, it proceeds to the response beyond.
        let failure = connect(SERVER, CA).await;
        assert_eq!(at(&failure), (Some(Stage::ApiServer), None, false));
    }

    #[tokio::test]
    async fn a_non_tls_peer_and_one_cut_off_mid_handshake_are_the_tls_stage() {
        let plain = listen(|stream| reply(stream, "HTTP/1.1 400 Bad Request\r\n\r\n"));
        let cut = listen(|stream| reply(stream, ""));
        for (port, wait) in [(plain, false), (cut, true)] {
            let server = json!({ "server": format!("https://127.0.0.1:{port}") });
            let failure = failed(server, token()).await;
            assert_eq!(at(&failure), (Some(Stage::Tls), None, wait), "{failure:?}");
        }
    }

    #[tokio::test]
    async fn response_codes_and_disconnects_after_connecting_are_the_api_server_stage() {
        let server = ApiServer::start(|_| (401, r#"{"code":401,"message":"Unauthorized"}"#.into()));
        let failure = failed(json!({ "server": server.url }), token()).await;
        assert_eq!(
            at(&failure),
            (Some(Stage::ApiServer), Some(Cause::Unauthorized), false)
        );
        let port = listen(|stream| reply(stream, ""));
        let server = json!({ "server": format!("http://127.0.0.1:{port}") });
        let failure = failed(server, token()).await;
        assert_eq!(at(&failure).0, Some(Stage::ApiServer), "{failure:?}");
        let silent = ConnectFailure::request(None, "no response".into(), None);
        assert_eq!(
            at(&silent),
            (Some(Stage::ApiServer), Some(Cause::NoResponse), true)
        );
    }

    // Stop the clock and check without waiting for a real timeout.
    #[tokio::test(start_paused = true)]
    async fn a_timeout_before_connecting_means_the_stage_cannot_be_determined() {
        let held = std::sync::Mutex::new(Vec::new());
        let port = listen(move |stream| held.lock().unwrap().push(stream));
        let server = json!({ "server": format!("https://127.0.0.1:{port}") });
        let failure = failed(server, token()).await;
        assert_eq!(
            at(&failure),
            (Some(Stage::Unknown), Some(Cause::TimedOut), true)
        );
        assert_eq!(
            failure.message,
            "no connection to the API server within 10 seconds"
        );
    }

    #[tokio::test]
    async fn through_a_proxy_shows_whether_it_stopped_at_the_proxy() {
        let through = |proxy: String| {
            failed(
                json!({ "server": "https://no-such-host.invalid", "proxy-url": proxy }),
                token(),
            )
        };
        let (closed, _held) = refusing_port();
        let failure = through(format!("http://user:secret@127.0.0.1:{closed}")).await;
        assert_eq!(at(&failure), (Some(Stage::Tcp), Some(Cause::Refused), true));
        assert!(failure.at_proxy);
        assert_eq!(
            failure.proxy.as_deref(),
            Some(format!("http://127.0.0.1:{closed}").as_str())
        );
        assert!(!format!("{failure:?}").contains("secret"), "{failure:?}");

        for (status, cause, wait) in [
            ("502 Bad Gateway", Cause::ProxyRefused, true),
            ("407 Login", Cause::ProxyLogin, false),
        ] {
            let answer = format!("HTTP/1.1 {status}\r\n\r\n");
            let port = listen(move |stream| reply(stream, &answer));
            let failure = through(format!("http://127.0.0.1:{port}")).await;
            assert_eq!(at(&failure), (Some(Stage::Unknown), Some(cause), wait));
            assert!(failure.at_proxy);
        }

        let failure = through(format!("socks5://127.0.0.1:{closed}")).await;
        assert_eq!(
            at(&failure),
            (Some(Stage::Unknown), Some(Cause::ProxyUnreachable), true)
        );
    }

    #[tokio::test]
    async fn a_missing_auth_command_shows_its_name_and_the_path_searched() {
        let exec = |command: &str, env: Value| {
            let user = json!({ "exec": {
                "apiVersion": "client.authentication.k8s.io/v1",
                "command": command, "args": ["--token=SECRET-ARG"], "env": env,
            } });
            failed(json!({ "server": "https://127.0.0.1:1" }), user)
        };
        let failure = exec(
            "no-such-login",
            json!([{ "name": "PATH", "value": "/a:/b" }]),
        )
        .await;
        assert_eq!(failure.stage, Some(Stage::AuthCommand));
        assert_eq!(
            failure.cause,
            Some(Cause::CommandNotFound {
                command: "no-such-login".into(),
                path: Some("/a:/b".into()),
            })
        );
        assert!(
            failure.message.starts_with(
                "auth exec command `no-such-login --token=***` could not be started: "
            ),
            "{}",
            failure.message
        );
        // Separate from command failure the cases where it was found but cannot be started, and
        // where it ran but produced no credentials.
        for (command, cause) in [
            ("/etc/passwd", Cause::CommandNotStarted),
            ("true", Cause::CommandOutputInvalid),
            ("false", Cause::CommandFailed),
        ] {
            let failure = exec(command, Value::Null).await;
            assert_eq!(failure.stage, Some(Stage::AuthCommand));
            assert_eq!((failure.cause, failure.output), (Some(cause), None));
        }
        // If written as a path, PATH was not searched.
        let failure = exec("/no/such/login", Value::Null).await;
        assert_eq!(
            failure.cause,
            Some(Cause::CommandNotFound {
                command: "/no/such/login".into(),
                path: None,
            })
        );
    }

    #[test]
    fn shape_of_failures_sent_to_the_ui_and_the_last_10_lines_of_stderr() {
        let output: String = (1..=12).map(|line| format!("line {line}\n")).collect();
        let failure =
            ConnectFailure::auth("failed".into(), Some(&output), Some(Cause::CommandFailed));
        assert_eq!(
            serde_json::to_value(failure).unwrap(),
            json!({
                "stage": "authCommand",
                "message": "failed",
                "cause": { "kind": "commandFailed" },
                "output": "line 3\nline 4\nline 5\nline 6\nline 7\nline 8\nline 9\nline 10\nline 11\nline 12",
                "proxy": null,
                "atProxy": false,
                "retryWhenReachable": false,
            })
        );
        assert_eq!(serde_json::to_value(Stage::ApiServer).unwrap(), "apiServer");
        // Standard error does not go into the message used for records.
        let failure = ConnectFailure::auth("failed".into(), Some("SECRET"), None);
        assert_eq!(failure.to_string(), "failed");
    }
}
