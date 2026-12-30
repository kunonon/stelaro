//! Opens the user's terminal app pointed at the connected cluster.
//!
//! The original kubeconfig is not rewritten. A small kubeconfig containing only the context and
//! namespace names is created and put at the front of KUBECONFIG.
//! kubectl and helm use the value they read first, so both point at that cluster.
//! The value is set after the shell's startup files are read, so that it still applies when a
//! startup file overwrites KUBECONFIG.
//!
//! Values (context, namespace, paths) are not mixed into the arguments of the shell or the terminal
//! app. The terminal app is given only the path of a script created by this app, and the values are
//! written in just one quoted place inside the script.

use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::sync::{Arc, OnceLock};
use std::time::{Duration, SystemTime};
use std::{fs, io};

use serde::Serialize;
use tauri::State;

use crate::Connections;
use crate::cluster::{self, ConnectionOrigin, KubeconfigSource};
use crate::launch;
use crate::operations::{OperationKind, OperationLog};
use crate::transfer::{private_dir, unpredictable};

/// The argument list is a value so that it can be tested on any OS.
#[derive(Clone, Copy, PartialEq, Debug)]
enum Os {
    Linux,
    Mac,
    Windows,
}

const OS: Os = if cfg!(windows) {
    Os::Windows
} else if cfg!(target_os = "macos") {
    Os::Mac
} else {
    Os::Linux
};

/// The ID of a terminal app and the name shown in the UI. The order is the search order when none
/// is selected.
/// On Linux the ID is the program name; on macOS it is the app name.
const fn apps(os: Os) -> &'static [(&'static str, &'static str)] {
    match os {
        Os::Linux => &[
            ("x-terminal-emulator", "System default"),
            ("ptyxis", "Ptyxis"),
            ("gnome-terminal", "GNOME Terminal"),
            ("konsole", "Konsole"),
            ("xfce4-terminal", "Xfce Terminal"),
            ("ghostty", "Ghostty"),
            ("kitty", "kitty"),
            ("wezterm", "WezTerm"),
            ("alacritty", "Alacritty"),
            ("foot", "foot"),
            ("xterm", "xterm"),
        ],
        Os::Mac => &[
            ("Terminal", "Terminal"),
            ("iTerm", "iTerm2"),
            ("Ghostty", "Ghostty"),
            ("kitty", "kitty"),
            ("WezTerm", "WezTerm"),
            ("Alacritty", "Alacritty"),
        ],
        Os::Windows => &[
            ("windows-terminal", "Windows Terminal"),
            ("powershell", "Windows PowerShell"),
            ("pwsh", "PowerShell 7"),
        ],
    }
}

/// How to launch a terminal app.
#[derive(Debug, PartialEq)]
struct Launch {
    program: String,
    args: Vec<String>,
    /// Runs in a newly created terminal window (when launching a console program directly on
    /// Windows).
    new_console: bool,
}

/// The argument list that runs script in app. None for an unknown ID.
fn plan_of(os: Os, app: &str, script: &str) -> Option<Launch> {
    if !apps(os).iter().any(|(id, _)| *id == app) {
        return None;
    }
    let plan = |program: &str, args: &[&str]| Launch {
        program: program.to_owned(),
        args: args.iter().map(|arg| (*arg).to_owned()).collect(),
        new_console: false,
    };
    Some(match (os, app) {
        (Os::Linux, "gnome-terminal" | "ptyxis") => plan(app, &["--", "/bin/sh", script]),
        (Os::Linux, "xfce4-terminal") => plan(app, &["-x", "/bin/sh", script]),
        (Os::Linux, "kitty" | "foot") => plan(app, &["/bin/sh", script]),
        (Os::Linux, "wezterm") => plan(app, &["start", "--", "/bin/sh", script]),
        (Os::Linux, _) => plan(app, &["-e", "/bin/sh", script]),
        // These two run a .command file in a new window when it is opened.
        (Os::Mac, "Terminal" | "iTerm") => plan("/usr/bin/open", &["-a", app, script]),
        (Os::Mac, _) => {
            let open = ["-na", app, "--args"];
            let run: &[&str] = match app {
                "kitty" => &["/bin/sh", script],
                "WezTerm" => &["start", "--", "/bin/sh", script],
                _ => &["-e", "/bin/sh", script],
            };
            plan("/usr/bin/open", &[&open[..], run].concat())
        }
        (Os::Windows, _) => {
            // To avoid changing the execution policy (ExecutionPolicy), the script is not run as a
            // file; its contents are read and executed.
            let read = format!(
                ". ([scriptblock]::Create((Get-Content -Raw -Encoding UTF8 -LiteralPath {})))",
                powershell_quote(script)
            );
            let shell = |program: &str, read: &str| Launch {
                new_console: true,
                ..plan(program, &["-NoExit", "-Command", read])
            };
            match app {
                // wt.exe reads ; in arguments as a command separator.
                "windows-terminal" => plan(
                    "wt.exe",
                    &[
                        "new-tab",
                        "powershell.exe",
                        "-NoExit",
                        "-Command",
                        &read.replace(';', r"\;"),
                    ],
                ),
                "pwsh" => shell("pwsh.exe", &read),
                _ => shell("powershell.exe", &read),
            }
        }
    })
}

