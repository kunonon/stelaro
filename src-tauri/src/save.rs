//! Writing out to a local folder. Everything is written to a working directory first and then moved
//! to the chosen location in one step.
//! A failure or cancellation midway leaves no half-written files in the chosen location.
//! It does not change the cluster, so it can be used in read-only mode too.

use std::path::Path;
use std::sync::{Arc, Mutex};
use std::time::Duration;

use futures::{AsyncReadExt, StreamExt};
use k8s_openapi::api::core::v1::Pod;
use k8s_openapi::jiff::Timestamp;
use kube::Client;
use kube::api::{Api, LogParams};
use serde::Deserialize;
use tokio::io::AsyncWriteExt;

use crate::cluster::within;
use crate::transfer::{CHUNK, Progress, Scratch, is_file_name, private_dir};

/// The number of logs read at once.
const PARALLEL: usize = 4;

/// If nothing arrives for this long, give up reading that log.
const IDLE: Duration = Duration::from_secs(60);

/// Where the files to write out are collected. Dropping it removes what has not been placed.
pub struct SaveFolder {
    scratch: Arc<Scratch>,
}

impl SaveFolder {
    pub fn create(scratch: Arc<Scratch>) -> Result<Self, String> {
        let failed = |error| format!("failed to write to {}: {error}", scratch.0.display());
        private_dir(&scratch.0).map_err(failed)?;
        std::fs::create_dir(scratch.0.join("out")).map_err(failed)?;
        Ok(Self { scratch })
    }

    fn path(&self, name: &str) -> Result<std::path::PathBuf, String> {
        if !is_file_name(name) {
            return Err(format!("{name} is not a file name"));
        }
        Ok(self.scratch.0.join("out").join(name))
    }

    /// Creates a new file. Two with the same name cannot be created.
    pub async fn file(&self, name: &str) -> Result<tokio::fs::File, String> {
        tokio::fs::File::create_new(self.path(name)?)
            .await
            .map_err(|error| format!("failed to create {name}: {error}"))
    }

    /// Removes a half-written file.
    pub async fn discard(&self, name: &str) -> Result<(), String> {
        tokio::fs::remove_file(self.path(name)?)
            .await
            .map_err(|error| format!("failed to remove {name}: {error}"))
    }

    /// Moves what has been written to target. With only, moves just that one file; otherwise the
    /// whole folder.
    /// Existing files are not overwritten.
    pub fn place(&self, target: &Path, only: Option<&str>) -> Result<(), String> {
        let from = match only {
            Some(name) => self.path(name)?,
            None => self.scratch.0.join("out"),
        };
        if target.symlink_metadata().is_ok() {
            return Err(format!("{} already exists", target.display()));
        }
        std::fs::rename(from, target)
            .map_err(|error| format!("failed to move the files to {}: {error}", target.display()))
    }
}

/// A log to write out. One file per Pod and container pair.
#[derive(Deserialize, Clone, Debug)]
pub struct LogFile {
    pub namespace: String,
    pub pod: String,
    /// If passed, the log of a different Pod recreated with the same name is not written.
    pub uid: Option<String>,
    pub container: String,
    /// The file name.
    pub file: String,
    /// The name put in front of the reason it could not be read. Not added if empty.
    pub label: String,
}

/// The log to write out, and whether to read the previous run (before the last restart).
#[derive(Deserialize, Clone, Debug)]
pub struct EvidenceLog {
    #[serde(flatten)]
    pub source: LogFile,
    pub previous: bool,
}

/// A file to write out whose contents the UI made.
#[derive(Deserialize, Clone, Debug)]
pub struct TextFile {
    pub file: String,
    pub text: String,
}

/// The source of the list of what was written (the CONTENTS file). The names of written files and
/// the reasons for unread logs are added here.
#[derive(Deserialize, Clone, Debug)]
pub struct Contents {
    /// Text written at the top: connection, target, time and so on.
    pub about: String,
    /// Text about what the UI could not read and what was cut at the limit. One per line.
    pub notes: Vec<String>,
}

const CONTENTS: &str = "contents.txt";

