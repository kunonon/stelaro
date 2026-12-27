//! Tries name resolution and a TCP connection just once from inside a Pod's container. The command
//! is decided here, and only the target is received from the UI. The target is not mixed into a
//! shell string but passed as an argument. A command runs inside the container, so, like the user's
//! commands (run_in_pod), it is refused on connections that cannot write.

use std::time::Duration;

use serde::Deserialize;
use tauri::State;

use crate::Connections;
use crate::operations::{Batch, Purpose};
use crate::run::{Command, RunOutcome, Target, run};

/// The tool in the container waits 5 seconds. It can move on to a second tool, so wait with that
/// added.
const LIMIT: Duration = Duration::from_secs(15);

/// What to try.
#[derive(Deserialize, Debug, PartialEq)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum ConnectionCheck {
    /// Resolve a name.
    Resolve { host: String },
    /// Connect over TCP and close without sending anything.
    Connect { host: String, port: u16 },
}

// The shape of the output is read by the UI's domain/connection-test.ts. The @ line is the tool
// used (none means no usable tool), ~ lines are seconds since boot, and the = line is the exit
// code. The seconds are read before and after, to report the time taken without including the exec
// round trip.

/// Looks up $1. Some nslookup implementations do not apply the search of resolv.conf to names
/// containing a dot (busybox). So that the result does not differ from the app's name resolution,
/// apply them ourselves in search order. If the DNS server does not answer, do not continue.
const RESOLVE: &str = r#"
now() { read -r up rest < /proc/uptime && echo "~ $up"; }
look() { echo "@ $1"; now; "$@" 2>&1 < /dev/null; code=$?; echo; echo "= $code"; now; exit 0; }
if command -v getent > /dev/null 2>&1; then look getent hosts "$1"; fi
if command -v nslookup > /dev/null 2>&1; then
  domains=
  while read -r key rest; do
    if [ "$key" = search ]; then domains=$rest; fi
  done < /etc/resolv.conf
  echo "@ nslookup"; now
  for domain in $domains ""; do
    out=$(nslookup "$1${domain:+.$domain}" 2>&1 < /dev/null); code=$?
    case "$out" in *Name:*|*"timed out"*|*"no servers"*) break ;; esac
  done
  printf '%s\n' "$out"; echo "= $code"; now; exit 0
fi
echo "@ none"
"#;

/// Connects to port $2 of $1. busybox's nc with a single -v exits without writing that it was
/// refused. An nc without -z prints its usage and exits, so move on to the next tool.
const CONNECT: &str = r#"
now() { read -r up rest < /proc/uptime && echo "~ $up"; }
done_with() { printf '%s\n' "$out"; echo "= $code"; now; exit 0; }
if command -v nc > /dev/null 2>&1; then
  echo "@ nc"; now
  out=$(nc -z -vv -w 5 "$1" "$2" 2>&1 < /dev/null); code=$?
  case "$out" in
    *"nvalid option"*|*"nrecognized option"*|*"llegal option"*|*"sage:"*) ;;
    *) done_with ;;
  esac
fi
if command -v bash > /dev/null 2>&1 && command -v timeout > /dev/null 2>&1; then
  echo "@ bash"; now
  out=$(timeout 5 bash -c 'exec 3<> "/dev/tcp/$1/$2"' bash "$1" "$2" 2>&1 < /dev/null); code=$?
  done_with
fi
if command -v curl > /dev/null 2>&1; then
  case "$1" in *:*) host="[$1]" ;; *) host=$1 ;; esac
  echo "@ curl"; now
  out=$(curl -sS -o /dev/null --connect-timeout 5 --max-time 6 -w '%{time_connect}' "telnet://$host:$2" 2>&1 < /dev/null); code=$?
  done_with
fi
echo "@ none"
"#;

impl ConnectionCheck {
    fn argv(self) -> Result<Vec<String>, String> {
        let (script, host, port) = match self {
            Self::Resolve { host } => (RESOLVE, host, None),
            Self::Connect { host, port } => (CONNECT, host, Some(port)),
        };
        // Allow only characters of names or IPs. A leading - would make it a tool option.
        let known = |byte: u8| byte.is_ascii_alphanumeric() || b".-_:".contains(&byte);
        if host.is_empty() || host.starts_with('-') || !host.bytes().all(known) {
            return Err("the destination must be a host name or an IP address".to_owned());
        }
        if port == Some(0) {
            return Err("ports must be between 1 and 65535".to_owned());
        }
        let words = ["sh", "-c", script, "sh"].map(str::to_owned);
        Ok(words
            .into_iter()
            .chain([host])
            .chain(port.map(|port| port.to_string()))
            .collect())
    }
}

