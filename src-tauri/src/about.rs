//! The versions of the app, OS and WebView, and the time of the last recorded crash, so that they
//! can be pasted into a bug report. A panic message can contain things such as the names of
//! resources that were open, so only the time and the file location are returned to the UI.

use std::io::{ErrorKind, Read, Seek, SeekFrom};
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::sync::Arc;

use k8s_openapi::jiff::Timestamp;
use serde::Serialize;
use tauri::{AppHandle, Manager, State};

use crate::operations::{OperationKind, OperationLog};

/// Name of the file panics are appended to (it lives in app_log_dir).
pub(crate) const PANIC_LOG: &str = "panic.log";
/// How much to read from the end of the record. Only the time of the last entry is needed.
const TAIL: u64 = 256 * 1024;

#[derive(Serialize, Debug)]
#[serde(rename_all = "camelCase")]
pub struct AppReport {
    version: String,
    /// None if it cannot be read.
    os: Option<String>,
    webview: Option<String>,
    crash: Crash,
}

#[derive(Serialize, Debug, PartialEq)]
#[serde(tag = "state", rename_all = "camelCase")]
enum Crash {
    /// There is no record. Only Rust panics are recorded, so this does not mean everything was
    /// normal.
    None,
    Recorded {
        /// Time of the last record. None if it cannot be read.
        at: Option<String>,
        path: PathBuf,
    },
    Unread {
        reason: String,
    },
}

#[tauri::command]
pub async fn app_report(
    app: AppHandle,
    log: State<'_, Arc<OperationLog>>,
) -> Result<AppReport, String> {
    let log = log.inner().clone();
    tauri::async_runtime::spawn_blocking(move || AppReport {
        version: app.package_info().version.to_string(),
        os: os_version(&log).map(|os| format!("{os} ({})", std::env::consts::ARCH)),
        webview: webview_version(),
        crash: match app.path().app_log_dir() {
            Ok(directory) => last_crash(&directory.join(PANIC_LOG), &log),
            Err(error) => Crash::Unread {
                reason: error.to_string(),
            },
        },
    })
    .await
    .map_err(|error| error.to_string())
}

fn webview_version() -> Option<String> {
    let name = if cfg!(target_os = "macos") {
        "WebKit"
    } else if cfg!(windows) {
        "WebView2"
    } else {
        "WebKitGTK"
    };
    let version = tauri::webview_version().ok()?;
    Some(format!("{name} {version}"))
}

fn os_version(log: &OperationLog) -> Option<String> {
    let (name, program, args) = if cfg!(target_os = "macos") {
        ("macOS", "/usr/bin/sw_vers", &["-productVersion"][..])
    } else if cfg!(windows) {
        ("Windows", "cmd.exe", &["/c", "ver"][..])
    } else {
        return ["/etc/os-release", "/usr/lib/os-release"]
            .iter()
            .find_map(|path| linux_name(&std::fs::read_to_string(path).ok()?));
    };
    let target = format!("{program} {}", args.join(" "));
    let output = log
        .record(OperationKind::Command, None, "run", target, || {
            let mut command = Command::new(program);
            command.args(args).stdin(Stdio::null());
            #[cfg(windows)]
            std::os::windows::process::CommandExt::creation_flags(
                &mut command,
                crate::auth_exec::CREATE_NO_WINDOW,
            );
            command.output()
        })
        .ok()?;
    let text = String::from_utf8_lossy(&output.stdout);
    let version = version_number(&text)?;
    Some(format!("{name} {version}"))
}

/// PRETTY_NAME from os-release (such as "Debian GNU/Linux 12 (bookworm)").
fn linux_name(text: &str) -> Option<String> {
    let value = text
        .lines()
        .find_map(|line| line.strip_prefix("PRETTY_NAME="))?;
    let name = value.trim().trim_matches(['"', '\'']);
    (!name.is_empty()).then(|| name.to_owned())
}

/// The first dot-separated version in the text. The text of ver varies with the OS language, so
/// extract only the numbers.
fn version_number(text: &str) -> Option<&str> {
    text.split(|c: char| !c.is_ascii_digit() && c != '.')
        .find(|word| word.contains('.') && word.starts_with(|c: char| c.is_ascii_digit()))
}

