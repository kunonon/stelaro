//! Sends a single HTTP GET over an opened stream. Redirects are not followed.

use std::time::{Duration, Instant};

use bytes::Bytes;
use http::header::{ACCEPT, HOST, LOCATION, USER_AGENT};
use http::{HeaderMap, Request, Uri};
use http_body_util::{BodyExt, Empty};
use hyper::client::conn::http1;
use hyper_util::rt::TokioIo;
use kube::Client;
use tokio::io::{AsyncRead, AsyncWrite};

use crate::operations::{error_chain, origin};
use crate::portforward::open_pod;

/// How long to wait from sending until the response has been read.
const ANSWER_LIMIT: Duration = Duration::from_secs(15);

/// The received response. body goes up to the limit, and truncated is set when it was exceeded.
#[derive(Debug)]
pub(crate) struct Answer {
    pub status: u16,
    pub headers: HeaderMap,
    pub body: Vec<u8>,
    pub truncated: bool,
    /// From sending the GET until the response head arrives.
    pub head_after: Duration,
}

/// Reads the body up to limit.
pub(crate) async fn read_body<B>(mut body: B, limit: usize) -> Result<(Vec<u8>, bool), B::Error>
where
    B: http_body::Body<Data = Bytes> + Unpin,
{
    let mut kept = Vec::new();
    while let Some(frame) = body.frame().await {
        if let Ok(data) = frame?.into_data() {
            let room = limit - kept.len();
            kept.extend_from_slice(&data[..data.len().min(room)]);
            if data.len() > room {
                return Ok((kept, true));
            }
        }
    }
    Ok((kept, false))
}

/// Validates the path and query (/metrics?a=b).
fn path_of(path: &str) -> Result<Uri, String> {
    if !path.starts_with('/') {
        return Err("the path must start with /".to_owned());
    }
    path.parse()
        .map_err(|_| "the path contains characters that a URL cannot have".to_owned())
}

/// The redirect target. Credentials and the query, which may contain secrets, are removed. None if
/// absent or unreadable.
pub(crate) fn redirect_target(headers: &HeaderMap) -> Option<String> {
    let location = headers.get(LOCATION)?.to_str().ok()?;
    let to: Uri = location.split(['?', '#']).next()?.parse().ok()?;
    Some(match to.host() {
        Some(_) => origin(&to),
        None => to.path().to_owned(),
    })
}

/// Sends a GET over stream and reads the response up to limit.
pub(crate) async fn get<S>(
    stream: S,
    host: &str,
    path: &str,
    accept: &str,
    limit: usize,
) -> Result<Answer, String>
where
    S: AsyncRead + AsyncWrite + Unpin,
{
    let request = Request::get(path_of(path)?)
        .header(HOST, host)
        .header(USER_AGENT, "stelaro")
        .header(ACCEPT, accept)
        .body(Empty::<Bytes>::new())
        .map_err(|error| error.to_string())?;
    let exchange = async {
        let (mut sender, connection) = http1::handshake(TokioIo::new(stream)).await?;
        let answer = async {
            let sent = Instant::now();
            let (parts, body) = sender.send_request(request).await?.into_parts();
            let head_after = sent.elapsed();
            // If the body is not used, do not wait for its end.
            let (body, truncated) = match limit {
                0 => (Vec::new(), true),
                _ => read_body(body, limit).await?,
            };
            Ok(Answer {
                status: parts.status.as_u16(),
                headers: parts.headers,
                body,
                truncated,
                head_after,
            })
        };
        tokio::pin!(answer, connection);
        tokio::select! {
            biased;
            answer = &mut answer => answer,
            // Even if the connection ends first, what has arrived remains.
            ended = &mut connection => {
                ended?;
                answer.await
            }
        }
    };
    match tokio::time::timeout(ANSWER_LIMIT, exchange).await {
        Ok(answer) => answer.map_err(|error: hyper::Error| error_chain(&error)),
        Err(_) => Err(format!(
            "no answer within {} seconds",
            ANSWER_LIMIT.as_secs()
        )),
    }
}

