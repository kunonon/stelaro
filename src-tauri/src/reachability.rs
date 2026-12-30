//! Waits until the API server becomes reachable.
//! Without running the auth command, it sends requests carrying no credentials at intervals. Proxy,
//! CA and TLS settings are the same as for connecting.

use std::sync::Arc;
use std::time::Duration;

use kube::client::{Body, ClientBuilder};
use kube::config::AuthInfo;
use serde::Serialize;

use crate::cluster::{
    ConnectError, ConnectProof, KubeconfigSource, RestoreKey, context_config, proven_kubeconfig,
};
use crate::connect_failure::{ConnectFailure, place_of};
use crate::operations::{OperationKind, OperationLog, origin};

#[derive(Serialize, Debug, PartialEq)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum Reachability {
    /// A response arrived, or it got as far as something waiting will not change (such as the TLS
    /// certificate). The connection that follows shows the reason.
    Reached,
    /// Did not reach it on a single check.
    Unreached,
    /// The verification value does not match the re-read kubeconfig. Nothing was sent.
    Changed,
}

/// The intervals until the next request. The last value is repeated.
const INTERVALS: [Duration; 4] = [
    Duration::from_secs(5),
    Duration::from_secs(10),
    Duration::from_secs(20),
    Duration::from_secs(30),
];
/// How long to wait for one request. For connecting, the context_config timeout comes first within
/// this.
const REQUEST_LIMIT: Duration = Duration::from_secs(15);

/// Waits until reachable. With once, checks only one time.
/// The Operation Log keeps one entry from the start of waiting to the end. Being unreachable is
/// expected, so it is not a failure.
#[allow(clippy::too_many_arguments)]
pub(crate) async fn wait_until_reachable(
    source: &KubeconfigSource,
    context: &str,
    proof: &ConnectProof,
    aws_profile: Option<&str>,
    key: Option<&RestoreKey>,
    once: bool,
    log: &Arc<OperationLog>,
) -> Result<Reachability, ConnectFailure> {
    wait(
        source,
        context,
        proof,
        aws_profile,
        key,
        once,
        log,
        &INTERVALS,
    )
    .await
}

#[allow(clippy::too_many_arguments)]
async fn wait(
    source: &KubeconfigSource,
    context: &str,
    proof: &ConnectProof,
    aws_profile: Option<&str>,
    key: Option<&RestoreKey>,
    once: bool,
    log: &Arc<OperationLog>,
    intervals: &[Duration],
) -> Result<Reachability, ConnectFailure> {
    let kubeconfig = match proven_kubeconfig(source, context, proof, aws_profile, key, log).await {
        Ok((kubeconfig, _)) => kubeconfig,
        Err(ConnectError::Changed) => return Ok(Reachability::Changed),
        Err(ConnectError::Failed(failure)) => return Err(failure),
    };
    let mut config = context_config(kubeconfig, context, "default".to_owned()).await?;
    // Removes all of the token, certificate, exec and impersonation settings.
    config.auth_info = AuthInfo::default();
    config.default_retry = false;
    let target = format!("{}/version", origin(&config.cluster_url));
    let client = tokio::task::spawn_blocking(move || {
        ClientBuilder::try_from(config).map(ClientBuilder::build)
    })
    .await
    .map_err(|error| error.to_string())?
    .map_err(|error| error.to_string())?;

    let waiting = async {
        let mut intervals = intervals.iter().chain(std::iter::repeat(
            intervals.last().unwrap_or(&Duration::ZERO),
        ));
        loop {
            if reaches(&client).await {
                return Ok::<_, String>(Reachability::Reached);
            }
            if once {
                return Ok(Reachability::Unreached);
            }
            tokio::time::sleep(*intervals.next().unwrap_or(&Duration::ZERO)).await;
        }
    };
    let note = |result: &Reachability| {
        (*result == Reachability::Unreached).then_some("not reachable without credentials")
    };
    let kind = OperationKind::Api;
    let reached = log
        .record_noted(kind, Some(context), "GET", target, !once, note, waiting)
        .await?;
    Ok(reached)
}

async fn reaches(client: &kube::Client) -> bool {
    let request = http::Request::get("/version").body(Body::empty());
    let Ok(request) = request else { return false };
    match tokio::time::timeout(REQUEST_LIMIT, client.send(request)).await {
        Ok(Ok(_)) => true,
        // The same decision as whether to show the button that waits on a connection failure. Do
        // not keep waiting on a peer whose certificate does not match.
        Ok(Err(kube::Error::Service(error))) => !place_of(&*error).can_wait(),
        Ok(Err(kube::Error::HyperError(error))) => !place_of(&error).can_wait(),
        Ok(Err(_)) | Err(_) => false,
    }
}

#[cfg(all(test, unix))]
mod tests {
    use serde_json::json;

    use super::*;
    use crate::connect_failure::tests::{closed_port, picked, untrusted_server};
    use crate::sign_in::tests::{ApiServer, until};