/// One write-out.
pub enum Job {
    /// Logs only. Fails if none can be read.
    Logs(Vec<EvidenceLog>),
    /// YAML, events and logs. Writes out the rest even if no log can be read.
    Evidence {
        documents: Vec<TextFile>,
        contents: Contents,
        logs: Vec<EvidenceLog>,
    },
}

impl Job {
    pub fn logs(&self) -> &[EvidenceLog] {
        match self {
            Self::Logs(logs) | Self::Evidence { logs, .. } => logs,
        }
    }

    /// Whether to place only this file rather than the whole folder.
    pub fn only(&self) -> Option<&str> {
        match self {
            Self::Logs(logs) => match logs.as_slice() {
                [log] => Some(&log.source.file),
                _ => None,
            },
            Self::Evidence { .. } => None,
        }
    }

    /// Writes everything to folder and returns the reasons of the logs that could not be read (one
    /// per line).
    pub async fn write(
        &self,
        client: Client,
        folder: &SaveFolder,
        progress: Progress<'_>,
    ) -> Result<Vec<String>, String> {
        match self {
            Self::Logs(logs) => {
                let failures = write_logs(client, folder, logs, progress).await?;
                if failures.len() == logs.len() {
                    return Err(reasons(&failures).join("\n"));
                }
                Ok(reasons(&failures))
            }
            Self::Evidence {
                documents,
                contents,
                logs,
            } => {
                for document in documents {
                    write_text(folder, &document.file, &document.text).await?;
                }
                let failures = write_logs(client, folder, logs, progress).await?;
                let text = contents_text(documents, contents, logs, &failures);
                write_text(folder, CONTENTS, &text).await?;
                Ok(reasons(&failures))
            }
        }
    }
}

/// A log that could not be read, and the reason.
struct Unread {
    file: String,
    label: String,
    error: String,
}

fn reasons(failures: &[Unread]) -> Vec<String> {
    failures
        .iter()
        .map(|Unread { label, error, .. }| {
            if label.is_empty() {
                error.clone()
            } else {
                format!("{label}: {error}")
            }
        })
        .collect()
}

async fn write_text(folder: &SaveFolder, name: &str, text: &str) -> Result<(), String> {
    let mut file = folder.file(name).await?;
    let written = async {
        file.write_all(text.as_bytes()).await?;
        file.flush().await
    };
    written
        .await
        .map_err(|error| format!("failed to write {name}: {error}"))
}

/// The body of the list of what was written. Also states anything missing.
fn contents_text(
    documents: &[TextFile],
    contents: &Contents,
    logs: &[EvidenceLog],
    failures: &[Unread],
) -> String {
    let files = documents.iter().map(|document| document.file.as_str());
    let written = logs
        .iter()
        .map(|log| log.source.file.as_str())
        .filter(|file| failures.iter().all(|unread| unread.file != *file));
    let bullets = |lines: Vec<String>| {
        lines
            .into_iter()
            .map(|line| format!("- {line}\n"))
            .collect::<String>()
    };
    let missing: Vec<String> = contents
        .notes
        .iter()
        .cloned()
        .chain(
            failures
                .iter()
                .map(|unread| format!("{} was not written: {}", unread.file, unread.error)),
        )
        .collect();
    let missing = if missing.is_empty() {
        "Nothing was reported as missing or cut off.\n".to_owned()
    } else {
        bullets(missing)
    };
    format!(
        "{}\n\nFiles\n{}\nMissing or cut off\n{missing}",
        contents.about.trim_end(),
        bullets(files.chain(written).map(str::to_owned).collect()),
    )
}

/// The reason it could not be written out. Failing to write locally means other logs cannot be
/// written either, so the whole thing fails.
#[derive(Debug, PartialEq)]
pub enum WriteError {
    Source(String),
    Local(String),
}

