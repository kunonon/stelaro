//! At startup, imports the environment of the login shell (PATH, KUBECONFIG and proxy variables).
//! An app started from the macOS Finder or Dock, or from a Linux desktop launcher, does not inherit
//! environment variables added in shell startup files.
//! kube looks up the exec auth command in the process PATH and reads KUBECONFIG and the proxy
//! variables from the process environment, so a login shell is started and read just once at the
//! start of startup.

use std::ffi::OsString;
use std::io::{BufRead, BufReader, IsTerminal};
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::sync::mpsc;
use std::time::Duration;

use crate::operations::{OperationKind, OperationLog};

/// How long to wait for the login shell to finish printing the environment. Heavy startup files can
/// delay the window by this much.
const SHELL_ENV_TIMEOUT: Duration = Duration::from_secs(5);

const BEGIN: &str = "__STELARO_ENV_BEGIN__";
const END: &str = "__STELARO_ENV_END__";
/// The statement the shell runs. echo, ; and env work the same in sh, bash, zsh and fish.
const SCRIPT: &str = "echo __STELARO_ENV_BEGIN__; env; echo __STELARO_ENV_END__";

/// The variables imported. Other variables (AWS_PROFILE and so on) are not imported.
const IMPORTED: &[&str] = &[
    "PATH",
    "KUBECONFIG",
    "HTTPS_PROXY",
    "https_proxy",
    "HTTP_PROXY",
    "http_proxy",
    "NO_PROXY",
    "no_proxy",
    "ALL_PROXY",
    "all_proxy",
];

/// Imports the environment of the login shell. Call it as the first statement of run() (so that
/// set_var is called before other threads exist).
/// Does nothing on Windows, when started from a terminal (the terminal environment is already
/// inherited) or when SHELL is not an absolute path.
/// The shell run leaves one entry in the Operation Log. Values are not written to the record or the
/// log (proxy URLs may contain credentials).
pub fn import(log: &OperationLog) {
    // Starting an interactive shell while attached to a terminal could take over the terminal's
    // foreground process group, so it is not started.
    if cfg!(windows) || std::io::stdin().is_terminal() {
        return;
    }
    let Some(shell) = std::env::var_os("SHELL")
        .map(PathBuf::from)
        .filter(|shell| shell.is_absolute())
    else {
        return;
    };
    let read = log.record(
        OperationKind::Command,
        None,
        "run",
        format!("{} -l -i -c env", shell.display()),
        // zsh's .zshrc and bash's .bashrc are read only by interactive shells, and many users set
        // PATH there, so -i is added too.
        || shell_env(&shell, &["-l", "-i", "-c", SCRIPT], SHELL_ENV_TIMEOUT),
    );
    let Ok(values) = read else {
        return;
    };
    for (name, value) in merged(values, |name| std::env::var_os(name)) {
        // SAFETY: set_var is safe only while no other thread reads or writes the environment at the same time.
        // import is the first statement of run(), called from main, and neither Tauri nor the async
        // runtime has created threads yet.
        // The shell_env reader thread does not remain because it has been joined (Ok is returned
        // only after the join).
        unsafe { std::env::set_var(name, value) };
    }
}

/// Starts program with args and reads the variables to import from the environment printed between
/// the marks. Gives up if the end mark does not arrive by timeout.
/// Returns as soon as the end mark is read (child processes started by startup files may keep the
/// pipe open, so it does not wait for EOF).
fn shell_env(
    program: &Path,
    args: &[&str],
    timeout: Duration,
) -> Result<Vec<(String, String)>, String> {
    let mut child = Command::new(program)
        .args(args)
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .spawn()
        .map_err(|error| format!("failed to start {}: {error}", program.display()))?;
    let stdout = child.stdout.take().expect("stdout was set to piped");
    let (sender, receiver) = mpsc::channel();
    let reader = std::thread::spawn(move || {
        let _ = sender.send(between_markers(BufReader::new(stdout)));
    });
    let received = receiver.recv_timeout(timeout);
    // The shell may remain after printing the marks (exit handling and so on), so on both paths it
    // is ended without waiting and reaped.
    let _ = child.kill();
    let _ = child.wait();
    match received {
        Ok(lines) => {
            // The reader finishes right after sending.
            let _ = reader.join();
            lines
                .map(|lines| picked(&lines))
                .ok_or_else(|| "the login shell exited without printing the environment; PATH, KUBECONFIG, and proxy settings were not imported".to_owned())
        }
        // The reader is not joined, because if a child started by a startup file keeps holding the
        // pipe, the reader waits for EOF and never ends.
        // set_var is not called on this path, so the remaining reader does not affect the safety
        // premise of import.
        Err(_) => Err(format!(
            "the login shell did not finish within {} seconds; PATH, KUBECONFIG, and proxy settings were not imported",
            timeout.as_secs_f64()
        )),
    }
}

