//! The AWS profile chosen per connection. It is passed to the aws command as the environment
//! variable AWS_PROFILE. When the kubeconfig decides the profile, no choice is offered and the
//! kubeconfig is followed.

use std::collections::BTreeSet;
use std::ffi::OsString;
use std::path::PathBuf;

use kube::config::{AuthInfo, ExecConfig, Kubeconfig};

use crate::operations::{OperationKind, OperationLog};

const VARIABLE: &str = "AWS_PROFILE";

/// Whether a profile can be applied to this user's auth command. Only when it is the aws command
/// and neither the arguments nor env specify one.
pub(crate) fn accepts(auth: &AuthInfo) -> bool {
    crate::cluster::auth_command(auth).is_some()
        && auth.auth_provider.is_none()
        && auth.exec.as_ref().is_some_and(accepts_exec)
}

fn accepts_exec(exec: &ExecConfig) -> bool {
    let is_aws = exec.command.as_deref().is_some_and(|command| {
        // Split on both separators so that a Windows kubeconfig path is recognized even when read
        // on another OS.
        let name = command.rsplit(['/', '\\']).next().unwrap_or(command);
        let name = name.to_ascii_lowercase();
        matches!(name.as_str(), "aws" | "aws.exe" | "aws.cmd" | "aws.bat")
    });
    let in_args = exec
        .args
        .iter()
        .flatten()
        .any(|arg| arg == "--profile" || arg.starts_with("--profile="));
    let in_env = exec.env.iter().flatten().any(|entry| {
        matches!(
            entry.get("name").map(String::as_str),
            Some(VARIABLE | "AWS_DEFAULT_PROFILE")
        )
    });
    // Variables listed in dropEnv are removed after env is added, so applying the profile would
    // have no effect.
    let dropped = exec.drop_env.iter().flatten().any(|name| name == VARIABLE);
    is_aws && !in_args && !in_env && !dropped
}

/// Applies the profile to the auth command of the context's user. Returns false and changes nothing
/// if it cannot be applied.
pub(crate) fn apply(kubeconfig: &mut Kubeconfig, context: &str, profile: &str) -> bool {
    let user = kubeconfig
        .contexts
        .iter()
        .find(|named| named.name == context)
        .and_then(|named| named.context.as_ref()?.user.clone());
    let auth = kubeconfig
        .auth_infos
        .iter_mut()
        .find(|named| Some(&named.name) == user.as_ref())
        .and_then(|named| named.auth_info.as_mut())
        .filter(|auth| accepts(auth));
    let Some(exec) = auth.and_then(|auth| auth.exec.as_mut()) else {
        return false;
    };
    exec.env.get_or_insert_default().push(
        [("name", VARIABLE), ("value", profile)]
            .map(|(key, value)| (key.to_owned(), value.to_owned()))
            .into(),
    );
    true
}

/// The applied profile, prefixed to the command shown in the UI and the record.
pub(crate) fn assignment(profile: &str) -> String {
    format!("{VARIABLE}={}", crate::cluster::shell_quote(profile))
}

/// Names of the profiles in the local configuration. Looks only at section headers and does not
/// return values such as keys. Missing files are skipped.
pub(crate) fn list(log: &OperationLog) -> Result<Vec<String>, String> {
    let home = std::env::home_dir().map(|home| home.join(".aws"));
    let path = |variable: &str, name: &str| {
        let set: Option<OsString> = std::env::var_os(variable).filter(|path| !path.is_empty());
        set.map(PathBuf::from)
            .or_else(|| home.as_ref().map(|home| home.join(name)))
    };
    let config = path("AWS_CONFIG_FILE", "config");
    let credentials = path("AWS_SHARED_CREDENTIALS_FILE", "credentials");
    read_all(config, credentials, log)
}

fn read_all(
    config: Option<PathBuf>,
    credentials: Option<PathBuf>,
    log: &OperationLog,
) -> Result<Vec<String>, String> {
    let mut found = BTreeSet::new();
    for (path, is_config) in [(config, true), (credentials, false)] {
        let Some(path) = path.filter(|path| path.is_file()) else {
            continue;
        };
        let target = path.display().to_string();
        let text = log.record(OperationKind::File, None, "read", target.clone(), || {
            std::fs::read(&path).map_err(|error| format!("could not read {target}: {error}"))
        })?;
        found.extend(names(&String::from_utf8_lossy(&text), is_config));
    }
    Ok(found.into_iter().collect())
}