/// The connection a terminal is pinned to.
struct Pinned {
    context: String,
    namespace: String,
    /// The value of KUBECONFIG, including the override file placed at the front.
    kubeconfig: String,
    aws_profile: Option<String>,
}

impl Pinned {
    /// The text printed in the terminal. It keeps control characters that manipulate the terminal
    /// from taking effect if they are put into kubeconfig names.
    fn banner(&self) -> String {
        let plain = |text: &str| text.replace(char::is_control, "?");
        format!(
            "kubectl and helm in this terminal use the context \"{}\" and the namespace \"{}\". \
             Read-only in stelaro does not apply here.",
            plain(&self.context),
            plain(&self.namespace)
        )
    }
}

fn posix_quote(value: &str) -> String {
    format!("'{}'", value.replace('\'', r"'\''"))
}

/// PowerShell reads curly quotes the same as '.
fn powershell_quote(value: &str) -> String {
    let mut quoted = String::from("'");
    for c in value.chars() {
        if matches!(c, '\'' | '\u{2018}'..='\u{201b}') {
            quoted.push(c);
        }
        quoted.push(c);
    }
    quoted.push('\'');
    quoted
}

/// The statements that set the values after the startup files are read (bash, zsh, sh). The values
/// are received through environment variables.
/// HELM_KUBECONTEXT and HELM_NAMESPACE take precedence over kubeconfig, so if they remain, only
/// helm points at a different cluster.
const PIN: &str = r#"export KUBECONFIG="$STELARO_KUBECONFIG"
unset HELM_KUBECONTEXT HELM_NAMESPACE
if [ -n "${STELARO_AWS_PROFILE:-}" ]; then export AWS_PROFILE="$STELARO_AWS_PROFILE"; fi
printf '%s\n' "$STELARO_BANNER"
unset STELARO_KUBECONFIG STELARO_AWS_PROFILE STELARO_BANNER STELARO_ENV STELARO_ZDOTDIR STELARO_DIR
"#;

const PIN_FISH: &str = r#"set -gx KUBECONFIG $STELARO_KUBECONFIG
set -e HELM_KUBECONTEXT
set -e HELM_NAMESPACE
if test -n "$STELARO_AWS_PROFILE"
    set -gx AWS_PROFILE $STELARO_AWS_PROFILE
end
printf '%s\n' $STELARO_BANNER
set -e STELARO_KUBECONFIG STELARO_AWS_PROFILE STELARO_BANNER STELARO_DIR
"#;

/// The --rcfile for bash. macOS terminals open a login shell, so the startup files of a login shell
/// are read too.
/// Elsewhere, an outer login shell has already built the environment, so only the interactive ones
/// are read.
const BASHRC_LOGIN: &str = r#"if [ -r /etc/profile ]; then . /etc/profile; fi
if [ -r ~/.bash_profile ]; then . ~/.bash_profile
elif [ -r ~/.bash_login ]; then . ~/.bash_login
elif [ -r ~/.profile ]; then . ~/.profile
fi
"#;
const BASHRC: &str = "if [ -r ~/.bashrc ]; then . ~/.bashrc; fi\n";

/// zsh decides where its startup files are with ZDOTDIR, so it points at the working directory, and
/// the user's startup files are read from there in the same order.
/// While the user's startup files are being read, ZDOTDIR is restored to the user's value.
fn zsh_file(name: &str) -> String {
    let before = match name {
        // Disable per-terminal history restoration (/etc/zshrc_Apple_Terminal on macOS), because it
        // tries to write to the working directory.
        ".zshenv" => "SHELL_SESSIONS_DISABLE=1\n",
        // /etc/zshrc on macOS derives the history location from ZDOTDIR.
        ".zshrc" => {
            "case \"${HISTFILE:-}\" in \"$STELARO_DIR\"/*) HISTFILE=$STELARO_ZDOTDIR/.zsh_history;; esac\n"
        }
        _ => "",
    };
    let after = if name == ".zlogin" {
        PIN.to_owned()
    } else {
        // The user's .zshenv often changes ZDOTDIR, so remember the value after the change.
        "STELARO_ZDOTDIR=$ZDOTDIR\nZDOTDIR=$STELARO_DIR/zsh\n".to_owned()
    };
    format!(
        "{before}ZDOTDIR=$STELARO_ZDOTDIR\n\
         if [ -r \"$ZDOTDIR/{name}\" ]; then . \"$ZDOTDIR/{name}\"; fi\n{after}"
    )
}