/// Returns the lines between the start and end marks. Returns without reading further once the end
/// mark is read.
/// None if the output ended before the end mark. Parts of a line that cannot be read as UTF-8 are
/// replaced.
fn between_markers(mut reader: impl BufRead) -> Option<Vec<String>> {
    let mut lines = Vec::new();
    let mut started = false;
    let mut line = Vec::new();
    loop {
        line.clear();
        if reader.read_until(b'\n', &mut line).ok()? == 0 {
            return None;
        }
        let text = String::from_utf8_lossy(&line);
        let text = text.trim_end_matches(['\n', '\r']);
        match (started, text) {
            // Output without a newline from interactive startup files (such as terminal title
            // control characters) may precede the mark.
            (false, text) if text.ends_with(BEGIN) => started = true,
            (true, END) => return Some(lines),
            (true, _) => lines.push(text.to_owned()),
            (false, _) => {}
        }
    }
}

/// Among env lines, only those where the name of an imported variable is followed by = become
/// (name, value). The value is everything after the first =.
/// env prints values containing newlines over multiple lines, so second and later lines of other
/// variables are not read unless they start with an imported name
/// (imported variables are assumed not to contain newlines).
fn picked(lines: &[String]) -> Vec<(String, String)> {
    lines
        .iter()
        .filter_map(|line| {
            let (name, value) = line.split_once('=')?;
            IMPORTED
                .contains(&name)
                .then(|| (name.to_owned(), value.to_owned()))
        })
        .collect()
}

/// Decides the values to set from the shell values and the current process values (current).
/// PATH is the shell value followed by the elements of the process value that are not in the shell
/// value (duplicates removed).
/// Other variables take the shell value only when the process has none (so that values the user set
/// when starting from a terminal are not lost).
fn merged(
    shell: Vec<(String, String)>,
    current: impl Fn(&str) -> Option<OsString>,
) -> Vec<(String, OsString)> {
    shell
        .into_iter()
        .filter_map(|(name, value)| {
            let now = current(&name);
            if name != "PATH" {
                return now.is_none().then(|| (name, OsString::from(value)));
            }
            let mut parts: Vec<PathBuf> = Vec::new();
            let process = now.unwrap_or_default();
            for part in std::env::split_paths(&value).chain(std::env::split_paths(&process)) {
                if !parts.contains(&part) {
                    parts.push(part);
                }
            }
            let path = std::env::join_paths(parts).ok()?;
            (path != process).then_some((name, path))
        })
        .collect()
}

#[cfg(test)]
mod tests {
    use std::io::Cursor;
    use std::time::Instant;

    use super::*;

    fn lines(text: &str) -> Vec<String> {
        text.lines().map(str::to_owned).collect()
    }

    #[test]
    fn reads_only_between_the_marks_even_with_extra_output_around_them() {
        let output =
            "welcome to zsh\n__STELARO_ENV_BEGIN__\nPATH=/a\nHOME=/h\n__STELARO_ENV_END__\nbye\n";
        assert_eq!(
            between_markers(Cursor::new(output)),
            Some(lines("PATH=/a\nHOME=/h"))
        );
        // Readable even when output without a newline from interactive startup files (such as
        // terminal title control characters) precedes the start mark.
        assert_eq!(
            between_markers(Cursor::new(
                "\x1b]0;title\x07__STELARO_ENV_BEGIN__\nPATH=/a\n__STELARO_ENV_END__\n"
            )),
            Some(lines("PATH=/a"))
        );
        // If the end mark never comes, it counts as unreadable.
        assert_eq!(
            between_markers(Cursor::new("__STELARO_ENV_BEGIN__\nPATH=/a\n")),
            None
        );
    }