/// Extracts profile names from section headers: [default] and [profile name] in config, [name] in
/// credentials.
fn names(text: &str, is_config: bool) -> Vec<String> {
    text.lines()
        .filter_map(|line| {
            let header = line
                .trim_start()
                .strip_prefix('[')?
                .split_once(']')?
                .0
                .trim();
            let name = if !is_config || header == "default" {
                header
            } else {
                let rest = header.strip_prefix("profile")?;
                rest.starts_with(char::is_whitespace).then(|| rest.trim())?
            };
            let name = ['"', '\'']
                .iter()
                .find_map(|&quote| name.strip_prefix(quote)?.strip_suffix(quote))
                .unwrap_or(name);
            (!name.is_empty()).then(|| name.to_owned())
        })
        .collect()
}

#[cfg(test)]
mod tests {
    use serde_json::{Value, json};

    use super::*;

    fn auth(exec: Value) -> AuthInfo {
        serde_json::from_value(json!({ "exec": exec })).unwrap()
    }

    #[test]
    fn applies_only_to_an_aws_command_with_no_profile_specified() {
        for command in ["aws", "/usr/local/bin/aws", r"C:\Program Files\AWS\aws.EXE"] {
            let exec = json!({ "command": command, "args": ["eks", "get-token"] });
            assert!(accepts(&auth(exec)), "{command}");
        }
        for exec in [
            json!({ "command": "aws-iam-authenticator" }),
            json!({ "command": "sh", "args": ["-c", "aws eks get-token"] }),
            json!({ "command": "aws", "args": ["--profile", "dev", "eks"] }),
            json!({ "command": "aws", "args": ["eks", "--profile=dev"] }),
            json!({ "command": "aws", "env": [{ "name": "AWS_PROFILE", "value": "dev" }] }),
            json!({ "command": "aws", "env": [{ "name": "AWS_DEFAULT_PROFILE", "value": "dev" }] }),
        ] {
            assert!(!accepts(&auth(exec.clone())), "{exec}");
        }
        let mut dropped = auth(json!({ "command": "aws" }));
        dropped.exec.as_mut().unwrap().drop_env = Some(vec![VARIABLE.to_owned()]);
        assert!(!accepts(&dropped));
        // If an authentication method that takes precedence over exec is present, the command does
        // not run.
        let token = json!({ "token": "t", "exec": { "command": "aws" } });
        assert!(!accepts(&serde_json::from_value(token).unwrap()));
        assert!(!accepts(&AuthInfo::default()));
    }

    #[test]
    fn reads_only_names_and_returns_no_non_profile_headers_or_values() {
        let config = "[default]\nregion = x\n[profile dev]\nrole_arn = SECRET\n  [ profile  \"with space\" ] # c\n[sso-session corp]\n[services s3]\n[profiles]\n[profile ]\n";
        assert_eq!(names(config, true), ["default", "dev", "with space"]);
        let credentials = "[default]\naws_secret_access_key = SECRET\n[ops]\n# [old]\n";
        assert_eq!(names(credentials, false), ["default", "ops"]);

        let dir = std::env::temp_dir().join(format!("stelaro-aws-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let (a, b) = (dir.join("config"), dir.join("credentials"));
        std::fs::write(&a, config).unwrap();
        std::fs::write(&b, credentials).unwrap();
        let log = OperationLog::default();
        assert_eq!(
            read_all(Some(a), Some(b), &log).unwrap(),
            ["default", "dev", "ops", "with space"]
        );
        assert_eq!(log.entries().len(), 2);
        assert!(!format!("{:?}", log.entries()).contains("SECRET"));
        // A missing file is neither a failure nor recorded.
        let log = OperationLog::default();
        assert!(
            read_all(Some(dir.join("none")), None, &log)
                .unwrap()
                .is_empty()
        );
        assert!(log.entries().is_empty());
        std::fs::remove_dir_all(&dir).unwrap();
    }
}