/// Writes the log of one container to file, from the first line the API returns, keeping the bytes
/// exactly as received.
/// Timestamps are requested so that the message that arrives instead when the previous run has been
/// cleaned up (which has no timestamp) is not kept as a log.
pub async fn write_log(
    client: &Client,
    source: &LogFile,
    previous: bool,
    file: &mut tokio::fs::File,
    progress: &(dyn Fn(usize) + Sync),
) -> Result<(), WriteError> {
    let pods = Api::<Pod>::namespaced(client.clone(), &source.namespace);
    let params = LogParams {
        previous,
        timestamps: true,
        container: Some(source.container.clone()),
        ..Default::default()
    };
    let reader = within(pods.log_stream(&source.pod, &params))
        .await
        .map_err(WriteError::Source)?;
    // The log API can select a Pod only by name, so check after opening. If it cannot be read, it
    // cannot be verified, so continue.
    if source.uid.is_some()
        && let Ok(pod) = within(pods.get_metadata(&source.pod)).await
        && pod.metadata.uid != source.uid
    {
        return Err(WriteError::Source(
            "the pod was replaced by another pod with the same name".to_owned(),
        ));
    }
    copy_log(reader, IDLE, file, progress).await
}

async fn copy_log(
    reader: impl futures::AsyncRead,
    idle: Duration,
    file: &mut (impl tokio::io::AsyncWrite + Unpin),
    progress: &(dyn Fn(usize) + Sync),
) -> Result<(), WriteError> {
    let mut reader = std::pin::pin!(reader);
    let local =
        |error: std::io::Error| WriteError::Local(format!("failed to write the logs: {error}"));
    let mut buffer = vec![0; CHUNK];
    // Hold without writing until the timestamp of the first line is recognized.
    let mut head: Option<Vec<u8>> = Some(Vec::new());
    loop {
        let count = tokio::time::timeout(idle, reader.read(&mut buffer))
            .await
            .map_err(|_| {
                WriteError::Source(format!("no log data came for {} seconds", idle.as_secs()))
            })?
            .map_err(|error| WriteError::Source(error.to_string()))?;
        if let Some(mut kept) = head.take() {
            kept.extend_from_slice(&buffer[..count]);
            let space = kept.iter().position(|byte| *byte == b' ' || *byte == b'\n');
            if space.is_none() && count > 0 && kept.len() < 64 {
                head = Some(kept);
                continue;
            }
            let time = std::str::from_utf8(&kept[..space.unwrap_or(kept.len())]);
            if !kept.is_empty() && !time.is_ok_and(|time| time.parse::<Timestamp>().is_ok()) {
                let text = String::from_utf8_lossy(&kept);
                return Err(WriteError::Source(
                    text.lines().next().unwrap_or_default().to_owned(),
                ));
            }
            file.write_all(&kept).await.map_err(local)?;
            progress(kept.len());
        } else {
            file.write_all(&buffer[..count]).await.map_err(local)?;
            progress(count);
        }
        if count == 0 {
            break;
        }
    }
    file.flush().await.map_err(local)
}

