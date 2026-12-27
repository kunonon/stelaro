//! Launch from the terminal. Opens the target received as arguments as a tab of the cluster picker.
//! It does not connect. The auth command is shown in the cluster picker and not executed until
//! Connect is pressed.
//!
//! A second launch passes only its arguments to the running instance and exits
//! (tauri-plugin-single-instance). Environment variables are not passed, so the launching side
//! rewrites the typing terminal's KUBECONFIG and relative paths into absolute `--kubeconfig` paths
//! and relaunches itself.

use std::ffi::{OsStr, OsString};
use std::io::{IsTerminal, Write};
use std::path::{Path, PathBuf};
use std::sync::Mutex;

use serde::Serialize;
use tauri::{AppHandle, Emitter, Manager, State};

use crate::cluster;

const LAUNCH_EVENT: &str = "launch-requested";

const USAGE: &str = "\
Usage: stelaro [--kubeconfig PATH] [--context NAME] [-n NAMESPACE]

Opens a tab with the cluster selected. Nothing is run until you press Connect.

Options:
      --kubeconfig PATH   Kubeconfig file, or a list of files separated like
                          KUBECONFIG. Default: KUBECONFIG of this terminal,
                          then ~/.kube/config
      --context NAME      Context to select. Default: the current context
  -n, --namespace NAME    Namespace to show first
  -h, --help              Show this help
  -V, --version           Show the version
";

/// Values written in the arguments. If none are written, it is a plain launch.
#[derive(Debug, Default, PartialEq, Clone)]
struct Arguments {
    kubeconfig: Option<String>,
    context: Option<String>,
    namespace: Option<String>,
}

#[derive(Debug, PartialEq)]
enum Parsed {
    Open(Arguments),
    Help,
    Version,
}

/// Reads the arguments (not including the program name). Unknown arguments are refused. If the same
/// argument appears twice, the later one is used, as with kubectl.
fn parse(args: &[String]) -> Result<Parsed, String> {
    let mut found = Arguments::default();
    let mut args = args.iter();
    while let Some(arg) = args.next() {
        let (name, attached) = match arg.split_once('=') {
            Some((name, value)) => (name, Some(value.to_owned())),
            None => (arg.as_str(), None),
        };
        let slot = match name {
            "-h" | "--help" if attached.is_none() => return Ok(Parsed::Help),
            "-V" | "--version" if attached.is_none() => return Ok(Parsed::Version),
            "--kubeconfig" => &mut found.kubeconfig,
            "--context" => &mut found.context,
            "-n" | "--namespace" => &mut found.namespace,
            _ => return Err(format!("unknown argument: {arg}")),
        };
        let value = attached
            .or_else(|| args.next().cloned())
            .filter(|value| !value.is_empty())
            .ok_or_else(|| format!("{name} needs a value"))?;
        *slot = Some(value);
    }
    if found.kubeconfig.as_deref().is_some_and(names_nothing) {
        return Err("--kubeconfig needs a value".to_owned());
    }
    if let Some(namespace) = &found.namespace
        && !is_namespace(namespace)
    {
        return Err(format!("not a namespace name: {namespace}"));
    }
    Ok(Parsed::Open(found))
}

/// Whether there are only separator characters and not a single file written. kubectl ignores empty
/// elements.
fn names_nothing(list: &str) -> bool {
    std::env::split_paths(list).all(|path| path.as_os_str().is_empty())
}

/// Whether it is a valid namespace name (a DNS label).
pub(crate) fn is_namespace(name: &str) -> bool {
    (1..=63).contains(&name.len())
        && name
            .bytes()
            .all(|byte| byte.is_ascii_lowercase() || byte.is_ascii_digit() || byte == b'-')
        && !name.starts_with('-')
        && !name.ends_with('-')
}

/// Turns a kubeconfig specification into a list of absolute paths as seen from where it was typed.
fn absolute(kubeconfig: &str, cwd: &Path) -> String {
    // A single file whose name contains the separator character cannot be listed, so pass it as is.
    std::env::join_paths(cluster::kubeconfig_paths(kubeconfig, cwd)).map_or_else(
        |_| cwd.join(kubeconfig).to_string_lossy().into_owned(),
        |joined| joined.to_string_lossy().into_owned(),
    )
}

