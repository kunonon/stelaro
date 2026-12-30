//! Reads the contents of a container's folder with the container's ls (Browse… in Files). The path
//! is passed as an argument and not interpreted by a shell. It changes nothing, so it can be used
//! while readonly.

use k8s_openapi::api::core::v1::Pod;
use k8s_openapi::apimachinery::pkg::apis::meta::v1::Status;
use kube::Api;
use kube::api::AttachParams;
use serde::Serialize;
use tokio::io::AsyncReadExt;

use crate::cluster::within;
use crate::operations::{Purpose, acting};
use crate::transfer::{RECEIVE_TIMEOUT, command_missing, read_capped, reported};

/// Upper limit on the number of entries shown.
const MAX_ENTRIES: usize = 1000;
/// Upper limit on the size of output read.
const MAX_OUTPUT: usize = 1024 * 1024;
/// Reason when how ls ended did not arrive.
const UNREPORTED: &str = "the connection to the cluster closed before the folder was listed";

#[derive(Serialize, Debug, PartialEq)]
#[serde(
    tag = "kind",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
pub enum Folder {
    Listed {
        entries: Vec<Entry>,
        /// Whether the limit was exceeded and the rest was not read.
        truncated: bool,
        /// Whether the detailed form could not be read, so only names and whether each is a folder
        /// were read.
        names_only: bool,
        /// Why part could not be read (the standard error of ls).
        note: Option<String>,
    },
    /// The container has no ls.
    NoLs,
    /// Not a folder (a location where a file is mounted directly, a link pointing to a file).
    NotDirectory,
}

#[derive(Serialize, Clone, Copy, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub enum EntryKind {
    Folder,
    File,
    Link,
    /// Devices, sockets, pipes and things of unknown kind.
    Other,
}

#[derive(Serialize, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Entry {
    pub name: String,
    pub kind: EntryKind,
    /// Number of bytes. None for non-files and for those that could not be read.
    pub size: Option<u64>,
    /// Modification time. The text ls printed, in the container's time zone.
    pub modified: Option<String>,
    /// Link target.
    pub target: Option<String>,
    /// Whether name is still the original name. A name that is not UTF-8 has characters replaced
    /// and cannot be used in a path.
    pub exact: bool,
}

/// Reads the contents of path (an absolute path) in container.
pub async fn list(
    pods: &Api<Pod>,
    pod: &str,
    container: &str,
    path: &str,
) -> Result<Folder, String> {
    if !path.starts_with('/') || path.contains('\0') {
        return Err("enter an absolute path in the container".to_owned());
    }
    // The trailing / is for opening the folder a link points to.
    let folder = format!("{}/", path.trim_end_matches('/'));
    let listing = async {
        let detailed = run(pods, pod, container, ["ls", "-lAin", "--", &folder]).await?;
        if let Some(found) = detailed.folder(records)? {
            return Ok(found);
        }
        // An ls whose time format or options do not match. Read only names.
        let plain = run(pods, pod, container, ["ls", "-1Ap", "--", &folder]).await?;
        plain
            .folder(names)?
            .ok_or_else(|| "could not read the output of ls".to_owned())
    };
    tokio::time::timeout(RECEIVE_TIMEOUT, listing)
        .await
        .map_err(|_| {
            format!(
                "the container did not finish listing {path} within {} seconds",
                RECEIVE_TIMEOUT.as_secs()
            )
        })?
}

struct Output {
    stdout: Vec<u8>,
    /// Whether reading stopped because the limit was exceeded. If so, do not wait for status.
    cut: bool,
    stderr: String,
    status: Option<Status>,
}

/// How to read the output. The entries read and whether only names were read. None if the shape
/// does not match.
type Parse = fn(&[u8]) -> Option<(Vec<Entry>, bool)>;

impl Output {
    /// None if the output shape does not match and the way of reading should change.
    fn folder(mut self, parse: Parse) -> Result<Option<Folder>, String> {
        if self.cut {
            // The last line, cut off partway, is not read.
            let end = self.stdout.iter().rposition(|&byte| byte == b'\n');
            self.stdout.truncate(end.map_or(0, |at| at + 1));
        } else {
            let Some(status) = &self.status else {
                return Err(
                    "the connection to the cluster closed before the folder was listed".to_owned(),
                );
            };
            if command_missing(status) {
                return Ok(Some(Folder::NoLs));
            }
        }
        let failed = self
            .status
            .as_ref()
            .is_some_and(|status| status.status.as_deref() != Some("Success"));
        let Some((mut entries, names_only)) = parse(&self.stdout) else {
            return Ok(None);
        };
        // Failed without printing any entry. If an option was rejected, try reading names only.
        if failed && entries.is_empty() {
            let rejected = ["option", "usage"]
                .iter()
                .any(|word| self.stderr.to_lowercase().contains(word));
            if rejected && !names_only {
                return Ok(None);
            }
            if self.stderr.ends_with("Not a directory") {
                return Ok(Some(Folder::NotDirectory));
            }
            return Err(if self.stderr.is_empty() {
                "ls failed in the container".to_owned()
            } else {
                self.stderr
            });
        }
        let truncated = self.cut || entries.len() > MAX_ENTRIES;
        entries.truncate(MAX_ENTRIES);
        Ok(Some(Folder::Listed {
            entries,
            truncated,
            names_only,
            note: (failed && !self.stderr.is_empty()).then_some(self.stderr),
        }))
    }
}

