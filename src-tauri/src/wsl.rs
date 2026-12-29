//! Reads kubeconfig inside a WSL distribution (Windows only).
//! Files are read through wsl.exe, paths of certificates and the like are turned into the share
//! form readable from Windows, and auth commands into a form that goes through wsl.exe.
//! The adapted values are used for the command shown on the cluster picker, for the verification
//! value and for the actual connection.
//!
//! Distribution names and kubeconfig values are not mixed into shell text. The shell text is
//! constants only, and values are passed as arguments.

use std::collections::HashMap;
use std::process::Stdio;
use std::time::Duration;

use kube::config::{ExecConfig, Kubeconfig};
use tokio::process::Command;

use crate::cluster::{Loaded, kubeconfig_message};
use crate::kubeconfig_overlap::Overlaps;
use crate::operations::{OperationKind, OperationLog};

/// How long to wait, including for starting a stopped distribution.
const READ_TIMEOUT: Duration = Duration::from_secs(30);

/// PATH and KUBECONFIG are often added in shell startup files, so go through the user's shell as a
/// login interactive shell.
/// So that output from startup files does not mix into the credential JSON or error text, output
/// while the startup files are read is discarded and restored when running the command in the
/// passed arguments. Shells other than bash and zsh have different syntax, so use sh for them.
const LOGIN: &str = r#"case ${SHELL##*/} in bash|zsh) s=$SHELL;; *) s=sh;; esac; exec "$s" -lic 'exec "$@" >&3 2>&4 3>&- 4>&-' "$s" "$@" 3>&1 4>&2 >/dev/null 2>&1"#;