/// The Pod port the GET is sent to.
pub(crate) struct PodPort<'a> {
    pub namespace: &'a str,
    pub pod: &'a str,
    pub uid: &'a str,
    pub port: u16,
}

/// Sends a single GET to a Pod port. It uses the same path as port forwarding and opens no local
/// port.
pub(crate) async fn get_from_pod(
    client: &Client,
    to: &PodPort<'_>,
    host: &str,
    path: &str,
    accept: &str,
    limit: usize,
) -> Result<Answer, String> {
    // A path that cannot be sent is rejected before the tunnel is opened.
    path_of(path)?;
    open_pod(client, to.namespace, to.pod, to.uid, to.port)
        .await?
        .run(|stream| get(stream, host, path, accept, limit))
        .await
}

#[cfg(test)]
mod tests {
    use tokio::io::{AsyncReadExt, AsyncWriteExt};

    use super::*;

    /// Sends to a peer that returns a fixed response, and returns the result and the request the
    /// peer received.
    async fn answered(
        path: &str,
        reply: &'static str,
        limit: usize,
    ) -> (Result<Answer, String>, String) {
        let (here, mut there) = tokio::io::duplex(64 * 1024);
        let server = async move {
            let mut seen = Vec::new();
            let mut buffer = [0; 4096];
            while !seen.ends_with(b"\r\n\r\n") {
                match there.read(&mut buffer).await {
                    Ok(count) if count > 0 => seen.extend_from_slice(&buffer[..count]),
                    _ => break,
                }
            }
            let _ = there.write_all(reply.as_bytes()).await;
            String::from_utf8(seen).unwrap()
        };
        tokio::join!(get(here, "web:80", path, "text/plain", limit), server)
    }

    #[tokio::test]
    async fn sends_one_get_and_reads_a_response_without_a_length_until_close() {
        let (answer, seen) = answered("/metrics?x=1", "HTTP/1.1 200 OK\r\n\r\nup 1\n", 100).await;
        let answer = answer.unwrap();
        assert_eq!(
            (answer.status, answer.body.as_slice()),
            (200, &b"up 1\n"[..])
        );
        assert!(!answer.truncated);
        assert!(seen.starts_with("GET /metrics?x=1 HTTP/1.1\r\n"));
        assert!(seen.contains("host: web:80\r\n"));
    }

    #[tokio::test]
    async fn body_over_the_limit_is_cut_there() {
        let reply = "HTTP/1.1 200 OK\r\ncontent-length: 10\r\n\r\n0123456789";
        let answer = answered("/", reply, 4).await.0.unwrap();
        assert_eq!(answer.body, b"0123");
        assert!(answer.truncated);
        assert!(!answered("/", reply, 10).await.0.unwrap().truncated);
    }

    #[tokio::test]
    async fn peers_that_are_not_http_and_paths_that_cannot_be_sent_give_a_reason() {
        assert!(answered("/", "\u{15}\u{3}\u{1}", 10).await.0.is_err());
        assert_eq!(
            answered("metrics", "", 10).await.0.unwrap_err(),
            "the path must start with /"
        );
        assert!(answered("/a b", "", 10).await.0.is_err());
    }

    #[test]
    fn removes_credentials_and_query_from_the_redirect_target() {
        let to = |location: &str| {
            redirect_target(&HeaderMap::from_iter([(
                LOCATION,
                location.parse().unwrap(),
            )]))
        };
        assert_eq!(
            to("https://user:pw@example.com:8443/login?token=x#y").as_deref(),
            Some("https://example.com:8443/login")
        );
        assert_eq!(to("/login?next=/a").as_deref(), Some("/login"));
        assert_eq!(redirect_target(&HeaderMap::new()), None);
    }

    #[tokio::test(start_paused = true)]
    async fn unresponsive_peer_is_cut_off_by_time() {
        let (here, _there) = tokio::io::duplex(1024);
        assert_eq!(
            get(here, "web", "/", "*/*", 10).await.unwrap_err(),
            "no answer within 15 seconds"
        );
    }
}
