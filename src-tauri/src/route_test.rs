//! Sends a single GET to one route of an Ingress or HTTPRoute, and returns the status code, timings
//! and the entry's certificate.
//! The destination is the entry address (connected directly from this computer) or the selected Pod
//! (same path as port forwarding).
//! No credentials are attached, redirects are not followed and the body is discarded. Values of
//! headers that may hold secrets are not passed to the UI.

use std::net::IpAddr;
use std::sync::Arc;
use std::time::Duration;

use http::HeaderMap;
use kube::client::ConfigExt;
use rustls::pki_types::ServerName;
use serde::{Deserialize, Serialize};
use tauri::State;
use tokio::io::{AsyncRead, AsyncWrite};
use tokio::net::TcpStream;
use tokio_rustls::TlsConnector;
use tokio_rustls::client::TlsStream;

use crate::Connections;
use crate::certificate::{CertificateInfo, of_der};
use crate::connect_failure::{Cause, certificate_cause};
use crate::operations::{OperationLog, error_chain};
use crate::pod_http::{Answer, PodPort, get, get_from_pod, redirect_target};

/// How long to wait to resolve the name and connect. The TLS handshake also waits up to this long
/// each.
const CONNECT_LIMIT: Duration = Duration::from_secs(5);

#[derive(Deserialize, Clone, Copy, Debug, PartialEq)]
#[serde(rename_all = "lowercase")]
pub enum Scheme {
    Http,
    Https,
}

impl Scheme {
    fn text(self) -> &'static str {
        match self {
            Self::Http => "http",
            Self::Https => "https",
        }
    }
}

/// The GET to send. host is used for the Host header and SNI.
#[derive(Deserialize, Clone, Debug)]
pub struct RouteRequest {
    scheme: Scheme,
    host: String,
    path: String,
}

/// The destination.
#[derive(Deserialize, Clone, Debug)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum Via {
    /// The entry address. An IP, or a name resolved by this computer's DNS.
    Entry { address: String, port: u16 },
    /// The selected Pod. Sent as plaintext HTTP.
    Pod {
        namespace: String,
        pod: String,
        uid: String,
        port: u16,
    },
}

#[derive(Serialize, Debug, PartialEq)]
pub struct Header {
    name: String,
    /// None if masked.
    value: Option<String>,
}

/// The certificate presented by the entry.
#[derive(Serialize, Debug, PartialEq)]
pub struct EntryCertificate {
    /// None if it cannot be read as X.509.
    info: Option<CertificateInfo>,
    /// The reason this computer does not trust it. None if trusted.
    problem: Option<Distrust>,
}

#[derive(Serialize, Debug, PartialEq)]
pub struct Distrust {
    cause: Option<Cause>,
    message: String,
}

#[derive(Serialize, Debug, PartialEq)]
#[serde(
    tag = "kind",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
pub enum RouteOutcome {
    Answered {
        status: u16,
        /// From sending the GET until the response head arrives.
        answer_ms: u64,
        /// If the entry was connected to by an IP resolved with this computer's DNS, that IP.
        resolved: Option<String>,
        headers: Vec<Header>,
        /// The redirect target.
        redirect: Option<String>,
        certificate: Option<Box<EntryCertificate>>,
    },
    /// The name cannot be resolved, or the connection fails.
    Unreachable,
    /// Connected, but no response could be received.
    Failed { error: String },
}

/// Whether the header's value is not passed to the UI: those holding credentials and sessions, and
/// those that can contain URL queries.
fn is_secret(name: &str) -> bool {
    let name = name.to_ascii_lowercase();
    [
        "cookie",
        "auth",
        "token",
        "secret",
        "session",
        "key",
        "credential",
        "password",
        "jwt",
        "signature",
        "location",
        "link",
        "refresh",
        "csrf",
        "xsrf",
        "assertion",
        "identity",
    ]
    .iter()
    .any(|word| name.contains(word))
}

fn headers_of(headers: &HeaderMap) -> Vec<Header> {
    headers
        .iter()
        .map(|(name, value)| Header {
            name: name.as_str().to_owned(),
            value: (!is_secret(name.as_str()))
                .then(|| String::from_utf8_lossy(value.as_bytes()).into_owned()),
        })
        .collect()
}

