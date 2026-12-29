//! Summary of certificates (X.509). Returns to the UI only the expiry, DNS names, issuer, the order
//! of intermediate certificates, and whether it pairs with the private key. Neither the contents of
//! certificates and keys nor the parser's messages (which may include part of the contents) appear
//! in return values, records or error messages.

use std::net::IpAddr;

use k8s_openapi::ByteString;
use k8s_openapi::jiff::Timestamp;
use kube::Client;
use rustls::crypto::ring::sign::any_supported_type;
use rustls::pki_types::pem::PemObject;
use rustls::pki_types::{CertificateDer, PrivateKeyDer};
use rustls::sign::CertifiedKey;
use rustls::{Error, InconsistentKeys};
use serde::Serialize;
use serde_json::Value;
use tauri::State;
use x509_parser::prelude::{FromDer, GeneralName, X509Certificate};

use crate::Connections;
use crate::cluster::ResourceRef;
use crate::read::{ReadOutcome, fetch};

const NOT_PEM: &str = "The certificate is not valid PEM";
const NO_CERTIFICATE: &str = "No certificate was found";
const NOT_X509: &str = "The certificate is not valid X.509";
const NOT_BASE64: &str = "The value is not valid base64";

#[derive(Serialize, Clone, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub(crate) struct CertificateInfo {
    subject: String,
    issuer: String,
    dns_names: Vec<String>,
    ip_addresses: Vec<String>,
    /// RFC 3339 in UTC.
    not_before: String,
    not_after: String,
}

/// Whether the first certificate and the private key are a pair. A key that cannot be checked
/// (encrypted, an unreadable kind, and so on) is not reported as not matching.
#[derive(Serialize, Debug, PartialEq)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub(crate) enum KeyMatch {
    Match,
    Mismatch,
    Unknown { reason: &'static str },
    Missing,
}

#[derive(Serialize, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct CertificateSummary {
    /// In the order written. There is at least one.
    certificates: Vec<CertificateInfo>,
    /// Whether every certificate is followed by its issuer's certificate.
    ordered: bool,
    key: KeyMatch,
}

/// Summary read from a Secret. If the Secret exists but the certificate cannot be read, the reason
/// goes into problem.
#[derive(Serialize, Debug, PartialEq)]
pub struct SecretCertificate {
    summary: Option<CertificateSummary>,
    problem: Option<String>,
}

/// Summary of a value (base64) the UI holds. Neither communicates nor records anything.
#[tauri::command]
pub fn summarize_certificate(
    certificate: String,
    key: Option<String>,
) -> Result<CertificateSummary, String> {
    let key = key.map(|key| decoded(&key.into())).transpose()?;
    summarize(&decoded(&certificate.into())?, key.as_deref())
}

/// Reads one Secret and returns only the certificate summary. Called only when the user presses
/// "Read certificates". It only reads, so it can be used while readonly.
#[tauri::command]
pub async fn read_certificate(
    connections: State<'_, Connections>,
    connection_id: String,
    namespace: String,
    name: String,
) -> Result<ReadOutcome<SecretCertificate>, String> {
    let client = connections.client(&connection_id)?;
    of_secret(&client, namespace, name).await
}

async fn of_secret(
    client: &Client,
    namespace: String,
    name: String,
) -> Result<ReadOutcome<SecretCertificate>, String> {
    let target = ResourceRef {
        group: String::new(),
        version: "v1".into(),
        plural: "secrets".into(),
        namespace: Some(namespace),
        name,
    };
    let read = fetch(client, &target).await?;
    Ok(ReadOutcome::of(read, |secret| {
        let value = |key: &str| secret.get("data").and_then(|data| data.get(key));
        let summary = match value("tls.crt") {
            None => Err("The Secret has no tls.crt key".to_owned()),
            Some(certificate) => decoded(certificate).and_then(|certificate| {
                let key = value("tls.key").map(decoded).transpose()?;
                summarize(&certificate, key.as_deref())
            }),
        };
        match summary {
            Ok(summary) => SecretCertificate {
                summary: Some(summary),
                problem: None,
            },
            Err(problem) => SecretCertificate {
                summary: None,
                problem: Some(problem),
            },
        }
    }))
}

