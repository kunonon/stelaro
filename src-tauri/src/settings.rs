//! Reading and writing the settings file. Checking and migrating the body (JSON) happens in the UI;
//! here the body is handled as is.

use std::fs;
use std::io::ErrorKind;
use std::path::Path;

/// Returns the body of the settings file. None if the file does not exist yet.
pub fn read(path: &Path) -> Result<Option<String>, String> {
    match fs::read_to_string(path) {
        Ok(text) => Ok(Some(text)),
        Err(error) if error.kind() == ErrorKind::NotFound => Ok(None),
        Err(error) => Err(format!("failed to read {}: {error}", path.display())),
    }
}

/// Writes the settings file. So that a failure midway neither corrupts the main file nor leaves a
/// temporary file, it writes to a temporary file in the same directory and then replaces.
/// If path is a symbolic link, replaces the link target while keeping the link.
// ponytail: no fsync or file lock. Right after a power failure, or when two instances of the app
// save at once, the body can be corrupted. The UI reports a corrupted file, and Reset settings can
// rewrite it. Add them if this becomes a problem.
pub fn write(path: &Path, contents: &str) -> Result<(), String> {
    let failed = |error: std::io::Error| format!("failed to write {}: {error}", path.display());
    if let Some(directory) = path.parent() {
        fs::create_dir_all(directory).map_err(failed)?;
    }
    // rename would replace the link itself, so act on the real path.
    // If it cannot be resolved (the link target is missing and so on), use path as is.
    let target = fs::canonicalize(path).unwrap_or_else(|_| path.to_path_buf());
    let temporary = target.with_extension("json.tmp");
    let result = fs::write(&temporary, contents).and_then(|()| fs::rename(&temporary, &target));
    if result.is_err() {
        // Do not leave a half-written temporary file. Return the original error even if removal
        // fails.
        let _ = fs::remove_file(&temporary);
    }
    result.map_err(failed)
}

/// Copies an unreadable settings file to `settings.json.unreadable-<UTC time>` in the same
/// directory and then rewrites it with contents.
/// Returns the path of the copy. If it cannot be copied, fails without writing. The copy is not
/// deleted automatically.
/// If the settings file disappeared before rewriting, there is nothing to lose, so it writes
/// without copying and returns None.
pub fn back_up_and_write(path: &Path, contents: &str) -> Result<Option<String>, String> {
    // `:` cannot be used in Windows file names, so use a form without separators.
    let stamp = k8s_openapi::jiff::Timestamp::now()
        .strftime("%Y%m%dT%H%M%SZ")
        .to_string();
    back_up_and_write_at(path, contents, &stamp)
}

fn back_up_and_write_at(
    path: &Path,
    contents: &str,
    stamp: &str,
) -> Result<Option<String>, String> {
    let backup = back_up(path, stamp)
        .map_err(|error| format!("failed to back up {}: {error}", path.display()))?;
    // Even if writing fails, write does not damage the original file, so both the original and the
    // copy remain.
    write(path, contents)?;
    Ok(backup.map(|backup| backup.display().to_string()))
}