/// Rewrites into arguments whose meaning does not change when passed to the running instance. None
/// if there is nothing to pass (a plain launch). Rewriting the rewritten arguments again does not
/// change them (if it did, relaunching would never end). from_terminal is whether it was typed in a
/// terminal. When opened from the desktop, nothing is passed if there are no arguments.
fn normalized(
    mut arguments: Arguments,
    env: Option<&str>,
    default: Option<&Path>,
    cwd: &Path,
    from_terminal: bool,
) -> Option<Vec<String>> {
    let env = env.filter(|value| !names_nothing(value));
    if arguments == Arguments::default() && (env.is_none() || !from_terminal) {
        return None;
    }
    let kubeconfig = arguments
        .kubeconfig
        .take()
        .or_else(|| env.map(str::to_owned))
        .or_else(|| default.map(|path| path.to_string_lossy().into_owned()));
    let kubeconfig = kubeconfig.map(|list| absolute(&list, cwd));
    Some(
        [
            ("--kubeconfig", kubeconfig),
            ("--context", arguments.context),
            ("--namespace", arguments.namespace),
        ]
        .into_iter()
        .filter_map(|(name, value)| Some([name.to_owned(), value?]))
        .flatten()
        .collect(),
    )
}

/// Checks the arguments and either prints usage and exits, or rewrites them into a passable form
/// and relaunches itself. If there is nothing to rewrite, returns without doing anything. Call it
/// first in run(). It creates no threads and does not change environment variables.
pub fn prepare() {
    let args: Vec<OsString> = std::env::args_os().skip(1).collect();
    let Some(args) = args
        .into_iter()
        .map(|arg| arg.into_string().ok())
        .collect::<Option<Vec<String>>>()
    else {
        refuse("arguments must be valid UTF-8");
    };
    let arguments = match parse(&args) {
        Ok(Parsed::Open(arguments)) => arguments,
        Ok(Parsed::Help) => finish(USAGE),
        Ok(Parsed::Version) => finish(concat!("stelaro ", env!("CARGO_PKG_VERSION"), "\n")),
        Err(reason) => refuse(&reason),
    };
    let Ok(cwd) = std::env::current_dir() else {
        return;
    };
    let env = std::env::var("KUBECONFIG").ok();
    let next = normalized(
        arguments,
        env.as_deref(),
        cluster::default_path().as_deref(),
        &cwd,
        std::io::stdin().is_terminal(),
    );
    if let Some(next) = next
        && next != args
    {
        restart(&next);
    }
}

fn finish(text: &str) -> ! {
    attach_console();
    let _ = std::io::stdout().write_all(text.as_bytes());
    std::process::exit(0)
}

fn refuse(reason: &str) -> ! {
    attach_console();
    let _ = std::io::stderr().write_all(format!("stelaro: {reason}\n\n{USAGE}").as_bytes());
    std::process::exit(2)
}

/// The Windows version is a GUI program, so messages do not appear unless it reattaches to the
/// typing terminal.
#[cfg(windows)]
fn attach_console() {
    #[link(name = "kernel32")]
    unsafe extern "system" {
        fn AttachConsole(process: u32) -> i32;
    }
    const PARENT: u32 = u32::MAX;
    // SAFETY: the argument is just a number, and failure only returns a value.
    unsafe { AttachConsole(PARENT) };
}

#[cfg(not(windows))]
fn attach_console() {}

/// Relaunches itself with the rewritten arguments. If that fails, continues without rewriting.
fn restart(args: &[String]) {
    let Ok(program) = std::env::current_exe() else {
        return;
    };
    let mut command = std::process::Command::new(program);
    command.args(args);
    #[cfg(unix)]
    {
        // Replaced within the same process. It returns only on failure.
        let error = std::os::unix::process::CommandExt::exec(&mut command);
        eprintln!("stelaro: could not apply KUBECONFIG of this terminal: {error}");
    }
    #[cfg(not(unix))]
    if command.spawn().is_ok() {
        std::process::exit(0);
    }
}

