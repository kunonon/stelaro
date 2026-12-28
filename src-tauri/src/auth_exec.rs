// Parts of this file are derived from kube-client 5.2.0 (https://github.com/kube-rs/kube),
// kube-client/src/client/auth/mod.rs: launch (with Launch::command) follows auth_exec, parse
// follows the exec branch of Auth::try_from and bearer_header, and source and EXPIRY_MARGIN follow
// the Exec arm of RefreshableToken::to_header and SIXTY_SEC.
// Copyright 2018 The kube-rs Authors. Licensed under the Apache License, Version 2.0. The license
// text is in THIRD_PARTY_NOTICES.txt at the repository root.
// These parts were modified for stelaro, including: the launch settings are built as a value
// (Launch) instead of configuring the command directly, the answer is read as YAML through
// Kubeconfig, and a certificate or an empty answer is returned as a Credential.
// The rest of this file is under the MIT License (LICENSE).

//! Runs the command of the kubeconfig exec and reads the credential it returns (ExecCredential).
//! Leaving it to kube runs the same command several times just to create a Client, and the returned
//! certificate cannot be taken out of kube. To run it exactly once per connect and reconnect, the
//! same way of running it as kube-client 5.2.0's src/client/auth/mod.rs (auth_exec) is kept here.

use std::io::IsTerminal;
use std::process::Stdio;
use std::sync::Arc;
use std::time::Duration;

use http::HeaderValue;
use k8s_openapi::ByteString;
use k8s_openapi::jiff::{SignedDuration, Timestamp};
use kube::client::AuthError;
use kube::config::{AuthInfo, ExecConfig, ExecInteractiveMode, Kubeconfig, KubeconfigError};
use serde::Deserialize;
use serde_json::{Value, json};
use tokio::io::AsyncReadExt;
use tokio::process::{Child, ChildStderr, ChildStdout, Command};
use tokio::sync::Mutex;

use crate::sign_in::Source;

/// Refresh this long before the expiry (same as kube).
const EXPIRY_MARGIN: SignedDuration = SignedDuration::from_secs(60);

/// Credential returned by the command.
pub(crate) enum Credential {
    Token(Token),
    Certificate {
        certificate: String,
        key: String,
    },
    /// Neither a token nor a certificate. Like kube, send without authentication.
    Empty,
}