/// Copies the original body and returns the destination. If there is no original file, returns None
/// without copying.
/// It does not use rename, because if the following write failed, settings.json would be left
/// missing and the next start would look like a first start.
fn back_up(path: &Path, stamp: &str) -> std::io::Result<Option<std::path::PathBuf>> {
    use std::io::Write;
    // As with write, if it is a symbolic link, copy the body of the link target.
    // Absence is allowed only when reading the original; a NotFound while creating the copy remains
    // a failure.
    let original = match fs::canonicalize(path).and_then(fs::read) {
        Ok(original) => original,
        Err(error) if error.kind() == ErrorKind::NotFound => return Ok(None),
        Err(error) => return Err(error),
    };
    let name = path
        .file_name()
        .map(|name| name.to_string_lossy().into_owned())
        .unwrap_or_else(|| "settings.json".to_owned());
    // If pressed twice within the same second, add -2, -3 and do not overwrite an existing copy.
    for attempt in 1.. {
        let suffix = if attempt == 1 {
            String::new()
        } else {
            format!("-{attempt}")
        };
        let backup = path.with_file_name(format!("{name}.unreadable-{stamp}{suffix}"));
        let mut file = match fs::OpenOptions::new()
            .write(true)
            .create_new(true)
            .open(&backup)
        {
            Ok(file) => file,
            Err(error) if error.kind() == ErrorKind::AlreadyExists => continue,
            Err(error) => return Err(error),
        };
        if let Err(error) = file.write_all(&original) {
            // Delete a half-written copy so that it is not mistaken for a successful one.
            let _ = fs::remove_file(&backup);
            return Err(error);
        }
        return Ok(Some(backup));
    }
    unreachable!("the attempt counter does not end")
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn missing_file_is_none_and_written_content_is_read_back_as_is() {
        let directory =
            std::env::temp_dir().join(format!("stelaro-settings-test-{}", std::process::id()));
        let _ = fs::remove_dir_all(&directory);
        // Also verify that writing works when the directory does not exist.
        let path = directory.join("nested").join("settings.json");

        assert_eq!(read(&path), Ok(None));

        write(&path, "{\"theme\":\"dark\"}\n").unwrap();
        write(&path, "{\"theme\":\"light\"}\n").unwrap();

        assert_eq!(read(&path), Ok(Some("{\"theme\":\"light\"}\n".to_owned())));
        // No temporary file is left.
        assert!(!path.with_extension("json.tmp").exists());
        fs::remove_dir_all(&directory).unwrap();
    }

    fn temporary_directory(name: &str) -> std::path::PathBuf {
        let directory = std::env::temp_dir().join(format!("stelaro-{name}-{}", std::process::id()));
        let _ = fs::remove_dir_all(&directory);
        fs::create_dir_all(&directory).unwrap();
        directory
    }

    #[test]
    fn failed_replace_leaves_no_temporary_file_and_returns_an_error() {
        let directory = temporary_directory("settings-rename-failure");
        // If the destination is a directory, rename fails.
        let path = directory.join("settings.json");
        fs::create_dir(&path).unwrap();

        let error = write(&path, "{}\n").unwrap_err();

        assert!(error.starts_with("failed to write"), "{error}");
        assert!(!directory.join("settings.json.tmp").exists());
        fs::remove_dir_all(&directory).unwrap();
    }

    #[test]
    fn failed_write_leaves_the_original_file_unchanged_and_returns_an_error() {
        let directory = temporary_directory("settings-write-failure");
        let path = directory.join("settings.json");
        write(&path, "{\"theme\":\"dark\"}\n").unwrap();
        // If the temporary file location is a directory, writing fails.
        fs::create_dir(directory.join("settings.json.tmp")).unwrap();

        assert!(write(&path, "{\"theme\":\"light\"}\n").is_err());

        assert_eq!(read(&path), Ok(Some("{\"theme\":\"dark\"}\n".to_owned())));
        fs::remove_dir_all(&directory).unwrap();
    }

    #[cfg(unix)]
    #[test]
    fn symlinked_settings_file_stays_a_link_and_its_target_is_updated() {
        let directory = temporary_directory("settings-symlink");
        let actual = directory.join("managed").join("settings.json");
        write(&actual, "{\"theme\":\"dark\"}\n").unwrap();
        let link = directory.join("settings.json");
        std::os::unix::fs::symlink(&actual, &link).unwrap();

        write(&link, "{\"theme\":\"light\"}\n").unwrap();

        assert!(
            fs::symlink_metadata(&link)
                .unwrap()
                .file_type()
                .is_symlink()
        );
        assert_eq!(
            read(&actual),
            Ok(Some("{\"theme\":\"light\"}\n".to_owned()))
        );
        assert!(!actual.with_extension("json.tmp").exists());
        fs::remove_dir_all(&directory).unwrap();
    }

    #[test]
    fn copies_the_original_body_to_the_same_directory_before_rewriting_and_returns_the_path() {
        let directory = temporary_directory("settings-backup");
        let path = directory.join("settings.json");
        write(&path, "{broken").unwrap();

        let backup = back_up_and_write_at(&path, "{}\n", "20261212T010203Z")
            .unwrap()
            .unwrap();

        let expected = directory.join("settings.json.unreadable-20261212T010203Z");
        assert_eq!(backup, expected.display().to_string());
        assert_eq!(fs::read_to_string(&expected).unwrap(), "{broken");
        assert_eq!(read(&path), Ok(Some("{}\n".to_owned())));
        fs::remove_dir_all(&directory).unwrap();
    }

    #[test]
    fn rewriting_twice_at_the_same_time_keeps_the_first_copy_and_adds_a_number() {
        let directory = temporary_directory("settings-backup-twice");
        let path = directory.join("settings.json");
        write(&path, "first").unwrap();
        back_up_and_write_at(&path, "second", "20261212T010203Z").unwrap();

        let backup = back_up_and_write_at(&path, "third", "20261212T010203Z")
            .unwrap()
            .unwrap();

        assert!(backup.ends_with("settings.json.unreadable-20261212T010203Z-2"));
        assert_eq!(
            fs::read_to_string(directory.join("settings.json.unreadable-20261212T010203Z"))
                .unwrap(),
            "first"
        );
        assert_eq!(fs::read_to_string(&backup).unwrap(), "second");
        fs::remove_dir_all(&directory).unwrap();
    }

    #[test]
    fn if_the_settings_file_vanished_before_rewrite_writes_the_default_without_a_copy() {
        let directory = temporary_directory("settings-backup-missing");
        let path = directory.join("settings.json");

        let backup = back_up_and_write_at(&path, "{}\n", "20261212T010203Z").unwrap();

        assert_eq!(backup, None);
        assert_eq!(read(&path), Ok(Some("{}\n".to_owned())));
        // No copy is made.
        assert_eq!(fs::read_dir(&directory).unwrap().count(), 1);
        fs::remove_dir_all(&directory).unwrap();
    }

    #[test]
    fn fails_without_writing_when_it_cannot_copy_and_the_original_body_remains() {
        let directory = temporary_directory("settings-backup-failure");
        let path = directory.join("settings.json");
        write(&path, "{broken").unwrap();
        // The file name is too long to create a copy.
        let stamp = "x".repeat(300);

        let error = back_up_and_write_at(&path, "{}\n", &stamp).unwrap_err();

        assert!(error.starts_with("failed to back up"), "{error}");
        assert_eq!(read(&path), Ok(Some("{broken".to_owned())));
        fs::remove_dir_all(&directory).unwrap();
    }

    #[test]
    fn copy_name_does_not_contain_colons_from_the_time() {
        let directory = temporary_directory("settings-backup-name");
        let path = directory.join("settings.json");
        write(&path, "{broken").unwrap();

        let backup = back_up_and_write(&path, "{}\n").unwrap().unwrap();

        let name = std::path::Path::new(&backup).file_name().unwrap();
        let name = name.to_string_lossy();
        assert!(name.starts_with("settings.json.unreadable-"), "{name}");
        assert!(!name.contains(':'), "{name}");
        fs::remove_dir_all(&directory).unwrap();
    }

    #[cfg(unix)]
    #[test]
    fn symlinked_settings_file_copies_the_target_body_and_keeps_the_link() {
        let directory = temporary_directory("settings-backup-symlink");
        let actual = directory.join("managed").join("settings.json");
        write(&actual, "{broken").unwrap();
        let link = directory.join("settings.json");
        std::os::unix::fs::symlink(&actual, &link).unwrap();

        let backup = back_up_and_write_at(&link, "{}\n", "20261212T010203Z")
            .unwrap()
            .unwrap();

        // The copy is placed in the same directory as the link, with the body of the link target.
        assert_eq!(
            backup,
            directory
                .join("settings.json.unreadable-20261212T010203Z")
                .display()
                .to_string()
        );
        assert_eq!(fs::read_to_string(&backup).unwrap(), "{broken");
        assert!(
            fs::symlink_metadata(&link)
                .unwrap()
                .file_type()
                .is_symlink()
        );
        assert_eq!(read(&actual), Ok(Some("{}\n".to_owned())));
        fs::remove_dir_all(&directory).unwrap();
    }
}