/// One tab for the UI to open.
#[derive(Serialize, Debug, PartialEq, Clone)]
#[serde(rename_all = "camelCase")]
pub struct LaunchRequest {
    /// File to read (can be a list). None if it is the same as this app's standard path.
    kubeconfig: Option<String>,
    context: Option<String>,
    namespace: Option<String>,
}

/// Decides the tab to open from the arguments passed (after rewriting). own is this app's list of
/// standard paths. If it is still the standard path and nothing else is written, there is nothing
/// to open.
fn request(args: &[String], own: &[PathBuf]) -> Option<LaunchRequest> {
    let Ok(Parsed::Open(arguments)) = parse(args) else {
        return None;
    };
    let Arguments {
        kubeconfig,
        context,
        namespace,
    } = arguments;
    // Relative paths have been resolved by the launching side.
    let kubeconfig =
        kubeconfig.filter(|list| cluster::kubeconfig_paths(list, Path::new("")) != own);
    (kubeconfig.is_some() || context.is_some() || namespace.is_some()).then_some(LaunchRequest {
        kubeconfig,
        context,
        namespace,
    })
}

/// Launches from the terminal that the UI has not yet received.
#[derive(Default)]
pub struct Launches(Mutex<Vec<LaunchRequest>>);

/// Receives the launch arguments (the first is the program name) and notifies the UI. If there is
/// no UI yet, holds them until it comes to collect them.
pub fn receive(app: &AppHandle, args: &[String]) {
    let own = cluster::default_paths();
    let Some(request) = args.get(1..).and_then(|args| request(args, &own)) else {
        return;
    };
    app.state::<Launches>().0.lock().unwrap().push(request);
    let _ = app.emit(LAUNCH_EVENT, ());
}

/// Hands over the launches that have arrived. What is handed over is forgotten.
#[tauri::command]
pub fn take_launches(launches: State<'_, Launches>) -> Vec<LaunchRequest> {
    std::mem::take(&mut launches.0.lock().unwrap())
}

/// Whether it can be turned into a list in the form of KUBECONFIG (contains no OS separator
/// character).
pub(crate) fn joined(paths: &[PathBuf]) -> Result<OsString, String> {
    std::env::join_paths(paths).map_err(|_| {
        let separator = if cfg!(windows) { ';' } else { ':' };
        let named = |path: &&PathBuf| contains(path.as_os_str(), separator);
        let path = paths.iter().find(named).map(|path| path.display());
        format!(
            "KUBECONFIG cannot list {}, because its name contains \"{separator}\"",
            path.map_or_else(|| "this file".to_owned(), |path| path.to_string())
        )
    })
}

