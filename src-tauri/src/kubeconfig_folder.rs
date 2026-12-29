//! Kubeconfig candidates directly under a folder. Each file is read separately and they are not
//! merged. The chosen context becomes a connection whose source is that file alone.

use std::path::Path;

use kube::config::Kubeconfig;
use serde::Serialize;

use crate::cluster::{
    ContextList, KubeconfigSource, RestoreKey, file_contexts, kubeconfig_message, sign_path,
    verify_path,
};
use crate::operations::{OperationKind, OperationLog};

/// Upper limit on the size of a file considered a kubeconfig. Larger ones are not read.
const FILE_LIMIT: u64 = 1024 * 1024;
/// Number of files examined at once. So that choosing a folder such as Downloads does not read
/// without bound.
const FILES_LIMIT: usize = 500;

#[derive(Serialize, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct FolderFile {
    path: String,
    /// File name within the folder. Used as the heading in the UI.
    name: String,
    list: ContextList,
}

#[derive(Serialize, Debug, PartialEq)]
pub struct FailedFile {
    name: String,
    reason: String,
}

#[derive(Serialize, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct FolderContexts {
    pub files: Vec<FolderFile>,
    /// Files that could not be read, and files that say they are a kubeconfig but could not be
    /// parsed.
    failed: Vec<FailedFile>,
    /// Number of files that are not kubeconfigs.
    others: usize,
    /// Number of files not examined because the count limit was exceeded.
    unchecked: usize,
    /// Folder marker. The next time it is opened, check this before reading. None if there is no
    /// key.
    seal: Option<String>,
}

#[derive(Serialize, Debug, PartialEq)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum FolderListing {
    Listed {
        folder: FolderContexts,
    },
    /// The saved marker does not match, or there is no key. The folder has not been read.
    Unsealed,
}

/// saved is the marker saved in the settings file. None for a folder the user just chose.
pub fn list(
    path: &str,
    saved: Option<&str>,
    log: &OperationLog,
    key: Option<&RestoreKey>,
) -> Result<FolderListing, String> {
    if saved.is_some_and(|saved| !key.is_some_and(|key| verify_path(key, path, saved))) {
        return Ok(FolderListing::Unsealed);
    }
    let folder = log.record(OperationKind::File, None, "read", path.to_owned(), || {
        read(Path::new(path), key).map_err(|error| error.to_string())
    })?;
    Ok(FolderListing::Listed {
        folder: FolderContexts {
            seal: key.map(|key| sign_path(key, path)),
            ..folder
        },
    })
}

enum Found {
    Config(Box<Kubeconfig>),
    Failed(String),
    Other,
}

fn read(folder: &Path, key: Option<&RestoreKey>) -> std::io::Result<FolderContexts> {
    let mut paths = std::fs::read_dir(folder)?
        .map(|entry| entry.map(|entry| entry.path()))
        .collect::<Result<Vec<_>, _>>()?;
    // Things whose kind cannot be read (such as broken symbolic links) are also kept so that their
    // names can be shown.
    paths.retain(|path| !path.is_dir());
    paths.sort();
    let mut contexts = FolderContexts {
        files: Vec::new(),
        failed: Vec::new(),
        others: 0,
        unchecked: paths.len().saturating_sub(FILES_LIMIT),
        seal: None,
    };
    for path in paths.into_iter().take(FILES_LIMIT) {
        let name = path
            .file_name()
            .map(|name| name.to_string_lossy().into_owned())
            .unwrap_or_default();
        match examine(&path) {
            Found::Config(kubeconfig) => {
                let path = path.display().to_string();
                let source = KubeconfigSource::File { path: path.clone() };
                let list = file_contexts(*kubeconfig, &source, key);
                contexts.files.push(FolderFile { path, name, list });
            }
            Found::Failed(reason) => contexts.failed.push(FailedFile { name, reason }),
            Found::Other => contexts.others += 1,
        }
    }
    Ok(contexts)
}

fn examine(path: &Path) -> Found {
    let failed = |error: std::io::Error| Found::Failed(error.to_string());
    let metadata = match std::fs::metadata(path) {
        Ok(metadata) => metadata,
        Err(error) => return failed(error),
    };
    // Exclude, before opening, things that keep waiting just by being opened (such as named pipes).
    if !metadata.is_file() || metadata.len() > FILE_LIMIT {
        return Found::Other;
    }
    let bytes = match std::fs::read(path) {
        Ok(bytes) => bytes,
        Err(error) => return failed(error),
    };
    // Have the contents read from the path, so that relative paths are resolved against the file's
    // location.
    match Kubeconfig::read_from(path) {
        Ok(kubeconfig) if kubeconfig.kind.as_deref() == Some("Config") => {
            Found::Config(kubeconfig.into())
        }
        Err(error) if says_config(&String::from_utf8_lossy(&bytes)) => {
            Found::Failed(kubeconfig_message(error))
        }
        _ => Found::Other,
    }
}