/// For each file read, prints kind, path and contents separated by NUL. A file listed in KUBECONFIG
/// but missing is listed-missing, and a missing default-path file is missing. Empty KUBECONFIG
/// elements are ignored, as kubectl does.
const READ: &str = r#"set -f; IFS=:
for f in ${KUBECONFIG:-$HOME/.kube/config}; do
[ -n "$f" ] || continue
case $f in /*) ;; *) f=$HOME/$f;; esac
if ! [ -e "$f" ]; then printf '%s\0%s\0\0' "${KUBECONFIG:+listed-}missing" "$f"
elif c=$(cat -- "$f" 2>&1); then printf 'file\0%s\0%s\0' "$f" "$c"
else printf 'error\0%s\0%s\0' "$f" "$c"
fi
done"#;

/// The name of wsl.exe. None if unusable on this OS.
/// Only in development builds can an environment variable point to a substitute program, so that
/// behavior can be checked where there is no Windows.
fn program() -> Option<String> {
    if cfg!(windows) {
        return Some("wsl.exe".to_owned());
    }
    if cfg!(debug_assertions) {
        return std::env::var("STELARO_DEV_WSL").ok();
    }
    None
}

/// Whether WSL kubeconfig can be read. Whether wsl.exe exists is found out when reading the list.
#[tauri::command]
pub fn can_read_wsl() -> bool {
    program().is_some()
}

/// The names of distributions. Reading alone does not start stopped ones.
#[tauri::command]
pub async fn list_wsl_distributions(
    log: tauri::State<'_, std::sync::Arc<OperationLog>>,
) -> Result<Vec<String>, String> {
    let log = log.inner().clone();
    tauri::async_runtime::spawn_blocking(move || {
        let target = "wsl.exe --list --quiet".to_owned();
        log.record(OperationKind::Command, None, "run", target, || {
            let output = run(&["--list".to_owned(), "--quiet".to_owned()])?;
            Ok::<_, String>(names(&decode(&output)))
        })
    })
    .await
    .map_err(|error| error.to_string())?
}

fn names(text: &str) -> Vec<String> {
    text.lines()
        .map(|line| line.trim_matches(|c: char| c.is_whitespace() || c == '\u{feff}' || c == '\0'))
        .filter(|name| !name.is_empty())
        .map(str::to_owned)
        .collect()
}

/// Messages from wsl.exe itself. Versions that do not know WSL_UTF8 output UTF-16LE.
fn decode(bytes: &[u8]) -> String {
    if !bytes.contains(&0) {
        return String::from_utf8_lossy(bytes).into_owned();
    }
    let units: Vec<u16> = bytes
        .as_chunks()
        .0
        .iter()
        .map(|pair| u16::from_le_bytes(*pair))
        .collect();
    String::from_utf16_lossy(&units)
}

/// The wsl.exe arguments that run words through the login shell inside the distribution.
fn arguments(distribution: &str, words: impl IntoIterator<Item = String>) -> Vec<String> {
    [
        "--distribution",
        distribution,
        "--exec",
        "sh",
        "-c",
        LOGIN,
        "sh",
    ]
    .into_iter()
    .map(str::to_owned)
    .chain(words)
    .collect()
}

/// Runs wsl.exe and returns stdout. It waits, so call it from a blocking thread.
fn run(args: &[String]) -> Result<Vec<u8>, String> {
    let program = program().ok_or("WSL is only available on Windows")?;
    let mut command = Command::new(program);
    command
        .args(args)
        .env("WSL_UTF8", "1")
        .stdin(Stdio::null())
        .kill_on_drop(true);
    #[cfg(windows)]
    command.creation_flags(crate::auth_exec::CREATE_NO_WINDOW);
    let output = tauri::async_runtime::block_on(async {
        tokio::time::timeout(READ_TIMEOUT, command.output()).await
    })
    .map_err(|_| {
        format!(
            "wsl.exe did not finish within {} seconds",
            READ_TIMEOUT.as_secs()
        )
    })?
    .map_err(|error| format!("could not run wsl.exe: {error}"))?;
    if output.status.success() {
        return Ok(output.stdout);
    }
    // wsl.exe writes the reason for its own failures to stdout.
    let reason = [output.stderr, output.stdout]
        .iter()
        .map(|bytes| decode(bytes).trim().to_owned())
        .find(|text| !text.is_empty())
        .unwrap_or_else(|| output.status.to_string());
    Err(format!("wsl.exe failed: {reason}"))
}

/// The text shown as the searched location when there was no file at the default path.
pub(crate) fn default_target(distribution: &str) -> std::path::PathBuf {
    format!("~/.kube/config in WSL {distribution}").into()
}

/// Reads KUBECONFIG or ~/.kube/config. A missing file is handled the same as for this computer's
/// default path.
pub(crate) fn load(distribution: &str) -> Result<Loaded, String> {
    let words = ["sh", "-c", READ].map(str::to_owned);
    let output = run(&arguments(distribution, words))?;
    let program = program().unwrap_or_default();
    merged(&String::from_utf8_lossy(&output), &program, distribution)
}

/// Builds the merged kubeconfig from the output of READ.
fn merged(output: &str, program: &str, distribution: &str) -> Result<Loaded, String> {
    let fields: Vec<&str> = output.split('\0').collect();
    let mut merged: Option<Kubeconfig> = None;
    let mut skipped = Vec::new();
    let mut overlaps = Overlaps::default();
    for [kind, path, text] in fields.as_chunks().0.iter().copied() {
        match kind {
            "missing" => return Ok((None, Vec::new(), Vec::new())),
            "listed-missing" => skipped.push(path.to_owned()),
            "file" => {
                let mut read = Kubeconfig::from_yaml(text)
                    .map_err(|error| format!("{path}: {}", kubeconfig_message(error)))?;
                adapt(&mut read, program, distribution, path);
                overlaps.add(path, &read);
                merged = Some(match merged {
                    Some(merged) => merged.merge(read).map_err(kubeconfig_message)?,
                    None => read,
                });
            }
            _ => return Err(format!("could not read {path} in WSL: {text}")),
        }
    }
    if merged.is_some() {
        return Ok((merged, skipped, overlaps.finish()));
    }
    Err(if skipped.is_empty() {
        "wsl.exe did not return the kubeconfig".to_owned()
    } else {
        format!("no file in KUBECONFIG exists: {}", skipped.join(", "))
    })
}

/// Adapts the kubeconfig read from path so it can be used on the Windows side.
fn adapt(kubeconfig: &mut Kubeconfig, program: &str, distribution: &str, path: &str) {
    let directory = path.rsplit_once('/').map_or("", |(directory, _)| directory);
    let shared = |file: &mut Option<String>| {
        if let Some(file) = file {
            *file = shared_path(distribution, &resolved(directory, file));
        }
    };
    for cluster in &mut kubeconfig.clusters {
        if let Some(cluster) = &mut cluster.cluster {
            shared(&mut cluster.certificate_authority);
        }
    }
    for auth in &mut kubeconfig.auth_infos {
        let Some(auth) = &mut auth.auth_info else {
            continue;
        };
        shared(&mut auth.client_certificate);
        shared(&mut auth.client_key);
        shared(&mut auth.token_file);
        if let Some(exec) = &mut auth.exec {
            through_wsl(exec, program, distribution, directory);
        }
        // ponytail: cmd-path of auth-provider (gcp) is not adapted. That style was removed in
        // kubectl 1.26 and only splits arguments on spaces, so a command going through a shell
        // cannot be written.
    }
}

/// Makes a Linux path absolute as seen from the directory holding the kubeconfig.
fn resolved(directory: &str, path: &str) -> String {
    if path.starts_with('/') {
        path.to_owned()
    } else {
        format!("{directory}/{path}")
    }
}

/// Turns an absolute path inside the distribution into a share path readable from Windows.
fn shared_path(distribution: &str, path: &str) -> String {
    format!(r"\\wsl.localhost\{distribution}{}", path.replace('/', r"\"))
}

/// Adapts an auth command to run inside the distribution.
/// Environment variable values are not put in arguments; their names are listed in WSLENV (names
/// without a flag pass the value as is).
fn through_wsl(exec: &mut ExecConfig, program: &str, distribution: &str, directory: &str) {
    let Some(command) = exec.command.take() else {
        return;
    };
    // As kubectl does, only relative paths containing a separator are looked up from the file's
    // location.
    let command = if command.contains('/') {
        resolved(directory, &command)
    } else {
        command
    };
    let words = std::iter::once(command).chain(exec.args.take().unwrap_or_default());
    exec.args = Some(arguments(distribution, words));
    exec.command = Some(program.to_owned());
    let env = exec.env.get_or_insert_default();
    let shared = std::iter::once("KUBERNETES_EXEC_INFO")
        .chain(
            env.iter()
                .filter_map(|entry| entry.get("name").map(String::as_str)),
        )
        .collect::<Vec<_>>()
        .join(":");
    env.push(HashMap::from([
        ("name".to_owned(), "WSLENV".to_owned()),
        ("value".to_owned(), shared),
    ]));
}

#[cfg(test)]
mod tests {
    use super::*;

    const CONFIG: &str = r#"
apiVersion: v1
kind: Config
clusters:
- {name: c, cluster: {server: "https://a", certificate-authority: ca.crt}}
users:
- name: u
  user:
    client-certificate: /etc/tls/client.crt
    client-key: ../keys/client.key
    tokenFile: token
- name: plugin
  user:
    exec:
      apiVersion: client.authentication.k8s.io/v1
      command: aws
      args: [eks, get-token, --cluster-name, "a b'c$(id)"]
      env: [{name: AWS_PROFILE, value: "prod;x"}]
- {name: relative, user: {exec: {command: ./bin/login}}}
contexts:
- {name: x, context: {cluster: c, user: u}}
"#;

    fn adapted(distribution: &str) -> Kubeconfig {
        let mut kubeconfig = Kubeconfig::from_yaml(CONFIG).unwrap();
        adapt(
            &mut kubeconfig,
            "wsl.exe",
            distribution,
            "/home/me/.kube/config",
        );
        kubeconfig
    }

    #[test]
    fn certificate_and_token_paths_are_turned_into_forms_readable_from_windows() {
        let kubeconfig = adapted("Ubuntu-24.04");
        let cluster = kubeconfig.clusters[0].cluster.as_ref().unwrap();
        assert_eq!(
            cluster.certificate_authority.as_deref(),
            Some(r"\\wsl.localhost\Ubuntu-24.04\home\me\.kube\ca.crt")
        );
        let auth = kubeconfig.auth_infos[0].auth_info.as_ref().unwrap();
        assert_eq!(
            [&auth.client_certificate, &auth.client_key, &auth.token_file]
                .map(|path| path.as_deref().unwrap()),
            [
                r"\\wsl.localhost\Ubuntu-24.04\etc\tls\client.crt",
                r"\\wsl.localhost\Ubuntu-24.04\home\me\.kube\..\keys\client.key",
                r"\\wsl.localhost\Ubuntu-24.04\home\me\.kube\token",
            ]
        );
    }

    #[test]
    fn auth_command_goes_through_wsl_exe_as_an_argument_list_without_mixing_in_values() {
        // Even with shell symbols in the name, it is passed as one argument.
        let distribution = "My Distro; rm -rf ~ $(id)";
        let kubeconfig = adapted(distribution);
        let exec = |at: usize| {
            let auth = kubeconfig.auth_infos[at].auth_info.as_ref().unwrap();
            auth.exec.clone().unwrap()
        };
        let plugin = exec(1);
        assert_eq!(plugin.command.as_deref(), Some("wsl.exe"));
        assert_eq!(
            plugin.args.unwrap(),
            [
                "--distribution",
                distribution,
                "--exec",
                "sh",
                "-c",
                LOGIN,
                "sh",
                "aws",
                "eks",
                "get-token",
                "--cluster-name",
                "a b'c$(id)",
            ]
        );
        // Environment variable values are not put in arguments.
        let env = plugin.env.unwrap();
        assert_eq!(env[0]["value"], "prod;x");
        assert_eq!(
            (env[1]["name"].as_str(), env[1]["value"].as_str()),
            ("WSLENV", "KUBERNETES_EXEC_INFO:AWS_PROFILE")
        );
        // Relative paths containing a separator are looked up from the kubeconfig's location.
        assert_eq!(
            exec(2).args.unwrap().last().unwrap(),
            "/home/me/.kube/./bin/login"
        );
    }

    #[test]
    fn name_list_is_read_even_in_utf_16() {
        let text = "Ubuntu\r\nMy Distro\r\n\r\n";
        let wide: Vec<u8> = text.encode_utf16().flat_map(u16::to_le_bytes).collect();
        for bytes in [text.as_bytes(), &wide] {
            assert_eq!(names(&decode(bytes)), ["Ubuntu", "My Distro"]);
        }
    }

    #[test]
    fn merges_listed_files_and_tells_missing_and_unreadable_files_apart() {
        let read = |output: &str| merged(output, "wsl.exe", "U");
        let second = "contexts: [{name: y, context: {cluster: c, user: u}}]";
        let (kubeconfig, skipped, _) = read(&format!(
            "file\0/a/config\0{CONFIG}\0listed-missing\0/b\0\0file\0/c\0{second}\0"
        ))
        .unwrap();
        let names: Vec<_> = kubeconfig
            .unwrap()
            .contexts
            .into_iter()
            .map(|named| named.name)
            .collect();
        assert_eq!(names, ["x", "y"]);
        assert_eq!(skipped, ["/b"]);
        assert!(
            read("missing\0/home/me/.kube/config\0\0")
                .unwrap()
                .0
                .is_none()
        );
        let error = read("listed-missing\0/a\0\0listed-missing\0/b\0\0").unwrap_err();
        assert!(error.contains("/a, /b"), "{error}");
        let error = read("error\0/a\0cat: /a: Permission denied\0").unwrap_err();
        assert!(error.contains("Permission denied"), "{error}");
        assert!(read("").is_err());
    }

    /// Checks with a real sh, and bash if present, that the constant scripts behave as expected.
    /// Linux only: these scripts always run inside a WSL distribution.
    #[cfg(target_os = "linux")]
    mod shell {
        use std::fs;
        use std::process::Command;

        use super::*;

        /// Runs what follows `--exec` in arguments as is in a fake home.
        fn exec(shell: &str, home: &std::path::Path, words: &[&str]) -> std::process::Output {
            let args = arguments("U", words.iter().map(|word| (*word).to_owned()));
            Command::new(&args[3])
                .args(&args[4..])
                .env("SHELL", shell)
                .env("HOME", home)
                .env_remove("KUBECONFIG")
                .stdin(Stdio::null())
                .output()
                .unwrap()
        }

        fn home(name: &str) -> std::path::PathBuf {
            let home =
                std::env::temp_dir().join(format!("stelaro-wsl-{name}-{}", std::process::id()));
            let _ = fs::remove_dir_all(&home);
            fs::create_dir_all(home.join(".kube")).unwrap();
            home
        }

        #[test]
        fn does_not_mix_in_startup_file_output_and_passes_arguments_as_is() {
            let home = home("args");
            fs::write(
                home.join(".profile"),
                "echo welcome\necho noise >&2\nexport FROM_PROFILE=yes\n",
            )
            .unwrap();
            let print = r#"printf '[%s]' "$FROM_PROFILE" "$@"; echo reason >&2"#;
            let nasty = ["a b", "", "'\"$(id)`id`", "*", "\\", "-n"];
            for shell in ["/bin/bash", "/bin/fish", ""] {
                let words = [&["sh", "-c", print, "sh"][..], &nasty].concat();
                let output = exec(shell, &home, &words);
                assert_eq!(
                    String::from_utf8_lossy(&output.stdout),
                    "[yes][a b][]['\"$(id)`id`][*][\\][-n]",
                    "{shell}"
                );
                assert_eq!(
                    String::from_utf8_lossy(&output.stderr),
                    "reason\n",
                    "{shell}"
                );
            }
            // The reason for a missing command is kept rather than discarded.
            let output = exec("/bin/bash", &home, &["no-such-plugin"]);
            assert!(!output.status.success());
            let reason = String::from_utf8_lossy(&output.stderr);
            assert!(reason.contains("no-such-plugin"), "{reason}");
            fs::remove_dir_all(&home).unwrap();
        }

        #[test]
        fn reads_the_kubeconfig_set_by_shell_configuration() {
            let home = home("read");
            fs::write(home.join(".kube/config"), CONFIG).unwrap();
            let read = || {
                let output = exec("/bin/bash", &home, &["sh", "-c", READ]);
                merged(&String::from_utf8_lossy(&output.stdout), "wsl.exe", "U").unwrap()
            };
            assert_eq!(read().0.unwrap().contexts[0].name, "x");
            fs::write(home.join("other *"), CONFIG.replace("name: x", "name: y")).unwrap();
            fs::write(
                home.join(".profile"),
                "export KUBECONFIG='/none::other *'\n",
            )
            .unwrap();
            let (kubeconfig, skipped, _) = read();
            assert_eq!(kubeconfig.unwrap().contexts[0].name, "y");
            assert_eq!(skipped, ["/none"]);
            fs::remove_dir_all(&home).unwrap();
        }
    }
}