fn contains(text: &OsStr, separator: char) -> bool {
    text.to_string_lossy().contains(separator)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn words(args: &[&str]) -> Vec<String> {
        args.iter().map(|arg| (*arg).to_owned()).collect()
    }

    fn open(args: &[&str]) -> Arguments {
        match parse(&words(args)) {
            Ok(Parsed::Open(arguments)) => arguments,
            other => panic!("{other:?}"),
        }
    }

    #[test]
    fn reads_arguments_whether_separated_or_joined_with_an_equals_sign() {
        let expected = Arguments {
            kubeconfig: Some("a.yaml".to_owned()),
            context: Some("staging".to_owned()),
            namespace: Some("payments".to_owned()),
        };
        let apart = [
            "--context",
            "staging",
            "-n",
            "payments",
            "--kubeconfig",
            "a.yaml",
        ];
        let joined = [
            "--context=staging",
            "--namespace=payments",
            "--kubeconfig=a.yaml",
        ];
        assert_eq!(open(&apart), expected);
        assert_eq!(open(&joined), expected);
        // A context name can contain = or -.
        assert_eq!(
            open(&["--context=a=b", "--context", "-x"]).context.unwrap(),
            "-x"
        );
        assert_eq!(open(&["--context=a=b"]).context.unwrap(), "a=b");
        assert_eq!(open(&[]), Arguments::default());
    }

    #[test]
    fn refuses_unknown_arguments_arguments_without_values_and_invalid_namespaces() {
        for args in [
            &["prod"][..],
            &["--contxt", "prod"],
            &["--context"],
            &["--context="],
            &["--kubeconfig", ":"],
            &["--help=1"],
            &["-n", "Payments"],
            &["-n", "a namespace=b"],
            &["-n", "-a"],
        ] {
            assert!(parse(&words(args)).is_err(), "{args:?}");
        }
        assert_eq!(
            parse(&words(&["--context", "a", "--help"])),
            Ok(Parsed::Help)
        );
        assert_eq!(parse(&words(&["-V"])), Ok(Parsed::Version));
    }

    fn normalize(args: &[&str], env: Option<&str>, terminal: bool) -> Option<Vec<String>> {
        let default = Path::new("/home/me/.kube/config");
        normalized(open(args), env, Some(default), Path::new("/work"), terminal)
    }

    #[cfg(unix)]
    #[test]
    fn rewrites_the_typing_terminal_kubeconfig_into_an_absolute_path_argument() {
        let context = ["--context", "staging"];
        // Without --kubeconfig, pass all files of the terminal's KUBECONFIG. Empty elements are
        // dropped.
        assert_eq!(
            normalize(&context, Some("a.yaml::/etc/b.yaml"), true).unwrap(),
            words(&[
                "--kubeconfig",
                "/work/a.yaml:/etc/b.yaml",
                "--context",
                "staging"
            ])
        );
        // Without KUBECONFIG either, write the standard path so that the running instance's
        // KUBECONFIG is not used.
        for env in [None, Some(""), Some("::")] {
            assert_eq!(
                normalize(&context, env, true).unwrap(),
                words(&[
                    "--kubeconfig",
                    "/home/me/.kube/config",
                    "--context",
                    "staging"
                ])
            );
        }
        // A written --kubeconfig comes before KUBECONFIG.
        assert_eq!(
            normalize(
                &["--kubeconfig", "../c.yaml", "-n", "pay"],
                Some("/a"),
                false
            )
            .unwrap(),
            words(&["--kubeconfig", "/work/../c.yaml", "--namespace", "pay"])
        );
    }

    #[test]
    fn a_launch_without_arguments_passes_only_the_terminal_kubeconfig() {
        assert_eq!(normalize(&[], None, true), None);
        // Not passed when opened from the desktop.
        assert_eq!(normalize(&[], Some("/a"), false), None);
        assert_eq!(
            normalize(&[], Some("/a"), true).unwrap(),
            words(&["--kubeconfig", "/a"])
        );
    }

    #[cfg(unix)]
    #[test]
    fn rewriting_rewritten_arguments_again_does_not_change_them() {
        // If it changed, relaunching would never end.
        for args in [
            &["--context", "a b'c", "-n", "pay"][..],
            &["--kubeconfig", "x:y:/z", "--context=q"],
            &[],
        ] {
            let once = normalize(args, Some("a:b"), true).unwrap();
            let again: Vec<&str> = once.iter().map(String::as_str).collect();
            assert_eq!(normalize(&again, Some("a:b"), true), Some(once.clone()));
        }
    }

    #[cfg(unix)]
    #[test]
    fn opens_as_the_standard_path_if_it_equals_this_app_standard_path() {
        let own = [PathBuf::from("/a"), PathBuf::from("/b")];
        let asked = |args: &[&str]| request(&words(args), &own);
        // It is the same as a plain launch, so no tab is added.
        assert_eq!(asked(&["--kubeconfig", "/a:/b"]), None);
        assert_eq!(asked(&[]), None);
        assert_eq!(
            asked(&["--kubeconfig", "/a:/b", "--context", "x"]),
            Some(LaunchRequest {
                kubeconfig: None,
                context: Some("x".to_owned()),
                namespace: None,
            })
        );
        // A different order can change which definitions are used, so it is a different one.
        assert_eq!(
            asked(&["--kubeconfig", "/b:/a"]).unwrap().kubeconfig,
            Some("/b:/a".to_owned())
        );
        // Unreadable arguments are discarded.
        assert_eq!(asked(&["--unknown"]), None);
    }

    #[cfg(unix)]
    #[test]
    fn reports_that_a_file_containing_the_separator_cannot_be_listed() {
        let error = joined(&[PathBuf::from("/a"), PathBuf::from("/b:c")]).unwrap_err();
        assert!(error.contains("/b:c"), "{error}");
    }
}