async fn run(
    pods: &Api<Pod>,
    pod: &str,
    container: &str,
    command: [&str; 4],
) -> Result<Output, String> {
    let params = AttachParams {
        container: Some(container.to_owned()),
        stdin: false,
        stdout: true,
        stderr: true,
        tty: false,
        ..AttachParams::default()
    };
    let mut process = acting(Purpose::Browse, within(pods.exec(pod, command, &params))).await?;
    let mut stdout = process.stdout().ok_or("the container has no output")?;
    let stderr = process.stderr();
    let status = process.take_status().ok_or("the status of ls is missing")?;
    let reading = async {
        let mut output = Vec::new();
        (&mut stdout)
            .take(MAX_OUTPUT as u64 + 1)
            .read_to_end(&mut output)
            .await
            .map_err(|error| error.to_string())?;
        Ok::<_, String>(output)
    };
    // Standard error must keep being read too, or ls cannot write and stalls.
    let errors = read_capped(stderr);
    tokio::pin!(reading, errors);
    let read = async {
        let (output, early) = tokio::select! {
            output = &mut reading => (output?, None),
            errors = &mut errors => (reading.await?, Some(errors)),
        };
        let stderr = match early {
            Some(errors) => errors,
            // Once cut off, do not wait for the rest.
            None if output.len() > MAX_OUTPUT => Vec::new(),
            None => errors.await,
        };
        Ok::<_, String>((output, stderr))
    };
    let status = reported(status, UNREPORTED);
    tokio::pin!(read, status);
    // If communication is lost, fail without waiting for the end of the output.
    let mut ended = None;
    let (output, stderr) = loop {
        tokio::select! {
            read = &mut read => break read?,
            status = &mut status, if ended.is_none() => ended = Some(status?),
        }
    };
    let cut = output.len() > MAX_OUTPUT;
    // Once cut off, close the connection without waiting for how it ends.
    if cut {
        process.abort();
        return Ok(Output {
            stdout: output,
            cut,
            stderr: String::new(),
            status: None,
        });
    }
    let status = match ended {
        Some(status) => status,
        None => status.await?,
    };
    Ok(Output {
        stdout: output,
        cut,
        stderr: String::from_utf8_lossy(&stderr).trim().to_owned(),
        status,
    })
}

/// Split on newlines. What follows the final newline does not count as a line.
fn lines(output: &[u8]) -> impl Iterator<Item = &[u8]> {
    output
        .strip_suffix(b"\n")
        .unwrap_or(output)
        .split(|&byte| byte == b'\n')
        .filter(move |_| !output.is_empty())
}

/// Output of ls -1Ap. Folder names end with /.
fn names(output: &[u8]) -> Option<(Vec<Entry>, bool)> {
    let entries = lines(output)
        .filter(|line| !line.is_empty())
        .map(|line| {
            let (name, kind) = match line.strip_suffix(b"/") {
                Some(name) => (name, EntryKind::Folder),
                None => (line, EntryKind::Other),
            };
            Entry {
                name: String::from_utf8_lossy(name).into_owned(),
                kind,
                size: None,
                modified: None,
                target: None,
                exact: std::str::from_utf8(name).is_ok(),
            }
        })
        .collect();
    Some((entries, true))
}

/// Output of ls -lAin. None if there is even one line with an unreadable time.
fn records(output: &[u8]) -> Option<(Vec<Entry>, bool)> {
    let mut found: Vec<Vec<u8>> = Vec::new();
    for line in lines(output) {
        if head(line).is_some() {
            found.push(line.to_vec());
        } else if let Some(last) = found.last_mut() {
            // Continuation of a name containing a newline.
            last.push(b'\n');
            last.extend_from_slice(line);
        }
        // The line before the first entry is "total 12".
    }
    let entries = found
        .iter()
        .map(|record| entry(record))
        .collect::<Option<Vec<_>>>()?;
    Some((entries, false))
}