pub(crate) fn decoded(value: &Value) -> Result<Vec<u8>, String> {
    serde_json::from_value(value.clone())
        .map(|ByteString(bytes)| bytes)
        .map_err(|_| NOT_BASE64.into())
}

/// chain is a sequence of PEM blocks. The first one is treated as the certificate that pairs with
/// the private key.
pub(crate) fn summarize(chain: &[u8], key: Option<&[u8]>) -> Result<CertificateSummary, String> {
    let chain = pem_certificates(chain)?;
    let parsed = chain
        .iter()
        .map(|der| parse(der))
        .collect::<Result<Vec<_>, _>>()?;
    Ok(CertificateSummary {
        ordered: parsed
            .windows(2)
            .all(|pair| pair[0].issuer().as_raw() == pair[1].subject().as_raw()),
        certificates: parsed.iter().map(info).collect::<Result<_, _>>()?,
        key: key_match(&chain[0], key),
    })
}

/// Summary of one certificate (DER) presented by the peer.
pub(crate) fn of_der(der: &CertificateDer<'_>) -> Result<CertificateInfo, String> {
    info(&parse(der)?)
}

/// The not-before time and expiry of the first certificate in the PEM.
pub(crate) fn leaf(pem: &[u8]) -> Result<(String, String), String> {
    let chain = pem_certificates(pem)?;
    let info = info(&parse(&chain[0])?)?;
    Ok((info.not_before, info.not_after))
}

fn pem_certificates(pem: &[u8]) -> Result<Vec<CertificateDer<'static>>, String> {
    let chain: Vec<_> = CertificateDer::pem_slice_iter(pem)
        .collect::<Result<_, _>>()
        .map_err(|_| NOT_PEM)?;
    if chain.is_empty() {
        return Err(NO_CERTIFICATE.into());
    }
    Ok(chain)
}

fn parse<'a>(der: &'a CertificateDer<'_>) -> Result<X509Certificate<'a>, String> {
    match X509Certificate::from_der(der) {
        Ok(([], certificate)) => Ok(certificate),
        _ => Err(NOT_X509.into()),
    }
}

fn info(certificate: &X509Certificate<'_>) -> Result<CertificateInfo, String> {
    let names = certificate
        .subject_alternative_name()
        .map_err(|_| NOT_X509)?
        .map(|extension| extension.value.general_names.as_slice())
        .unwrap_or_default();
    let time = |seconds: i64| {
        Timestamp::from_second(seconds)
            .map(|time| time.to_string())
            .map_err(|_| NOT_X509.to_owned())
    };
    let validity = certificate.validity();
    Ok(CertificateInfo {
        subject: certificate.subject().to_string(),
        issuer: certificate.issuer().to_string(),
        dns_names: names
            .iter()
            .filter_map(|name| match name {
                GeneralName::DNSName(name) => Some((*name).to_owned()),
                _ => None,
            })
            .collect(),
        ip_addresses: names
            .iter()
            .filter_map(|name| match name {
                GeneralName::IPAddress(bytes) => ip_address(bytes),
                _ => None,
            })
            .collect(),
        not_before: time(validity.not_before.timestamp())?,
        not_after: time(validity.not_after.timestamp())?,
    })
}

fn ip_address(bytes: &[u8]) -> Option<String> {
    let address: IpAddr = match bytes.len() {
        4 => <[u8; 4]>::try_from(bytes).ok()?.into(),
        16 => <[u8; 16]>::try_from(bytes).ok()?.into(),
        _ => return None,
    };
    Some(address.to_string())
}

fn key_match(certificate: &CertificateDer<'static>, key: Option<&[u8]>) -> KeyMatch {
    let Some(key) = key.filter(|key| !key.is_empty()) else {
        return KeyMatch::Missing;
    };
    let unknown = |reason| KeyMatch::Unknown { reason };
    let Ok(der) = PrivateKeyDer::from_pem_slice(key) else {
        // The encryption marker is in the PEM header line (PKCS #8) or in the line below it (the
        // old format).
        let encrypted = String::from_utf8_lossy(key).contains("ENCRYPTED");
        return unknown(if encrypted {
            "the private key is encrypted"
        } else {
            "the private key could not be read"
        });
    };
    let Ok(key) = any_supported_type(&der) else {
        return unknown("this kind of private key cannot be checked");
    };
    match CertifiedKey::new(vec![certificate.clone()], key).keys_match() {
        Ok(()) => KeyMatch::Match,
        Err(Error::InconsistentKeys(InconsistentKeys::KeyMismatch)) => KeyMatch::Mismatch,
        Err(_) => unknown("this kind of certificate cannot be checked"),
    }
}