/// The script that runs first inside the terminal. When the shell exits, it removes the working
/// directory.
/// Each shell has a different way of running PIN after its startup files are read.
fn posix_script(directory: &str, pinned: &Pinned, mac: bool) -> String {
    let bash = if mac {
        r#""$shell" --rcfile "$STELARO_DIR/bashrc" -i"#
    } else {
        r#""$shell" -lc 'exec "$0" --rcfile "$STELARO_DIR/bashrc" -i' "$shell""#
    };
    format!(
        r#"#!/bin/sh
STELARO_DIR={directory}
STELARO_KUBECONFIG={kubeconfig}
STELARO_AWS_PROFILE={aws}
STELARO_BANNER={banner}
echo $$ > "$STELARO_DIR/pid"
trap 'rm -rf -- "$STELARO_DIR"' EXIT
trap 'exit 129' HUP TERM
trap : INT
export STELARO_DIR STELARO_KUBECONFIG STELARO_AWS_PROFILE STELARO_BANNER
export KUBECONFIG="$STELARO_KUBECONFIG"
cd || :
shell=${{SHELL:-/bin/sh}}
case ${{shell##*/}} in
zsh)
  export STELARO_ZDOTDIR="${{ZDOTDIR:-$HOME}}"
  ZDOTDIR=$STELARO_DIR/zsh "$shell" -l -i ;;
bash)
  {bash} ;;
fish)
  "$shell" -l -i -C 'source $STELARO_DIR/pin.fish' ;;
sh|dash|ash|ksh|mksh)
  "$shell" -lc 'STELARO_ENV=${{ENV:-}} ENV=$STELARO_DIR/shrc exec "$0" -i' "$shell" ;;
*)
  printf '%s\n' "$STELARO_BANNER" "stelaro cannot set KUBECONFIG after the startup files of this shell. Run \"kubectl config current-context\" to check it."
  "$shell" ;;
esac
"#,
        directory = posix_quote(directory),
        kubeconfig = posix_quote(&pinned.kubeconfig),
        aws = posix_quote(pinned.aws_profile.as_deref().unwrap_or_default()),
        banner = posix_quote(&pinned.banner()),
    )
}

/// The script run with -NoExit -Command. It runs after the user's settings (profile) are read.
fn powershell_script(directory: &str, pinned: &Pinned) -> String {
    let aws = pinned
        .aws_profile
        .as_deref()
        .map_or_else(String::new, |profile| {
            format!("$env:AWS_PROFILE = {}\r\n", powershell_quote(profile))
        });
    format!(
        "Set-Content -LiteralPath {pid} -Value $PID\r\n\
         $env:KUBECONFIG = {kubeconfig}\r\n\
         Remove-Item Env:HELM_KUBECONTEXT, Env:HELM_NAMESPACE -ErrorAction SilentlyContinue\r\n\
         {aws}Set-Location -LiteralPath $HOME\r\n\
         Write-Host {banner}\r\n",
        pid = powershell_quote(&format!(r"{directory}\pid")),
        kubeconfig = powershell_quote(&pinned.kubeconfig),
        banner = powershell_quote(&pinned.banner()),
    )
}

/// The override kubeconfig. Only names are written, so the server and credentials come from the
/// definitions in the original files. JSON can also be read as YAML.
fn overlay(context: &str, named: &kube::config::Context, namespace: &str) -> String {
    serde_json::json!({
        "apiVersion": "v1",
        "kind": "Config",
        "current-context": context,
        "contexts": [{
            "name": context,
            "context": {
                "cluster": named.cluster,
                "user": named.user,
                "namespace": namespace,
            },
        }],
    })
    .to_string()
}

/// The parent directory holding the working directory of each terminal.
static DIRECTORY: OnceLock<PathBuf> = OnceLock::new();

/// Placed under the app's cache directory. Cleans up leftovers from earlier runs.
pub fn init(cache: &Path) {
    let directory = DIRECTORY.get_or_init(|| cache.join("terminals"));
    sweep(directory);
}