    /// A user with an auth command that leaves a marker file when run, plus a certificate and a
    /// token.
    fn user(mark: &std::path::Path) -> serde_json::Value {
        json!({
            "token": "SECRET-TOKEN",
            "username": "admin",
            "as": "someone",
            "exec": {
                "apiVersion": "client.authentication.k8s.io/v1",
                "command": "touch", "args": [mark],
            },
        })
    }

    #[tokio::test]
    async fn sends_without_running_commands_or_credentials_and_counts_401_as_reached() {
        let mark = std::env::temp_dir().join(format!("stelaro-reach-{}", std::process::id()));
        let server = ApiServer::start(|_| (401, "{}".into()));
        let (source, proof) = picked(json!({ "server": server.url }), user(&mark));
        let log = Arc::default();
        let reached = wait_until_reachable(&source, "c", &proof, None, None, true, &log).await;
        assert_eq!(reached, Ok(Reachability::Reached));
        assert_eq!(server.requests(), ["GET /version none"]);
        assert!(!mark.exists());

        // If the verification value does not match, nothing is sent.
        let (changed, _) = picked(json!({ "server": server.url }), json!({}));
        let reached = wait_until_reachable(&changed, "c", &proof, None, None, true, &log).await;
        assert_eq!(reached, Ok(Reachability::Changed));
        assert_eq!(server.requests().len(), 1);
    }

    #[tokio::test]
    async fn repeats_until_reached_with_a_single_record_that_is_not_a_failure() {
        // The test listens on this socket later. On macOS, connections to it are dropped until
        // then, so the single check ends by the connect timeout and the wait can succeed on its
        // first attempt. The repetition is tested on Linux.
        let (port, held) = closed_port();
        let server = json!({ "server": format!("http://127.0.0.1:{port}") });
        let (source, proof) = picked(server, json!({}));
        let log: Arc<OperationLog> = Arc::default();
        let requests = |log: &OperationLog| {
            let mut entries = log.entries();
            entries.retain(|entry| entry.kind == OperationKind::Api);
            entries
        };

        let once = wait_until_reachable(&source, "c", &proof, None, None, true, &log).await;
        assert_eq!(once, Ok(Reachability::Unreached));
        let [entry] = requests(&log).try_into().unwrap();
        assert_eq!(entry.error, None);
        assert!(entry.expected.is_some());

        let (tasks, short) = (log.clone(), [Duration::from_millis(20)]);
        let waiting = tokio::spawn(async move {
            wait(&source, "c", &proof, None, None, false, &tasks, &short).await
        });
        until("waiting state", || requests(&log).len() == 2).await;
        tokio::time::sleep(Duration::from_millis(100)).await;
        assert!(!waiting.is_finished());
        let listener = held.listen(1).unwrap();
        let (mut stream, _) = listener.accept().await.unwrap();
        tokio::io::AsyncWriteExt::write_all(
            &mut stream,
            b"HTTP/1.1 302 X\r\ncontent-length: 0\r\n\r\n",
        )
        .await
        .unwrap();
        assert_eq!(waiting.await.unwrap(), Ok(Reachability::Reached));
        let [_, entry] = requests(&log).try_into().unwrap();
        assert_eq!((entry.error, entry.expected), (None, None));
        assert_eq!(entry.target, format!("http://127.0.0.1:{port}/version"));
    }

    #[tokio::test]
    async fn peer_with_a_mismatched_certificate_counts_as_reached_on_one_check_and_while_waiting() {
        let mark = std::env::temp_dir().join(format!("stelaro-reach-tls-{}", std::process::id()));
        let (source, proof) = picked(untrusted_server(), user(&mark));
        for once in [true, false] {
            let log = Arc::default();
            let waiting = wait_until_reachable(&source, "c", &proof, None, None, once, &log);
            // Finishes without waiting for the second attempt after the interval.
            let reached = tokio::time::timeout(Duration::from_secs(4), waiting).await;
            assert_eq!(reached, Ok(Ok(Reachability::Reached)), "once: {once}");
        }
        assert!(!mark.exists());
    }

    /// Checks just once through a proxy that returns status to every request.
    async fn through_proxy(status: &'static str) -> Result<Reachability, ConnectFailure> {
        let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        let proxy = format!("http://{}", listener.local_addr().unwrap());
        std::thread::spawn(move || {
            use std::io::{Read, Write};
            for stream in listener.incoming() {
                let mut stream = stream.unwrap();
                let _ = stream.read(&mut [0; 4096]);
                let _ = stream.write_all(format!("HTTP/1.1 {status}\r\n\r\n").as_bytes());
            }
        });
        let cluster = json!({ "server": "https://no-such-host.invalid", "proxy-url": proxy });
        let (source, proof) = picked(cluster, json!({}));
        wait_until_reachable(&source, "c", &proof, None, None, true, &Arc::default()).await
    }

    #[tokio::test]
    async fn not_reached_while_the_proxy_cannot_connect_onward_and_no_wait_when_auth_is_required() {
        assert_eq!(through_proxy("502 X").await, Ok(Reachability::Unreached));
        assert_eq!(through_proxy("407 X").await, Ok(Reachability::Reached));
    }
}