#[cfg(test)]
mod tests {
    use std::sync::Arc;
    use std::task::{Context, Poll};

    use serde_json::json;
    use tower_layer::Layer;
    use tower_service::Service;

    use super::*;
    use crate::operations::{BoxError, OperationLog, Recorder};

    // A certificate and key generated with openssl only for tests. They are not used anywhere.
    const LEAF: &str = include_str!("../testdata/certificate/leaf.pem");
    const LEAF_KEY: &str = include_str!("../testdata/certificate/leaf.key");
    const ISSUER: &str = include_str!("../testdata/certificate/issuer.pem");
    const EXPIRED: &str = include_str!("../testdata/certificate/expired.pem");
    const OTHER_KEY: &str = include_str!("../testdata/certificate/other.key");
    const ENCRYPTED_KEY: &str = include_str!("../testdata/certificate/encrypted.key");
    const RSA: &str = include_str!("../testdata/certificate/rsa.pem");
    const RSA_KEY: &str = include_str!("../testdata/certificate/rsa.key");

    fn key_of(certificate: &str, key: &str) -> KeyMatch {
        summarize(certificate.as_bytes(), Some(key.as_bytes()))
            .unwrap()
            .key
    }

    #[test]
    fn reads_names_expiry_and_issuer() {
        let summary = summarize(LEAF.as_bytes(), None).unwrap();
        assert_eq!(
            summary,
            CertificateSummary {
                certificates: vec![CertificateInfo {
                    subject: "CN=shop.example.com".into(),
                    issuer: "O=Stelaro Test, CN=Test Issuer".into(),
                    dns_names: vec!["shop.example.com".into(), "*.shop.example.com".into()],
                    ip_addresses: vec!["10.0.0.7".into(), "2001:db8::7".into()],
                    not_before: "2026-01-01T00:00:00Z".into(),
                    not_after: "2027-01-15T09:30:00Z".into(),
                }],
                ordered: true,
                key: KeyMatch::Missing,
            }
        );
        // An expired one is not treated as unreadable either.
        let expired = summarize(EXPIRED.as_bytes(), None).unwrap();
        assert_eq!(expired.certificates[0].not_after, "2021-01-01T00:00:00Z");
        assert!(expired.certificates[0].dns_names.is_empty());
    }

    #[test]
    fn checks_whether_intermediate_certificates_are_in_issuer_order() {
        let of = |chain: String| {
            let summary = summarize(chain.as_bytes(), Some(LEAF_KEY.as_bytes())).unwrap();
            (summary.certificates.len(), summary.ordered, summary.key)
        };
        assert_eq!(of(format!("{LEAF}{ISSUER}")), (2, true, KeyMatch::Match));
        // In reverse order, the first certificate does not pair with the key.
        assert_eq!(
            of(format!("{ISSUER}{LEAF}")),
            (2, false, KeyMatch::Mismatch)
        );
    }

    #[test]
    fn decides_whether_the_key_matches_and_says_so_when_it_cannot_tell() {
        assert_eq!(key_of(LEAF, LEAF_KEY), KeyMatch::Match);
        assert_eq!(key_of(RSA, RSA_KEY), KeyMatch::Match);
        assert_eq!(key_of(LEAF, OTHER_KEY), KeyMatch::Mismatch);
        assert_eq!(key_of(LEAF, RSA_KEY), KeyMatch::Mismatch);
        assert_eq!(key_of(LEAF, ""), KeyMatch::Missing);
        for (key, reason) in [
            (ENCRYPTED_KEY, "the private key is encrypted"),
            ("s3cr3t-mark", "the private key could not be read"),
            (
                "-----BEGIN PRIVATE KEY-----\nczNjcjN0\n-----END PRIVATE KEY-----\n",
                "this kind of private key cannot be checked",
            ),
        ] {
            assert_eq!(key_of(LEAF, key), KeyMatch::Unknown { reason });
        }
    }