fn answered(
    answer: &Answer,
    resolved: Option<String>,
    certificate: Option<EntryCertificate>,
) -> RouteOutcome {
    RouteOutcome::Answered {
        status: answer.status,
        answer_ms: answer.head_after.as_millis() as u64,
        resolved,
        headers: headers_of(&answer.headers),
        redirect: redirect_target(&answer.headers),
        certificate: certificate.map(Box::new),
    }
}

/// Sends a single GET to a route. It changes nothing, so it can be used in read-only mode too.
/// context is the cluster name written in the operation record. run_id is the ID passed to
/// cancel_attempt to cancel.
#[tauri::command]
pub(crate) async fn test_route(
    connections: State<'_, Connections>,
    log: State<'_, Arc<OperationLog>>,
    connection_id: String,
    context: String,
    run_id: String,
    request: RouteRequest,
    via: Via,
) -> Result<Option<RouteOutcome>, String> {
    // Even when not sending directly to a Pod, nothing is sent from a disconnected connection.
    let client = connections.client(&connection_id)?;
    let sending = async {
        match &via {
            Via::Entry { address, port } => through_entry(&request, address, *port).await,
            Via::Pod {
                namespace,
                pod,
                uid,
                port,
            } => {
                let to = PodPort {
                    namespace,
                    pod,
                    uid,
                    port: *port,
                };
                let host = &request.host;
                match get_from_pod(&client, &to, host, &request.path, "*/*", 0).await {
                    Ok(answer) => answered(&answer, None, None),
                    Err(error) => RouteOutcome::Failed { error },
                }
            }
        }
    };
    let recorded = log.record_request(
        &context,
        &connection_id,
        target_text(&request, &via),
        sending,
        |outcome| match outcome {
            RouteOutcome::Answered { status, .. } => Ok(*status),
            RouteOutcome::Unreachable => Err("not reachable from this computer".to_owned()),
            RouteOutcome::Failed { error } => Err(error.clone()),
        },
    );
    Ok(connections.attempts.run(&run_id, recorded).await)
}

/// The destination written in the record. The query may contain secrets, so it is not written.
fn target_text(request: &RouteRequest, via: &Via) -> String {
    let RouteRequest { scheme, host, path } = request;
    let path = path.split(['?', '#']).next().unwrap_or_default();
    match via {
        Via::Entry { address, port } => {
            format!(
                "{}://{host}{path} via {}",
                scheme.text(),
                joined(address, *port)
            )
        }
        Via::Pod {
            namespace,
            pod,
            port,
            ..
        } => format!("http://{host}{path} via pod {namespace}/{pod}:{port}"),
    }
}

fn joined(address: &str, port: u16) -> String {
    if address.contains(':') {
        format!("[{address}]:{port}")
    } else {
        format!("{address}:{port}")
    }
}

/// A non-default port is added to Host, as browsers do.
fn host_header(request: &RouteRequest, port: u16) -> String {
    let usual = match request.scheme {
        Scheme::Http => 80,
        Scheme::Https => 443,
    };
    if port == usual {
        request.host.clone()
    } else {
        joined(&request.host, port)
    }
}

async fn through_entry(request: &RouteRequest, address: &str, port: u16) -> RouteOutcome {
    let Some(stream) = connect(address, port).await else {
        return RouteOutcome::Unreachable;
    };
    let resolved = match address.parse::<IpAddr>() {
        Ok(_) => None,
        Err(_) => stream.peer_addr().ok().map(|peer| peer.ip().to_string()),
    };
    let host = host_header(request, port);
    let path = &request.path;
    let sent = match request.scheme {
        Scheme::Http => get(stream, &host, path, "*/*", 0)
            .await
            .map(|answer| (answer, None)),
        Scheme::Https => match secured(stream, &request.host, address, port).await {
            Ok((stream, certificate)) => get(stream, &host, path, "*/*", 0)
                .await
                .map(|answer| (answer, Some(certificate))),
            Err(error) => Err(error),
        },
    };
    match sent {
        Ok((answer, certificate)) => answered(&answer, resolved, certificate),
        Err(error) => RouteOutcome::Failed { error },
    }
}