/// The next whitespace-separated word and what follows it.
fn word(text: &[u8]) -> Option<(&[u8], &[u8])> {
    let start = text.iter().position(|&byte| byte != b' ')?;
    let text = &text[start..];
    let end = text
        .iter()
        .position(|&byte| byte == b' ')
        .unwrap_or(text.len());
    Some((&text[..end], &text[end..]))
}

/// Digits only, or the ? of an entry whose attributes could not be read.
fn number_or_unknown(text: &[u8]) -> bool {
    text == b"?" || (!text.is_empty() && text.iter().all(u8::is_ascii_digit))
}

/// The "inode permissions" at the start of a line. Returns the type character and what follows.
/// None if it is not an entry line. The permissions can be followed by SELinux's ., ACL's + or the
/// extended attribute @.
fn head(line: &[u8]) -> Option<(u8, &[u8])> {
    let (inode, rest) = word(line)?;
    let (mode, rest) = word(rest)?;
    let bits = match mode {
        [bits @ .., b'.' | b'+' | b'@'] if bits.len() == 10 => bits,
        bits => bits,
    };
    (number_or_unknown(inode)
        && bits.len() == 10
        && b"-dlbcpsDCMn?".contains(&bits[0])
        && bits[1..].iter().all(|byte| b"rwxsStT-?".contains(byte)))
    .then_some((bits[0], rest))
}

fn entry(record: &[u8]) -> Option<Entry> {
    let (kind, rest) = head(record)?;
    let (_links, rest) = word(rest)?;
    let (_uid, rest) = word(rest)?;
    let (_gid, rest) = word(rest)?;
    let (size, mut rest) = word(rest)?;
    // Devices print "major, minor" instead of the size.
    if size.ends_with(b",") {
        rest = word(rest)?.1;
    }
    let size = std::str::from_utf8(size).ok()?.parse::<u64>().ok();
    let (modified, rest) = modified(rest)?;
    let rest = rest.strip_prefix(b" ")?;
    let kind = match kind {
        b'd' => EntryKind::Folder,
        b'-' => EntryKind::File,
        b'l' => EntryKind::Link,
        _ => EntryKind::Other,
    };
    let (name, target) = if kind == EntryKind::Link {
        linked(rest, size)
    } else {
        (rest, None)
    };
    Some(Entry {
        name: String::from_utf8_lossy(name).into_owned(),
        kind,
        size: if kind == EntryKind::File { size } else { None },
        modified,
        target: target.map(|target| String::from_utf8_lossy(target).into_owned()),
        exact: std::str::from_utf8(name).is_ok(),
    })
}

/// Splits "name -> target". Both the name and the target can contain ->, so choose the position
/// that matches the target's length (the link size). If none matches, split at the first ->.
fn linked(text: &[u8], size: Option<u64>) -> (&[u8], Option<&[u8]>) {
    const ARROW: &[u8] = b" -> ";
    let split = |at: usize| (&text[..at], Some(&text[at + ARROW.len()..]));
    if let Some(at) = size
        .and_then(|size| {
            text.len()
                .checked_sub(usize::try_from(size).ok()? + ARROW.len())
        })
        .filter(|&at| text[at..].starts_with(ARROW))
    {
        return split(at);
    }
    match text.windows(ARROW.len()).position(|part| part == ARROW) {
        Some(at) => split(at),
        None => (text, None),
    }
}