/// Whether the unparseable text says kind is Config.
fn says_config(text: &str) -> bool {
    text.lines().any(|line| {
        let line = line.trim_end();
        let (key, value) = line.split_once(':').unwrap_or_default();
        let bare = |text: &str| {
            text.trim_matches([' ', '\t', '"', '\'', ',', '{', '}'])
                .to_owned()
        };
        let value = value.split(" #").next().unwrap_or_default();
        // In YAML, look only at kind in the first column. An indented kind is a field of something
        // else.
        let top = line.starts_with("kind") || line.trim_start().starts_with(['"', '\'', '{']);
        top && bare(key) == "kind" && bare(value) == "Config"
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    const KEY: RestoreKey = [5; 32];

    fn config(server: &str) -> String {
        format!(
            "apiVersion: v1\nkind: Config\nclusters:\n  - name: c\n    cluster:\n      server: {server}\n      certificate-authority: ca.pem\ncontexts:\n  - name: admin\n    context:\n      cluster: c\n      user: u\n"
        )
    }

    fn scratch(name: &str) -> std::path::PathBuf {
        let dir = std::env::temp_dir().join(format!("stelaro-{name}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        dir
    }

    fn listed(listing: FolderListing) -> FolderContexts {
        match listing {
            FolderListing::Listed { folder } => folder,
            FolderListing::Unsealed => panic!("should be readable"),
        }
    }

    #[test]
    fn splits_same_named_contexts_by_file_with_reasons_for_unreadable_and_a_count_of_others() {
        let dir = scratch("folder");
        let write = |name: &str, text: &str| std::fs::write(dir.join(name), text).unwrap();
        write("a.yaml", &config("https://a"));
        write("b.yaml", &config("https://b"));
        write(
            "broken.yaml",
            "apiVersion: v1\nkind: Config # c\ncontexts: [s3cr3t",
        );
        write("config.lock", "");
        write("id_rsa", "-----BEGIN PRIVATE KEY-----\n");
        write("pod.yaml", "apiVersion: v1\nkind: Pod\n");
        std::fs::write(dir.join("image.bin"), [0u8, 159, 146, 150]).unwrap();
        std::fs::write(dir.join("big"), vec![b'a'; FILE_LIMIT as usize + 1]).unwrap();
        std::fs::create_dir(dir.join("cache")).unwrap();
        #[cfg(unix)]
        std::os::unix::fs::symlink(dir.join("gone"), dir.join("dangling")).unwrap();

        let path = dir.display().to_string();
        let log = OperationLog::default();
        let folder = listed(list(&path, None, &log, Some(&KEY)).unwrap());
        let servers: Vec<_> = folder
            .files
            .iter()
            .map(|file| {
                let [context] = file.list.contexts.as_slice() else {
                    panic!("there should be exactly 1 context");
                };
                (
                    file.name.as_str(),
                    context.name.as_str(),
                    context.server.as_deref(),
                )
            })
            .collect();
        assert_eq!(
            servers,
            [
                ("a.yaml", "admin", Some("https://a")),
                ("b.yaml", "admin", Some("https://b")),
            ]
        );
        // The per-file marker and verification value are the same as when opened with File.
        let source = KubeconfigSource::File {
            path: dir.join("a.yaml").display().to_string(),
        };
        let alone = crate::cluster::list_contexts(&source, &log, Some(&KEY)).unwrap();
        assert_eq!(folder.files[0].list, alone);

        let failed: Vec<_> = folder
            .failed
            .iter()
            .map(|file| file.name.as_str())
            .collect();
        let expected: &[&str] = if cfg!(unix) {
            &["broken.yaml", "dangling"]
        } else {
            &["broken.yaml"]
        };
        assert_eq!(failed, expected);
        assert!(!format!("{:?}", folder.failed).contains("s3cr3t"));
        assert_eq!((folder.others, folder.unchecked), (5, 0));
        // The record is the single folder entry (the second is the File read above).
        assert_eq!(log.entries()[0].target, path);
        assert_eq!(log.entries().len(), 2);
        std::fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn reads_a_saved_folder_only_when_the_marker_matches() {
        let dir = scratch("folder-seal");
        std::fs::write(dir.join("a"), config("https://a")).unwrap();
        let path = dir.display().to_string();
        let log = OperationLog::default();
        let seal = listed(list(&path, None, &log, Some(&KEY)).unwrap())
            .seal
            .unwrap();
        let again = list(&path, Some(&seal), &log, Some(&KEY)).unwrap();
        assert_eq!(listed(again).files.len(), 1);

        let log = OperationLog::default();
        for (path, seal, key) in [
            (path.as_str(), seal.as_str(), None),
            (path.as_str(), seal.as_str(), Some(&[6; 32])),
            (path.as_str(), "00", Some(&KEY)),
            ("/etc", seal.as_str(), Some(&KEY)),
        ] {
            let listing = list(path, Some(seal), &log, key).unwrap();
            assert_eq!(listing, FolderListing::Unsealed);
        }
        assert!(log.entries().is_empty());
        std::fs::remove_dir_all(&dir).unwrap();
        // A folder that disappeared after being chosen is a failure.
        assert!(list(&path, None, &log, Some(&KEY)).is_err());
    }

    #[test]
    fn files_over_the_count_limit_are_not_examined_and_their_count_is_returned() {
        let dir = scratch("folder-many");
        for at in 0..FILES_LIMIT + 3 {
            std::fs::write(dir.join(format!("{at:04}")), "").unwrap();
        }
        let folder = read(&dir, None).unwrap();
        assert_eq!((folder.others, folder.unchecked), (FILES_LIMIT, 3));
        std::fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn recognizes_unparseable_text_that_says_it_is_a_config() {
        for text in [
            "kind: Config\n",
            "a: 1\nkind:  \"Config\"  # c\n",
            "{\n  \"kind\": \"Config\",\n",
        ] {
            assert!(says_config(text), "{text}");
        }
        for text in [
            "",
            "kind: ConfigMap\n",
            "  kind: Config\n",
            "# kind: Config\n",
        ] {
            assert!(!says_config(text), "{text}");
        }
    }
}