async fn connect(address: &str, port: u16) -> Option<TcpStream> {
    tokio::time::timeout(CONNECT_LIMIT, TcpStream::connect((address, port)))
        .await
        .ok()?
        .ok()
}

/// Performs the TLS handshake and reads the entry's certificate. First verifies with this
/// computer's trust settings.
/// Only when the certificate is invalid, reconnects and redoes the handshake without verification.
/// The GET is sent once on the side whose handshake completed.
async fn secured(
    stream: TcpStream,
    name: &str,
    address: &str,
    port: u16,
) -> Result<(TlsStream<TcpStream>, EntryCertificate), String> {
    let problem = match handshake(stream, name, false).await {
        Ok(stream) => return Ok(with_certificate(stream, None)),
        Err(Refused::Certificate(problem)) => problem,
        Err(Refused::Other(error)) => return Err(error),
    };
    let stream = connect(address, port)
        .await
        .ok_or("the entry point stopped accepting connections")?;
    match handshake(stream, name, true).await {
        Ok(stream) => Ok(with_certificate(stream, Some(problem))),
        Err(Refused::Certificate(Distrust { message, .. }) | Refused::Other(message)) => {
            Err(message)
        }
    }
}

enum Refused {
    Certificate(Distrust),
    Other(String),
}

async fn handshake<S>(stream: S, name: &str, accept_any: bool) -> Result<TlsStream<S>, Refused>
where
    S: AsyncRead + AsyncWrite + Unpin,
{
    let other = |error: &dyn std::fmt::Display| Refused::Other(error.to_string());
    // Reading the trust settings and the no-verification setting use the same kube ones as
    // connecting to the cluster. The remote URL is not used.
    let mut settings = kube::Config::new(http::Uri::from_static("https://localhost"));
    settings.accept_invalid_certs = accept_any;
    let mut config = settings
        .rustls_client_config()
        .map_err(|error| other(&error))?;
    config.alpn_protocols = vec![b"http/1.1".to_vec()];
    let name = ServerName::try_from(name.to_owned()).map_err(|error| other(&error))?;
    let shaking = TlsConnector::from(Arc::new(config)).connect(name, stream);
    match tokio::time::timeout(CONNECT_LIMIT, shaking).await {
        Ok(Ok(stream)) => Ok(stream),
        Ok(Err(error)) => {
            let tls = error
                .get_ref()
                .and_then(|inner| inner.downcast_ref::<rustls::Error>());
            Err(match tls {
                Some(tls @ rustls::Error::InvalidCertificate(_)) => {
                    Refused::Certificate(Distrust {
                        cause: certificate_cause(tls),
                        message: tls.to_string(),
                    })
                }
                _ => Refused::Other(format!("the TLS handshake failed: {}", error_chain(&error))),
            })
        }
        Err(_) => Err(Refused::Other(format!(
            "the TLS handshake did not finish within {} seconds",
            CONNECT_LIMIT.as_secs()
        ))),
    }
}

fn with_certificate<S>(
    stream: TlsStream<S>,
    problem: Option<Distrust>,
) -> (TlsStream<S>, EntryCertificate) {
    let info = stream
        .get_ref()
        .1
        .peer_certificates()
        .and_then(|chain| of_der(chain.first()?).ok());
    (stream, EntryCertificate { info, problem })
}

#[cfg(all(test, unix))]
mod tests {
    use super::*;
    use crate::connect_failure::tests::{SERVER, listen, refusing_port, reply, tls_server};
    use crate::operations::OperationKind;

    fn request(scheme: Scheme, path: &str) -> RouteRequest {
        RouteRequest {
            scheme,
            host: "shop.example.com".into(),
            path: path.into(),
        }
    }

