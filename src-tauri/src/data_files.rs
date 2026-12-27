//! Reads files to add to a ConfigMap or Secret. The contents go only into the return value, and the
//! record keeps only the paths of the files read.

use std::fs::{self, File};
use std::io::Read;
use std::path::Path;
use std::sync::Arc;

use k8s_openapi::ByteString;
use serde::Serialize;
use tauri::State;

use crate::operations::{OperationKind, OperationLog};

/// Total of values a ConfigMap or Secret can hold. Applied both to each file and to all selected
/// together.
const LIMIT: u64 = 1024 * 1024;

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DataFile {
    path: String,
    /// Last part of the path. Used as the candidate key.
    name: String,
    /// Contents (base64). None if it cannot be read.
    content: Option<ByteString>,
    error: Option<String>,
}

/// Reads the selected files. Even if one cannot be read, the others are returned.
#[tauri::command]
pub async fn read_data_files(
    log: State<'_, Arc<OperationLog>>,
    paths: Vec<String>,
) -> Result<Vec<DataFile>, String> {
    let log = log.inner().clone();
    tauri::async_runtime::spawn_blocking(move || read_all(paths, &log))
        .await
        .map_err(|error| error.to_string())
}

fn read_all(paths: Vec<String>, log: &OperationLog) -> Vec<DataFile> {
    let mut left = LIMIT;
    paths
        .into_iter()
        .map(|path| {
            let read = log.record(OperationKind::File, None, "read", path.clone(), || {
                read(Path::new(&path), left)
            });
            left -= read.as_ref().map_or(0, |bytes| bytes.len() as u64);
            let name = Path::new(&path)
                .file_name()
                .map(|name| name.to_string_lossy().into_owned())
                .unwrap_or_default();
            let (content, error) = match read {
                Ok(bytes) => (Some(ByteString(bytes)), None),
                Err(error) => (None, Some(error)),
            };
            DataFile {
                path,
                name,
                content,
                error,
            }
        })
        .collect()
}

/// left is what remains for the files selected together. Files that are too large are not read.
fn read(path: &Path, left: u64) -> Result<Vec<u8>, String> {
    // Some things keep waiting just by being opened (such as named pipes), so check before opening.
    let metadata = fs::metadata(path).map_err(|error| error.to_string())?;
    if !metadata.is_file() {
        return Err("Not a regular file".into());
    }
    let mut bytes = Vec::new();
    if metadata.len() <= left {
        // Even if it grows after the size check, do not read past the limit.
        File::open(path)
            .and_then(|file| file.take(left + 1).read_to_end(&mut bytes))
            .map_err(|error| error.to_string())?;
    }
    let size = metadata.len().max(bytes.len() as u64);
    if size > LIMIT {
        return Err("Larger than 1 MiB".into());
    }
    if size > left {
        return Err("Not read: the chosen files add up to more than 1 MiB".into());
    }
    Ok(bytes)
}

#[cfg(test)]
mod tests {
    use serde_json::json;

    use super::*;

    #[test]
    fn returns_the_contents_and_records_only_the_path() {
        let folder =
            std::env::temp_dir().join(format!("stelaro-data-files-{}", std::process::id()));
        fs::create_dir_all(&folder).unwrap();
        let path = |name: &str| folder.join(name).to_string_lossy().into_owned();
        fs::write(path("app.conf"), "s3cr3t-mark\n").unwrap();
        fs::write(path("edge.bin"), vec![0xff; LIMIT as usize - 12]).unwrap();
        fs::write(path("one.txt"), "1").unwrap();
        fs::write(path("large.bin"), vec![0; LIMIT as usize + 1]).unwrap();
        fs::create_dir_all(path("folder")).unwrap();

        let log = OperationLog::default();
        let names = [
            "app.conf",
            "missing",
            "folder",
            "large.bin",
            "edge.bin",
            "one.txt",
        ];
        let read = read_all(names.map(path).to_vec(), &log);
        let entries = log.entries();
        fs::remove_dir_all(&folder).unwrap();

        assert_eq!(
            serde_json::to_value(&read[0]).unwrap(),
            json!({
                "path": path("app.conf"), "name": "app.conf",
                "content": "czNjcjN0LW1hcmsK", "error": null
            })
        );
        let errors: Vec<_> = read.iter().map(|file| file.error.as_deref()).collect();
        assert!(errors[1].unwrap().contains("No such file"), "{errors:?}");
        assert_eq!(
            errors[2..],
            [
                Some("Not a regular file"),
                Some("Larger than 1 MiB"),
                // Fits exactly in what remains.
                None,
                Some("Not read: the chosen files add up to more than 1 MiB"),
            ]
        );
        assert_eq!(
            read[4].content.as_ref().unwrap().0.len(),
            LIMIT as usize - 12
        );

        assert_eq!(entries.len(), names.len());
        assert!(entries.iter().zip(names).all(|(entry, name)| {
            entry.kind == OperationKind::File
                && entry.action == "read"
                && entry.target == path(name)
        }));
        let text = serde_json::to_string(&entries).unwrap();
        assert!(!text.contains("s3cr3t-mark") && !text.contains("czNjcjN0"));
    }
}