/// The time and what follows it. Reads "Dec 22 10:11", "Dec 22  2025", "2025-12-22 10:11" and the ?
/// of entries that could not be read.
fn modified(text: &[u8]) -> Option<(Option<String>, &[u8])> {
    const MONTHS: [&[u8]; 12] = [
        b"Jan", b"Feb", b"Mar", b"Apr", b"May", b"Jun", b"Jul", b"Aug", b"Sep", b"Oct", b"Nov",
        b"Dec",
    ];
    let digits = |word: &[u8]| word.iter().all(u8::is_ascii_digit);
    let clock = |word: &[u8]| word.len() >= 5 && word[2] == b':' && digits(&word[..2]);
    let join = |parts: &[&[u8]]| {
        Some(
            parts
                .iter()
                .map(|part| String::from_utf8_lossy(part))
                .collect::<Vec<_>>()
                .join(" "),
        )
    };
    let (first, rest) = word(text)?;
    if first == b"?" {
        return Some((None, rest));
    }
    let (second, rest) = word(rest)?;
    if first.len() == 10 && first[4] == b'-' && first[7] == b'-' && clock(second) {
        return Some((join(&[first, second]), rest));
    }
    let (third, rest) = word(rest)?;
    let day = second.len() <= 2 && digits(second);
    let year = third.len() == 4 && digits(third);
    (MONTHS.contains(&first) && day && (year || clock(third)))
        .then(|| (join(&[first, second, third]), rest))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn a_connection_lost_midway_fails_without_waiting_for_a_timeout() {
        let pods = crate::transfer::tests::dropping_pods().await;
        let listing = list(&pods, "web", "app", "/data");
        let soon = std::time::Duration::from_secs(5);
        let listed = tokio::time::timeout(soon, listing).await.unwrap();
        assert_eq!(listed, Err(UNREPORTED.to_owned()));
    }

    fn listed(output: &[u8]) -> Vec<Entry> {
        records(output).expect("output in a readable format").0
    }

    fn item(name: &str, kind: EntryKind, size: Option<u64>, modified: &str) -> Entry {
        Entry {
            name: name.to_owned(),
            kind,
            size,
            modified: Some(modified.to_owned()),
            target: None,
            exact: true,
        }
    }

    fn output(stdout: &[u8], stderr: &str, status: Option<Status>) -> Output {
        Output {
            stdout: stdout.to_vec(),
            cut: false,
            stderr: stderr.to_owned(),
            status,
        }
    }

    fn success() -> Option<Status> {
        Some(Status {
            status: Some("Success".to_owned()),
            ..Status::default()
        })
    }

    fn failure(message: &str) -> Option<Status> {
        Some(Status {
            status: Some("Failure".to_owned()),
            message: Some(message.to_owned()),
            ..Status::default()
        })
    }

    #[test]
    fn reads_folders_files_and_links() {
        let found = listed(
            b"total 12\n\
              1048 drwxr-xr-x    2 0        0             4096 Dec 22 10:11 conf.d\n\
              1049 -rw-r--r--    1 1000     1000            12 Dec 22  2025 app log.txt\n\
              1050 lrwxrwxrwx    1 0        0                8 Dec 22 10:11 current -> releases\n",
        );
        assert_eq!(
            found,
            [
                item("conf.d", EntryKind::Folder, None, "Dec 22 10:11"),
                item("app log.txt", EntryKind::File, Some(12), "Dec 22 2025"),
                Entry {
                    target: Some("releases".to_owned()),
                    ..item("current", EntryKind::Link, None, "Dec 22 10:11")
                },
            ]
        );
    }

    #[test]
    fn reads_year_month_day_times_and_trailing_permission_marks() {
        let found = listed(
            b"total 0\n\
              7 drwxr-xr-x. 2 0 0 6 2025-12-22 10:11 selinux\n\
              8 -rw-rw-r--+ 1 0 0 3 2025-12-22 10:11 acl\n\
              9 -rw-r--r--@ 1 0 0 3 2025-12-22 10:11 xattr\n",
        );
        assert_eq!(
            found
                .iter()
                .map(|entry| entry.name.as_str())
                .collect::<Vec<_>>(),
            ["selinux", "acl", "xattr"]
        );
        assert_eq!(found[0].modified.as_deref(), Some("2025-12-22 10:11"));
    }

    #[test]
    fn makes_names_with_newlines_and_spaces_a_single_entry() {
        let found = listed(
            b"total 0\n\
              7 -rw-r--r-- 1 0 0 3 Dec 22 10:11  two  spaces \n\
              8 -rw-r--r-- 1 0 0 3 Dec 22 10:11 first\n\
              \n\
              second line\n\
              9 -rw-r--r-- 1 0 0 3 Dec 22 10:11 last\n",
        );
        assert_eq!(
            found
                .iter()
                .map(|entry| entry.name.as_str())
                .collect::<Vec<_>>(),
            [" two  spaces ", "first\n\nsecond line", "last"]
        );
    }

    #[test]
    fn splits_a_link_name_containing_an_arrow_by_the_target_length() {
        let found = listed(b"7 lrwxrwxrwx 1 0 0 3 Dec 22 10:11 a -> b -> c/d\n");
        assert_eq!(found[0].name, "a -> b");
        assert_eq!(found[0].target.as_deref(), Some("c/d"));
        // When the size cannot be read, split at the first arrow.
        let unknown = listed(b"? l????????? ? ? ? ? ? a -> b\n");
        assert_eq!(unknown[0].name, "a");
    }

    #[test]
    fn devices_and_entries_with_unreadable_attributes_still_show_names() {
        let found = listed(
            b"total 0\n\
              5 crw-rw-rw- 1 0 0 1, 3 Dec 22 10:11 null\n\
              6 brw-rw---- 1 0 6 8,   0 Dec 22 10:11 sda\n\
              ? d????????? ? ? ? ?            ? secret\n",
        );
        assert_eq!(
            found,
            [
                item("null", EntryKind::Other, None, "Dec 22 10:11"),
                item("sda", EntryKind::Other, None, "Dec 22 10:11"),
                Entry {
                    modified: None,
                    ..item("secret", EntryKind::Folder, None, "")
                },
            ]
        );
    }

    #[test]
    fn marks_a_non_utf8_name_as_not_the_original() {
        let found = listed(b"7 -rw-r--r-- 1 0 0 3 Dec 22 10:11 caf\xe9\n");
        assert_eq!(found[0].name, "caf\u{fffd}");
        assert!(!found[0].exact);
    }

    #[test]
    fn switches_to_names_only_for_an_unreadable_time_format() {
        let unread = output(
            "7 -rw-r--r-- 1 0 0 3 12月 22 10:11 log\n".as_bytes(),
            "",
            success(),
        );
        assert_eq!(unread.folder(records), Ok(None));
        let plain = output(b"conf.d/\nlog\n", "", success());
        let Ok(Some(Folder::Listed {
            entries,
            names_only,
            ..
        })) = plain.folder(names)
        else {
            panic!("names alone are readable")
        };
        assert!(names_only);
        assert_eq!(entries[0].kind, EntryKind::Folder);
        assert_eq!(entries[1].name, "log");
        // A rejected option also switches to the names-only reading.
        let rejected = output(b"", "ls: invalid option -- 'i'", failure("exit code 1"));
        assert_eq!(rejected.folder(records), Ok(None));
    }

    #[test]
    fn tells_an_empty_folder_from_one_that_cannot_be_opened() {
        assert_eq!(
            output(b"total 0\n", "", success()).folder(records),
            Ok(Some(Folder::Listed {
                entries: Vec::new(),
                truncated: false,
                names_only: false,
                note: None,
            }))
        );
        assert_eq!(
            output(b"", "ls: /root/: Permission denied", failure("exit code 1")).folder(records),
            Err("ls: /root/: Permission denied".to_owned())
        );
        assert!(output(b"total 0\n", "", None).folder(records).is_err());
    }

    #[test]
    fn when_part_cannot_be_read_returns_what_was_read_and_the_reason() {
        let partly = output(
            b"total 0\n? -????????? ? ? ? ? ? hidden\n",
            "ls: cannot access '/x/hidden': Permission denied",
            failure("exit code 1"),
        );
        let Ok(Some(Folder::Listed { entries, note, .. })) = partly.folder(records) else {
            panic!("returns what was read")
        };
        assert_eq!(entries.len(), 1);
        assert_eq!(
            note.as_deref(),
            Some("ls: cannot access '/x/hidden': Permission denied")
        );
    }

    #[test]
    fn identifies_things_that_are_not_folders() {
        for stderr in [
            "ls: /etc/app.conf/: Not a directory",
            "ls: cannot access '/etc/app.conf/': Not a directory",
        ] {
            let file = output(b"", stderr, failure("command terminated with exit code 1"));
            assert_eq!(file.folder(records), Ok(Some(Folder::NotDirectory)));
        }
    }

    #[test]
    fn identifies_a_container_without_ls() {
        let missing = output(
            b"",
            "",
            failure("exec: \"ls\": executable file not found in $PATH: unknown"),
        );
        assert_eq!(missing.folder(records), Ok(Some(Folder::NoLs)));
    }

    #[test]
    fn does_not_show_entries_over_the_limit_or_a_line_cut_off_partway() {
        let line = |at: usize| format!("{at} -rw-r--r-- 1 0 0 3 Dec 22 10:11 file-{at}\n");
        let many = (0..=MAX_ENTRIES).map(line).collect::<String>();
        let Ok(Some(Folder::Listed {
            entries, truncated, ..
        })) = output(many.as_bytes(), "", success()).folder(records)
        else {
            panic!("readable up to the limit")
        };
        assert_eq!((entries.len(), truncated), (MAX_ENTRIES, true));

        let mut broken = output(
            format!("{}2 -rw-r--r-- 1 0 0 3 Dec 22 10:11 fil", line(1)).as_bytes(),
            "",
            None,
        );
        broken.cut = true;
        let Ok(Some(Folder::Listed {
            entries, truncated, ..
        })) = broken.folder(records)
        else {
            panic!("readable up to where it is cut off")
        };
        assert_eq!((entries.len(), truncated), (1, true));
    }
}