/// Removes working directories that are no longer used. Those of open terminals are kept and
/// removed when the shell in that terminal exits.
/// If one is removed while in use, kubectl silently skips the missing file and starts using the
/// current-context of the original kubeconfig.
pub fn clean_up() {
    if let Some(directory) = DIRECTORY.get() {
        sweep(directory);
    }
}

/// How long to wait for the terminal app to start running the script.
const STARTING: Duration = Duration::from_secs(60);

fn sweep(parent: &Path) {
    for entry in fs::read_dir(parent).into_iter().flatten().flatten() {
        let path = entry.path();
        let in_use = match fs::read_to_string(path.join("pid")) {
            Ok(pid) => is_running(pid.trim_matches(|c: char| !c.is_ascii_digit())),
            Err(_) => entry
                .metadata()
                .and_then(|metadata| metadata.modified())
                .is_ok_and(|made| {
                    SystemTime::now()
                        .duration_since(made)
                        .is_ok_and(|age| age < STARTING)
                }),
        };
        if !in_use {
            let _ = fs::remove_dir_all(path);
        }
    }
}

#[cfg(not(windows))]
fn is_running(pid: &str) -> bool {
    !pid.is_empty()
        && Command::new("/bin/sh")
            .args(["-c", r#"kill -0 "$1""#, "sh", pid])
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .status()
            .is_ok_and(|status| status.success())
}

/// If it cannot be verified, keep it as in use.
#[cfg(windows)]
fn is_running(pid: &str) -> bool {
    use std::os::windows::process::CommandExt;
    !pid.is_empty()
        && Command::new("tasklist")
            .args(["/NH", "/FO", "CSV", "/FI", &format!("PID eq {pid}")])
            .creation_flags(crate::auth_exec::CREATE_NO_WINDOW)
            .stdin(Stdio::null())
            .output()
            .map_or(true, |output| {
                String::from_utf8_lossy(&output.stdout).contains(&format!("\"{pid}\""))
            })
}

/// Writes files in the working directory and returns the path of the script to run in the terminal.
/// originals is the list of the original kubeconfig files.
fn prepare(
    parent: &Path,
    origin: &ConnectionOrigin,
    named: &kube::config::Context,
    namespace: &str,
    originals: Vec<PathBuf>,
    os: Os,
) -> Result<PathBuf, String> {
    let io = |error: io::Error| format!("could not write the files for the terminal: {error}");
    let directory = parent.join(format!("{:016x}", unpredictable()));
    let mut paths = vec![directory.join("kubeconfig")];
    paths.extend(originals);
    let pinned = Pinned {
        context: origin.context.clone(),
        namespace: namespace.to_owned(),
        kubeconfig: launch::joined(&paths)?
            .into_string()
            .map_err(|_| "the kubeconfig path is not valid Unicode".to_owned())?,
        aws_profile: origin.aws_profile.clone(),
    };
    let shown = directory
        .to_str()
        .ok_or("the app's cache folder is not valid Unicode")?;
    let mut files = vec![("kubeconfig", overlay(&origin.context, named, namespace))];
    let script = if os == Os::Windows {
        files.push(("open.ps1", powershell_script(shown, &pinned)));
        "open.ps1"
    } else {
        let mac = os == Os::Mac;
        let bashrc = if mac { BASHRC_LOGIN } else { BASHRC };
        files.push(("bashrc", format!("{bashrc}{PIN}")));
        files.push((
            "shrc",
            format!("if [ -r \"$STELARO_ENV\" ]; then . \"$STELARO_ENV\"; fi\n{PIN}"),
        ));
        files.push(("pin.fish", PIN_FISH.to_owned()));
        files.push(("open.command", posix_script(shown, &pinned, mac)));
        "open.command"
    };
    fs::create_dir_all(parent).map_err(io)?;
    private_dir(&directory).map_err(io)?;
    let write = || -> io::Result<()> {
        for (name, text) in &files {
            write_private(&directory.join(name), text, *name == script)?;
        }
        if os != Os::Windows {
            private_dir(&directory.join("zsh"))?;
            for name in [".zshenv", ".zprofile", ".zshrc", ".zlogin"] {
                write_private(&directory.join("zsh").join(name), &zsh_file(name), false)?;
            }
        }
        Ok(())
    };
    write().map_err(|error| {
        let _ = fs::remove_dir_all(&directory);
        io(error)
    })?;
    Ok(directory.join(script))
}

/// Creates a file readable only by the user. Fails if it already exists.
fn write_private(path: &Path, text: &str, executable: bool) -> io::Result<()> {
    let mut options = fs::OpenOptions::new();
    options.write(true).create_new(true);
    #[cfg(unix)]
    std::os::unix::fs::OpenOptionsExt::mode(&mut options, if executable { 0o700 } else { 0o600 });
    let _ = executable;
    io::Write::write_all(&mut options.open(path)?, text.as_bytes())
}

/// How long to watch for the terminal app failing right after launch. If it is still running after
/// that, it is considered opened.
const START_WAIT: Duration = Duration::from_secs(1);

/// Launches the terminal app. It waits, so call it from a blocking thread.
fn start(launch: &Launch) -> Result<(), String> {
    let program = &launch.program;
    let mut command = Command::new(program);
    command
        .args(&launch.args)
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null());
    // Even when this app was started from a terminal, Ctrl+C in that terminal does not end it
    // together with the app.
    #[cfg(unix)]
    std::os::unix::process::CommandExt::process_group(&mut command, 0);
    #[cfg(windows)]
    if launch.new_console {
        const CREATE_NEW_CONSOLE: u32 = 0x10;
        std::os::windows::process::CommandExt::creation_flags(&mut command, CREATE_NEW_CONSOLE);
        // Leaving standard input and output empty makes it impossible to type in the new window.
        command
            .stdin(Stdio::inherit())
            .stdout(Stdio::inherit())
            .stderr(Stdio::inherit());
    }
    let mut child = command
        .spawn()
        .map_err(|error| format!("could not start {program}: {error}"))?;
    let (sender, receiver) = std::sync::mpsc::channel();
    // A thread that waits until it exits. Without waiting, the process of a closed terminal stays
    // around.
    std::thread::spawn(move || {
        let _ = sender.send(child.wait());
    });
    match receiver.recv_timeout(START_WAIT) {
        Ok(Ok(status)) if !status.success() => Err(format!("{program} failed: {status}")),
        Ok(Err(error)) => Err(format!("could not start {program}: {error}")),
        _ => Ok(()),
    }
}

fn is_installed(id: &str) -> bool {
    match OS {
        Os::Mac => {
            let home = std::env::home_dir().map(|home| home.join("Applications"));
            ["/Applications", "/System/Applications/Utilities"]
                .into_iter()
                .map(PathBuf::from)
                .chain(home)
                .any(|folder| folder.join(format!("{id}.app")).exists())
        }
        Os::Linux => in_path(id),
        Os::Windows => in_path(match id {
            "windows-terminal" => "wt.exe",
            "pwsh" => "pwsh.exe",
            _ => "powershell.exe",
        }),
    }
}

fn in_path(program: &str) -> bool {
    std::env::var_os("PATH").is_some_and(|path| {
        std::env::split_paths(&path).any(|folder| {
            // wt.exe on Windows is a special link that cannot be verified by opening it, so look at
            // the link itself.
            folder.join(program).symlink_metadata().is_ok()
        })
    })
}

/// The terminal apps selectable in settings.
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TerminalApp {
    id: &'static str,
    name: &'static str,
    installed: bool,
}

#[tauri::command]
pub fn terminal_apps() -> Vec<TerminalApp> {
    apps(OS)
        .iter()
        .map(|(id, name)| TerminalApp {
            id,
            name,
            installed: is_installed(id),
        })
        .collect()
}

/// The selected terminal app, or the first one found if none is selected.
fn choose(chosen: Option<String>, installed: impl Fn(&str) -> bool) -> Result<String, String> {
    match chosen {
        Some(id) if !apps(OS).iter().any(|(known, _)| *known == id) => Err(format!(
            "The terminal app \"{id}\" in Global Settings is not supported on this computer. Choose another one"
        )),
        Some(id) if !installed(&id) => Err(format!(
            "The terminal app \"{id}\" is not installed. Choose another one in Global Settings"
        )),
        Some(id) => Ok(id),
        None => apps(OS)
            .iter()
            .map(|(id, _)| (*id).to_owned())
            .find(|id| installed(id))
            .ok_or_else(|| "No supported terminal app was found on this computer".to_owned()),
    }
}

/// The list of the original kubeconfig files of the connection. If the source is not a file, the
/// reason a terminal cannot be opened.
fn originals(source: &KubeconfigSource) -> Result<Vec<PathBuf>, String> {
    match source {
        KubeconfigSource::Default => Ok(cluster::default_paths()),
        KubeconfigSource::File { path } => {
            let base = std::env::current_dir().unwrap_or_default();
            Ok(cluster::kubeconfig_paths(path, &base))
        }
        KubeconfigSource::Text { .. } => Err(
            "A pasted kubeconfig is not saved to a file, so a terminal cannot use it".to_owned(),
        ),
        KubeconfigSource::Wsl { .. } => {
            Err("This kubeconfig is inside WSL, so open a terminal in WSL instead".to_owned())
        }
    }
}

/// Opens a terminal pinned to the connection. Sends nothing to the cluster.
/// If kubeconfig changed after connecting and now points at a different API server, or has a
/// different auth command, proxy or TLS settings, it refuses without opening.
#[tauri::command]
pub async fn open_in_terminal(
    connections: State<'_, Connections>,
    log: State<'_, Arc<OperationLog>>,
    connection_id: String,
    app: Option<String>,
    namespace: String,
) -> Result<(), String> {
    if !launch::is_namespace(&namespace) {
        return Err(format!("not a namespace name: {namespace}"));
    }
    let origin = connections.origin(&connection_id)?;
    let files = originals(&origin.source)?;
    let app = choose(app, is_installed)?;
    let log = log.inner().clone();
    let (named, ..) = cluster::confirmed_context(&origin, &log).await?;
    let named = named.context.unwrap_or_default();
    let parent = DIRECTORY
        .get()
        .ok_or("the app's cache folder is not available")?;
    tauri::async_runtime::spawn_blocking(move || {
        let target = format!("{app}, namespace {namespace}");
        log.record(
            OperationKind::Command,
            Some(&origin.context),
            "open",
            target,
            || {
                let script = prepare(parent, &origin, &named, &namespace, files, OS)?;
                let path = script.to_string_lossy();
                let plan = plan_of(OS, &app, &path).ok_or("unknown terminal app")?;
                start(&plan).inspect_err(|_| {
                    let _ = script.parent().map(fs::remove_dir_all);
                })
            },
        )
    })
    .await
    .map_err(|error| error.to_string())?
}

#[cfg(test)]
mod tests {
    use super::*;

    const NASTY: &str = "a'b \"c\" $(touch /tmp/x) `id`; \\ ‘’ & | %PATH%";

    fn origin(context: &str) -> ConnectionOrigin {
        ConnectionOrigin {
            source: KubeconfigSource::Default,
            context: context.to_owned(),
            command_digest: None,
            aws_profile: Some("prod $(id)'".to_owned()),
            server: "https://a".to_owned(),
            target_settings: Default::default(),
            default_namespace: "default".to_owned(),
        }
    }

    fn named() -> kube::config::Context {
        serde_json::from_value(
            serde_json::json!({ "cluster": "c1", "user": "u1", "namespace": "old" }),
        )
        .unwrap()
    }

    fn parent(name: &str) -> PathBuf {
        let parent =
            std::env::temp_dir().join(format!("stelaro-term-{name}-{}", std::process::id()));
        let _ = fs::remove_dir_all(&parent);
        parent
    }

    fn args(os: Os, app: &str, script: &str) -> (String, Vec<String>, bool) {
        let plan = plan_of(os, app, script).unwrap();
        (plan.program, plan.args, plan.new_console)
    }

    #[test]
    fn terminal_app_gets_only_the_script_path_as_a_single_argument() {
        let script = "/c/My Cache/it's/open.command";
        for os in [Os::Linux, Os::Mac] {
            for (id, _) in apps(os) {
                let (program, args, new_console) = args(os, id, script);
                assert_eq!(args.last().unwrap(), script, "{id}");
                assert!(!new_console);
                assert!(program == *id || program == "/usr/bin/open", "{id}");
            }
        }
        let of = |os, app| args(os, app, "/s").1.join(" ");
        assert_eq!(of(Os::Linux, "gnome-terminal"), "-- /bin/sh /s");
        assert_eq!(of(Os::Linux, "x-terminal-emulator"), "-e /bin/sh /s");
        assert_eq!(of(Os::Linux, "xfce4-terminal"), "-x /bin/sh /s");
        assert_eq!(of(Os::Linux, "kitty"), "/bin/sh /s");
        assert_eq!(of(Os::Linux, "wezterm"), "start -- /bin/sh /s");
        assert_eq!(of(Os::Mac, "Terminal"), "-a Terminal /s");
        assert_eq!(of(Os::Mac, "iTerm"), "-a iTerm /s");
        assert_eq!(of(Os::Mac, "Ghostty"), "-na Ghostty --args -e /bin/sh /s");
        assert_eq!(
            of(Os::Mac, "WezTerm"),
            "-na WezTerm --args start -- /bin/sh /s"
        );
        // IDs of another OS and unknown names written in the settings file are not launched.
        assert_eq!(plan_of(Os::Mac, "xterm", "/s"), None);
        assert_eq!(plan_of(Os::Linux, "rm", "/s"), None);
    }

    #[test]
    fn windows_quotes_the_script_path_with_powershell_quoting() {
        let script = r"C:\Users\O'Neil; calc\open.ps1";
        let read = r". ([scriptblock]::Create((Get-Content -Raw -Encoding UTF8 -LiteralPath 'C:\Users\O''Neil; calc\open.ps1')))";
        for (app, program) in [("powershell", "powershell.exe"), ("pwsh", "pwsh.exe")] {
            assert_eq!(
                args(Os::Windows, app, script),
                (
                    program.to_owned(),
                    ["-NoExit", "-Command", read].map(str::to_owned).to_vec(),
                    true
                )
            );
        }
        let (program, args, new_console) = args(Os::Windows, "windows-terminal", script);
        assert_eq!((program.as_str(), new_console), ("wt.exe", false));
        // With a bare ;, wt.exe would read it as the start of another command.
        assert_eq!(args[4], read.replace(';', r"\;"));
        assert_eq!(
            args[..4],
            ["new-tab", "powershell.exe", "-NoExit", "-Command"]
        );
    }

    #[test]
    fn powershell_script_does_not_put_values_outside_quotes() {
        let pinned = Pinned {
            context: NASTY.to_owned(),
            namespace: "pay".to_owned(),
            kubeconfig: r"C:\it's;D:\b".to_owned(),
            aws_profile: Some("x’; calc".to_owned()),
        };
        let script = powershell_script(r"C:\d", &pinned);
        assert!(
            script.contains(r"$env:KUBECONFIG = 'C:\it''s;D:\b'"),
            "{script}"
        );
        // A curly quote also ends the string, so it is doubled.
        assert!(
            script.contains("$env:AWS_PROFILE = 'x’’; calc'"),
            "{script}"
        );
        for line in script.lines() {
            let quotes = line
                .chars()
                .filter(|c| matches!(c, '\'' | '\u{2018}'..='\u{201b}'))
                .count();
            assert_eq!(quotes % 2, 0, "{line}");
        }
    }

    #[test]
    fn override_kubeconfig_contains_only_names() {
        let text = overlay(NASTY, &named(), "pay");
        let kubeconfig = kube::config::Kubeconfig::from_yaml(&text).unwrap();
        assert_eq!(kubeconfig.current_context.as_deref(), Some(NASTY));
        assert!(kubeconfig.clusters.is_empty() && kubeconfig.auth_infos.is_empty());
        let context = kubeconfig.contexts[0].context.as_ref().unwrap();
        assert_eq!(
            (
                context.cluster.as_str(),
                context.user.as_deref(),
                context.namespace.as_deref()
            ),
            ("c1", Some("u1"), Some("pay"))
        );
    }

    #[test]
    fn removes_control_characters_from_the_text_printed_in_the_terminal() {
        let pinned = Pinned {
            context: "prod\u{1b}]0;x\u{7}\n".to_owned(),
            namespace: "pay".to_owned(),
            kubeconfig: String::new(),
            aws_profile: None,
        };
        assert!(!pinned.banner().contains(char::is_control));
        assert!(pinned.banner().contains("prod?]0;x??"));
    }

    #[test]
    fn does_not_substitute_another_app_when_the_chosen_terminal_app_is_missing() {
        let (first, second) = (apps(OS)[0].0, apps(OS)[1].0);
        assert_eq!(choose(None, |id| id == second).unwrap(), second);
        assert_eq!(choose(Some(first.to_owned()), |_| true).unwrap(), first);
        assert!(choose(Some(first.to_owned()), |id| id == second).is_err());
        assert!(choose(Some("rm".to_owned()), |_| true).is_err());
        assert!(choose(None, |_| false).is_err());
    }

    #[test]
    fn does_not_open_for_a_pasted_kubeconfig_or_wsl() {
        let text = KubeconfigSource::Text {
            text: "secret".to_owned(),
        };
        let wsl = KubeconfigSource::Wsl {
            distribution: "U".to_owned(),
        };
        assert!(!originals(&text).unwrap_err().contains("secret"));
        assert!(originals(&wsl).is_err());
    }

    #[cfg(unix)]
    mod script {
        use std::io::Write;
        use std::os::unix::fs::PermissionsExt;

        use super::*;

        /// Runs the generated script with a fake home and checks the output of the statements typed
        /// into the shell.
        fn typed(name: &str, shell: &str, os: Os, files: &[(&str, &str)]) {
            let parent = parent(name);
            let home = parent.join("home");
            fs::create_dir_all(&home).unwrap();
            // The temporary directory is behind a symlink on macOS, and the shell reports $PWD as given.
            let home = home.canonicalize().unwrap();
            for (name, text) in files {
                fs::write(home.join(name), text).unwrap();
            }
            let script = prepare(
                &parent.join("made"),
                &origin(NASTY),
                &named(),
                "pay",
                vec![PathBuf::from("/orig inal/it's $(id)")],
                os,
            )
            .unwrap();
            let mut child = Command::new("/bin/sh")
                .arg(&script)
                .env("SHELL", shell)
                .env("HOME", &home)
                .env("HELM_KUBECONTEXT", "elsewhere")
                .env_remove("ENV")
                .stdin(Stdio::piped())
                .stdout(Stdio::piped())
                .stderr(Stdio::null())
                .spawn()
                .unwrap();
            let ask = r#"printf '<%s>' "$KUBECONFIG" "$AWS_PROFILE" "${HELM_KUBECONTEXT-unset}" "$FROM_RC" "${STELARO_DIR-unset}" "$PWD"; exit
"#;
            child
                .stdin
                .take()
                .unwrap()
                .write_all(ask.as_bytes())
                .unwrap();
            let output = child.wait_with_output().unwrap();
            let text = String::from_utf8_lossy(&output.stdout).into_owned();
            let directory = script.parent().unwrap().to_owned();
            assert!(text.contains("the namespace \"pay\""), "{text}");
            assert!(
                text.contains(&format!(
                    "<{}:/orig inal/it's $(id)><prod $(id)'><unset><yes><unset><{}>",
                    directory.join("kubeconfig").display(),
                    home.display()
                )),
                "{text}"
            );
            // When the shell exits, no working directory is left behind.
            assert!(!directory.exists());
            fs::remove_dir_all(parent).unwrap();
        }

        const RC: &str =
            "export KUBECONFIG=/wrong AWS_PROFILE=wrong HELM_KUBECONTEXT=wrong FROM_RC=yes\n";

        #[test]
        fn connection_stays_pinned_when_bash_startup_files_overwrite_it() {
            typed("bash", "/bin/bash", Os::Linux, &[(".bashrc", RC)]);
            typed("bash-mac", "/bin/bash", Os::Mac, &[(".bash_profile", RC)]);
        }

        #[test]
        fn connection_stays_pinned_when_sh_startup_files_overwrite_it() {
            typed("sh", "/bin/sh", Os::Linux, &[(".profile", RC)]);
        }

        #[test]
        fn written_files_are_readable_only_by_the_user() {
            let parent = parent("mode");
            let script = prepare(
                &parent,
                &origin("x"),
                &named(),
                "pay",
                Vec::new(),
                Os::Linux,
            )
            .unwrap();
            let mode = |path: &Path| fs::metadata(path).unwrap().permissions().mode() & 0o777;
            let directory = script.parent().unwrap();
            assert_eq!(mode(directory), 0o700);
            assert_eq!(mode(&directory.join("kubeconfig")), 0o600);
            assert_eq!(mode(&script), 0o700);
            fs::remove_dir_all(parent).unwrap();
        }

        #[test]
        fn cleanup_keeps_the_directories_of_open_terminals() {
            let parent = parent("sweep");
            let make = |name: &str, pid: Option<&str>| {
                let path = parent.join(name);
                fs::create_dir_all(&path).unwrap();
                if let Some(pid) = pid {
                    fs::write(path.join("pid"), pid).unwrap();
                }
                path
            };
            let own = make("open", Some(&format!("{}\n", std::process::id())));
            // Just started, and has not written its number yet.
            let starting = make("starting", None);
            let closed = make("closed", Some("999999999\n"));
            let broken = make("broken", Some("; rm -rf ~\n"));
            sweep(&parent);
            assert_eq!(
                [&own, &starting, &closed, &broken].map(|path| path.exists()),
                [true, true, false, false]
            );
            fs::remove_dir_all(parent).unwrap();
        }

        #[test]
        fn terminal_app_launch_that_fails_immediately_is_not_a_success() {
            let run = |program: &str| {
                start(&Launch {
                    program: program.to_owned(),
                    args: Vec::new(),
                    new_console: false,
                })
            };
            // A slow machine may not see it end within START_WAIT.
            assert!((0..5).any(|_| run("false").is_err()));
            assert!(run("/no/such/terminal").is_err());
            assert!(run("true").is_ok());
        }
    }
}