pub(crate) struct Token {
    header: HeaderValue,
    /// If not specified, keep using it without refreshing.
    expires: Option<Timestamp>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Status {
    expiration_timestamp: Option<String>,
    token: Option<String>,
    client_certificate_data: Option<String>,
    client_key_data: Option<String>,
}

/// Receives the text the auth command wrote to standard error, chunk by chunk as it arrives. It is
/// shown only in the UI and not kept in the record.
pub(crate) type OutputFn = Arc<dyn Fn(&str) + Send + Sync>;

/// Length (in characters) of standard error kept for the failure case. The oldest is discarded
/// first.
const OUTPUT_LIMIT: usize = 4000;
/// Upper limit on the standard output that is kept. A normal answer is one ExecCredential.
const ANSWER_LIMIT: usize = 1024 * 1024;
/// How long to wait for the rest of the output after the command ends. If an opened browser keeps
/// holding standard output or standard error, the end never comes. What the command wrote is
/// already in the pipe when it ends, so it can be read within this time.
const OUTPUT_GRACE: Duration = Duration::from_millis(200);
/// How long to give a canceled command to exit by itself. After that, it is killed.
const STOP_GRACE: Duration = Duration::from_secs(1);

/// Launch specification. It is a value so that the differences between OSes can be tested on any
/// OS.
#[derive(Debug, PartialEq)]
struct Launch {
    program: String,
    args: Vec<String>,
    env: Vec<(String, String)>,
    /// Environment variables to remove after adding env.
    drop_env: Vec<String>,
    /// Inherit standard input from the app. If not inherited, end of input arrives immediately.
    inherit_stdin: bool,
    /// Inherit standard error without reading it. For a refresh that has nowhere to pass it to, so
    /// that the text appears in the console window.
    inherit_stderr: bool,
    /// Separate the process group so that cancellation can end child processes too (Unix).
    own_group: bool,
    /// Windows process creation flags.
    creation_flags: u32,
}

/// Flag that starts the process on Windows without creating a console window.
pub(crate) const CREATE_NO_WINDOW: u32 = 0x0800_0000;

fn launch(
    exec: &ExecConfig,
    has_output: bool,
    hide_window: bool,
    windows: bool,
    stdin_is_terminal: bool,
) -> Result<Launch, AuthError> {
    let program = exec.command.clone().ok_or(AuthError::MissingCommand)?;
    let interactive = exec.interactive_mode != Some(ExecInteractiveMode::Never);
    let mut spec = json!({ "interactive": interactive });
    if exec.provide_cluster_info {
        let cluster = exec
            .cluster
            .as_ref()
            .ok_or(AuthError::ExecMissingClusterInfo)?;
        spec["cluster"] = serde_json::to_value(cluster).map_err(AuthError::AuthExecSerialize)?;
    }
    let info = json!({
        "kind": "ExecCredential",
        "apiVersion": exec.api_version,
        "spec": spec,
    });
    let mut env: Vec<_> = exec
        .env
        .iter()
        .flatten()
        .filter_map(|entry| Some((entry.get("name")?.clone(), entry.get("value")?.clone())))
        .collect();
    env.push(("KUBERNETES_EXEC_INFO".to_owned(), info.to_string()));
    Ok(Launch {
        program,
        args: exec.args.clone().unwrap_or_default(),
        env,
        drop_env: exec.drop_env.clone().unwrap_or_default(),
        inherit_stdin: interactive,
        inherit_stderr: windows && !hide_window && interactive && !has_output,
        // If an app started from a terminal separates the group, it stops when it reads input from
        // the terminal.
        own_group: !(interactive && stdin_is_terminal),
        creation_flags: if windows && hide_window {
            CREATE_NO_WINDOW
        } else {
            0
        },
    })
}

/// The "hide windows" setting. The UI puts it, via set_hide_console_windows, into the same
/// environment variable as kube.
fn hides_window() -> bool {
    std::env::var("KUBE_RS_UNSTABLE_CREATE_NO_WINDOW").is_ok_and(|value| value == "1")
}

impl Launch {
    fn command(&self) -> Command {
        let mut command = Command::new(&self.program);
        command
            .args(&self.args)
            .envs(self.env.iter().map(|(name, value)| (name, value)))
            .stdin(if self.inherit_stdin {
                Stdio::inherit()
            } else {
                Stdio::null()
            })
            .stdout(Stdio::piped())
            .stderr(if self.inherit_stderr {
                Stdio::inherit()
            } else {
                Stdio::piped()
            });
        for name in &self.drop_env {
            command.env_remove(name);
        }
        #[cfg(unix)]
        if self.own_group {
            command.process_group(0);
        }
        #[cfg(windows)]
        command.creation_flags(self.creation_flags);
        command
    }
}

/// The part of standard error being kept, and where to pass it.
struct Output {
    tail: String,
    on_output: Option<OutputFn>,
}

impl Output {
    fn push(&mut self, text: &str) {
        if let Some(on_output) = &self.on_output {
            on_output(text);
        }
        push_tail(&mut self.tail, text);
    }
}

/// Appends, keeping only the tail of standard error.
pub(crate) fn push_tail(tail: &mut String, text: &str) {
    tail.push_str(text);
    if let Some((from, _)) = tail.char_indices().rev().nth(OUTPUT_LIMIT - 1) {
        tail.drain(..from);
    }
}

/// Turns what has been read so far into text. If it is cut in the middle of a character, leaves it
/// in bytes until the rest arrives.
fn take_text(bytes: &mut Vec<u8>) -> String {
    let mut text = String::new();
    loop {
        match std::str::from_utf8(bytes) {
            Ok(valid) => {
                text.push_str(valid);
                bytes.clear();
                return text;
            }
            Err(error) => {
                let valid = error.valid_up_to();
                text.push_str(&String::from_utf8_lossy(&bytes[..valid]));
                let Some(invalid) = error.error_len() else {
                    bytes.drain(..valid);
                    return text;
                };
                text.push(char::REPLACEMENT_CHARACTER);
                bytes.drain(..valid + invalid);
            }
        }
    }
}

/// Reads standard error to the end. Keeps reading after the command's result has been decided.
/// Closing it first would make a browser that the command opened and left running crash the next
/// time it writes to standard error.
async fn read_output(mut stderr: ChildStderr, output: Arc<std::sync::Mutex<Output>>, echo: bool) {
    let (mut buffer, mut rest) = ([0; 4096], Vec::new());
    while let Ok(read @ 1..) = stderr.read(&mut buffer).await {
        if echo {
            use std::io::Write;
            let _ = std::io::stderr().write_all(&buffer[..read]);
        }
        rest.extend_from_slice(&buffer[..read]);
        let text = take_text(&mut rest);
        if !text.is_empty() {
            output.lock().unwrap().push(&text);
        }
    }
}

/// Reads standard output to the end. After the result has been decided (answer is None), the data
/// is discarded. What exceeds the limit is discarded too, except one byte that tells it was
/// exceeded.
async fn read_answer(mut stdout: ChildStdout, answer: Arc<std::sync::Mutex<Option<Vec<u8>>>>) {
    let mut buffer = [0; 4096];
    while let Ok(read @ 1..) = stdout.read(&mut buffer).await {
        if let Some(answer) = answer.lock().unwrap().as_mut() {
            let room = (ANSWER_LIMIT + 1).saturating_sub(answer.len());
            answer.extend_from_slice(&buffer[..read.min(room)]);
        }
    }
}

/// A running command. If it is dropped before it ends (connection canceled, UI reloaded), the
/// command and its children are ended.
struct Running {
    child: Option<Child>,
    /// Number used to end it. If the process group is separated, it is also the group number.
    pid: Option<u32>,
    own_group: bool,
    output: Arc<std::sync::Mutex<Output>>,
}

impl Drop for Running {
    fn drop(&mut self) {
        self.output.lock().unwrap().on_output = None;
        let (Some(mut child), Some(pid)) = (self.child.take(), self.pid) else {
            return;
        };
        let own_group = self.own_group;
        stop(pid, own_group, false);
        // If the runtime is shutting down, it cannot wait until the forced kill.
        if let Ok(runtime) = tokio::runtime::Handle::try_current() {
            runtime.spawn(async move {
                let deadline = tokio::time::sleep(STOP_GRACE);
                let _ = tokio::time::timeout(STOP_GRACE, child.wait()).await;
                // Even if the command ends first, children may remain.
                if own_group {
                    deadline.await;
                }
                if own_group || child.id().is_some() {
                    stop(pid, own_group, true);
                }
                let _ = child.wait().await;
            });
        }
    }
}

/// Ends the command. Uses the shell's kill instead of adding a dependency for a function that sends
/// signals.
#[cfg(unix)]
fn stop(pid: u32, own_group: bool, force: bool) {
    let signal = if force { "KILL" } else { "TERM" };
    let target = if own_group {
        format!("-{pid}")
    } else {
        pid.to_string()
    };
    let _ = std::process::Command::new("/bin/sh")
        .args(["-c", r#"kill -s "$1" -- "$2""#, "sh", signal, &target])
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .status();
}

/// Ends child processes too, immediately (Windows has no signal that asks them to exit by
/// themselves).
#[cfg(windows)]
fn stop(pid: u32, _own_group: bool, _force: bool) {
    use std::os::windows::process::CommandExt;
    let _ = std::process::Command::new("taskkill")
        .args(["/T", "/F", "/PID", &pid.to_string()])
        .creation_flags(CREATE_NO_WINDOW)
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .status();
}

/// Runs the command once. Dropping the returned Future partway ends the command and its children
/// too.
pub(crate) async fn run(
    exec: &ExecConfig,
    on_output: Option<OutputFn>,
) -> Result<Credential, AuthError> {
    let terminal = std::io::stdin().is_terminal();
    let has_output = on_output.is_some();
    let launch = launch(exec, has_output, hides_window(), cfg!(windows), terminal)?;
    let mut child = launch.command().spawn().map_err(AuthError::AuthExecStart)?;
    let stdout = child.stdout.take();
    let stderr = child.stderr.take();
    let mut running = Running {
        pid: child.id(),
        child: Some(child),
        own_group: launch.own_group,
        output: Arc::new(std::sync::Mutex::new(Output {
            tail: String::new(),
            on_output,
        })),
    };
    // Prompts from a command that is answered in the terminal (such as for a password) still appear
    // in the terminal as before.
    let echo = launch.inherit_stdin && terminal;
    let reading = stderr.map(|stderr| {
        let output = running.output.clone();
        tokio::spawn(read_output(stderr, output, echo))
    });

    let answer = Arc::new(std::sync::Mutex::new(Some(Vec::new())));
    let answering = stdout.map(|stdout| tokio::spawn(read_answer(stdout, answer.clone())));

    let status = match running.child.as_mut() {
        Some(child) => child.wait().await.map_err(AuthError::AuthExecStart)?,
        None => return Err(AuthError::ExecPluginFailed),
    };
    running.child = None;
    let rest = futures::future::join_all(answering.into_iter().chain(reading));
    let _ = tokio::time::timeout(OUTPUT_GRACE, rest).await;
    let answer = answer.lock().unwrap().take().unwrap_or_default();
    if !status.success() {
        let tail = running.output.lock().unwrap().tail.clone();
        return Err(AuthError::AuthExecRun {
            cmd: launch.program,
            out: Box::new(std::process::Output {
                status,
                // It may contain credentials, so it is not put into the failure value.
                stdout: Vec::new(),
                stderr: tail.into_bytes(),
            }),
        });
    }
    if answer.len() > ANSWER_LIMIT {
        // The output may contain credentials, so it is not put into the failure value.
        return Err(AuthError::AuthExec(
            "the command printed more than 1 MiB".to_owned(),
        ));
    }
    parse(&answer)
}

/// The name and the PATH passed to the child process when the executable was not found. If the name
/// contains a path separator, PATH is not used, so this is None.
pub(crate) struct Missing {
    pub command: String,
    pub path: Option<String>,
}

/// For a command-not-found failure, the name and the PATH that was searched. None if it was found
/// but cannot be run (for example, the program named at the top of the script is missing).
pub(crate) fn missing(exec: &ExecConfig, error: &std::io::Error) -> Option<Missing> {
    if error.kind() != std::io::ErrorKind::NotFound {
        return None;
    }
    let command = exec.command.clone()?;
    if command.contains(std::path::is_separator) {
        return (!std::path::Path::new(&command).exists()).then_some(Missing {
            command,
            path: None,
        });
    }
    let named = |entry: &&std::collections::HashMap<String, String>| {
        entry.get("name").map(String::as_str) == Some("PATH")
    };
    let path = if exec.drop_env.iter().flatten().any(|name| name == "PATH") {
        None
    } else {
        match exec.env.iter().flatten().rfind(named) {
            Some(entry) => entry.get("value").map(Into::into),
            None => std::env::var_os("PATH"),
        }
    }
    .unwrap_or_default();
    let found = std::env::split_paths(&path).any(|directory| directory.join(&command).is_file());
    (!found).then(|| Missing {
        command,
        path: Some(path.to_string_lossy().into_owned()),
    })
}

/// Reads ExecCredential. Like client-go and kube, accepts YAML as well as JSON. To avoid adding a
/// component that reads YAML, it is read as a Kubeconfig, which keeps unknown fields in other. The
/// failure message does not include contents that may contain credentials.
fn parse(stdout: &[u8]) -> Result<Credential, AuthError> {
    let text = String::from_utf8_lossy(stdout);
    let mut document = Kubeconfig::from_yaml(&text).map_err(|error| match error {
        KubeconfigError::Parse(error) => AuthError::AuthExecParse(error),
        _ => AuthError::AuthExec("could not read the auth exec output".to_owned()),
    })?;
    let status = match document.other.remove("status") {
        None | Some(Value::Null) => return Err(AuthError::ExecPluginFailed),
        Some(status) => serde_json::from_value::<Status>(status).map_err(|_| {
            AuthError::AuthExec("the status in the auth exec output is malformed".to_owned())
        })?,
    };
    let expires = status
        .expiration_timestamp
        .map(|expires| expires.parse())
        .transpose()
        .map_err(AuthError::MalformedTokenExpirationDate)?;
    if let (Some(certificate), Some(key)) = (status.client_certificate_data, status.client_key_data)
    {
        return Ok(Credential::Certificate { certificate, key });
    }
    let Some(token) = status.token else {
        return Ok(Credential::Empty);
    };
    let mut header =
        HeaderValue::try_from(format!("Bearer {token}")).map_err(AuthError::InvalidBearerToken)?;
    header.set_sensitive(true);
    Ok(Credential::Token(Token { header, expires }))
}

/// Runs the exec command exactly once and removes exec from auth. A certificate is put into auth
/// for kube's TLS configuration to use, and a token is returned as a Source that refreshes it when
/// it expires. A certificate is not refreshed even when it expires (same as kube; Reconnect fetches
/// it again).
pub(crate) async fn take(
    auth: &mut AuthInfo,
    on_output: Option<OutputFn>,
) -> Result<Option<Source>, AuthError> {
    let Some(exec) = auth.exec.take() else {
        return Ok(None);
    };
    match run(&exec, on_output).await? {
        Credential::Token(token) => Ok(Some(source(exec, token))),
        Credential::Certificate { certificate, key } => {
            // Pass the PEM base64-encoded, like *-data in a kubeconfig.
            auth.client_certificate_data = Some(base64(certificate));
            auth.client_key_data = Some(base64(key).into());
            Ok(None)
        }
        Credential::Empty => Ok(None),
    }
}

fn base64(pem: String) -> String {
    match json!(ByteString(pem.into_bytes())) {
        Value::String(encoded) => encoded,
        _ => unreachable!("ByteString serializes to a base64 string"),
    }
}

fn source(exec: ExecConfig, token: Token) -> Source {
    let held = Arc::new(Mutex::new(token));
    Box::new(move || {
        let (exec, held) = (exec.clone(), held.clone());
        Box::pin(async move {
            let mut held = held.lock().await;
            if held
                .expires
                .is_some_and(|expires| Timestamp::now() + EXPIRY_MARGIN >= expires)
            {
                // It refreshes in the background, so there is nowhere to stream standard error to
                // the UI.
                *held = match run(&exec, None).await? {
                    Credential::Token(token) => token,
                    _ => return Err(AuthError::UnrefreshableTokenResponse.into()),
                };
            }
            Ok(held.header.clone())
        })
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn read(stdout: &str) -> Result<Credential, String> {
        parse(stdout.as_bytes()).map_err(|error| {
            crate::cluster::auth_message(&error, None).unwrap_or_else(|| error.to_string())
        })
    }

    #[test]
    fn reads_tokens_from_both_json_and_yaml_and_treats_a_missing_expiry_as_none() {
        for (stdout, expires) in [
            (
                r#"{"kind":"ExecCredential","status":{"token":"one","expirationTimestamp":"2999-01-01T00:00:00Z"}}"#,
                Some("2999-01-01T00:00:00Z".parse().unwrap()),
            ),
            (
                "apiVersion: client.authentication.k8s.io/v1\nkind: ExecCredential\nstatus:\n  token: one\n",
                None,
            ),
        ] {
            let Ok(Credential::Token(token)) = read(stdout) else {
                panic!("cannot be read as a token: {stdout}");
            };
            assert_eq!(token.header, "Bearer one");
            assert!(token.header.is_sensitive());
            assert_eq!(token.expires, expires);
        }
    }

    #[test]
    fn unreadable_output_fails_without_putting_its_contents_in_the_message() {
        for stdout in [
            "token: SECRET\n   broken: [",
            r#"{"status":{"token":{"SECRET":1}}}"#,
            r#"{"status":"SECRET"}"#,
            r#"{"kind":"ExecCredential"}"#,
        ] {
            let message = read(stdout).map(|_| ()).unwrap_err();
            assert!(!message.contains("SECRET"), "{message}");
        }
    }

    #[test]
    fn no_token_and_no_certificate_means_no_authentication() {
        assert!(matches!(read(r#"{"status":{}}"#), Ok(Credential::Empty)));
    }

    fn exec(value: Value) -> ExecConfig {
        serde_json::from_value(value).unwrap()
    }

    #[test]
    fn launch_spec_includes_env_drop_env_and_cluster_info_and_hiding_affects_only_windows() {
        let mut config = exec(json!({
            "apiVersion": "client.authentication.k8s.io/v1",
            "command": "login", "args": ["get", "token"],
            "env": [{ "name": "A", "value": "1" }, { "name": "broken" }],
            "provideClusterInfo": true,
            "interactiveMode": "IfAvailable",
        }));
        // A field that kube does not read from the kubeconfig and fills in when it builds the
        // config.
        config.drop_env = Some(vec!["B".to_owned()]);
        config.cluster = Some(kube::config::ExecAuthCluster {
            server: Some("https://example.com".to_owned()),
            ..Default::default()
        });
        let plan =
            |hide, windows, terminal| launch(&config, true, hide, windows, terminal).unwrap();
        let shown = plan(false, false, false);
        assert_eq!(
            (shown.program.as_str(), &shown.args[..]),
            ("login", &["get".to_owned(), "token".to_owned()][..])
        );
        assert_eq!(shown.env[0], ("A".to_owned(), "1".to_owned()));
        assert_eq!(shown.env.len(), 2);
        assert_eq!(shown.env[1].0, "KUBERNETES_EXEC_INFO");
        let info: Value = serde_json::from_str(&shown.env[1].1).unwrap();
        assert_eq!(
            info,
            json!({
                "kind": "ExecCredential",
                "apiVersion": "client.authentication.k8s.io/v1",
                "spec": { "interactive": true, "cluster": { "server": "https://example.com" } },
            })
        );
        assert_eq!(shown.drop_env, ["B"]);

        for (hide, windows, flags) in [
            (true, true, CREATE_NO_WINDOW),
            (false, true, 0),
            (true, false, 0),
        ] {
            assert_eq!(plan(hide, windows, false).creation_flags, flags);
        }
        // Only commands that use input from the terminal do not separate the group.
        assert!(plan(false, false, false).own_group);
        assert!(!plan(false, false, true).own_group);
    }

    #[test]
    fn the_interactive_setting_decides_the_stdin_and_interactive_values() {
        for (mode, interactive) in [
            (json!("Never"), false),
            (json!("IfAvailable"), true),
            (json!("Always"), true),
            (Value::Null, true),
        ] {
            let config = exec(json!({ "command": "login", "interactiveMode": mode }));
            let plan = launch(&config, true, false, false, true).unwrap();
            assert_eq!(plan.inherit_stdin, interactive, "{mode}");
            assert_eq!(plan.own_group, !interactive, "{mode}");
            let info: Value = serde_json::from_str(&plan.env[0].1).unwrap();
            assert_eq!(info["spec"], json!({ "interactive": interactive }));
        }
        let missing = exec(json!({ "command": "login", "provideClusterInfo": true }));
        assert!(matches!(
            launch(&missing, true, false, false, false),
            Err(AuthError::ExecMissingClusterInfo)
        ));
    }

    #[test]
    fn only_an_interactive_command_with_no_output_sink_shows_stderr_in_a_windows_window() {
        let inherits = |mode: &str, has_output, hide, windows| {
            let config = exec(json!({ "command": "login", "interactiveMode": mode }));
            let plan = launch(&config, has_output, hide, windows, false).unwrap();
            plan.inherit_stderr
        };
        assert!(inherits("IfAvailable", false, false, true));
        // During a connection, it is read in order to stream it to the UI.
        assert!(!inherits("IfAvailable", true, false, true));
        assert!(!inherits("IfAvailable", false, true, true));
        assert!(!inherits("Never", false, false, true));
        assert!(!inherits("IfAvailable", false, false, false));
    }

    #[test]
    fn stderr_cut_in_the_middle_of_a_character_is_joined_with_the_rest() {
        let mut bytes = "あ".as_bytes()[..2].to_vec();
        assert_eq!(take_text(&mut bytes), "");
        bytes.extend_from_slice(&"あ".as_bytes()[2..]);
        bytes.extend_from_slice(b"\xffb");
        assert_eq!(take_text(&mut bytes), "あ\u{fffd}b");
        assert!(bytes.is_empty());
    }

    #[test]
    fn stderr_keeps_only_the_tail() {
        let mut output = Output {
            tail: String::new(),
            on_output: None,
        };
        output.push(&"あ".repeat(OUTPUT_LIMIT));
        output.push("end");
        assert_eq!(output.tail.chars().count(), OUTPUT_LIMIT);
        assert!(output.tail.ends_with("あend"));
    }

    #[cfg(unix)]
    mod unix {
        use std::sync::Mutex as StdMutex;
        use std::time::Instant;

        use super::*;
        use crate::sign_in::tests::until;

        fn shell(script: &str, argument: &str) -> ExecConfig {
            exec(json!({
                "command": "sh", "args": ["-c", script, "sh", argument],
                "interactiveMode": "Never",
            }))
        }

        fn collect() -> (Arc<StdMutex<String>>, OutputFn) {
            let received = Arc::new(StdMutex::new(String::new()));
            let into = received.clone();
            let on_output: OutputFn = Arc::new(move |text| into.lock().unwrap().push_str(text));
            (received, on_output)
        }

        /// An empty directory for each test.
        fn scratch(name: &str) -> std::path::PathBuf {
            let name = format!("stelaro-exec-{name}-{}", std::process::id());
            let directory = std::env::temp_dir().join(name);
            let _ = std::fs::remove_dir_all(&directory);
            std::fs::create_dir_all(&directory).unwrap();
            directory
        }

        #[tokio::test]
        async fn passes_stderr_in_arrival_order_and_does_not_pass_stdout() {
            let directory = scratch("order");
            let script = r#"echo open https://example.com >&2
while [ ! -e "$1/go" ]; do sleep 0.02; done
echo code ABCD >&2
echo '{"status":{"token":"SECRET"}}'"#;
            let config = shell(script, directory.to_str().unwrap());
            let (received, on_output) = collect();
            let running = tokio::spawn(async move { run(&config, Some(on_output)).await });
            until("the first line", || !received.lock().unwrap().is_empty()).await;
            assert_eq!(*received.lock().unwrap(), "open https://example.com\n");
            std::fs::write(directory.join("go"), "").unwrap();
            assert!(matches!(running.await.unwrap(), Ok(Credential::Token(_))));
            assert_eq!(
                *received.lock().unwrap(),
                "open https://example.com\ncode ABCD\n"
            );
            std::fs::remove_dir_all(directory).unwrap();
        }

        #[tokio::test]
        async fn output_over_the_limit_fails_without_showing_it() {
            let script = r#"echo '{"status":{"token":"SECRET"}}'
head -c "$1" /dev/zero | tr '\0' ' '"#;
            let config = shell(script, &ANSWER_LIMIT.to_string());
            let message = run(&config, None).await.err().unwrap().to_string();
            assert!(message.contains("more than 1 MiB"), "{message}");
            assert!(!message.contains("SECRET"), "{message}");
        }

        #[tokio::test]
        async fn dropping_midway_ends_even_a_grandchild_that_ignores_the_stop_signal() {
            let directory = scratch("stop");
            let script = r#"sh -c 'trap "" TERM; while :; do echo x >> "$1/beat"; sleep 0.05; done' sh "$1" &
wait"#;
            let config = shell(script, directory.to_str().unwrap());
            let beat = directory.join("beat");
            let beats = || std::fs::metadata(&beat).map_or(0, |file| file.len());
            let running = tokio::spawn(async move { run(&config, None).await.is_ok() });
            until("the grandchild is running", || beats() > 1).await;
            running.abort();
            tokio::time::sleep(STOP_GRACE + Duration::from_secs(3)).await;
            let stopped = beats();
            tokio::time::sleep(Duration::from_millis(300)).await;
            assert_eq!(beats(), stopped);
            std::fs::remove_dir_all(directory).unwrap();
        }

        #[tokio::test]
        async fn does_not_wait_for_a_leftover_child_holding_output_or_crash_it_when_it_writes_later()
         {
            let directory = scratch("left");
            let script = r#"(sleep 5; echo late; echo late >&2; echo alive > "$1/alive") &
echo '{"status":{"token":"one"}}'"#;
            let config = shell(script, directory.to_str().unwrap());
            let (received, on_output) = collect();
            let started = Instant::now();
            assert!(run(&config, Some(on_output)).await.is_ok());
            // Must stay below the sleep of the remaining child.
            assert!(started.elapsed() < Duration::from_secs(4));
            until("the remaining child has finished writing", || {
                directory.join("alive").exists()
            })
            .await;
            // What arrives after the result has been decided is not streamed to the UI.
            assert_eq!(*received.lock().unwrap(), "");
            std::fs::remove_dir_all(directory).unwrap();
        }
    }
}
