//! Expiry of the client certificate in the kubeconfig. Shown in the cluster picker, the connection
//! row and Connection Details. A certificate returned by an exec command is not covered, because it
//! is not in the local kubeconfig.

use std::collections::HashMap;
use std::io::Read;

use kube::config::AuthInfo;
use serde::Serialize;

use crate::certificate::{decoded, leaf};

#[derive(Serialize, Clone, Debug, PartialEq)]
#[serde(
    tag = "kind",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
pub enum ClientCertificate {
    /// Times are RFC 3339 in UTC.
    Read {
        not_before: String,
        not_after: String,
    },
    /// The expiry cannot be read, or has not been read yet.
    Unread { reason: String },
}

/// Upper limit on the size of a certificate file to read.
const LIMIT: u64 = 1024 * 1024;

/// Read results, so that each certificate file is read only once. The reading is treated as part of
/// the operation of reading the kubeconfig, and only the single kubeconfig entry is kept in the
/// Operation Log.
#[derive(Default)]
pub(crate) struct Certificates {
    files: HashMap<String, Result<ClientCertificate, String>>,
    /// Also read network locations. Set to true only after connecting (after kube has read the same
    /// files).
    pub(crate) network: bool,
}

impl Certificates {
    /// The client certificate of auth. None for a user that does not use one. Like kube, the
    /// embedded one takes precedence.
    pub(crate) fn of(&mut self, auth: &AuthInfo) -> Option<ClientCertificate> {
        let certificate = match (&auth.client_certificate_data, &auth.client_certificate) {
            (Some(data), _) => decoded(&data.as_str().into()).and_then(|pem| parse(&pem)),
            (None, Some(path)) => {
                let network = self.network;
                self.files
                    .entry(path.clone())
                    .or_insert_with(|| read(path, network))
                    .clone()
            }
            (None, None) => return None,
        };
        Some(certificate.unwrap_or_else(|reason| ClientCertificate::Unread { reason }))
    }
}

fn parse(pem: &[u8]) -> Result<ClientCertificate, String> {
    leaf(pem).map(|(not_before, not_after)| ClientCertificate::Read {
        not_before,
        not_after,
    })
}

fn read(path: &str, network: bool) -> Result<ClientCertificate, String> {
    // Do not communicate with locations written in the kubeconfig before Connect is pressed.
    if !network && is_network_path(path, cfg!(windows)) {
        return Err("The certificate is on a network path, so it is read when you connect".into());
    }
    let unreadable = |error: std::io::Error| format!("Could not read {path}: {error}");
    // Exclude, before opening, things that keep waiting just by being opened (such as named pipes).
    let metadata = std::fs::metadata(path).map_err(unreadable)?;
    if !metadata.is_file() || metadata.len() > LIMIT {
        return Err(format!("{path} is not a certificate file"));
    }
    let mut pem = Vec::new();
    std::fs::File::open(path)
        .and_then(|file| file.take(LIMIT).read_to_end(&mut pem))
        .map_err(unreadable)?;
    parse(&pem)
}

/// Whether it is a Windows UNC path (\\server\share).
fn is_network_path(path: &str, windows: bool) -> bool {
    windows && path.replace('/', "\\").starts_with(r"\\")
}

#[cfg(test)]
mod tests {
    use super::*;

    const LEAF: &str = include_str!("../testdata/certificate/leaf.pem");

    fn from_file(path: &std::path::Path) -> Option<ClientCertificate> {
        Certificates::default().of(&AuthInfo {
            client_certificate: Some(path.to_string_lossy().into_owned()),
            ..AuthInfo::default()
        })
    }

    fn unread(certificate: Option<ClientCertificate>) -> String {
        match certificate {
            Some(ClientCertificate::Unread { reason }) => reason,
            other => panic!("should not be readable: {other:?}"),
        }
    }

    #[test]
    fn reads_embedded_and_file_certificate_expiry_and_returns_none_for_a_user_without_one() {
        let expected = Some(ClientCertificate::Read {
            not_before: "2026-01-01T00:00:00Z".into(),
            not_after: "2027-01-15T09:30:00Z".into(),
        });
        let data = serde_json::to_value(k8s_openapi::ByteString(LEAF.into())).unwrap();
        let embedded = AuthInfo {
            client_certificate_data: data.as_str().map(str::to_owned),
            // Like kube, the embedded one is used.
            client_certificate: Some("/no/such/file".into()),
            ..AuthInfo::default()
        };
        assert_eq!(Certificates::default().of(&embedded), expected);

        let path = std::env::temp_dir().join(format!("stelaro-client-{}.pem", std::process::id()));
        std::fs::write(&path, LEAF).unwrap();
        assert_eq!(from_file(&path), expected);
        std::fs::write(&path, "s3cr3t-mark").unwrap();
        assert!(!unread(from_file(&path)).contains("s3cr3t"));
        std::fs::remove_file(&path).unwrap();
        assert!(unread(from_file(&path)).starts_with("Could not read "));

        assert_eq!(Certificates::default().of(&AuthInfo::default()), None);
    }

    #[test]
    fn does_not_read_non_files_or_network_locations() {
        assert!(unread(from_file(&std::env::temp_dir())).contains("not a certificate file"));
        #[cfg(unix)]
        assert!(
            unread(from_file(std::path::Path::new("/dev/zero"))).contains("not a certificate file")
        );
        for path in [
            r"\\host\share\a.pem",
            "//host/share/a.pem",
            r"\\?\UNC\host\a.pem",
        ] {
            assert!(is_network_path(path, true), "{path}");
        }
        assert!(!is_network_path(r"C:\Users\a.pem", true));
        assert!(!is_network_path("//home/a.pem", false));
    }
}