/// Writes logs to folder and returns those that could not be read.
async fn write_logs(
    client: Client,
    folder: &SaveFolder,
    logs: &[EvidenceLog],
    progress: Progress<'_>,
) -> Result<Vec<Unread>, String> {
    let progress = Mutex::new(progress);
    let add = |count| progress.lock().unwrap().add(count);
    let (client, add, progress) = (&client, &add, &progress);
    let mut results = futures::stream::iter(logs.iter().cloned().map(|log| async move {
        let EvidenceLog { source, previous } = log;
        let mut file = folder.file(&source.file).await?;
        let written = write_log(client, &source, previous, &mut file, add).await;
        drop(file);
        if !matches!(written, Err(WriteError::Local(_))) {
            progress.lock().unwrap().file_done();
        }
        match written {
            Ok(()) => Ok(None),
            Err(WriteError::Local(error)) => Err(error),
            Err(WriteError::Source(error)) => {
                folder.discard(&source.file).await?;
                Ok(Some(Unread {
                    file: source.file,
                    label: source.label,
                    error: error.replace('\n', " "),
                }))
            }
        }
    }))
    .buffered(PARALLEL);
    let mut failures = Vec::new();
    while let Some(result) = results.next().await {
        failures.extend(result?);
    }
    drop(results);
    progress.lock().unwrap().flush();
    Ok(failures)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn workspace(name: &str) -> std::path::PathBuf {
        let directory =
            std::env::temp_dir().join(format!("stelaro-save-{name}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&directory);
        std::fs::create_dir_all(&directory).unwrap();
        directory
    }

    fn listed(directory: &Path) -> Vec<String> {
        let mut names: Vec<String> = std::fs::read_dir(directory)
            .unwrap()
            .map(|entry| entry.unwrap().file_name().into_string().unwrap())
            .collect();
        names.sort();
        names
    }

    fn copied(input: &[u8]) -> Result<Vec<u8>, WriteError> {
        let mut out = std::io::Cursor::new(Vec::new());
        tauri::async_runtime::block_on(copy_log(
            futures::io::Cursor::new(input.to_vec()),
            IDLE,
            &mut out,
            &|_| {},
        ))
        .map(|()| out.into_inner())
    }

    #[test]
    fn nothing_appears_in_the_chosen_location_until_placed_and_dropping_leaves_nothing() {
        let directory = workspace("place");
        tauri::async_runtime::block_on(async {
            let folder =
                SaveFolder::create(Arc::new(Scratch::new(directory.join(".work")))).unwrap();
            let mut file = folder.file("a.log").await.unwrap();
            file.write_all(b"a").await.unwrap();
            file.flush().await.unwrap();
            assert!(
                folder.file("a.log").await.is_err(),
                "two with the same name cannot be created"
            );
            for refused in ["../x", "a/b", "..", "", "/x"] {
                assert!(folder.file(refused).await.is_err(), "{refused}");
            }
            folder.file("broken.log").await.unwrap();
            assert_eq!(listed(&directory), [".work"]);
            folder.discard("broken.log").await.unwrap();
            // Existing files are not overwritten.
            let target = directory.join("logs");
            std::fs::create_dir(&target).unwrap();
            assert!(
                folder
                    .place(&target, None)
                    .unwrap_err()
                    .contains("already exists")
            );
            std::fs::remove_dir(&target).unwrap();
            folder.place(&target, None).unwrap();
            assert_eq!(listed(&target), ["a.log"]);
            drop(folder);
            assert_eq!(listed(&directory), ["logs"]);

            let dropped =
                SaveFolder::create(Arc::new(Scratch::new(directory.join(".work")))).unwrap();
            dropped.file("b.log").await.unwrap();
            drop(dropped);
            assert_eq!(listed(&directory), ["logs"]);

            // With only one, place the file without creating a folder.
            let single =
                SaveFolder::create(Arc::new(Scratch::new(directory.join(".work")))).unwrap();
            single.file("c.log").await.unwrap();
            single
                .place(&directory.join("c.log"), Some("c.log"))
                .unwrap();
            drop(single);
            assert_eq!(listed(&directory), ["c.log", "logs"]);
        });
        std::fs::remove_dir_all(&directory).unwrap();
    }

    #[test]
    fn logs_are_written_as_received_bytes_and_substitute_messages_are_not_kept_as_logs() {
        let raw = b"2026-12-23T10:00:00.123456789Z \x1b[31mred\xff\r\n2026-12-23T10:00:01Z \n";
        assert_eq!(copied(raw).unwrap(), raw);
        assert_eq!(copied(b"").unwrap(), b"");
        // A line with no body.
        assert_eq!(
            copied(b"2026-12-23T10:00:00Z\n").unwrap(),
            b"2026-12-23T10:00:00Z\n"
        );
        assert_eq!(
            copied(b"unable to retrieve container logs for containerd://x"),
            Err(WriteError::Source(
                "unable to retrieve container logs for containerd://x".to_owned()
            ))
        );
    }

    #[test]
    fn gives_up_when_nothing_arrives() {
        let result = tauri::async_runtime::block_on(copy_log(
            futures::stream::pending::<std::io::Result<Vec<u8>>>().into_async_read(),
            Duration::from_millis(20),
            &mut Vec::new(),
            &|_| {},
        ));
        assert!(matches!(result, Err(WriteError::Source(_))), "{result:?}");
    }

    use futures::TryStreamExt;
}