    #[test]
    fn ignores_variables_not_in_the_import_list_and_reads_values_containing_equals() {
        let picked = picked(&lines(
            "AWS_PROFILE=prod\nHTTPS_PROXY=http://user:p=w@proxy:8080\nMULTI=first\nPATH=/x\nsecond line\nKUBECONFIG=/k\n",
        ));
        assert_eq!(
            picked,
            [
                (
                    "HTTPS_PROXY".to_owned(),
                    "http://user:p=w@proxy:8080".to_owned()
                ),
                ("PATH".to_owned(), "/x".to_owned()),
                ("KUBECONFIG".to_owned(), "/k".to_owned()),
            ]
        );
    }

    #[test]
    fn path_appends_process_only_entries_after_the_shell_value_without_duplicates() {
        let merged = merged(
            vec![("PATH".into(), "/opt/bin:/usr/bin:/opt/bin".into())],
            |_| Some("/usr/bin:/bin".into()),
        );
        assert_eq!(
            merged,
            [("PATH".to_owned(), OsString::from("/opt/bin:/usr/bin:/bin"))]
        );

        // If nothing changes, nothing is set.
        let unchanged = super::merged(vec![("PATH".into(), "/usr/bin".into())], |_| {
            Some("/usr/bin".into())
        });
        assert!(unchanged.is_empty());
    }

    #[test]
    fn keeps_variables_the_process_has_and_takes_shell_values_only_for_missing_ones() {
        let merged = merged(
            vec![
                ("KUBECONFIG".into(), "/shell/config".into()),
                ("HTTPS_PROXY".into(), "http://proxy:8080".into()),
            ],
            |name| (name == "KUBECONFIG").then(|| "/terminal/config".into()),
        );
        assert_eq!(
            merged,
            [(
                "HTTPS_PROXY".to_owned(),
                OsString::from("http://proxy:8080")
            )]
        );
    }

    #[test]
    fn reads_values_when_run_with_sh_as_the_shell() {
        let values = shell_env(
            Path::new("/bin/sh"),
            &["-l", "-i", "-c", SCRIPT],
            Duration::from_secs(5),
        )
        .unwrap();
        assert!(values.iter().any(|(name, _)| name == "PATH"), "{values:?}");
    }

    #[test]
    fn gives_up_on_a_shell_that_never_ends_at_the_deadline_and_returns_nothing() {
        let started = Instant::now();
        let read = shell_env(
            Path::new("/bin/sh"),
            &["-c", "sleep 30"],
            Duration::from_millis(200),
        );
        assert!(started.elapsed() < Duration::from_secs(5));
        assert!(
            read.as_ref()
                .unwrap_err()
                .starts_with("the login shell did not finish within 0.2 seconds"),
            "{read:?}"
        );
    }

    #[test]
    fn returns_once_the_mark_is_read_even_if_a_child_keeps_the_pipe_open() {
        let started = Instant::now();
        let values = shell_env(
            Path::new("/bin/sh"),
            &[
                "-c",
                "echo __STELARO_ENV_BEGIN__; echo KUBECONFIG=/k; echo __STELARO_ENV_END__; sleep 30",
            ],
            Duration::from_secs(5),
        );
        assert!(started.elapsed() < Duration::from_secs(5));
        assert_eq!(values, Ok(vec![("KUBECONFIG".to_owned(), "/k".to_owned())]));

        // The shell exits first while a child still holds the pipe.
        let started = Instant::now();
        let values = shell_env(
            Path::new("/bin/sh"),
            &[
                "-c",
                "sleep 30 & echo __STELARO_ENV_BEGIN__; echo KUBECONFIG=/k; echo __STELARO_ENV_END__",
            ],
            Duration::from_secs(5),
        );
        assert!(started.elapsed() < Duration::from_secs(5));
        assert_eq!(values, Ok(vec![("KUBECONFIG".to_owned(), "/k".to_owned())]));
    }

    #[test]
    fn shell_that_exits_without_printing_marks_counts_as_unreadable() {
        let read = shell_env(
            Path::new("/bin/sh"),
            &["-c", "exit 1"],
            Duration::from_secs(5),
        );
        assert!(
            read.unwrap_err()
                .starts_with("the login shell exited without printing")
        );
    }
}