fn last_crash(path: &Path, log: &OperationLog) -> Crash {
    if matches!(path.try_exists(), Ok(false)) {
        return Crash::None;
    }
    let target = path.display().to_string();
    let read = log.record(OperationKind::File, None, "read", target, || {
        let mut file = std::fs::File::open(path)?;
        let length = file.metadata()?.len();
        file.seek(SeekFrom::Start(length.saturating_sub(TAIL)))?;
        let mut bytes = Vec::new();
        file.take(TAIL).read_to_end(&mut bytes)?;
        std::io::Result::Ok(String::from_utf8_lossy(&bytes).into_owned())
    });
    match read {
        Ok(text) if text.trim().is_empty() => Crash::None,
        Ok(text) => Crash::Recorded {
            at: last_time(&text),
            path: path.to_owned(),
        },
        // Removed after it was checked.
        Err(error) if error.kind() == ErrorKind::NotFound => Crash::None,
        Err(error) => Crash::Unread {
            reason: error.to_string(),
        },
    }
}

/// Time of the last record. The first line of an entry is "<time> panicked at <location>:". A panic
/// message can contain the same words, so only lines where what precedes them is a time or empty
/// (the clock could not be read) are considered.
fn last_time(text: &str) -> Option<String> {
    let time = text.lines().rev().find_map(|line| {
        let (time, _) = line.split_once(" panicked at ")?;
        match time.parse::<Timestamp>() {
            Ok(time) => Some(Some(time)),
            Err(_) => time.is_empty().then_some(None),
        }
    })??;
    Some(time.strftime("%Y-%m-%d %H:%M:%S UTC").to_string())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn extracts_the_os_version_from_each_os_specific_text() {
        assert_eq!(
            linux_name("ID=debian\nPRETTY_NAME=\"Debian GNU/Linux 12 (bookworm)\"\n").as_deref(),
            Some("Debian GNU/Linux 12 (bookworm)")
        );
        assert_eq!(linux_name("ID=debian\nPRETTY_NAME=\"\"\n"), None);
        assert_eq!(version_number("15.1.1\n"), Some("15.1.1"));
        assert_eq!(
            version_number("\r\nMicrosoft Windows [Version 10.0.22631.4602]\r\n"),
            Some("10.0.22631.4602")
        );
        assert_eq!(version_number("no version."), None);
    }

    #[test]
    fn reads_only_the_time_of_the_last_crash_and_does_not_return_the_message() {
        let directory = crate::tests::scratch_dir("about-crash");
        let path = directory.join(PANIC_LOG);
        let log = OperationLog::default();
        assert_eq!(last_crash(&path, &log), Crash::None);

        std::fs::write(
            &path,
            "2026-12-01T01:02:03.456789Z panicked at src/a.rs:1:2:\nfirst\n\
             2026-12-02T03:04:05Z panicked at src/b.rs:3:4:\nsecret-pod panicked at noon\n",
        )
        .unwrap();
        let crash = last_crash(&path, &log);
        assert_eq!(
            crash,
            Crash::Recorded {
                at: Some("2026-12-02 03:04:05 UTC".to_owned()),
                path: path.clone(),
            }
        );
        assert!(
            !serde_json::to_string(&crash)
                .unwrap()
                .contains("secret-pod")
        );

        // Do not report a record whose clock could not be read with the time of the record before
        // it.
        std::fs::write(
            &path,
            "2026-12-01T01:02:03Z panicked at src/a.rs:1:2:\nfirst\n panicked at src/b.rs:3:4:\n",
        )
        .unwrap();
        assert!(matches!(
            last_crash(&path, &log),
            Crash::Recorded { at: None, .. }
        ));

        // The folder can be opened but not read. Do not say there is no record.
        std::fs::remove_file(&path).unwrap();
        std::fs::create_dir(&path).unwrap();
        assert!(matches!(last_crash(&path, &log), Crash::Unread { .. }));
        std::fs::remove_dir_all(&directory).unwrap();
    }
}