    #[tokio::test]
    async fn returns_status_and_target_from_the_entry_response_and_masks_secret_headers() {
        let port = listen(|stream| {
            reply(
                stream,
                "HTTP/1.1 302 Found\r\nserver: nginx\r\nset-cookie: sid=s3cret\r\nwww-authenticate: Basic\r\nx-auth-token: s3cret\r\nlocation: https://u:s3cret@login.example.com/in?code=s3cret\r\ncontent-length: 6\r\n\r\ns3cret",
            );
        });
        let outcome = through_entry(&request(Scheme::Http, "/a"), "127.0.0.1", port).await;
        let shown = serde_json::to_string(&outcome).unwrap();
        assert!(!shown.contains("s3cret"), "{shown}");
        let RouteOutcome::Answered {
            status,
            resolved,
            headers,
            redirect,
            certificate,
            ..
        } = outcome
        else {
            panic!("{shown}");
        };
        assert_eq!((status, resolved, certificate), (302, None, None));
        assert_eq!(redirect.as_deref(), Some("https://login.example.com/in"));
        let value = |name: &str| headers.iter().find(|header| header.name == name).unwrap();
        assert_eq!(value("server").value.as_deref(), Some("nginx"));
        for name in ["set-cookie", "www-authenticate", "x-auth-token", "location"] {
            assert_eq!(value(name).value, None, "{name}");
        }
    }

    #[tokio::test]
    async fn name_addresses_include_the_resolved_ip_and_give_no_reason_when_unreachable() {
        let port = listen(|stream| reply(stream, "HTTP/1.1 200 OK\r\ncontent-length: 0\r\n\r\n"));
        let outcome = through_entry(&request(Scheme::Http, "/"), "localhost", port).await;
        assert!(
            matches!(&outcome, RouteOutcome::Answered { resolved: Some(ip), .. } if ip == "127.0.0.1"),
            "{outcome:?}"
        );
        let (closed, _held) = refusing_port();
        for (address, port) in [("127.0.0.1", closed), ("no-such-host.invalid", 80)] {
            let outcome = through_entry(&request(Scheme::Http, "/"), address, port).await;
            assert_eq!(outcome, RouteOutcome::Unreachable);
        }
    }

    #[tokio::test]
    async fn reads_an_untrusted_certificate_too_and_adds_the_reason_for_distrust() {
        let port = tls_server(SERVER);
        let outcome = through_entry(&request(Scheme::Https, "/"), "127.0.0.1", port).await;
        let RouteOutcome::Answered {
            status,
            certificate: Some(certificate),
            ..
        } = outcome
        else {
            panic!("{outcome:?}");
        };
        assert_eq!(status, 503);
        assert!(certificate.info.is_some());
        assert!(certificate.problem.is_some());
        // A peer that is not TLS.
        let plain = listen(|stream| reply(stream, "HTTP/1.1 400 Bad\r\n\r\n"));
        let outcome = through_entry(&request(Scheme::Https, "/"), "127.0.0.1", plain).await;
        assert!(
            matches!(outcome, RouteOutcome::Failed { .. }),
            "{outcome:?}"
        );
    }

    #[tokio::test]
    async fn record_is_kept_as_the_fourth_kind_without_the_query_and_credentials() {
        let log = Arc::new(OperationLog::default());
        let request = request(Scheme::Https, "/a?token=s3cret");
        let via = Via::Entry {
            address: "2001:db8::1".into(),
            port: 443,
        };
        let sent = log.record_request(
            "dev",
            "1",
            target_text(&request, &via),
            async { 404 },
            |status| Ok(*status),
        );
        assert_eq!(sent.await, 404);
        let [entry] = log.entries().try_into().unwrap();
        assert_eq!(entry.kind, OperationKind::Http);
        assert_eq!(
            entry.target,
            "https://shop.example.com/a via [2001:db8::1]:443"
        );
        assert_eq!((entry.status, entry.action.as_str()), (Some(404), "GET"));
        assert_eq!(entry.context.as_deref(), Some("dev"));
    }

    #[test]
    fn non_default_port_is_added_to_host() {
        assert_eq!(
            host_header(&request(Scheme::Https, "/"), 443),
            "shop.example.com"
        );
        assert_eq!(
            host_header(&request(Scheme::Http, "/"), 8080),
            "shop.example.com:8080"
        );
    }
}