/// Tries one from inside the container. run_id is the ID passed to cancel_attempt to cancel.
#[tauri::command]
#[allow(clippy::too_many_arguments)]
pub(crate) async fn test_connection(
    connections: State<'_, Connections>,
    connection_id: String,
    run_id: String,
    namespace: String,
    pod: String,
    uid: String,
    container: String,
    check: ConnectionCheck,
    batch: Batch,
) -> Result<RunOutcome, String> {
    let command = Command {
        argv: check.argv()?,
        limit: LIMIT,
        purpose: Purpose::Run,
        batch: Some(batch),
    };
    let target = Target {
        namespace,
        pod,
        uid,
        container,
    };
    run(&connections, &connection_id, &run_id, target, command).await
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Output of running the same arguments in the local sh. PATH contains only tools.
    #[cfg(unix)]
    fn output(check: ConnectionCheck, tools: &[(&str, &str)]) -> String {
        use std::os::unix::fs::PermissionsExt;

        static NEXT: std::sync::atomic::AtomicU32 = std::sync::atomic::AtomicU32::new(0);
        let at = NEXT.fetch_add(1, std::sync::atomic::Ordering::Relaxed);
        let bin = std::env::temp_dir().join(format!(
            "stelaro-connection-test-{}-{at}",
            std::process::id()
        ));
        std::fs::create_dir_all(&bin).unwrap();
        for (name, body) in tools {
            let path = bin.join(name);
            std::fs::write(&path, format!("#!/bin/sh\n{body}\n")).unwrap();
            std::fs::set_permissions(&path, std::fs::Permissions::from_mode(0o755)).unwrap();
        }
        let resolv = bin.join("resolv.conf");
        std::fs::write(
            &resolv,
            "nameserver 10.0.0.10\nsearch shop.svc.test svc.test\noptions ndots:5\n",
        )
        .unwrap();
        let mut argv = check.argv().unwrap();
        argv[2] = argv[2].replace("/etc/resolv.conf", resolv.to_str().unwrap());
        let ran = std::process::Command::new("/bin/sh")
            .args(&argv[1..])
            .env("PATH", &bin)
            .output()
            .unwrap();
        std::fs::remove_dir_all(&bin).unwrap();
        String::from_utf8(ran.stdout).unwrap()
    }

    fn connect() -> ConnectionCheck {
        ConnectionCheck::Connect {
            host: "10.0.0.1".into(),
            port: 80,
        }
    }

    #[test]
    fn targets_are_passed_as_arguments_and_characters_not_in_a_name_or_ip_are_refused() {
        let argv = ConnectionCheck::Resolve {
            host: "api.shop.svc".into(),
        }
        .argv()
        .unwrap();
        assert_eq!(argv[3..], ["sh", "api.shop.svc"]);
        assert!(!argv[2].contains("api.shop"));
        for host in ["", "-e", "a b", "a;id", "$(id)", "a/b", "a'b", "あ"] {
            let host = host.to_owned();
            assert!(ConnectionCheck::Connect { host, port: 1 }.argv().is_err());
        }
        assert!(
            ConnectionCheck::Connect {
                host: "::1".into(),
                port: 0
            }
            .argv()
            .is_err()
        );
    }

    #[cfg(unix)]
    #[test]
    fn nslookup_applies_search_in_order_and_stops_when_found_or_unanswered() {
        let resolve = |body: &str| {
            let host = "api.shop".to_owned();
            output(ConnectionCheck::Resolve { host }, &[("nslookup", body)])
        };
        let out = resolve(
            "case $1 in api.shop.svc.test) echo \"Name: $1\" ;; *) echo \"no $1\"; exit 1 ;; esac",
        );
        assert!(out.contains("Name: api.shop.svc.test\n= 0\n"), "{out}");
        // If none finds it, output the answer of the name as is, tried last.
        let out = resolve("echo \"no $1\"; exit 1");
        assert!(out.contains("no api.shop\n= 1\n"), "{out}");
        let out = resolve("echo \"$1 timed out\"; exit 1");
        assert!(
            out.contains("api.shop.shop.svc.test timed out\n= 1\n"),
            "{out}"
        );
    }

    #[cfg(unix)]
    #[test]
    fn outputs_tool_output_and_exit_code_with_the_tool_name() {
        let out = output(connect(), &[("nc", "echo \"$*\"; exit 1")]);
        assert!(out.starts_with("@ nc\n"), "{out}");
        assert!(out.contains("\n-z -vv -w 5 10.0.0.1 80\n= 1\n"), "{out}");
        let host = "api".to_owned();
        let out = output(
            ConnectionCheck::Resolve { host },
            &[("getent", "echo \"10.0.0.1 $2\"")],
        );
        assert!(
            out.contains("10.0.0.1 api\n") && out.contains("\n= 0\n"),
            "{out}"
        );
    }

    #[cfg(unix)]
    #[test]
    fn skips_an_unusable_nc_and_reports_none_when_there_is_no_tool() {
        let old = ("nc", "echo \"nc: invalid option -- 'z'\"; exit 1");
        let out = output(connect(), &[old, ("curl", "echo \"0.001 $*\"")]);
        assert!(out.contains("@ curl\n"), "{out}");
        assert!(out.contains("telnet://10.0.0.1:80\n= 0\n"), "{out}");
        assert!(!out.contains("invalid option"), "{out}");
        assert!(output(connect(), &[old]).ends_with("@ none\n"));
        let host = "api".to_owned();
        assert_eq!(output(ConnectionCheck::Resolve { host }, &[]), "@ none\n");
    }
}