    #[test]
    fn rejects_a_broken_certificate_without_exposing_its_contents() {
        for (pem, reason) in [
            ("", NO_CERTIFICATE),
            ("s3cr3t-mark", NO_CERTIFICATE),
            (LEAF_KEY, NO_CERTIFICATE),
            (&LEAF[..LEAF.len() / 2], NOT_PEM),
            (
                "-----BEGIN CERTIFICATE-----\n!s3cr3t-mark!\n-----END CERTIFICATE-----\n",
                NOT_PEM,
            ),
            (
                "-----BEGIN CERTIFICATE-----\nczNjcjN0\n-----END CERTIFICATE-----\n",
                NOT_X509,
            ),
        ] {
            assert_eq!(summarize(pem.as_bytes(), None), Err(reason.into()), "{pem}");
        }
        assert_eq!(
            summarize_certificate("!s3cr3t-mark".into(), None),
            Err(NOT_BASE64.into())
        );
    }

    #[derive(Clone)]
    struct Server(u16, Value);

    impl Service<http::Request<kube::client::Body>> for Server {
        type Response = http::Response<kube::client::Body>;
        type Error = BoxError;
        type Future = std::future::Ready<Result<Self::Response, BoxError>>;

        fn poll_ready(&mut self, _: &mut Context<'_>) -> Poll<Result<(), BoxError>> {
            Poll::Ready(Ok(()))
        }

        fn call(&mut self, _: http::Request<kube::client::Body>) -> Self::Future {
            std::future::ready(Ok(http::Response::builder()
                .status(self.0)
                .body(kube::client::Body::from(self.1.to_string().into_bytes()))
                .unwrap()))
        }
    }

    /// The read result and the Operation Log, serialized to JSON strings.
    fn reading(status: u16, body: Value) -> (Value, String) {
        tauri::async_runtime::block_on(async {
            let log = Arc::new(OperationLog::default());
            let recorder = Recorder::new(
                log.clone(),
                "stelaro-dev",
                &"https://k3s:6443".parse().unwrap(),
            );
            let client = Client::new(recorder.layer(Server(status, body)), "default");
            let read = of_secret(&client, "shop".into(), "tls".into())
                .await
                .unwrap();
            (
                serde_json::to_value(read).unwrap(),
                serde_json::to_string(&log.entries()).unwrap(),
            )
        })
    }

    #[test]
    fn reading_a_secret_leaks_neither_certificate_nor_key_contents_into_results_or_records() {
        let encoded = |text: &str| json!(ByteString(text.as_bytes().to_vec()));
        let secret = |data: Value| {
            json!({
                "apiVersion": "v1", "kind": "Secret", "type": "kubernetes.io/tls",
                "metadata": { "name": "tls", "namespace": "shop" }, "data": data
            })
        };
        let (read, log) = reading(
            200,
            secret(json!({ "tls.crt": encoded(LEAF), "tls.key": encoded(LEAF_KEY) })),
        );
        assert_eq!(read["summary"]["key"], json!({ "kind": "match" }));
        assert_eq!(
            read["summary"]["certificates"][0]["notAfter"],
            "2027-01-15T09:30:00Z"
        );
        let body = LEAF_KEY.lines().nth(1).unwrap();
        for text in [read.to_string(), log] {
            assert!(!text.contains(body) && !text.contains("BEGIN"), "{text}");
            assert!(
                !text.contains(encoded(LEAF_KEY).as_str().unwrap()),
                "{text}"
            );
        }

        for (data, problem) in [
            (json!({}), "The Secret has no tls.crt key"),
            (json!({ "tls.crt": "!s3cr3t-mark" }), NOT_BASE64),
            (json!({ "tls.crt": encoded("s3cr3t-mark") }), NO_CERTIFICATE),
        ] {
            let (read, log) = reading(200, secret(data));
            assert_eq!(
                (&read["summary"], &read["problem"]),
                (&Value::Null, &json!(problem))
            );
            assert!(!format!("{read}{log}").contains("s3cr3t-mark"));
        }

        let status = json!({ "kind": "Status", "status": "Failure", "message": "no", "code": 403 });
        let (denied, _) = reading(403, status);
        assert_eq!(
            (&denied["code"], &denied["error"]),
            (&json!(403), &json!("no"))
        );
    }
}
