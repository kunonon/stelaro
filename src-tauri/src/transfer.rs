//! File transfer with Pods (kubectl cp). Sends and receives as an archive using tar inside the
//! container.
//! The local archive is created and extracted with the tar crate.
//! Upload changes the inside of the container, so the caller passes a Client for writing (not
//! obtainable while read-only).

use std::fs::{self, File};
use std::io::{self, BufReader, BufWriter, Read, Write};
use std::path::{Component, Path, PathBuf};
use std::sync::Arc;
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::{Duration, Instant};

use k8s_openapi::api::core::v1::Pod;
use k8s_openapi::apimachinery::pkg::apis::meta::v1::Status;
use kube::api::{Api, AttachParams};
use serde::{Deserialize, Serialize};
use tar::EntryType;
use tokio::io::{AsyncRead, AsyncReadExt, AsyncWrite, AsyncWriteExt};

use crate::cluster::within;
use crate::operations::{CANCELLED, OperationKind, OperationLog, Purpose, acting};

/// Notices sent to the UI.
#[derive(Serialize, Clone, Debug, PartialEq)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum TransferEvent {
    /// The number of bytes sent (received). total is attached only when known (when sending).
    Progress { bytes: u64, total: Option<u64> },
    /// The number of files done when writing out logs. Unread ones are counted too.
    Files { done: usize },
    /// Finished. On failure the reason is attached, on success the location where it was placed.
    /// warning is attached when it succeeded but there is something to tell the user (some items
    /// were skipped while receiving and so on).
    End {
        error: Option<String>,
        path: Option<String>,
        warning: Option<String>,
    },
    /// The user canceled (including closing the tab or connection). It is not a failure, so its
    /// shape is separate from End.
    Cancelled,
}

/// The interval for reporting progress. Reports when this much has progressed or this much time has
/// passed.
const PROGRESS_BYTES: u64 = 256 * 1024;
const PROGRESS_INTERVAL: Duration = Duration::from_millis(100);
/// The length of tar's stderr kept as the failure reason. Anything beyond is read and discarded.
const STDERR_LIMIT: usize = 16 * 1024;
/// Upper limit on the ls output read by the check for same names. A normal answer is only the paths
/// passed in the exec URL, which is shorter than 64 KiB.
const CHECK_LIMIT: usize = 1024 * 1024;
/// The size read or written at once. kube's exec pipes are made the same size (the default is 1
/// KiB).
/// stdout can be read at once up to the size of the arriving frame. stdin is sent split into 4 KiB
/// pieces inside kube.
pub(crate) const CHUNK: usize = 64 * 1024;

/// Pairs the files and directories to send with their names in the archive (the last part of the
/// path).
pub fn upload_entries(sources: &[String]) -> Result<Vec<(String, PathBuf)>, String> {
    if sources.is_empty() {
        return Err("choose files or folders to upload".to_owned());
    }
    let mut entries: Vec<(String, PathBuf)> = Vec::new();
    for source in sources {
        let path = PathBuf::from(source);
        if fs::metadata(&path).is_err() {
            return Err(format!("{source} does not exist"));
        }
        let name = path
            .file_name()
            .and_then(|name| name.to_str())
            .ok_or_else(|| format!("cannot upload {source}"))?
            .to_owned();
        if entries.iter().any(|(taken, _)| *taken == name) {
            return Err(format!(
                "more than one of the chosen items is named {name}; upload them separately"
            ));
        }
        entries.push((name, path));
    }
    Ok(entries)
}

/// Splits the path to receive (inside the container) into the directory passed to tar's -C and the
/// last part (as with kubectl cp, a path without / is treated as relative to the working
/// directory).
pub fn download_source(source: &str) -> Result<(String, String), String> {
    let trimmed = source.trim_end_matches('/');
    if source.is_empty() {
        return Err("enter the path of a file or folder in the container".to_owned());
    }
    if trimmed.is_empty() {
        return Err("cannot download the root directory".to_owned());
    }
    let (parent, base) = match trimmed.rfind('/') {
        Some(0) => ("/", &trimmed[1..]),
        Some(index) => (&trimmed[..index], &trimmed[index + 1..]),
        None => (".", trimmed),
    };
    // . and .. do not work as the name of the destination. A name containing separators (\ on
    // Windows) would also change the destination.
    let single = Path::new(base).components().collect::<Vec<_>>();
    if !matches!(single.as_slice(), [Component::Normal(_)]) {
        return Err(format!(
            "cannot download {source}; give the path of the file or folder itself"
        ));
    }
    Ok((parent.to_owned(), base.to_owned()))
}

/// Whether this is the name of a single file or folder (not . or .., no separators, not empty).
pub(crate) fn is_file_name(name: &str) -> bool {
    matches!(
        Path::new(name).components().collect::<Vec<_>>().as_slice(),
        [Component::Normal(only)] if *only == name
    )
}

/// Where the received item is placed (destination/base). Nothing is overwritten, so it is rejected
/// if it already exists.
pub fn download_target(destination: &str, base: &str) -> Result<PathBuf, String> {
    let directory = Path::new(destination);
    if !directory.is_dir() {
        return Err(format!("{destination} is not a folder"));
    }
    let target = directory.join(base);
    if target.symlink_metadata().is_ok() {
        return Err(format!("{} already exists", target.display()));
    }
    Ok(target)
}

/// Dropping it removes the working files and directories, so that they are removed even when the
/// transfer is aborted (when the task is dropped).
/// The second is the record of that location (Workspace::record_download). It is kept in the same
/// value so that it remains while the extracting thread holds it, and it is removed after the
/// working items have been removed.
pub struct Scratch(pub PathBuf, Option<PathBuf>);

impl Scratch {
    pub fn new(path: PathBuf) -> Self {
        Self(path, None)
    }
}

impl Drop for Scratch {
    fn drop(&mut self) {
        if remove(&self.0)
            && let Some(record) = &self.1
        {
            let _ = fs::remove_file(record);
        }
    }
}

/// Removes the file or directory and returns whether it disappeared.
/// Directories downloaded without write permission keep their contents from being removed, so when
/// removing fails, the owner is given access to the directories inside and it is tried once more.
fn remove(path: &Path) -> bool {
    let removed = fs::remove_dir_all(path).or_else(|_| fs::remove_file(path));
    if removed.is_err() {
        open_directories(path);
        let _ = fs::remove_dir_all(path);
    }
    path.symlink_metadata().is_err()
}

/// Gives the owner rwx on path and the directories under it. Links are neither followed nor
/// changed, so nothing outside is affected.
#[cfg(unix)]
fn open_directories(path: &Path) {
    use std::os::unix::fs::PermissionsExt;

    let Ok(found) = path.symlink_metadata() else {
        return;
    };
    if !found.is_dir() {
        return;
    }
    let mode = found.permissions().mode() | 0o700;
    // Before reading, since a directory without read permission cannot be listed.
    let _ = fs::set_permissions(path, fs::Permissions::from_mode(mode));
    for entry in fs::read_dir(path).into_iter().flatten().flatten() {
        open_directories(&entry.path());
    }
}

#[cfg(not(unix))]
fn open_directories(_: &Path) {}

/// The name prefix of download working directories. Restricts what is deleted from records to names
/// with this prefix.
const DOWNLOAD_PREFIX: &str = ".stelaro-download-";

/// The working area of this process. It holds the archive to send and records the location of the
/// download working directory (created at the download destination).
/// The archive to send contains all the contents of the selected files, so it is not put in the
/// shared temporary directory; instead a directory with an unguessable name, readable only by the
/// user (0700 on Unix), is created under the app's location.
/// It holds a `<name>.lock` lock while running. What remains after a forced kill and the like has
/// lost its lock by the next start and can be removed.
pub struct Workspace {
    directory: PathBuf,
    _lock: File,
}

impl Workspace {
    /// Cleans up leftovers of processes that ran before, then creates under parent.
    pub fn open(parent: &Path) -> io::Result<Self> {
        fs::create_dir_all(parent)?;
        reclaim(parent);
        let directory = parent.join(format!("{:016x}", unpredictable()));
        let lock_path = lock_of(&directory);
        let lock = File::create_new(&lock_path)?;
        // Take the lock before creating. The cleanup side looks at the directory and checks the
        // lock, so it does not remove one being created.
        if let Err(error) = lock.lock().and_then(|()| private_dir(&directory)) {
            // A lock file without a directory cannot be found by the cleanup side, so remove it
            // here.
            let _ = fs::remove_file(&lock_path);
            return Err(error);
        }
        Ok(Self {
            directory,
            _lock: lock,
        })
    }

    /// The path for the archive to send.
    pub fn upload_archive(&self, id: u64) -> PathBuf {
        self.directory.join(format!("upload-{id}.tar"))
    }

    /// Records the location of the download working directory and returns a Scratch that removes
    /// both the working directory and the record.
    /// The record remains until the working directory has been removed, and working directories
    /// with remaining records are removed at exit and at the next start.
    /// Failing to write the record does not stop the download (as when there is no working area,
    /// cleanup is left to Scratch alone).
    pub fn record_download(&self, id: u64, scratch: PathBuf) -> Scratch {
        let record = self.directory.join(format!("download-{id}"));
        let written = fs::write(&record, scratch.to_string_lossy().as_bytes()).is_ok();
        Scratch(scratch, written.then_some(record))
    }

    /// Removes the working items at exit. What could not be removed is left with the lock and
    /// removed at the next start.
    pub fn discard(&self) {
        if discard(&self.directory) {
            let _ = fs::remove_file(lock_of(&self.directory));
        }
    }
}

/// The lock file of the working area (`<name>.lock`).
fn lock_of(directory: &Path) -> PathBuf {
    let mut path = directory.as_os_str().to_owned();
    path.push(".lock");
    PathBuf::from(path)
}

/// The path of the download working directory. Created hidden with an unguessable name in the same
/// place as the destination (so that the result can be moved with rename).
pub fn download_scratch(destination: &str) -> PathBuf {
    Path::new(destination).join(format!("{DOWNLOAD_PREFIX}{:016x}", unpredictable()))
}

/// Removes the working areas of finished processes (whose lock can be taken).
fn reclaim(parent: &Path) {
    let Ok(entries) = fs::read_dir(parent) else {
        return;
    };
    for entry in entries.flatten() {
        let directory = entry.path();
        if !directory.is_dir() {
            continue;
        }
        let lock_path = lock_of(&directory);
        let Ok(lock) = File::open(&lock_path) else {
            continue;
        };
        if lock.try_lock().is_ok() && discard(&directory) {
            drop(lock);
            let _ = fs::remove_file(&lock_path);
        }
    }
}

/// Removes the download working directory in the record and the working area, and returns whether
/// the area disappeared.
/// If the working directory could not be fully removed (for example while the extracting thread is
/// still writing), the record and area are kept.
fn discard(directory: &Path) -> bool {
    if let Ok(entries) = fs::read_dir(directory) {
        for entry in entries.flatten() {
            let path = entry.path();
            if entry.file_name().to_string_lossy().starts_with("download-")
                && let Ok(recorded) = fs::read_to_string(&path)
            {
                let scratch = PathBuf::from(recorded);
                // Names that are not working names are not removed even if recorded.
                let ours = scratch
                    .file_name()
                    .is_some_and(|name| name.to_string_lossy().starts_with(DOWNLOAD_PREFIX));
                if ours && !remove(&scratch) {
                    continue;
                }
            }
            remove(&path);
        }
    }
    let _ = fs::remove_dir(directory);
    directory.symlink_metadata().is_err()
}

/// An unguessable value. The standard library hash keys are derived from OS randomness and change
/// every time they are created.
pub(crate) fn unpredictable() -> u64 {
    use std::hash::{BuildHasher, Hasher};
    std::hash::RandomState::new().build_hasher().finish()
}

/// Creates a directory only the user can use. Fails if it already exists.
pub(crate) fn private_dir(path: &Path) -> io::Result<()> {
    let mut builder = fs::DirBuilder::new();
    #[cfg(unix)]
    std::os::unix::fs::DirBuilderExt::mode(&mut builder, 0o700);
    builder.create(path)
}

/// Fails reads and writes once aborted, to stop blocking work that cannot be stopped (archive
/// creation and extraction).
struct Cancellable<T> {
    inner: T,
    cancelled: Arc<AtomicBool>,
}

impl<T> Cancellable<T> {
    fn check(&self) -> io::Result<()> {
        if self.cancelled.load(Ordering::SeqCst) {
            Err(io::Error::other("cancelled"))
        } else {
            Ok(())
        }
    }
}

impl<T: Read> Read for Cancellable<T> {
    fn read(&mut self, buffer: &mut [u8]) -> io::Result<usize> {
        self.check()?;
        self.inner.read(buffer)
    }
}

// The only thing written is the archive to send (a local copy). A write failure is reported
// separately from failing to read the original files.
impl<T: Write> Write for Cancellable<T> {
    fn write(&mut self, data: &[u8]) -> io::Result<usize> {
        self.check()?;
        self.inner.write(data).map_err(upload_unwritable)
    }

    fn flush(&mut self) -> io::Result<()> {
        self.inner.flush().map_err(upload_unwritable)
    }
}

/// A mark that says it could not be written locally. Its content is the text shown in the UI as is.
/// It separates the failure text from that of failing to read the original files or of a corrupted
/// received archive.
#[derive(Debug)]
struct Unwritable(String);

impl std::fmt::Display for Unwritable {
    fn fmt(&self, formatter: &mut std::fmt::Formatter) -> std::fmt::Result {
        formatter.write_str(&self.0)
    }
}

impl std::error::Error for Unwritable {}

/// If error carries the Unwritable mark, returns its text.
fn unwritable_message(error: &io::Error) -> Option<String> {
    error
        .get_ref()
        .and_then(|inner| inner.downcast_ref::<Unwritable>())
        .map(|unwritable| unwritable.0.clone())
}

/// The archive to send could not be written to the app's cache location.
fn upload_unwritable(error: io::Error) -> io::Error {
    io::Error::new(
        error.kind(),
        Unwritable(format!(
            "failed to prepare the upload in the app cache folder: {error}"
        )),
    )
}

/// Builds the archive of what is to be sent. Directories are included with their contents.
/// Symbolic links inside are not followed and are included as links (same as kubectl cp, so that
/// looping links do not make it never finish).
fn build_archive(
    entries: &[(String, PathBuf)],
    archive: &Path,
    cancelled: Arc<AtomicBool>,
) -> io::Result<()> {
    // It is a copy of the selected files, so make it readable only by the user regardless of the
    // original permissions.
    let mut options = fs::OpenOptions::new();
    options.write(true).create_new(true);
    #[cfg(unix)]
    std::os::unix::fs::OpenOptionsExt::mode(&mut options, 0o600);
    let file = options.open(archive).map_err(upload_unwritable)?;
    let mut builder = tar::Builder::new(Cancellable {
        inner: BufWriter::new(file),
        cancelled,
    });
    builder.follow_symlinks(false);
    // Sparse files are included in the normal form too. BusyBox tar cannot read GNU sparse format.
    builder.sparse(false);
    for (name, path) in entries {
        if fs::metadata(path)?.is_dir() {
            builder.append_dir_all(name, path)?;
        } else {
            // If the selected item is a link, send the contents of its target.
            builder.append_file(name, &mut File::open(path)?)?;
        }
    }
    builder.into_inner()?.flush()
}

/// Whether the path in the archive is under base. Absolute paths and paths containing .. are not
/// allowed.
fn under_base(path: &Path, base: &str) -> bool {
    let mut parts = path.components().filter(|part| *part != Component::CurDir);
    parts.next() == Some(Component::Normal(base.as_ref()))
        && parts.all(|part| matches!(part, Component::Normal(_)))
}

/// Whether the symbolic link target points only below the directory containing the link.
/// Targets that are absolute or contain .. can point outside the extraction location, so they are
/// not created.
fn points_down(link: &Path) -> bool {
    link.components()
        .all(|part| matches!(part, Component::Normal(_) | Component::CurDir))
        && link
            .components()
            .any(|part| matches!(part, Component::Normal(_)))
}

/// The number of skipped items named in the warning. Limited to the first this many so that the
/// warning does not get too long even for folders with many links, such as /etc.
const SKIPPED_NAMES: usize = 5;

/// What was not created during extraction.
#[derive(Default, Debug, PartialEq)]
struct Extracted {
    /// The link target when the item being extracted is itself a symbolic link.
    base_link: Option<PathBuf>,
    /// The number of skipped symbolic links.
    links: usize,
    /// The number of skipped special files (devices, FIFOs and so on).
    special: usize,
    /// The names in the archive of the skipped items. Only the first SKIPPED_NAMES.
    names: Vec<String>,
    /// The number skipped because they could not be created locally due to their names.
    unwritable: usize,
    /// The "name (reason)" of items skipped because they could not be created. Only the first
    /// SKIPPED_NAMES.
    unwritable_names: Vec<String>,
}

/// Joins names with , and appends ", and N more" for those not listed.
fn listed(names: &[String], count: usize) -> String {
    let mut text = names.join(", ");
    let more = count - names.len();
    if more > 0 {
        text.push_str(&format!(", and {more} more"));
    }
    text
}

/// Makes a name from the container suitable for text shown in the UI. The container side can choose
/// names, so control characters and the like are turned into \u{..} and long names are cut, so that
/// they cannot pose as another line with a newline or disguise the order with characters that
/// change text direction.
fn shown(name: &str) -> String {
    const MAX_CHARS: usize = 200;
    let mut text = String::new();
    for (count, character) in name.chars().enumerate() {
        if count == MAX_CHARS {
            text.push('…');
            break;
        }
        let hidden = character.is_control()
            || matches!(character, '\u{200e}' | '\u{200f}' | '\u{202a}'..='\u{202e}' | '\u{2066}'..='\u{2069}');
        if hidden {
            text.extend(character.escape_unicode());
        } else {
            text.push(character);
        }
    }
    text
}

impl Extracted {
    fn skip(&mut self, path: &Path, link: bool) {
        if link {
            self.links += 1;
        } else {
            self.special += 1;
        }
        if self.names.len() < SKIPPED_NAMES {
            self.names.push(shown(&path.display().to_string()));
        }
    }

    fn skip_unwritable(&mut self, path: &Path, reason: &str) {
        self.unwritable += 1;
        if self.unwritable_names.len() < SKIPPED_NAMES {
            self.unwritable_names
                .push(format!("{} ({reason})", shown(&path.display().to_string())));
        }
    }

    /// The text reporting what was skipped. The line for links and special files and the line for
    /// items that could not be created are separate.
    /// None if nothing was skipped.
    fn warning(&self) -> Option<String> {
        let unwritable = match self.unwritable {
            0 => None,
            1 => Some("1 item".to_owned()),
            count => Some(format!("{count} items")),
        }
        .map(|items| {
            format!(
                "Could not create {items} on this computer: {}",
                listed(&self.unwritable_names, self.unwritable)
            )
        });
        let lines = [self.skipped_warning(), unwritable]
            .into_iter()
            .flatten()
            .collect::<Vec<_>>();
        (!lines.is_empty()).then(|| lines.join("\n"))
    }

    /// The text reporting skipped links and special files. None if there are none.
    fn skipped_warning(&self) -> Option<String> {
        let count = |count: usize, one: &str, many: &str| match count {
            0 => None,
            1 => Some(format!("1 {one}")),
            _ => Some(format!("{count} {many}")),
        };
        // As in extract, all links are skipped on Windows.
        let links = if cfg!(windows) {
            count(self.links, "symbolic link", "symbolic links")
        } else {
            count(
                self.links,
                "symbolic link that points outside the folder",
                "symbolic links that point outside the folder",
            )
        };
        let special = count(self.special, "special file", "special files");
        let kinds = [links, special].into_iter().flatten().collect::<Vec<_>>();
        if kinds.is_empty() {
            return None;
        }
        Some(format!(
            "Skipped {}: {}",
            kinds.join(" and "),
            listed(&self.names, self.links + self.special)
        ))
    }
}

/// Turns the archive name and reason of an item that could not be created locally into text shown
/// in the UI as is.
/// The tar crate message holds only the working directory path and no reason, so the reason is
/// built from the kind of the OS error and the OS error wrapped deeper inside.
fn cannot_create(path: &Path, error: io::Error) -> io::Error {
    // A failure with no OS error and no determined kind is not a failure to create locally. The tar
    // crate returns this when it could not read the contents up to the size written in the header
    // (the archive was cut short).
    if error.kind() == io::ErrorKind::Other && os_code(&error).is_none() {
        return io::Error::other(format!(
            "the archive is incomplete or damaged at {}",
            shown(&path.display().to_string())
        ));
    }
    let reason = create_reason(&error);
    io::Error::new(
        error.kind(),
        Unwritable(format!(
            "cannot create {} on this computer: {reason}",
            shown(&path.display().to_string())
        )),
    )
}

/// Whether a failure returned by cannot_create means it could not be created locally because of its
/// name (the same name already exists, contains characters not allowed in names, or too long).
/// If so, only that item is skipped and extraction continues. No space, no permission, a corrupted
/// archive and the like fail the whole thing.
fn unnameable(error: &io::Error) -> bool {
    unwritable_message(error).is_some()
        && matches!(
            error.kind(),
            io::ErrorKind::AlreadyExists | io::ErrorKind::InvalidFilename
        )
}

/// If the innermost error is an OS error, its number. The tar crate wraps OS errors in its own
/// errors.
fn os_code(error: &io::Error) -> Option<i32> {
    let mut cause: &(dyn std::error::Error + 'static) = error;
    while let Some(inner) = cause.source() {
        cause = inner;
    }
    cause
        .downcast_ref::<io::Error>()
        .and_then(io::Error::raw_os_error)
}

/// The reason it could not be created. Those identifiable by kind become plain text; others use the
/// OS error text.
fn create_reason(error: &io::Error) -> String {
    // The tar crate wraps OS errors in its own errors. The innermost one is the OS reason.
    let mut cause: &(dyn std::error::Error + 'static) = error;
    while let Some(inner) = cause.source() {
        cause = inner;
    }
    let code = cause
        .downcast_ref::<io::Error>()
        .and_then(io::Error::raw_os_error);
    match (error.kind(), code) {
        // On case-insensitive macOS and Windows, README and readme are the same name.
        // Even on case-sensitive Linux, a corrupted archive with the same name twice ends up here.
        (io::ErrorKind::AlreadyExists, _) => SAME_NAME.to_owned(),
        // ERROR_INVALID_NAME (123) on Windows: contains characters not allowed in names (such as
        // :).
        // The same kind also covers names that are too long, so the kind alone does not decide.
        (io::ErrorKind::InvalidFilename, Some(123)) => {
            "the name contains a character that is not allowed".to_owned()
        }
        _ if code.is_some() => cause.to_string(),
        // Those where the tar crate turned an OS error into text (a directory or link could not be
        // created) contain the working directory path, so they are not shown; only the kind is.
        (kind, _) => kind.to_string(),
    }
}

/// Extracts the archive received from the container under into. Everything inside should be under
/// base; otherwise it is rejected.
/// Only directories, files and links pointing inside base are created. Symbolic links that can
/// point outside (kubectl cp skips them all) and special files such as devices are skipped, and
/// their counts and names are kept in the return value. On Windows all symbolic links are skipped.
/// If the item being extracted is itself a symbolic link, it is not created and the link target is
/// returned. Owner and extended attributes are not restored, and nothing is overwritten.
fn extract(archive: impl Read, into: &Path, base: &str) -> io::Result<Extracted> {
    let mut archive = tar::Archive::new(archive);
    archive.set_overwrite(false);
    archive.set_preserve_ownerships(false);
    archive.set_unpack_xattrs(false);
    // The tar crate sets permissions without applying umask. This keeps what was world-writable in
    // the container from being left world-writable locally.
    archive.set_mask(0o022);
    // Directories are created last, so that contents can be placed first even in directories
    // without write permission (same as the tar crate's unpack).
    let mut directories = Vec::new();
    let mut extracted = Extracted::default();
    for entry in archive.entries()? {
        let mut entry = entry?;
        let path = entry.path()?.into_owned();
        if !under_base(&path, base) {
            return Err(io::Error::other(format!(
                "the archive from the container has an unexpected entry: {}",
                path.display()
            )));
        }
        let kind = entry.header().entry_type();
        // If the item being extracted itself (which may have ./ as in ./-logs) is a link, do not
        // create it, because placing just the link gives no contents.
        // The link target is a value the container returned, so it is not used for extraction and
        // only appears in the guidance text.
        let itself = path
            .components()
            .filter(|part| *part != Component::CurDir)
            .count()
            == 1;
        if itself && kind == EntryType::Symlink {
            extracted.base_link = entry.link_name()?.map(|link| link.into_owned());
            continue;
        }
        let keep = match kind {
            EntryType::Directory => {
                directories.push(entry);
                continue;
            }
            EntryType::Regular => true,
            // Creating links on Windows needs developer mode or administrator rights, and without
            // them the whole extraction fails.
            // The tar crate also creates links to directories as file links, which are unusable.
            EntryType::Symlink => {
                !cfg!(windows) && entry.link_name()?.is_some_and(|link| points_down(&link))
            }
            // The hard link target is another file in the archive.
            EntryType::Link => entry
                .link_name()?
                .is_some_and(|link| under_base(&link, base)),
            _ => false,
        };
        if !keep {
            extracted.skip(&path, kind == EntryType::Symlink);
            continue;
        }
        // unpack_in skips paths containing .. and returns false. They are rejected above, so
        // reaching here means a corrupted archive.
        if !unpack_or_skip(&mut entry, into, &path, itself, &mut extracted)? {
            return Err(io::Error::other(format!(
                "refused to extract {}",
                path.display()
            )));
        }
    }
    directories.sort_by(|a, b| b.path_bytes().cmp(&a.path_bytes()));
    for mut directory in directories {
        let path = directory.path()?.into_owned();
        let itself = path
            .components()
            .filter(|part| *part != Component::CurDir)
            .count()
            == 1;
        unpack_or_skip(&mut directory, into, &path, itself, &mut extracted)?;
    }
    Ok(extracted)
}

/// Creates one item under into. If it cannot be created because of its name, skips it, counts it in
/// extracted and returns true (reading moves on).
/// When the item being extracted itself cannot be created, skipping would leave nothing and fail
/// for an unclear reason, so the whole thing fails.
fn unpack_or_skip<R: Read>(
    entry: &mut tar::Entry<R>,
    into: &Path,
    path: &Path,
    itself: bool,
    extracted: &mut Extracted,
) -> io::Result<bool> {
    match entry.unpack_in(into) {
        Ok(unpacked) => Ok(unpacked),
        Err(error) => {
            // If a non-directory (a file or link of the same name) already exists where a parent
            // should be, what is inside cannot be created.
            // This is also a name collision, so skip them one by one as with collisions between
            // files.
            let blocked = blocked_by_non_directory(into, path);
            let reason = if blocked {
                SAME_NAME.to_owned()
            } else {
                create_reason(&error)
            };
            let error = cannot_create(path, error);
            if itself || !(blocked || unnameable(&error)) {
                return Err(error);
            }
            extracted.skip_unwritable(path, &reason);
            Ok(true)
        }
    }
}

/// Whether any parent name of path already exists under into as a non-directory (a file, a link to
/// a file or a dangling link).
/// Links to directories do not count, since things can be created under them.
/// The failure kind then differs by OS (NotADirectory on Linux and macOS, possibly NotFound on
/// Windows), so it is decided by looking inside the working directory rather than by kind. The
/// working directory is created anew each time, so what is there was made only from names in the
/// archive, and the collision cause is limited to archive names.
fn blocked_by_non_directory(into: &Path, path: &Path) -> bool {
    path.ancestors()
        .skip(1)
        .filter(|parent| !parent.as_os_str().is_empty())
        .any(|parent| {
            let parent = into.join(parent);
            parent.symlink_metadata().is_ok()
                && !parent.metadata().is_ok_and(|found| found.is_dir())
        })
}

/// The reason when it could not be created because an item with the same name already exists.
const SAME_NAME: &str = "an item with the same name already exists (names that differ only in upper and lower case may count as the same on this computer)";

/// The path of name under parent inside the container. Restores the parent passed to tar's -C to
/// the form the user types.
fn in_container(parent: &str, name: &str) -> String {
    match parent {
        "." => name.to_owned(),
        _ => format!("{}/{name}", parent.trim_end_matches('/')),
    }
}

/// Moves the extracted item to target. The return value is a notice about what could not be done
/// after moving.
/// Linux does not move a directory without write permission to another parent, so the owner is given
/// access only while moving. The mode is restored through a handle opened before the move, so that
/// it applies to the moved directory even if something else has taken its place at target.
#[cfg(unix)]
fn move_item(from: &Path, target: &Path) -> io::Result<Option<String>> {
    use std::os::unix::fs::PermissionsExt;

    let found = from.symlink_metadata()?;
    let mode = found.permissions().mode() & 0o7777;
    if !found.is_dir() || mode & 0o200 != 0 {
        fs::rename(from, target)?;
        return Ok(None);
    }
    fs::set_permissions(from, fs::Permissions::from_mode(mode | 0o700))?;
    let moved = File::open(from)?;
    fs::rename(from, target)?;
    let restored = moved.set_permissions(fs::Permissions::from_mode(mode));
    Ok(restored.err().map(|error| {
        format!(
            "Could not restore the permissions ({mode:03o}) of {}: {error}",
            target.display()
        )
    }))
}

#[cfg(not(unix))]
fn move_item(from: &Path, target: &Path) -> io::Result<Option<String>> {
    fs::rename(from, target).map(|()| None)
}

/// Joins the notice texts, one per line. None if there are none.
pub(crate) fn notices(texts: [Option<String>; 2]) -> Option<String> {
    texts
        .into_iter()
        .flatten()
        .reduce(|first, second| format!("{first}\n{second}"))
}

/// Extracts the received archive into a working directory and moves the result to target.
/// Extraction is inside the working directory, so a failure midway is cleaned up by removing the
/// working directory.
/// place receives the move operation and the notice text (files that changed while reading, skipped
/// items), decides whether to move and returns the result. The move operation returns a notice of its
/// own, which is known only after moving.
/// The caller passes it so that moving and reporting completion are one step and cannot disagree
/// with an abort.
/// changed is the text reporting files that changed while being read in the container. Notice texts
/// are one per line, joined with newlines.
fn extract_to(
    archive: &Path,
    scratch: &Path,
    (parent, base): (&str, &str),
    target: &Path,
    changed: Option<String>,
    cancelled: Arc<AtomicBool>,
    place: impl FnOnce(
        &dyn Fn() -> Result<Option<String>, String>,
        Option<String>,
    ) -> Result<(), String>,
) -> Result<(), String> {
    // Becoming unreadable because of an abort is also recorded as a cancellation. Wrapping it in a
    // failure message would look like a failure in the Operation Log.
    // When it could not be created locally, show that text as is.
    let failed = |error: io::Error| {
        if cancelled.load(Ordering::SeqCst) {
            CANCELLED.to_owned()
        } else {
            unwritable_message(&error)
                .unwrap_or_else(|| format!("failed to extract the download: {error}"))
        }
    };
    let into = scratch.join("out");
    fs::create_dir(&into).map_err(failed)?;
    let reader = Cancellable {
        inner: BufReader::new(File::open(archive).map_err(failed)?),
        cancelled: cancelled.clone(),
    };
    let skipped = extract(reader, &into, base).map_err(failed)?;
    if cancelled.load(Ordering::SeqCst) {
        return Err(CANCELLED.to_owned());
    }
    if let Some(link) = &skipped.base_link {
        let link = link.display().to_string();
        let resolved = if link.starts_with('/') {
            link
        } else {
            in_container(parent, &link)
        };
        return Err(format!(
            "{} is a symbolic link to {}; download that path instead",
            in_container(parent, base),
            shown(&resolved)
        ));
    }
    let extracted = into.join(base);
    if extracted.symlink_metadata().is_err() {
        // As in extract, all links are skipped on Windows.
        let skipped = if cfg!(windows) {
            "symbolic links"
        } else {
            "symbolic links that point outside of it"
        };
        return Err(format!(
            "nothing was downloaded from {base}; {skipped} and special files are skipped"
        ));
    }
    place(
        &|| {
            // If something with the same name appeared while receiving, do not overwrite it.
            if target.symlink_metadata().is_ok() {
                return Err(format!("{} already exists", target.display()));
            }
            move_item(&extracted, target).map_err(|error| {
                format!(
                    "failed to move the download to {}: {error}",
                    target.display()
                )
            })
        },
        notices([changed, skipped.warning()]),
    )
}

/// Reports progress, throttled.
pub(crate) struct Progress<'a> {
    report: &'a (dyn Fn(TransferEvent) + Sync),
    total: Option<u64>,
    bytes: u64,
    reported: u64,
    files: usize,
    at: Instant,
}

impl<'a> Progress<'a> {
    pub(crate) fn new(report: &'a (dyn Fn(TransferEvent) + Sync), total: Option<u64>) -> Self {
        Self {
            report,
            total,
            bytes: 0,
            reported: 0,
            files: 0,
            at: Instant::now(),
        }
    }

    pub(crate) fn add(&mut self, count: usize) {
        self.bytes += count as u64;
        if self.bytes - self.reported >= PROGRESS_BYTES || self.at.elapsed() >= PROGRESS_INTERVAL {
            self.flush();
        }
    }

    /// One file finished. The count is reported without throttling.
    pub(crate) fn file_done(&mut self) {
        self.files += 1;
        (self.report)(TransferEvent::Files { done: self.files });
    }

    pub(crate) fn flush(&mut self) {
        (self.report)(TransferEvent::Progress {
            bytes: self.bytes,
            total: self.total,
        });
        self.reported = self.bytes;
        self.at = Instant::now();
    }
}

/// Reads the output to the end and keeps only the first STDERR_LIMIT bytes. Without reading, the
/// kube side backs up and stops.
pub(crate) async fn read_capped(reader: Option<impl AsyncRead + Unpin>) -> Vec<u8> {
    let mut kept = Vec::new();
    let Some(mut reader) = reader else {
        return kept;
    };
    let mut buffer = vec![0; 8192];
    while let Ok(count) = reader.read(&mut buffer).await {
        if count == 0 {
            break;
        }
        let room = STDERR_LIMIT.saturating_sub(kept.len());
        kept.extend_from_slice(&buffer[..count.min(room)]);
    }
    kept
}

/// tar's stderr while receiving: the start, to show in the reason, and a count of GNU tar's "file
/// changed as we read it" lines.
#[derive(Default, Debug, PartialEq)]
struct DownloadStderr {
    /// The first STDERR_LIMIT bytes (same as read_capped).
    kept: Vec<u8>,
    /// The number of "tar: <name>: file changed as we read it" lines.
    changed: usize,
    /// The names on those lines. Only the first SKIPPED_NAMES.
    changed_names: Vec<String>,
    /// Whether there was a non-empty line that does not match that form.
    other: bool,
}

impl DownloadStderr {
    /// Counts one line. A line cut for being too long cannot be checked, so it is treated as not
    /// matching.
    fn line(&mut self, line: &[u8], too_long: bool) {
        let text = String::from_utf8_lossy(line);
        let text = text.trim();
        if text.is_empty() && !too_long {
            return;
        }
        let name = text
            .strip_prefix("tar: ")
            .and_then(|rest| rest.strip_suffix(": file changed as we read it"))
            .filter(|_| !too_long);
        match name {
            Some(name) => {
                self.changed += 1;
                if self.changed_names.len() < SKIPPED_NAMES {
                    self.changed_names.push(shown(name));
                }
            }
            None => self.other = true,
        }
    }
}

/// Reads tar's stderr while receiving to the end. So that it can be judged even with many changed
/// files, it counts line by line to the end instead of keeping just the start. Without reading, the
/// kube side backs up and stops.
async fn read_download_stderr(reader: Option<impl AsyncRead + Unpin>) -> DownloadStderr {
    let mut read = DownloadStderr::default();
    let Some(mut reader) = reader else {
        return read;
    };
    let mut line = Vec::new();
    let mut too_long = false;
    let mut buffer = vec![0; 8192];
    while let Ok(count) = reader.read(&mut buffer).await {
        if count == 0 {
            break;
        }
        let room = STDERR_LIMIT.saturating_sub(read.kept.len());
        read.kept.extend_from_slice(&buffer[..count.min(room)]);
        for &byte in &buffer[..count] {
            if byte == b'\n' {
                read.line(&line, too_long);
                line.clear();
                too_long = false;
            } else if line.len() < STDERR_LIMIT {
                line.push(byte);
            } else {
                too_long = true;
            }
        }
    }
    read.line(&line, too_long);
    read
}

/// While receiving, if tar ended only because "some files changed while reading", continues
/// extracting and returns a notice.
/// When files change while being read, GNU tar prints them one per line and exits with code 1.
/// Continues only when the exit code is 1 and every non-empty stderr line has that form. Otherwise
/// None (fails as before).
/// A different tar, a non-English locale or other mixed warnings fall on the failure side.
fn changed_files(status: Option<&Status>, stderr: &DownloadStderr) -> Option<String> {
    let status = status?;
    if status.status.as_deref() != Some("Failure")
        || exit_code(status) != Some("1")
        || stderr.other
        || stderr.changed == 0
    {
        return None;
    }
    let files = match stderr.changed {
        1 => "1 file changed while it was being read".to_owned(),
        count => format!("{count} files changed while they were being read"),
    };
    Some(format!(
        "{files} and may be incomplete: {}",
        listed(&stderr.changed_names, stderr.changed)
    ))
}

/// The reason when how the real tar ended did not arrive while sending. Only clusters where how the
/// empty archive ended did arrive (1.30 or later, which can send end of standard input) reach the
/// real run, so this happens when the connection is cut.
const UPLOAD_UNREPORTED: &str = "the cluster did not report whether tar succeeded, so the transfer may be incomplete (the connection may have dropped)";
/// The reason when how tar ended did not arrive in the pre-send check with an empty archive.
/// Clusters older than 1.30, which cannot send end of standard input, would not reveal the result
/// of the real send, so nothing is sent.
const UPLOAD_PRECHECK_UNREPORTED: &str = "the cluster did not report whether tar succeeded for a test upload, so nothing was uploaded (uploading needs Kubernetes 1.30 or later; a dropped connection looks the same)";
/// The reason when how tar ended did not arrive while receiving. End of standard input is not sent,
/// so the cluster version is irrelevant.
const DOWNLOAD_UNREPORTED: &str = "the connection to the cluster closed before tar reported its result, so the download may be incomplete";
/// The reason when how ls ended did not arrive while checking for the same names before sending.
const CHECK_UNREPORTED: &str =
    "the connection to the cluster closed before the check for items with the same names finished";

/// The exit code of the container command. It is in ExitCode of details.causes of how it ended.
pub(crate) fn exit_code(status: &Status) -> Option<&str> {
    status
        .details
        .as_ref()?
        .causes
        .as_ref()?
        .iter()
        .find(|cause| cause.reason.as_deref() == Some("ExitCode"))?
        .message
        .as_deref()
}

/// Whether the container lacked the command. It shows in the message text or in shell exit codes
/// 126 and 127.
pub(crate) fn command_missing(status: &Status) -> bool {
    status
        .message
        .as_deref()
        .is_some_and(|message| message.contains("not found in $PATH"))
        || matches!(exit_code(status), Some("126" | "127"))
}

/// Decides the result from how tar ended. If that did not arrive, does not say it went well and
/// uses unreported as the reason.
fn outcome(
    status: Option<Status>,
    stderr: &[u8],
    container: &str,
    unreported: &str,
) -> Result<(), String> {
    let stderr = String::from_utf8_lossy(stderr).trim().to_owned();
    let Some(status) = status else {
        let mut message = unreported.to_owned();
        if !stderr.is_empty() {
            message.push_str(&format!(": {stderr}"));
        }
        return Err(message);
    };
    if status.status.as_deref() == Some("Success") {
        return Ok(());
    }
    if command_missing(&status) {
        return Err(format!(
            "tar is not available in container {container}; file transfer needs tar in the container (kubectl cp needs it too)"
        ));
    }
    let message = status.message.unwrap_or_default();
    Err(if !stderr.is_empty() {
        stderr
    } else if !message.is_empty() {
        message
    } else {
        "tar failed in the container".to_owned()
    })
}

/// Decides the result of the pre-send check with an empty archive. If how it ended does not arrive,
/// the result of the real send would be unknown, so nothing is sent.
/// If it arrives, decides by how tar ended, as for the real run.
fn precheck(status: Option<Status>, stderr: &[u8], container: &str) -> Result<(), String> {
    if status.is_none() {
        return Err(UPLOAD_PRECHECK_UNREPORTED.to_owned());
    }
    outcome(status, stderr, container, UPLOAD_UNREPORTED)
}

/// What to do about the owner of files placed in the container. The user chooses when starting to
/// send.
#[derive(Deserialize, Clone, Copy, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub enum UploadOwner {
    /// Do not restore the owner (tar -o). With tar running as root, the owner of placed files
    /// becomes the user who ran tar.
    Container,
    /// Place with the uid and gid in the archive as is (same as kubectl cp). Effective only when
    /// tar runs as root.
    Archive,
}

/// The tar command that extracts in the container. As with kubectl cp, only portable short options
/// are used (-m: do not restore times).
/// -o means "do not restore the owner" in both GNU tar and busybox. The long form --no-same-owner
/// can be rejected by busybox.
fn untar_command(destination: &str, owner: UploadOwner) -> [&str; 5] {
    let flags = match owner {
        UploadOwner::Container => "-xmof",
        UploadOwner::Archive => "-xmf",
    };
    ["tar", flags, "-", "-C", destination]
}

/// Sends files and directories under destination (a directory) in the container.
/// Builds the archive in the local archive and streams it into the standard input of tar -x in the
/// container.
/// Changes may stop being allowed while the archive is built, so check with writable just before
/// sending to the real tar -x, and return its Err.
#[allow(clippy::too_many_arguments)]
pub async fn upload(
    pods: &Api<Pod>,
    pod: &str,
    container: &str,
    entries: Vec<(String, PathBuf)>,
    destination: &str,
    owner: UploadOwner,
    archive: Arc<Scratch>,
    log: Arc<OperationLog>,
    cancelled: Arc<AtomicBool>,
    report: &(dyn Fn(TransferEvent) + Sync),
    writable: impl Fn() -> Result<(), String>,
) -> Result<(), String> {
    // Check the destination first with an empty archive. If tar exits before reading all its input
    // (no destination), kube stalls unable to pass the input being sent and can no longer receive
    // how tar ended (it would wait until STALL_TIMEOUT).
    // An empty archive is small and does not stall. However, GNU tar does not check the -C location
    // when there are no contents, so it is not found here.
    // When how it ended does not arrive (clusters older than 1.30), fail without sending the real
    // one.
    // It does not depend on what is sent, so do it before building the archive locally, so that it
    // is known before a large folder has been bundled.
    let quiet = |_: TransferEvent| {};
    let (status, stderr) = untar(
        pods,
        pod,
        container,
        destination,
        owner,
        EMPTY_ARCHIVE.as_slice(),
        &mut Progress::new(&quiet, None),
    )
    .await?;
    precheck(status, &stderr, container)?;

    let sources = entries
        .iter()
        .map(|(_, path)| path.display().to_string())
        .collect::<Vec<_>>()
        .join(", ");
    let building = archive.clone();
    tokio::task::spawn_blocking(move || {
        let stopped = cancelled.clone();
        log.record_cancellable(OperationKind::File, None, "read", sources, &stopped, || {
            build_archive(&entries, &building.0, cancelled.clone()).map_err(|error| {
                // Becoming unwritable because of an abort is also recorded as a cancellation.
                // When the copy could not be written (no space and so on), use text that shows a
                // write failure so that the original files are not suspected.
                if cancelled.load(Ordering::SeqCst) {
                    CANCELLED.to_owned()
                } else {
                    unwritable_message(&error)
                        .unwrap_or_else(|| format!("failed to read the files to upload: {error}"))
                }
            })
        })
    })
    .await
    .map_err(|error| error.to_string())??;
    let file = tokio::fs::File::open(&archive.0)
        .await
        .map_err(|error| error.to_string())?;
    let total = file
        .metadata()
        .await
        .map_err(|error| error.to_string())?
        .len();

    writable()?;
    let (status, stderr) = acting(
        Purpose::Upload,
        untar(
            pods,
            pod,
            container,
            destination,
            owner,
            file,
            // The UI treats the first notice with total as the signal that the archive is ready. Do
            // not send with total None.
            &mut Progress::new(report, Some(total)),
        ),
    )
    .await?;
    outcome(status, &stderr, container, UPLOAD_UNREPORTED)
}

/// An empty archive (two zero-filled blocks marking the end).
const EMPTY_ARCHIVE: [u8; 1024] = [0; 1024];

/// Give up after this long with input still not received, or with how it ended not arriving after
/// sending, so as not to keep waiting when tar ended midway (no destination, disk full and so on).
pub(crate) const STALL_TIMEOUT: Duration = Duration::from_secs(30);

/// Streams archive into the standard input of tar -x in the container and has it extract under
/// destination. Returns how tar ended and its stderr.
async fn untar(
    pods: &Api<Pod>,
    pod: &str,
    container: &str,
    destination: &str,
    owner: UploadOwner,
    mut archive: impl AsyncRead + Unpin,
    progress: &mut Progress<'_>,
) -> Result<(Option<Status>, Vec<u8>), String> {
    let stalled = || {
        format!(
            "the container stopped receiving the upload for {} seconds; tar may have failed (check that {destination} exists in the container and that its disk is not full)",
            STALL_TIMEOUT.as_secs()
        )
    };
    // After sending is done, it is not that the container stopped receiving but that how tar ended
    // does not arrive.
    let unfinished = || {
        format!(
            "tar did not finish within {} seconds after the upload was sent; check that {destination} exists in the container and that its disk is not full (closing the input needs Kubernetes 1.30 or later)",
            STALL_TIMEOUT.as_secs()
        )
    };
    let params = AttachParams {
        container: Some(container.to_owned()),
        stdin: true,
        stdout: false,
        stderr: true,
        tty: false,
        max_stdin_buf_size: Some(CHUNK),
        ..AttachParams::default()
    };
    let mut process = within(pods.exec(pod, untar_command(destination, owner), &params)).await?;
    let mut stdin = process.stdin().ok_or("the container has no input")?;
    let stderr = process.stderr();
    let status = process
        .take_status()
        .ok_or("the status of tar is missing")?;
    let sending = async {
        let mut buffer = vec![0; CHUNK];
        loop {
            let count = archive
                .read(&mut buffer)
                .await
                .map_err(|error| error.to_string())?;
            if count == 0 {
                break;
            }
            match tokio::time::timeout(STALL_TIMEOUT, stdin.write_all(&buffer[..count])).await {
                Ok(Ok(())) => progress.add(count),
                // It cannot be written when tar exited first. The reason is given by how it ended.
                Ok(Err(_)) => return Ok(()),
                Err(_) => return Err(stalled()),
            }
        }
        progress.flush();
        // Send end of input (v5.channel.k8s.io). The receiving tar finishes extracting and exits.
        let _ = stdin.shutdown().await;
        Ok::<(), String>(())
    };
    let finished = async {
        tokio::pin!(status);
        tokio::select! {
            sent = sending => {
                sent?;
                tokio::time::timeout(STALL_TIMEOUT, status).await.map_err(|_| unfinished())
            }
            // tar exited before sending finished.
            early = &mut status => Ok(early),
        }
    };
    let reading = read_capped(stderr);
    tokio::pin!(finished, reading);
    // stderr must keep being read too, or tar stops unable to write.
    let mut read = None;
    let status = loop {
        tokio::select! {
            kept = &mut reading, if read.is_none() => read = Some(kept),
            status = &mut finished => break status?,
        }
    };
    let stderr = match read {
        Some(kept) => kept,
        None if status.is_some() => reading.await,
        // When the communication is cut, kube ends without closing stderr. Do not wait for the end;
        // take only what can be read right away.
        None => tokio::time::timeout(Duration::from_millis(500), reading)
            .await
            .unwrap_or_default(),
    };
    Ok((status, stderr))
}

/// Waits for how it ended. If the communication is cut without it arriving, fails with unreported
/// without waiting for the output to end (kube does not close the output even when cut, so waiting
/// only on the output would not notice until the timeout).
pub(crate) async fn reported(
    status: impl Future<Output = Option<Status>>,
    unreported: &str,
) -> Result<Option<Status>, String> {
    match status.await {
        None => Err(unreported.to_owned()),
        status => Ok(status),
    }
}

/// Before sending, checks whether the same top-level names as what is to be sent already exist in
/// destination in the container.
/// Returns the existing names. Returns None when it could not be checked because the container has
/// no ls (the caller asks, so as not to overwrite on a guess).
/// If destination itself does not exist, no names come out, so there is no same name.
pub async fn existing(
    pods: &Api<Pod>,
    pod: &str,
    container: &str,
    names: &[String],
    destination: &str,
) -> Result<Option<Vec<String>>, String> {
    let paths = names
        .iter()
        .map(|name| in_container(destination, name))
        .collect::<Vec<_>>();
    // ls -d prints only the arguments that exist, one per line, in the form passed (not quoted,
    // since it is not a terminal). Both GNU coreutils and busybox have it.
    // A missing name gives a non-zero exit code, but that is normal, so it is not looked at.
    let mut command = vec!["ls", "-d", "--"];
    command.extend(paths.iter().map(String::as_str));
    let params = AttachParams {
        container: Some(container.to_owned()),
        stdin: false,
        stdout: true,
        stderr: true,
        tty: false,
        ..AttachParams::default()
    };
    let checking = async {
        let mut process = within(pods.exec(pod, command, &params)).await?;
        let mut stdout = process.stdout().ok_or("the container has no output")?;
        let stderr = process.stderr();
        let status = process.take_status().ok_or("the status of ls is missing")?;
        // The container decides how much arrives. A cut answer would miss existing names, so fail.
        let reading = async {
            let mut output = Vec::new();
            (&mut stdout)
                .take(CHECK_LIMIT as u64 + 1)
                .read_to_end(&mut output)
                .await
                .map_err(|error| error.to_string())?;
            if output.len() > CHECK_LIMIT {
                return Err(format!(
                    "ls in the container printed more than 1 MiB while checking {destination} for items with the same names"
                ));
            }
            Ok(output)
        };
        let (output, _, status) = tokio::try_join!(
            reading,
            async { Ok(read_capped(stderr).await) },
            reported(status, CHECK_UNREPORTED)
        )?;
        Ok::<_, String>((output, status))
    };
    let (output, status) = tokio::time::timeout(RECEIVE_TIMEOUT, checking)
        .await
        .map_err(|_| {
            format!(
                "the container did not finish checking {destination} for items with the same names within {} seconds",
                RECEIVE_TIMEOUT.as_secs()
            )
        })??;
    existing_names(status.as_ref(), &output, names, &paths)
}

/// Picks the existing names from the ls -d output. Takes only those where the passed path, either
/// as is or in the form where busybox ls replaced undisplayable characters with ?, makes up a whole
/// line (or following lines for paths containing newlines).
/// None if there is no ls. If how it ended does not arrive, it is unknown whether the output was
/// fully read, so it fails.
fn existing_names(
    status: Option<&Status>,
    output: &[u8],
    names: &[String],
    paths: &[String],
) -> Result<Option<Vec<String>>, String> {
    let Some(status) = status else {
        return Err(CHECK_UNREPORTED.to_owned());
    };
    if command_missing(status) {
        return Ok(None);
    }
    let output = format!("\n{}", String::from_utf8_lossy(output));
    let listed = |path: &str| output.contains(&format!("\n{path}\n"));
    let replaced = |path: &str, hidden: fn(char) -> bool| listed(&path.replace(hidden, "?"));
    Ok(Some(
        names
            .iter()
            .zip(paths)
            .filter(|(_, path)| {
                listed(path)
                    || replaced(path, char::is_control)
                    || replaced(path, |character| {
                        character.is_control() || !character.is_ascii()
                    })
            })
            .map(|(name, _)| name.clone())
            .collect(),
    ))
}

/// The name passed to tar. Names starting with - get ./ so tar does not mistake them for options.
fn tar_operand(base: &str) -> String {
    if base.starts_with('-') {
        format!("./{base}")
    } else {
        base.to_owned()
    }
}

/// While receiving, give up after this long with no output from the container, so as not to wait
/// until canceled when tar has stopped (reading an unresponsive file system and so on).
/// Output continues even while reading large files, so it may be longer than for sending.
pub(crate) const RECEIVE_TIMEOUT: Duration = Duration::from_secs(60);

/// The shell command that wraps the receiving tar. The arguments (tar and its arguments) are run
/// with "$@" and not interpreted by the shell.
/// When the connection is cut, standard input ends and the kill after read stops tar. Nothing is
/// sent to standard input. Without wrapping, a canceled tar remains in the container (losing the
/// output destination goes unnoticed until it writes).
/// Not keeping the PID to stop it with another exec is because a reused number would stop another
/// process.
/// When tar finishes, stop the side waiting in read and wait until it is gone (without waiting, a
/// zombie remains in containers where PID 1 does not reap).
/// If the shell writes to stderr that it stopped it, that mixes into tar's warnings, so close it
/// first.
const STOP_WITH_INPUT: &str = r#"exec 3<&0; "$@" </dev/null & t=$!; (read -r x <&3; kill $t) >/dev/null 2>&1 & w=$!; wait $t; s=$?; exec 2>/dev/null; kill $w; wait $w; exit $s"#;

/// The receiving tar command: wrapped in a shell, or run as is for containers without sh.
fn tar_command<'a>(parent: &'a str, name: &'a str, wrapped: bool) -> Vec<&'a str> {
    let tar = ["tar", "cf", "-", "-C", parent, name];
    if wrapped {
        [&["sh", "-c", STOP_WITH_INPUT, "sh"], &tar[..]].concat()
    } else {
        tar.to_vec()
    }
}

/// Writes tar's stdout to file until the end. Fails if nothing arrives for wait.
async fn receive(
    mut stdout: impl AsyncRead + Unpin,
    file: &mut (impl AsyncWrite + Unpin),
    progress: &mut Progress<'_>,
    wait: Duration,
) -> Result<(), String> {
    let mut buffer = vec![0; CHUNK];
    loop {
        let count = tokio::time::timeout(wait, stdout.read(&mut buffer))
            .await
            .map_err(|_| {
                format!(
                    "no data came from the container for {} seconds; tar may be stuck reading the files",
                    wait.as_secs()
                )
            })?
            .map_err(|error| error.to_string())?;
        if count == 0 {
            break;
        }
        file.write_all(&buffer[..count])
            .await
            .map_err(|error| format!("failed to write the download: {error}"))?;
        progress.add(count);
    }
    progress.flush();
    file.flush().await.map_err(|error| error.to_string())
}

/// Receives parent/base in the container into the local target.
/// Writes the stdout of tar -c in the container to scratch (the working directory) and extracts
/// only when it went well.
/// place is the same as in extract_to. Extraction runs on a thread that does not stop when aborted,
/// so the notice after moving can be sent there too.
#[allow(clippy::too_many_arguments)]
pub async fn download(
    pods: &Api<Pod>,
    pod: &str,
    container: &str,
    (parent, base): (String, String),
    target: PathBuf,
    scratch: Arc<Scratch>,
    log: Arc<OperationLog>,
    cancelled: Arc<AtomicBool>,
    report: &(dyn Fn(TransferEvent) + Sync),
    place: impl FnOnce(
        &dyn Fn() -> Result<Option<String>, String>,
        Option<String>,
    ) -> Result<(), String>
    + Send
    + 'static,
) -> Result<(), String> {
    private_dir(&scratch.0)
        .map_err(|error| format!("failed to write to {}: {error}", scratch.0.display()))?;
    let archive = scratch.0.join("download.tar");
    let mut file = tokio::fs::File::create_new(&archive)
        .await
        .map_err(|error| error.to_string())?;

    let name = tar_operand(&base);
    let params = AttachParams {
        container: Some(container.to_owned()),
        // Nothing is sent, but it is opened to tell the container side of a disconnect
        // (STOP_WITH_INPUT).
        stdin: true,
        stdout: true,
        stderr: true,
        tty: false,
        max_stdout_buf_size: Some(CHUNK),
        ..AttachParams::default()
    };
    let mut progress = Progress::new(report, None);
    let mut wrapped = true;
    let (stderr, status) = loop {
        let command = tar_command(&parent, &name, wrapped);
        let mut process =
            acting(Purpose::Download, within(pods.exec(pod, command, &params))).await?;
        // Held until receiving finishes. Dropping it first ends standard input and stops tar
        // midway.
        let _stdin = process.stdin();
        let stdout = process.stdout().ok_or("the container has no output")?;
        let stderr = process.stderr();
        let status = process
            .take_status()
            .ok_or("the status of tar is missing")?;
        let (_, stderr, status) = tokio::try_join!(
            receive(stdout, &mut file, &mut progress, RECEIVE_TIMEOUT),
            async { Ok(read_download_stderr(stderr).await) },
            reported(status, DOWNLOAD_UNREPORTED)
        )?;
        // If there is no sh, retry without wrapping. It can arrive in a form indistinguishable from
        // no tar, so retry in either case (if tar is also missing, the second attempt ends for the
        // same reason).
        if !wrapped || !status.as_ref().is_some_and(command_missing) {
            break (stderr, status);
        }
        wrapped = false;
    };
    // If the only reason is files that changed while being read, report that they may be
    // half-written and extract.
    let changed = changed_files(status.as_ref(), &stderr);
    if changed.is_none() {
        outcome(status, &stderr.kept, container, DOWNLOAD_UNREPORTED)?;
    }
    drop(file);

    let extracting = scratch.clone();
    tokio::task::spawn_blocking(move || {
        let stopped = cancelled.clone();
        log.record_cancellable(
            OperationKind::File,
            None,
            "write",
            target.display().to_string(),
            &stopped,
            || {
                extract_to(
                    &archive,
                    &extracting.0,
                    (&parent, &base),
                    &target,
                    changed,
                    cancelled,
                    place,
                )
            },
        )
    })
    .await
    .map_err(|error| error.to_string())?
}

#[cfg(test)]
pub(crate) mod tests {
    use serde_json::json;

    use super::*;

    /// A working directory per test. Separated by name, with leftovers from earlier runs removed
    /// before creating.
    fn workspace(name: &str) -> PathBuf {
        let directory =
            std::env::temp_dir().join(format!("stelaro-transfer-{name}-{}", std::process::id()));
        let _ = fs::remove_dir_all(&directory);
        fs::create_dir_all(&directory).unwrap();
        directory
    }

    /// Opens the way the next launch does, until the leftover is gone. A process that another test
    /// is starting at that moment inherits the lock file until its exec, so the lock of a dropped
    /// `Workspace` can stay held for an instant (seen on macOS).
    fn reopen_until_removed(parent: &Path, leftover: &Path) -> Workspace {
        for _ in 0..50 {
            let next = Workspace::open(parent).unwrap();
            if !leftover.exists() {
                return next;
            }
            next.discard();
            std::thread::sleep(Duration::from_millis(20));
        }
        panic!("{} was not removed", leftover.display());
    }

    /// A peer that accepts exec over WebSocket, sends a little stdout and then cuts without sending
    /// how it ended.
    pub(crate) async fn dropping_pods() -> Api<Pod> {
        use futures::SinkExt;
        use tokio_tungstenite::tungstenite::handshake::server::{Request, Response};
        use tokio_tungstenite::tungstenite::protocol::Message;

        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let address = format!("http://{}", listener.local_addr().unwrap());
        tokio::spawn(async move {
            while let Ok((stream, _)) = listener.accept().await {
                #[allow(clippy::result_large_err)]
                let mut socket = tokio_tungstenite::accept_hdr_async(
                    stream,
                    |_: &Request, mut response: Response| {
                        response.headers_mut().insert(
                            "sec-websocket-protocol",
                            "v5.channel.k8s.io".parse().unwrap(),
                        );
                        Ok(response)
                    },
                )
                .await
                .unwrap();
                let _ = socket.send(Message::binary(b"\x01part".to_vec())).await;
            }
        });
        let config = kube::Config::new(address.parse().unwrap());
        Api::namespaced(kube::Client::try_from(config).unwrap(), "shop")
    }

    #[tokio::test]
    async fn too_much_output_from_the_check_is_an_error_and_never_no_same_name() {
        use crate::run::tests::serve;

        let address = serve(
            |_| {
                // Over the limit, and ls never ends, so reading on would never return.
                let noise = "noise\n".repeat(CHECK_LIMIT / 3);
                (format!("{noise}/tmp/a\n").into_bytes(), "", None)
            },
            Arc::default(),
        )
        .await;
        let config = kube::Config::new(address.parse().unwrap());
        let pods = Api::namespaced(kube::Client::try_from(config).unwrap(), "shop");
        let names = ["a".to_owned()];
        let checked = existing(&pods, "web", "app", &names, "/tmp");
        // It fails as soon as the limit is passed, without waiting for ls to end.
        let checked = tokio::time::timeout(Duration::from_secs(5), checked)
            .await
            .unwrap();
        assert_eq!(
            checked,
            Err(
                "ls in the container printed more than 1 MiB while checking /tmp for items with \
                 the same names"
                    .to_owned()
            )
        );
    }

    #[tokio::test]
    async fn a_connection_lost_midway_fails_without_waiting_for_a_timeout() {
        let pods = dropping_pods().await;
        let soon = Duration::from_secs(5);

        let names = ["a".to_owned()];
        let checked = existing(&pods, "web", "app", &names, "/tmp");
        let checked = tokio::time::timeout(soon, checked).await.unwrap();
        assert_eq!(checked, Err(CHECK_UNREPORTED.to_owned()));

        let quiet = |_: TransferEvent| {};
        let mut progress = Progress::new(&quiet, None);
        let owner = UploadOwner::Container;
        let sent = untar(
            &pods,
            "web",
            "app",
            "/tmp",
            owner,
            EMPTY_ARCHIVE.as_slice(),
            &mut progress,
        );
        let (status, _) = tokio::time::timeout(soon, sent).await.unwrap().unwrap();
        assert!(status.is_none());

        let directory = workspace("dropped");
        let received = download(
            &pods,
            "web",
            "app",
            ("/www".to_owned(), "big.bin".to_owned()),
            directory.join("big.bin"),
            Arc::new(Scratch::new(directory.join("scratch"))),
            Arc::default(),
            Arc::default(),
            &quiet,
            |_, _| Ok(()),
        );
        let received = tokio::time::timeout(soon, received).await.unwrap();
        assert_eq!(received, Err(DOWNLOAD_UNREPORTED.to_owned()));
    }

    #[test]
    fn splits_the_download_path_into_directory_and_last_part() {
        let split = |source: &str| download_source(source);
        assert_eq!(split("/var/log/"), Ok(("/var".into(), "log".into())));
        assert_eq!(split("/etc"), Ok(("/".into(), "etc".into())));
        assert_eq!(split("app.log"), Ok((".".into(), "app.log".into())));
        assert_eq!(split("data//x"), Ok(("data/".into(), "x".into())));
        for refused in ["", "/", "//", ".", "..", "/tmp/..", "a/.", "./"] {
            assert!(split(refused).is_err(), "{refused:?}");
        }
    }

    #[test]
    fn rejects_when_the_same_name_exists_at_the_destination() {
        let directory = workspace("target");
        fs::write(directory.join("taken"), "x").unwrap();
        assert!(
            download_target(directory.to_str().unwrap(), "taken")
                .unwrap_err()
                .contains("already exists")
        );
        assert_eq!(
            download_target(directory.to_str().unwrap(), "free").unwrap(),
            directory.join("free")
        );
        let missing = directory.join("missing");
        assert!(
            download_target(missing.to_str().unwrap(), "free")
                .unwrap_err()
                .contains("is not a folder")
        );
        fs::remove_dir_all(&directory).unwrap();
    }

    #[test]
    fn groups_uploads_under_their_names_and_rejects_duplicate_names() {
        let directory = workspace("archive");
        fs::create_dir_all(directory.join("site/assets")).unwrap();
        fs::write(directory.join("site/index.html"), "<html>").unwrap();
        fs::write(directory.join("site/assets/app.js"), "app").unwrap();
        fs::create_dir_all(directory.join("other")).unwrap();
        fs::write(directory.join("other/index.html"), "other").unwrap();
        fs::write(directory.join("notes.txt"), "notes").unwrap();
        let path = |name: &str| directory.join(name).display().to_string();

        let entries = upload_entries(&[path("site"), path("notes.txt")]).unwrap();
        let archive = directory.join("upload.tar");
        build_archive(&entries, &archive, Arc::default()).unwrap();
        let mut names: Vec<String> = tar::Archive::new(File::open(&archive).unwrap())
            .entries()
            .unwrap()
            .map(|entry| entry.unwrap().path().unwrap().display().to_string())
            .collect();
        names.sort();
        assert_eq!(
            names,
            [
                "notes.txt",
                "site/",
                "site/assets",
                "site/assets/app.js",
                "site/index.html"
            ]
        );

        let refused =
            upload_entries(&[path("site/index.html"), path("other/index.html")]).unwrap_err();
        assert!(refused.contains("index.html"), "{refused}");
        assert!(upload_entries(&[path("missing")]).is_err());
        assert!(upload_entries(&[]).is_err());

        // If aborted, stop with it half-built.
        let cancelled = Arc::new(AtomicBool::new(true));
        assert!(build_archive(&entries, &directory.join("cancelled.tar"), cancelled).is_err());
        fs::remove_dir_all(&directory).unwrap();
    }

    #[test]
    fn sparse_files_are_included_in_the_normal_form_busybox_tar_can_read() {
        let directory = workspace("sparse");
        let holed = directory.join("holed.bin");
        File::create(&holed).unwrap().set_len(1 << 20).unwrap();
        let entries = upload_entries(&[holed.display().to_string()]).unwrap();
        let archive = directory.join("upload.tar");
        build_archive(&entries, &archive, Arc::default()).unwrap();
        let mut archive = tar::Archive::new(File::open(&archive).unwrap());
        let entry = archive.entries().unwrap().next().unwrap().unwrap();
        assert_eq!(entry.header().entry_type(), EntryType::Regular);
        assert_eq!(entry.header().size().unwrap(), 1 << 20);
        fs::remove_dir_all(&directory).unwrap();
    }

    /// Builds an archive specifying path and kind (and link target) one by one. The tar crate's
    /// append_* reject .., so the header is written directly.
    fn archive_of(entries: &[(&str, EntryType, &str)]) -> Vec<u8> {
        let mut builder = tar::Builder::new(Vec::new());
        for (path, kind, body) in entries {
            let mut header = tar::Header::new_gnu();
            let bytes = header.as_mut_bytes();
            bytes[..path.len()].copy_from_slice(path.as_bytes());
            header.set_entry_type(*kind);
            header.set_mode(0o644);
            let data: &[u8] = if matches!(kind, EntryType::Symlink | EntryType::Link) {
                let bytes = header.as_mut_bytes();
                bytes[157..157 + body.len()].copy_from_slice(body.as_bytes());
                header.set_size(0);
                &[]
            } else {
                header.set_size(body.len() as u64);
                body.as_bytes()
            };
            if *kind == EntryType::Directory {
                header.set_mode(0o755);
            }
            header.set_cksum();
            builder.append(&header, data).unwrap();
        }
        builder.into_inner().unwrap()
    }

    #[test]
    fn container_names_get_control_and_direction_characters_fixed_and_length_cut() {
        assert_eq!(shown("logs/app.log"), "logs/app.log");
        assert_eq!(shown("a\nb\u{1b}[31m"), "a\\u{a}b\\u{1b}[31m");
        assert_eq!(shown("x\u{202e}gpj.exe"), "x\\u{202e}gpj.exe");
        let long = shown(&"あ".repeat(300));
        assert_eq!(long.chars().count(), 201);
        assert!(long.ends_with('…'));
    }

    #[test]
    fn truncated_archive_is_not_reported_as_failing_to_create_locally() {
        let directory = workspace("truncated");
        let into = directory.join("out");
        fs::create_dir_all(&into).unwrap();
        let body = "x".repeat(4096);
        let archive = archive_of(&[
            ("logs/", EntryType::Directory, ""),
            ("logs/app.log", EntryType::Regular, &body),
        ]);
        // Cut in the middle of the file contents.
        let cut = &archive[..archive.len() - 3000];
        let refused = extract(cut, &into, "logs").unwrap_err();
        assert_eq!(unwritable_message(&refused), None);
        assert_eq!(
            refused.to_string(),
            "the archive is incomplete or damaged at logs/app.log"
        );
    }

    #[test]
    fn extracts_only_under_the_name_and_rejects_or_skips_what_goes_outside() {
        let directory = workspace("extract");
        let into = directory.join("out");

        // If there is a path that goes outside, or something under another name, extraction stops.
        for path in ["logs/../../evil", "/etc/evil", "other/file", "../evil"] {
            fs::create_dir_all(&into).unwrap();
            let archive = archive_of(&[
                ("logs/", EntryType::Directory, ""),
                (path, EntryType::Regular, "x"),
            ]);
            let refused = extract(archive.as_slice(), &into, "logs").unwrap_err();
            assert!(
                refused.to_string().contains("unexpected entry"),
                "{path}: {refused}"
            );
            assert!(!directory.join("evil").exists());
            fs::remove_dir_all(&into).unwrap();
        }

        // Symbolic links pointing outside and special files are not created, and nothing is written
        // to the link target.
        fs::create_dir_all(&into).unwrap();
        let archive = archive_of(&[
            ("logs/", EntryType::Directory, ""),
            ("logs/app.log", EntryType::Regular, "hello"),
            ("logs/escape", EntryType::Symlink, "/etc"),
            ("logs/up", EntryType::Symlink, "../.."),
            ("logs/current", EntryType::Symlink, "app.log"),
            ("logs/same", EntryType::Link, "logs/app.log"),
            ("logs/outside", EntryType::Link, "/etc/passwd"),
            ("logs/fifo", EntryType::Fifo, ""),
            ("logs/escape/evil", EntryType::Regular, "x"),
        ]);
        let skipped = extract(archive.as_slice(), &into, "logs").unwrap();
        let logs = into.join("logs");
        // For skipped items, returns the count and names in the archive. Hard links pointing
        // outside are counted as special files.
        if !cfg!(windows) {
            assert_eq!(
                skipped,
                Extracted {
                    base_link: None,
                    links: 2,
                    special: 2,
                    names: ["logs/escape", "logs/up", "logs/outside", "logs/fifo"]
                        .map(String::from)
                        .to_vec(),
                    ..Extracted::default()
                }
            );
            assert_eq!(
                skipped.warning().unwrap(),
                "Skipped 2 symbolic links that point outside the folder and 2 special files: logs/escape, logs/up, logs/outside, logs/fifo"
            );
        }
        assert_eq!(fs::read_to_string(logs.join("app.log")).unwrap(), "hello");
        // On Windows, symbolic links pointing inside are skipped too.
        if cfg!(windows) {
            assert!(logs.join("current").symlink_metadata().is_err());
        } else {
            assert_eq!(
                fs::read_link(logs.join("current")).unwrap(),
                Path::new("app.log")
            );
        }
        assert_eq!(fs::read_to_string(logs.join("same")).unwrap(), "hello");
        for skipped in ["up", "outside", "fifo"] {
            assert!(logs.join(skipped).symlink_metadata().is_err(), "{skipped}");
        }
        // escape does not become a link but just a directory.
        assert!(logs.join("escape").symlink_metadata().unwrap().is_dir());
        assert_eq!(fs::read_to_string(logs.join("escape/evil")).unwrap(), "x");

        // Even if the same path appears twice, it is not overwritten. What could not be created is
        // skipped, and its name and reason go into the warning without the working path.
        // Files after the skipped one are placed with correct contents too (the tar reader skips
        // the unread contents and moves on).
        let archive = archive_of(&[
            ("logs/", EntryType::Directory, ""),
            ("logs/app.log", EntryType::Regular, &"changed".repeat(1000)),
            ("logs/after.log", EntryType::Regular, "after"),
        ]);
        let skipped = extract(archive.as_slice(), &into, "logs").unwrap();
        let warning = skipped.warning().unwrap();
        assert!(
            warning.starts_with(
                "Could not create 1 item on this computer: logs/app.log (an item with the same name already exists"
            ),
            "{warning}"
        );
        assert!(!warning.contains(&into.display().to_string()), "{warning}");
        assert_eq!(fs::read_to_string(logs.join("app.log")).unwrap(), "hello");
        assert_eq!(fs::read_to_string(logs.join("after.log")).unwrap(), "after");

        // Those where the tar crate turns the reason into text (a missing hard link source) do not
        // show the working path either.
        let archive = archive_of(&[
            ("logs/", EntryType::Directory, ""),
            ("logs/b", EntryType::Link, "logs/missing"),
        ]);
        let refused = extract(archive.as_slice(), &into, "logs").unwrap_err();
        let message = unwritable_message(&refused).unwrap();
        assert!(
            message.starts_with("cannot create logs/b on this computer: "),
            "{message}"
        );
        assert!(!message.contains(&into.display().to_string()), "{message}");
        assert_eq!(fs::read_to_string(logs.join("app.log")).unwrap(), "hello");
        fs::remove_dir_all(&directory).unwrap();
    }

    #[cfg(unix)]
    #[test]
    fn extracted_items_are_not_left_world_writable() {
        use std::os::unix::fs::PermissionsExt;

        let directory = workspace("extract-mode");
        let mut builder = tar::Builder::new(Vec::new());
        for (path, kind, mode) in [
            ("open/", EntryType::Directory, 0o777),
            ("open/file", EntryType::Regular, 0o666),
        ] {
            let mut header = tar::Header::new_gnu();
            header.set_entry_type(kind);
            header.set_mode(mode);
            header.set_size(0);
            builder.append_data(&mut header, path, io::empty()).unwrap();
        }
        let archive = builder.into_inner().unwrap();
        extract(archive.as_slice(), &directory, "open").unwrap();
        let mode = |path: &str| {
            fs::metadata(directory.join(path))
                .unwrap()
                .permissions()
                .mode()
                & 0o777
        };
        assert_eq!(mode("open"), 0o755);
        assert_eq!(mode("open/file"), 0o644);
        fs::remove_dir_all(&directory).unwrap();
    }

    #[test]
    fn download_gives_up_when_waiting_with_no_output() {
        tauri::async_runtime::block_on(async {
            let quiet = |_: TransferEvent| {};
            let wait = Duration::from_millis(50);

            // If nothing is written while the writer stays open, fail instead of waiting forever.
            let (_open, reader) = tokio::io::duplex(16);
            let mut file = Vec::new();
            let refused = receive(reader, &mut file, &mut Progress::new(&quiet, None), wait)
                .await
                .unwrap_err();
            assert!(refused.contains("no data came"), "{refused}");

            // If it arrives and ends, write what arrived.
            let (mut writer, reader) = tokio::io::duplex(16);
            writer.write_all(b"tar").await.unwrap();
            drop(writer);
            receive(reader, &mut file, &mut Progress::new(&quiet, None), wait)
                .await
                .unwrap();
            assert_eq!(file, b"tar");
        });
    }

    #[test]
    fn received_items_are_extracted_in_a_work_area_then_moved_unless_they_exist() {
        let directory = workspace("extract-to");
        let archive_path = directory.join("download.tar");
        fs::write(
            &archive_path,
            archive_of(&[
                ("data/", EntryType::Directory, ""),
                ("data/a.txt", EntryType::Regular, "a"),
            ]),
        )
        .unwrap();
        let scratch = directory.join(".scratch");
        let target = directory.join("data");

        // Calls the given operation as is to move.
        let move_it = |rename: &dyn Fn() -> Result<Option<String>, String>, _: Option<String>| {
            rename().map(|_| ())
        };

        fs::create_dir(&scratch).unwrap();
        extract_to(
            &archive_path,
            &scratch,
            ("/srv", "data"),
            &target,
            None,
            Arc::default(),
            move_it,
        )
        .unwrap();
        assert_eq!(fs::read_to_string(target.join("a.txt")).unwrap(), "a");
        drop(Scratch::new(scratch.clone()));
        assert!(!scratch.exists());

        // If something with the same name appeared during extraction, reject without moving.
        fs::create_dir(&scratch).unwrap();
        let refused = extract_to(
            &archive_path,
            &scratch,
            ("/srv", "data"),
            &target,
            None,
            Arc::default(),
            move_it,
        )
        .unwrap_err();
        assert!(refused.contains("already exists"), "{refused}");

        // If aborted, do not extract.
        drop(Scratch::new(scratch.clone()));
        fs::create_dir(&scratch).unwrap();
        let refused = extract_to(
            &archive_path,
            &scratch,
            ("/srv", "data"),
            &directory.join("other"),
            None,
            Arc::new(AtomicBool::new(true)),
            move_it,
        )
        .unwrap_err();
        assert_eq!(refused, CANCELLED);
        assert!(!directory.join("other").exists());

        // If the side deciding whether to move rejected (the abort had already reported
        // completion), do not move even after extraction finishes.
        drop(Scratch::new(scratch.clone()));
        fs::create_dir(&scratch).unwrap();
        let refused = extract_to(
            &archive_path,
            &scratch,
            ("/srv", "data"),
            &directory.join("other"),
            None,
            Arc::default(),
            |_, _| Err(CANCELLED.to_owned()),
        )
        .unwrap_err();
        assert_eq!(refused, CANCELLED);
        assert!(!directory.join("other").exists());
        fs::remove_dir_all(&directory).unwrap();
    }

    #[test]
    fn when_the_extracted_item_is_a_link_places_nothing_and_shows_the_link_target() {
        let directory = workspace("extract-link");
        let scratch = directory.join(".scratch");
        let move_it = |rename: &dyn Fn() -> Result<Option<String>, String>, _: Option<String>| {
            rename().map(|_| ())
        };
        // Files of a mounted ConfigMap are relative links pointing under ..data. Absolute-path
        // links are shown as is.
        for (parent, link, expected) in [
            (
                "/etc/config",
                "..data/config.yaml",
                "/etc/config/config.yaml is a symbolic link to /etc/config/..data/config.yaml; download that path instead",
            ),
            (
                "/etc/config",
                "/run/config.yaml",
                "/etc/config/config.yaml is a symbolic link to /run/config.yaml; download that path instead",
            ),
            (
                "/",
                "x/config.yaml",
                "/config.yaml is a symbolic link to /x/config.yaml; download that path instead",
            ),
            (
                ".",
                "..data/config.yaml",
                "config.yaml is a symbolic link to ..data/config.yaml; download that path instead",
            ),
            (
                "data/",
                "../config.yaml",
                "data/config.yaml is a symbolic link to data/../config.yaml; download that path instead",
            ),
        ] {
            let archive_path = directory.join("download.tar");
            fs::write(
                &archive_path,
                archive_of(&[("config.yaml", EntryType::Symlink, link)]),
            )
            .unwrap();
            fs::create_dir(&scratch).unwrap();
            let target = directory.join("config.yaml");
            let refused = extract_to(
                &archive_path,
                &scratch,
                (parent, "config.yaml"),
                &target,
                None,
                Arc::default(),
                move_it,
            )
            .unwrap_err();
            assert_eq!(refused, expected);
            // No link is placed at the destination either.
            assert!(target.symlink_metadata().is_err());
            drop(Scratch::new(scratch.clone()));
        }
        fs::remove_dir_all(&directory).unwrap();
    }

    #[test]
    fn reports_first_few_skipped_names_and_the_remaining_count_to_the_move_step() {
        let directory = workspace("extract-skipped");
        let mut entries = vec![("etc/".to_owned(), EntryType::Directory, String::new())];
        for index in 0..7 {
            entries.push((
                format!("etc/link{index}"),
                EntryType::Symlink,
                "/usr/x".into(),
            ));
        }
        entries.push(("etc/hosts".into(), EntryType::Regular, "hosts".into()));
        let borrowed: Vec<(&str, EntryType, &str)> = entries
            .iter()
            .map(|(path, kind, body)| (path.as_str(), *kind, body.as_str()))
            .collect();
        let archive_path = directory.join("download.tar");
        fs::write(&archive_path, archive_of(&borrowed)).unwrap();
        let scratch = directory.join(".scratch");
        fs::create_dir(&scratch).unwrap();
        let warned = std::sync::Mutex::new(None);
        extract_to(
            &archive_path,
            &scratch,
            ("/", "etc"),
            &directory.join("etc"),
            None,
            Arc::default(),
            |rename: &dyn Fn() -> Result<Option<String>, String>, warning: Option<String>| {
                *warned.lock().unwrap() = warning;
                rename().map(|_| ())
            },
        )
        .unwrap();
        let outside = if cfg!(windows) {
            ""
        } else {
            " that point outside the folder"
        };
        assert_eq!(
            warned.lock().unwrap().as_deref(),
            Some(
                format!(
                    "Skipped 7 symbolic links{outside}: etc/link0, etc/link1, etc/link2, etc/link3, etc/link4, and 2 more"
                )
                .as_str()
            )
        );
        assert_eq!(
            fs::read_to_string(directory.join("etc/hosts")).unwrap(),
            "hosts"
        );

        // With only one, write it in the singular. If nothing was skipped, no notice.
        let one = Extracted {
            special: 1,
            names: vec!["etc/fifo".into()],
            ..Extracted::default()
        };
        assert_eq!(one.warning().unwrap(), "Skipped 1 special file: etc/fifo");
        assert_eq!(Extracted::default().warning(), None);
        fs::remove_dir_all(&directory).unwrap();
    }

    #[test]
    fn creation_failure_reason_is_plain_for_known_kinds_and_otherwise_the_inner_os_text() {
        /// An error that holds the OS error as source, like the tar crate.
        #[derive(Debug)]
        struct Wrapped(io::Error);
        impl std::fmt::Display for Wrapped {
            fn fmt(&self, formatter: &mut std::fmt::Formatter) -> std::fmt::Result {
                formatter.write_str("failed to unpack `/scratch/out/app/a:b`")
            }
        }
        impl std::error::Error for Wrapped {
            fn source(&self) -> Option<&(dyn std::error::Error + 'static)> {
                Some(&self.0)
            }
        }
        let wrapped = |kind: io::ErrorKind, os: io::Error| io::Error::new(kind, Wrapped(os));

        // Contains characters not allowed in names on Windows (ERROR_INVALID_NAME).
        let invalid = wrapped(
            io::ErrorKind::InvalidFilename,
            io::Error::from_raw_os_error(123),
        );
        assert_eq!(
            create_reason(&invalid),
            "the name contains a character that is not allowed"
        );
        let refused = cannot_create(Path::new("app/a:b"), invalid);
        assert_eq!(
            unwritable_message(&refused).unwrap(),
            "cannot create app/a:b on this computer: the name contains a character that is not allowed"
        );
        // Even with the same kind, other reasons (a name that is too long and so on) keep the OS
        // text.
        let other = io::Error::from_raw_os_error(5);
        let expected = other.to_string();
        assert_eq!(
            create_reason(&wrapped(io::ErrorKind::InvalidFilename, other)),
            expected
        );
        assert!(
            create_reason(&wrapped(
                io::ErrorKind::AlreadyExists,
                io::Error::from(io::ErrorKind::AlreadyExists)
            ))
            .starts_with("an item with the same name already exists")
        );
    }

    #[test]
    fn failing_to_write_the_upload_archive_is_reported_apart_from_failing_to_read() {
        /// A location with no free space.
        struct Full;
        impl Write for Full {
            fn write(&mut self, _: &[u8]) -> io::Result<usize> {
                Err(io::Error::from(io::ErrorKind::StorageFull))
            }
            fn flush(&mut self) -> io::Result<()> {
                Ok(())
            }
        }
        // The write failure mark remains even through the tar crate.
        let mut builder = tar::Builder::new(Cancellable {
            inner: Full,
            cancelled: Arc::default(),
        });
        let mut header = tar::Header::new_gnu();
        header.set_size(4);
        let failed = builder
            .append_data(&mut header, "a.txt", &b"data"[..])
            .unwrap_err();
        let message = unwritable_message(&failed).unwrap();
        assert!(
            message.starts_with("failed to prepare the upload in the app cache folder: "),
            "{message}"
        );

        // Having no place for the copy is also a write failure.
        let directory = workspace("archive-unwritable");
        fs::write(directory.join("a.txt"), "a").unwrap();
        let entries = upload_entries(&[directory.join("a.txt").display().to_string()]).unwrap();
        let failed = build_archive(
            &entries,
            &directory.join("missing/upload.tar"),
            Arc::default(),
        )
        .unwrap_err();
        assert!(unwritable_message(&failed).is_some());

        // No mark is attached when the original file could not be read.
        fs::remove_file(directory.join("a.txt")).unwrap();
        let failed =
            build_archive(&entries, &directory.join("upload.tar"), Arc::default()).unwrap_err();
        assert_eq!(unwritable_message(&failed), None);
        fs::remove_dir_all(&directory).unwrap();
    }

    #[test]
    fn decides_the_result_from_how_tar_ended() {
        let status =
            |value: serde_json::Value| Some(serde_json::from_value::<Status>(value).unwrap());
        let up = |status, stderr: &[u8]| outcome(status, stderr, "app", UPLOAD_UNREPORTED);
        assert_eq!(up(status(json!({ "status": "Success" })), b""), Ok(()));

        // If how it ended does not arrive, do not say it went well. Only clusters 1.30 or later
        // reach the real run, so the cluster version is not given as a reason when sending either
        // (the version is given in the pre-send check (precheck)).
        let upload = up(None, b"").unwrap_err();
        assert_eq!(upload, UPLOAD_UNREPORTED);
        assert!(upload.contains("did not report"), "{upload}");
        assert!(!upload.contains("1.30"), "{upload}");
        let download = outcome(None, b"", "app", DOWNLOAD_UNREPORTED).unwrap_err();
        assert!(
            download.contains("connection to the cluster closed"),
            "{download}"
        );
        assert!(!download.contains("1.30"), "{download}");
        // Even if it does not arrive, stderr is attached if present.
        assert!(
            up(None, b"tar: short read\n")
                .unwrap_err()
                .ends_with(": tar: short read")
        );

        let failure = |message: Option<&str>, exit_code: Option<&str>| {
            let mut value = json!({ "status": "Failure" });
            if let Some(message) = message {
                value["message"] = message.into();
            }
            if let Some(code) = exit_code {
                value["details"] = json!({ "causes": [{ "reason": "ExitCode", "message": code }] });
            }
            status(value)
        };
        let message = "command terminated with non-zero exit code: exit status 2";
        // If there is stderr, it is the reason. Otherwise message, and if neither, a fixed text.
        assert_eq!(
            up(
                failure(Some(message), Some("2")),
                b"tar: can't change directory to '/missing': No such file or directory\n"
            ),
            Err("tar: can't change directory to '/missing': No such file or directory".into())
        );
        assert_eq!(
            up(failure(Some(message), Some("2")), b""),
            Err(message.into())
        );
        assert_eq!(
            up(status(json!({})), b""),
            Err("tar failed in the container".into())
        );

        // No tar. It shows in the message text or in shell exit codes 126 and 127.
        let missing = [
            failure(
                Some(
                    "OCI runtime exec failed: unable to start container process: exec: \"tar\": executable file not found in $PATH: unknown",
                ),
                None,
            ),
            failure(Some(message), Some("126")),
            failure(None, Some("127")),
        ];
        for missing in missing {
            let refused = up(missing, b"").unwrap_err();
            assert!(
                refused.starts_with("tar is not available in container app"),
                "{refused}"
            );
        }
    }

    #[test]
    fn passes_names_starting_with_a_dash_to_tar_with_dot_slash() {
        assert_eq!(tar_operand("-logs"), "./-logs");
        assert_eq!(tar_operand("logs"), "logs");
        assert_eq!(tar_operand("a-b"), "a-b");
    }

    #[test]
    fn names_starting_with_a_dash_can_be_extracted() {
        let directory = workspace("extract-dash");
        let archive = archive_of(&[
            ("./-logs/", EntryType::Directory, ""),
            ("./-logs/app.log", EntryType::Regular, "hello"),
        ]);
        extract(archive.as_slice(), &directory, "-logs").unwrap();
        assert_eq!(
            fs::read_to_string(directory.join("-logs/app.log")).unwrap(),
            "hello"
        );
        fs::remove_dir_all(&directory).unwrap();
    }

    #[test]
    fn boundaries_of_archive_paths_and_link_targets() {
        for (path, base, expected) in [
            ("logs", "logs", true),
            ("logs/a/b", "logs", true),
            ("./logs/a", "logs", true),
            ("./-logs/a", "-logs", true),
            ("a/../b", "a", false),
            ("logs/../b", "logs", false),
            ("logs/..", "logs", false),
            ("/logs/a", "logs", false),
            ("logs2/a", "logs", false),
            (".", "logs", false),
            ("", "logs", false),
        ] {
            assert_eq!(under_base(Path::new(path), base), expected, "{path:?}");
        }
        for (link, expected) in [
            ("app.log", true),
            ("./app.log", true),
            ("a/b", true),
            ("a/./b", true),
            (".", false),
            ("./.", false),
            ("", false),
            ("a/../b", false),
            ("../x", false),
            ("/etc", false),
        ] {
            assert_eq!(points_down(Path::new(link)), expected, "{link:?}");
        }
    }

    #[cfg(unix)]
    #[test]
    fn upload_does_not_follow_links_and_sends_the_target_when_a_link_is_selected() {
        let directory = workspace("archive-links");
        fs::create_dir_all(directory.join("site")).unwrap();
        fs::write(directory.join("site/index.html"), "<html>").unwrap();
        // A looping link pointing to itself. Following it would never end.
        std::os::unix::fs::symlink(".", directory.join("site/loop")).unwrap();
        fs::write(directory.join("real.txt"), "real").unwrap();
        std::os::unix::fs::symlink("real.txt", directory.join("chosen.txt")).unwrap();

        let path = |name: &str| directory.join(name).display().to_string();
        let entries = upload_entries(&[path("site"), path("chosen.txt")]).unwrap();
        let archive = directory.join("upload.tar");
        build_archive(&entries, &archive, Arc::default()).unwrap();

        let mut found = Vec::new();
        for entry in tar::Archive::new(File::open(&archive).unwrap())
            .entries()
            .unwrap()
        {
            let mut entry = entry.unwrap();
            let name = entry.path().unwrap().display().to_string();
            let kind = entry.header().entry_type();
            let link = entry
                .link_name()
                .unwrap()
                .map(|link| link.display().to_string());
            let mut body = String::new();
            entry.read_to_string(&mut body).unwrap();
            found.push((name, kind, link, body));
        }
        found.sort_by(|a, b| a.0.cmp(&b.0));
        assert_eq!(
            found,
            [
                ("chosen.txt".into(), EntryType::Regular, None, "real".into()),
                ("site/".into(), EntryType::Directory, None, String::new()),
                (
                    "site/index.html".into(),
                    EntryType::Regular,
                    None,
                    "<html>".into()
                ),
                (
                    "site/loop".into(),
                    EntryType::Symlink,
                    Some(".".into()),
                    String::new()
                ),
            ]
        );
        fs::remove_dir_all(&directory).unwrap();
    }

    #[test]
    fn keeps_output_up_to_the_limit_and_reads_to_the_end() {
        tauri::async_runtime::block_on(async {
            assert!(read_capped(None::<&[u8]>).await.is_empty());

            // If shorter than the limit, keep as is.
            assert_eq!(read_capped(Some(&b"short"[..])).await, b"short");

            // If over the limit, keep only the start. Even when discarding, the writer does not
            // back up and finishes writing.
            let input: Vec<u8> = (0..STDERR_LIMIT * 4)
                .map(|index| (index % 251) as u8)
                .collect();
            let (mut writer, reader) = tokio::io::duplex(1024);
            let writing = async {
                writer.write_all(&input).await.unwrap();
                drop(writer);
            };
            let (kept, ()) = tokio::time::timeout(Duration::from_secs(5), async {
                tokio::join!(read_capped(Some(reader)), writing)
            })
            .await
            .expect("stopped without draining");
            assert_eq!(kept, input[..STDERR_LIMIT]);
        });
    }

    #[test]
    fn reports_progress_by_amount_or_time() {
        use std::sync::Mutex;

        let events = Mutex::new(Vec::new());
        let report = |event: TransferEvent| events.lock().unwrap().push(event);
        let count = || events.lock().unwrap().len();
        let mut progress = Progress::new(&report, Some(1000));
        // Put it in a state that does not report by time, and look only at the amount.
        progress.at = Instant::now() + Duration::from_secs(3600);
        progress.add(10);
        assert_eq!(count(), 0);
        progress.add(PROGRESS_BYTES as usize - 10);
        assert_eq!(count(), 1);
        // Reporting resets the time to now, so push it forward again so that a delay under load
        // does not report by time.
        progress.at = Instant::now() + Duration::from_secs(3600);
        progress.add(1);
        assert_eq!(count(), 1);
        progress.flush();
        assert_eq!(
            *events.lock().unwrap(),
            [
                TransferEvent::Progress {
                    bytes: PROGRESS_BYTES,
                    total: Some(1000)
                },
                TransferEvent::Progress {
                    bytes: PROGRESS_BYTES + 1,
                    total: Some(1000)
                }
            ]
        );

        // Even if the amount is insufficient, report once the interval has passed.
        let mut progress = Progress::new(&report, None);
        progress.at = Instant::now()
            .checked_sub(PROGRESS_INTERVAL * 2)
            .unwrap_or_else(Instant::now);
        progress.add(1);
        assert_eq!(count(), 3);
    }

    #[test]
    fn dropping_work_items_removes_files_and_directories() {
        let directory = workspace("scratch");
        let file = directory.join("download.tar");
        fs::write(&file, "x").unwrap();
        let nested = directory.join("scratch");
        fs::create_dir_all(nested.join("out")).unwrap();
        fs::write(nested.join("out/a"), "a").unwrap();
        drop(Scratch::new(file.clone()));
        drop(Scratch::new(nested.clone()));
        assert!(!file.exists());
        assert!(!nested.exists());
        fs::remove_dir_all(&directory).unwrap();
    }

    #[cfg(unix)]
    fn set_mode(path: &Path, mode: u32) {
        use std::os::unix::fs::PermissionsExt;
        fs::set_permissions(path, fs::Permissions::from_mode(mode)).unwrap();
    }

    #[cfg(unix)]
    fn mode_of(path: &Path) -> u32 {
        use std::os::unix::fs::PermissionsExt;
        fs::metadata(path).unwrap().permissions().mode() & 0o7777
    }

    /// An archive of a folder that has a subfolder, neither of them writable.
    #[cfg(unix)]
    fn read_only_archive() -> Vec<u8> {
        let mut builder = tar::Builder::new(Vec::new());
        for (path, kind, mode) in [
            ("lib/", EntryType::Directory, 0o555),
            ("lib/sub/", EntryType::Directory, 0o555),
            ("lib/sub/a", EntryType::Regular, 0o444),
        ] {
            let mut header = tar::Header::new_gnu();
            header.set_entry_type(kind);
            header.set_mode(mode);
            header.set_size(0);
            builder.append_data(&mut header, path, io::empty()).unwrap();
        }
        builder.into_inner().unwrap()
    }

    /// Extracts read_only_archive in scratch and moves it to target.
    #[cfg(unix)]
    fn place_read_only(directory: &Path, scratch: &Path, target: &Path) -> Result<(), String> {
        let archive = directory.join("download.tar");
        fs::write(&archive, read_only_archive()).unwrap();
        fs::create_dir(scratch).unwrap();
        extract_to(
            &archive,
            scratch,
            ("/usr", "lib"),
            target,
            None,
            Arc::default(),
            |rename, _| {
                assert_eq!(rename()?, None);
                Ok(())
            },
        )
    }

    #[cfg(unix)]
    #[test]
    fn a_folder_without_write_permission_is_saved_with_its_mode() {
        let directory = workspace("read-only-save");
        let scratch = directory.join(".scratch");
        let target = directory.join("lib");

        place_read_only(&directory, &scratch, &target).unwrap();

        assert_eq!(mode_of(&target), 0o555);
        assert_eq!(mode_of(&target.join("sub")), 0o555);
        assert!(target.join("sub/a").exists());
        drop(Scratch::new(scratch.clone()));
        assert!(!scratch.exists());
        set_mode(&target, 0o755);
        set_mode(&target.join("sub"), 0o755);
        fs::remove_dir_all(&directory).unwrap();
    }

    #[cfg(unix)]
    #[test]
    fn a_folder_without_write_permission_leaves_no_work_area_when_the_move_fails() {
        let directory = workspace("read-only-failed");
        let scratch = directory.join(".scratch");

        let refused = place_read_only(&directory, &scratch, &directory.join("missing/lib"));

        let refused = refused.unwrap_err();
        assert!(
            refused.starts_with("failed to move the download to "),
            "{refused}"
        );
        drop(Scratch::new(scratch.clone()));
        assert!(!scratch.exists());
        fs::remove_dir_all(&directory).unwrap();
    }

    #[cfg(unix)]
    #[test]
    fn work_areas_with_unwritable_folders_are_removed_on_drop_and_on_discard() {
        let parent = workspace("read-only-areas");
        let outside = workspace("read-only-areas-outside");
        let opened = Workspace::open(&parent).unwrap();
        let fill = |path: &Path| {
            for mode in [0o555, 0o111, 0o000] {
                let folder = path.join(format!("out/{mode:o}"));
                fs::create_dir_all(folder.join("sub")).unwrap();
                fs::write(folder.join("sub/a"), "a").unwrap();
                set_mode(&folder.join("sub"), mode);
                set_mode(&folder, mode);
            }
        };

        let dropped = outside.join(format!("{DOWNLOAD_PREFIX}dropped"));
        fill(&dropped);
        drop(opened.record_download(1, dropped.clone()));
        assert!(!dropped.exists());
        assert!(!opened.directory.join("download-1").exists());

        let discarded = outside.join(format!("{DOWNLOAD_PREFIX}discarded"));
        fill(&discarded);
        let scratch = opened.record_download(2, discarded.clone());
        opened.discard();
        assert!(!discarded.exists());
        assert!(!opened.directory.exists());
        drop(scratch);
        fs::remove_dir_all(&parent).unwrap();
        fs::remove_dir_all(&outside).unwrap();
    }

    #[cfg(unix)]
    #[test]
    fn removing_a_work_area_changes_nothing_behind_links_that_point_outside() {
        use std::os::unix::fs::symlink;

        let directory = workspace("read-only-links");
        let folder = directory.join("folder");
        let file = directory.join("file");
        fs::create_dir(&folder).unwrap();
        fs::write(folder.join("kept"), "kept").unwrap();
        fs::write(&file, "file").unwrap();
        set_mode(&folder, 0o555);
        set_mode(&file, 0o444);
        let scratch = directory.join(".scratch");
        let locked = scratch.join("out");
        fs::create_dir_all(&locked).unwrap();
        symlink(&folder, locked.join("folder")).unwrap();
        symlink(&file, locked.join("file")).unwrap();
        // Makes the first removal fail, so that permissions are changed.
        set_mode(&locked, 0o555);

        drop(Scratch::new(scratch.clone()));

        assert!(!scratch.exists());
        assert_eq!(mode_of(&folder), 0o555);
        assert_eq!(mode_of(&file), 0o444);
        assert_eq!(fs::read_to_string(folder.join("kept")).unwrap(), "kept");
        assert_eq!(fs::read_to_string(&file).unwrap(), "file");
        set_mode(&folder, 0o755);
        fs::remove_dir_all(&directory).unwrap();
    }

    #[test]
    fn work_area_has_an_unguessable_name_and_upload_archives_are_readable_only_by_the_user() {
        let parent = workspace("private");
        let first = Workspace::open(&parent).unwrap();
        let second = Workspace::open(&parent).unwrap();
        assert_ne!(first.directory, second.directory);
        let name = first.directory.file_name().unwrap().to_string_lossy();
        assert!(!name.contains(&std::process::id().to_string()), "{name}");
        let scratch = download_scratch("/data");
        assert_ne!(scratch, download_scratch("/data"));
        assert!(
            scratch
                .file_name()
                .unwrap()
                .to_string_lossy()
                .starts_with(DOWNLOAD_PREFIX)
        );

        fs::write(parent.join("notes.txt"), "secret").unwrap();
        let source = parent.join("notes.txt").display().to_string();
        let entries = upload_entries(&[source]).unwrap();
        let archive = first.upload_archive(1);
        build_archive(&entries, &archive, Arc::default()).unwrap();
        assert!(archive.starts_with(&first.directory));
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let mode = |path: &Path| fs::metadata(path).unwrap().permissions().mode() & 0o777;
            assert_eq!(mode(&first.directory), 0o700);
            assert_eq!(mode(&archive), 0o600);
        }
        first.discard();
        second.discard();
        fs::remove_dir_all(&parent).unwrap();
    }

    #[test]
    fn next_open_removes_work_areas_of_finished_processes_and_keeps_running_ones() {
        let parent = workspace("reclaim");
        let outside = workspace("reclaim-outside");
        let alive = Workspace::open(&parent).unwrap();
        let kept_download = outside.join(format!("{DOWNLOAD_PREFIX}alive"));
        fs::create_dir(&kept_download).unwrap();
        let _scratch = alive.record_download(1, kept_download.clone());

        // The leftovers of a force-killed process. Nobody holds the lock.
        let dead = parent.join("dead");
        fs::create_dir(&dead).unwrap();
        File::create(parent.join("dead.lock")).unwrap();
        fs::write(dead.join("upload-3.tar"), "archive").unwrap();
        let left_download = outside.join(format!("{DOWNLOAD_PREFIX}dead"));
        fs::create_dir(&left_download).unwrap();
        let record = left_download.display().to_string();
        fs::write(dead.join("download-4"), record).unwrap();
        // Names that are not working names are not removed even if recorded.
        let chosen = outside.join("chosen");
        fs::create_dir(&chosen).unwrap();
        let record = chosen.display().to_string();
        fs::write(dead.join("download-5"), record).unwrap();

        let opened = Workspace::open(&parent).unwrap();
        assert!(!dead.exists());
        assert!(!parent.join("dead.lock").exists());
        assert!(!left_download.exists());
        assert!(chosen.exists());
        assert!(alive.directory.exists());
        assert!(kept_download.exists());

        // On exit, removes its own area and the download working directories in the records.
        alive.discard();
        assert!(!alive.directory.exists());
        assert!(!kept_download.exists());
        assert!(opened.directory.exists());
        opened.discard();
        let left: Vec<_> = fs::read_dir(&parent).unwrap().collect();
        assert!(left.is_empty(), "{left:?}");
        fs::remove_dir_all(&parent).unwrap();
        fs::remove_dir_all(&outside).unwrap();
    }

    #[test]
    fn record_remains_while_extracting_thread_holds_the_directory_and_is_removable_later() {
        let parent = workspace("extracting");
        let outside = workspace("extracting-outside");
        let opened = Workspace::open(&parent).unwrap();
        // Something partway through extraction.
        let partial = |path: &Path| {
            fs::create_dir_all(path.join("out").join("data")).unwrap();
            fs::write(path.join("out").join("data").join("a.txt"), "a").unwrap();
        };

        // Even if the aborted task is dropped first, the record remains while the extracting thread
        // holds it, and it can be removed at exit.
        let path = outside.join(format!("{DOWNLOAD_PREFIX}exit"));
        let scratch = Arc::new(opened.record_download(1, path.clone()));
        partial(&path);
        let extracting = scratch.clone();
        drop(scratch);
        assert!(opened.directory.join("download-1").exists());
        opened.discard();
        assert!(!path.exists());
        assert!(!opened.directory.exists());
        assert!(!lock_of(&opened.directory).exists());
        drop(extracting);
        drop(opened);

        // If the process ended before the extracting thread cleaned up, it is found from the record
        // and removed on the next open.
        let opened = Workspace::open(&parent).unwrap();
        let path = outside.join(format!("{DOWNLOAD_PREFIX}killed"));
        let scratch = Arc::new(opened.record_download(2, path.clone()));
        partial(&path);
        let extracting = scratch.clone();
        drop(scratch);
        std::mem::forget(extracting);
        drop(opened);
        let next = reopen_until_removed(&parent, &path);
        assert!(!path.exists());
        next.discard();
        assert!(fs::read_dir(&parent).unwrap().next().is_none());
        fs::remove_dir_all(&parent).unwrap();
        fs::remove_dir_all(&outside).unwrap();
    }

    #[test]
    fn keeps_record_and_lock_if_a_being_written_directory_cannot_be_removed_and_retries_later() {
        let parent = workspace("racing");
        let outside = workspace("racing-outside");
        let opened = Workspace::open(&parent).unwrap();
        let path = outside.join(format!("{DOWNLOAD_PREFIX}racing"));
        let scratch = opened.record_download(1, path.clone());
        let out = path.join("out");
        fs::create_dir_all(&out).unwrap();

        // In place of the extracting thread, keep writing while it is being removed. The directory
        // is not recreated (tar does not recreate it either).
        let stop = Arc::new(AtomicBool::new(false));
        let writer = std::thread::spawn({
            let stop = stop.clone();
            move || {
                let mut count = 0u64;
                while !stop.load(Ordering::SeqCst) {
                    let _ = fs::write(out.join(count.to_string()), "x");
                    count += 1;
                }
            }
        });
        std::thread::sleep(Duration::from_millis(20));
        opened.discard();
        stop.store(true, Ordering::SeqCst);
        writer.join().unwrap();
        // Either it was removed completely, or the record and lock remain. It never removes only
        // the record and loses track of the rest.
        assert!(
            !path.exists()
                || (opened.directory.join("download-1").exists()
                    && lock_of(&opened.directory).exists())
        );

        // Even if the process ends without cleaning up, it is removed on the next open.
        std::mem::forget(scratch);
        drop(opened);
        let next = reopen_until_removed(&parent, &path);
        assert!(!path.exists());
        let left: Vec<_> = fs::read_dir(&parent).unwrap().flatten().collect();
        assert_eq!(left.len(), 2, "{left:?}");
        next.discard();
        fs::remove_dir_all(&parent).unwrap();
        fs::remove_dir_all(&outside).unwrap();
    }

    #[test]
    fn wire_format_with_the_ui() {
        assert_eq!(
            serde_json::to_value(TransferEvent::Progress {
                bytes: 10,
                total: Some(20)
            })
            .unwrap(),
            json!({ "kind": "progress", "bytes": 10, "total": 20 })
        );
        assert_eq!(
            serde_json::to_value(TransferEvent::Files { done: 2 }).unwrap(),
            json!({ "kind": "files", "done": 2 })
        );
        assert_eq!(
            serde_json::to_value(TransferEvent::End {
                error: None,
                path: Some("/tmp/data".into()),
                warning: None,
            })
            .unwrap(),
            json!({ "kind": "end", "error": null, "path": "/tmp/data", "warning": null })
        );
        assert_eq!(
            serde_json::to_value(TransferEvent::End {
                error: None,
                path: Some("/tmp/etc".into()),
                warning: Some("Skipped 1 special file: etc/fifo".into()),
            })
            .unwrap(),
            json!({
                "kind": "end",
                "error": null,
                "path": "/tmp/etc",
                "warning": "Skipped 1 special file: etc/fifo"
            })
        );
    }

    fn status_of(value: serde_json::Value) -> Status {
        serde_json::from_value::<Status>(value).unwrap()
    }

    fn exited(code: &str) -> Status {
        status_of(json!({
            "status": "Failure",
            "message": format!("command terminated with non-zero exit code: exit status {code}"),
            "details": { "causes": [{ "reason": "ExitCode", "message": code }] }
        }))
    }

    #[test]
    fn fails_naming_the_version_without_sending_when_the_precheck_result_does_not_arrive() {
        let refused = precheck(None, b"", "app").unwrap_err();
        assert_eq!(refused, UPLOAD_PRECHECK_UNREPORTED);
        assert!(refused.contains("nothing was uploaded"), "{refused}");
        assert!(refused.contains("Kubernetes 1.30"), "{refused}");
        assert_eq!(
            precheck(Some(status_of(json!({ "status": "Success" }))), b"", "app"),
            Ok(())
        );
        // A failure that arrived becomes the tar reason, as in production.
        assert_eq!(
            precheck(
                Some(exited("2")),
                b"tar: can't change directory to '/missing': No such file or directory\n",
                "app"
            ),
            Err("tar: can't change directory to '/missing': No such file or directory".into())
        );
        assert!(
            precheck(Some(exited("127")), b"", "app")
                .unwrap_err()
                .starts_with("tar is not available in container app")
        );
    }

    #[test]
    fn not_restoring_the_owner_adds_o_to_tar() {
        assert_eq!(
            untar_command("/tmp", UploadOwner::Container),
            ["tar", "-xmof", "-", "-C", "/tmp"]
        );
        assert_eq!(
            untar_command("/tmp", UploadOwner::Archive),
            ["tar", "-xmf", "-", "-C", "/tmp"]
        );
        // Values arriving from the UI.
        assert_eq!(
            serde_json::from_value::<UploadOwner>(json!("container")).unwrap(),
            UploadOwner::Container
        );
        assert_eq!(
            serde_json::from_value::<UploadOwner>(json!("archive")).unwrap(),
            UploadOwner::Archive
        );
    }

    #[test]
    fn picks_only_exact_matches_of_existing_names_from_ls_output() {
        let names = ["app.log", "conf", "new"].map(String::from).to_vec();
        let paths = |destination: &str| {
            names
                .iter()
                .map(|name| in_container(destination, name))
                .collect::<Vec<_>>()
        };
        let ok = status_of(json!({ "status": "Success" }));
        // ls exits non-zero when a name is missing, but decide only by the lines printed.
        let found = existing_names(
            Some(&exited("1")),
            b"/tmp/app.log\n/tmp/conf\n",
            &names,
            &paths("/tmp"),
        );
        assert_eq!(
            found,
            Ok(Some(["app.log", "conf"].map(String::from).to_vec()))
        );
        // Lines that match only partially (another location, a longer name) are not taken.
        let found = existing_names(
            Some(&ok),
            b"/tmp/app.log.1\n/var/conf\n/tmp/new/x\n",
            &names,
            &paths("/tmp"),
        );
        assert_eq!(found, Ok(Some(Vec::new())));
        // Build paths the same way as for tar's -C. . is relative to the working directory, and /
        // and a trailing / do not double separators.
        assert_eq!(paths("."), ["app.log", "conf", "new"]);
        assert_eq!(paths("/"), ["/app.log", "/conf", "/new"]);
        assert_eq!(paths("/tmp/"), ["/tmp/app.log", "/tmp/conf", "/tmp/new"]);
        assert_eq!(
            existing_names(Some(&ok), b"conf\n", &names, &paths(".")),
            Ok(Some(vec!["conf".to_owned()]))
        );
        assert_eq!(
            existing_names(Some(&ok), b"/new\n", &names, &paths("/")),
            Ok(Some(vec!["new".to_owned()]))
        );
        // Paths containing newlines, and paths where busybox ls replaced characters with ?, are
        // recognized as existing too.
        for output in ["/a\nb/conf\n", "/a?b/conf\n"] {
            assert_eq!(
                existing_names(Some(&ok), output.as_bytes(), &names, &paths("/a\nb")),
                Ok(Some(vec!["conf".to_owned()]))
            );
        }
        assert_eq!(
            existing_names(Some(&ok), b"/??/conf\n", &names, &paths("/日本")),
            Ok(Some(vec!["conf".to_owned()]))
        );

        // If there is no ls, it could not be checked, so None.
        for missing in [
            exited("126"),
            exited("127"),
            status_of(json!({
                "status": "Failure",
                "message": "OCI runtime exec failed: exec failed: unable to start container process: exec: \"ls\": executable file not found in $PATH: unknown"
            })),
        ] {
            assert_eq!(
                existing_names(Some(&missing), b"", &names, &paths("/tmp")),
                Ok(None)
            );
        }
        // If how it ended does not arrive, it is unknown whether the output was fully read, so it
        // fails.
        assert!(existing_names(None, b"/tmp/conf\n", &names, &paths("/tmp")).is_err());
    }

    #[test]
    fn skips_only_what_could_not_be_created_because_of_its_name() {
        let marked = |kind| io::Error::new(kind, Unwritable("cannot create x".into()));
        assert!(unnameable(&marked(io::ErrorKind::AlreadyExists)));
        assert!(unnameable(&marked(io::ErrorKind::InvalidFilename)));
        for kind in [
            io::ErrorKind::PermissionDenied,
            io::ErrorKind::StorageFull,
            io::ErrorKind::NotFound,
        ] {
            assert!(!unnameable(&marked(kind)), "{kind}");
        }
        // Those without the mark for failing to create locally (a corrupted archive) are not
        // skipped.
        assert!(!unnameable(&io::Error::new(
            io::ErrorKind::AlreadyExists,
            "the archive is incomplete"
        )));
    }

    #[test]
    fn skipping_six_or_more_uncreatable_names_reports_five_names_and_the_remaining_count() {
        let directory = workspace("extract-unwritable");
        let into = directory.join("out");
        fs::create_dir_all(&into).unwrap();
        let mut entries = vec![("logs/".to_owned(), EntryType::Directory, String::new())];
        for round in ["first", "second"] {
            for index in 0..7 {
                entries.push((
                    format!("logs/f{index}"),
                    EntryType::Regular,
                    round.to_owned(),
                ));
            }
        }
        entries.push(("logs/last".into(), EntryType::Regular, "last".into()));
        let borrowed: Vec<(&str, EntryType, &str)> = entries
            .iter()
            .map(|(path, kind, body)| (path.as_str(), *kind, body.as_str()))
            .collect();
        let skipped = extract(archive_of(&borrowed).as_slice(), &into, "logs").unwrap();
        assert_eq!(skipped.unwritable, 7);
        let reason = "an item with the same name already exists (names that differ only in upper and lower case may count as the same on this computer)";
        let names = (0..5)
            .map(|index| format!("logs/f{index} ({reason})"))
            .collect::<Vec<_>>()
            .join(", ");
        assert_eq!(
            skipped.warning().unwrap(),
            format!("Could not create 7 items on this computer: {names}, and 2 more")
        );
        // Keeps the one that was there first and places the later ones too.
        assert_eq!(fs::read_to_string(into.join("logs/f6")).unwrap(), "first");
        assert_eq!(fs::read_to_string(into.join("logs/last")).unwrap(), "last");

        fs::remove_dir_all(&directory).unwrap();
    }

    #[test]
    fn checks_whether_a_parent_name_is_a_non_directory() {
        let directory = workspace("blocked-parent");
        fs::create_dir_all(directory.join("d")).unwrap();
        fs::write(directory.join("f"), "").unwrap();
        assert!(blocked_by_non_directory(&directory, Path::new("f/x")));
        assert!(blocked_by_non_directory(
            &directory,
            Path::new("./f/deeper/x")
        ));
        assert!(!blocked_by_non_directory(&directory, Path::new("d/x")));
        // If the parent just does not exist yet, it can be created.
        assert!(!blocked_by_non_directory(&directory, Path::new("new/x")));
        // Those without a parent do not count.
        assert!(!blocked_by_non_directory(&directory, Path::new("f")));
        #[cfg(unix)]
        {
            std::os::unix::fs::symlink("d", directory.join("to-dir")).unwrap();
            std::os::unix::fs::symlink("f", directory.join("to-file")).unwrap();
            std::os::unix::fs::symlink("missing", directory.join("dangling")).unwrap();
            // Things can be created under a link to a directory, so it is not a name collision.
            assert!(!blocked_by_non_directory(&directory, Path::new("to-dir/x")));
            assert!(blocked_by_non_directory(&directory, Path::new("to-file/x")));
            assert!(blocked_by_non_directory(
                &directory,
                Path::new("dangling/x")
            ));
        }
        fs::remove_dir_all(&directory).unwrap();
    }

    #[test]
    fn items_blocked_by_a_same_named_file_are_skipped_and_named_in_the_warning() {
        let directory = workspace("extract-file-folder");
        let into = directory.join("out");
        fs::create_dir_all(&into).unwrap();
        // To reproduce on case-sensitive Linux too what happens when Docs (a file) and docs/x
        // collide on case-insensitive macOS and Windows, contents are placed under a file of the
        // same name.
        let archive = archive_of(&[
            ("logs/", EntryType::Directory, ""),
            ("logs/docs", EntryType::Regular, "file"),
            ("logs/docs/inner", EntryType::Regular, "inner"),
            ("logs/docs/deeper/x", EntryType::Regular, "x"),
            ("logs/last", EntryType::Regular, "last"),
        ]);
        let skipped = extract(archive.as_slice(), &into, "logs").unwrap();
        assert_eq!(skipped.unwritable, 2);
        assert_eq!(
            skipped.warning().unwrap(),
            format!(
                "Could not create 2 items on this computer: logs/docs/inner ({SAME_NAME}), logs/docs/deeper/x ({SAME_NAME})"
            )
        );
        // Keeps the file that was there first and places the later ones too.
        assert_eq!(fs::read_to_string(into.join("logs/docs")).unwrap(), "file");
        assert_eq!(fs::read_to_string(into.join("logs/last")).unwrap(), "last");
        fs::remove_dir_all(&directory).unwrap();
    }

    #[test]
    fn when_the_extracted_item_itself_cannot_be_created_fails_instead_of_skipping() {
        let directory = workspace("extract-itself");
        let into = directory.join("out");
        fs::create_dir_all(&into).unwrap();
        fs::write(into.join("app.log"), "old").unwrap();
        let archive = archive_of(&[("app.log", EntryType::Regular, "new")]);
        let refused = extract(archive.as_slice(), &into, "app.log").unwrap_err();
        let message = unwritable_message(&refused).unwrap();
        assert!(
            message.starts_with(
                "cannot create app.log on this computer: an item with the same name already exists"
            ),
            "{message}"
        );
        assert_eq!(fs::read_to_string(into.join("app.log")).unwrap(), "old");
        fs::remove_dir_all(&directory).unwrap();
    }

    #[test]
    fn notice_joins_changed_skipped_and_uncreatable_lines_in_order() {
        let directory = workspace("extract-warnings");
        let archive_path = directory.join("download.tar");
        fs::write(
            &archive_path,
            archive_of(&[
                ("data/", EntryType::Directory, ""),
                ("data/a.log", EntryType::Regular, "a"),
                ("data/link", EntryType::Symlink, "/etc"),
                ("data/a.log", EntryType::Regular, "again"),
            ]),
        )
        .unwrap();
        let place = |changed: Option<String>| {
            let scratch = directory.join(".scratch");
            let _ = fs::remove_dir_all(&scratch);
            fs::create_dir(&scratch).unwrap();
            let warned = std::sync::Mutex::new(None);
            extract_to(
                &archive_path,
                &scratch,
                ("/srv", "data"),
                &directory.join("placed"),
                changed,
                Arc::default(),
                |_, warning: Option<String>| {
                    *warned.lock().unwrap() = warning;
                    Ok(())
                },
            )
            .unwrap();
            warned.into_inner().unwrap().unwrap()
        };
        let link = if cfg!(windows) {
            "Skipped 1 symbolic link: data/link"
        } else {
            "Skipped 1 symbolic link that points outside the folder: data/link"
        };
        let lines = place(Some(
            "1 file changed while it was being read and may be incomplete: data/a.log".into(),
        ));
        let lines = lines.split('\n').collect::<Vec<_>>();
        assert_eq!(lines.len(), 3, "{lines:?}");
        assert_eq!(
            lines[0],
            "1 file changed while it was being read and may be incomplete: data/a.log"
        );
        assert_eq!(lines[1], link);
        assert!(
            lines[2].starts_with("Could not create 1 item on this computer: data/a.log ("),
            "{lines:?}"
        );
        // If there are no changed files, it starts with the skipped items line.
        assert!(place(None).starts_with(&format!("{link}\n")));
        fs::remove_dir_all(&directory).unwrap();
    }

    /// A reader that hands over 1 byte at a time. Checks that lines can be counted even when they
    /// straddle read boundaries.
    struct Trickle<'a>(&'a [u8]);

    impl AsyncRead for Trickle<'_> {
        fn poll_read(
            mut self: std::pin::Pin<&mut Self>,
            _: &mut std::task::Context<'_>,
            buffer: &mut tokio::io::ReadBuf<'_>,
        ) -> std::task::Poll<io::Result<()>> {
            if let Some((first, rest)) = self.0.split_first() {
                buffer.put_slice(&[*first]);
                self.0 = rest;
            }
            std::task::Poll::Ready(Ok(()))
        }
    }

    #[test]
    fn download_stderr_counts_all_changed_file_lines() {
        tauri::async_runtime::block_on(async {
            let changed = |name: &str| format!("tar: {name}: file changed as we read it\n");
            // Counts lines even when they straddle read boundaries.
            let text = format!("{}{}", changed("logs/a.log"), changed("logs/b.log"));
            let read = read_download_stderr(Some(Trickle(text.as_bytes()))).await;
            assert_eq!(read.changed, 2);
            assert_eq!(read.changed_names, ["logs/a.log", "logs/b.log"]);
            assert!(!read.other);
            assert_eq!(read.kept, text.as_bytes());

            // Counts to the last line even beyond 16 KiB. Keeps only the first 5 names.
            let many = (0..1000)
                .map(|index| changed(&format!("logs/{index:04}.log")))
                .collect::<String>();
            assert!(many.len() > STDERR_LIMIT);
            let read = read_download_stderr(Some(many.as_bytes())).await;
            assert_eq!(read.changed, 1000);
            assert_eq!(read.changed_names.len(), SKIPPED_NAMES);
            assert!(!read.other);
            assert_eq!(read.kept.len(), STDERR_LIMIT);

            // If other lines are mixed in, there was a non-matching line. A line without a trailing
            // newline is counted too.
            let mixed = format!(
                "{}tar: logs/c.log: File shrank by 10 bytes; padding with zeros",
                changed("logs/a.log")
            );
            let read = read_download_stderr(Some(mixed.as_bytes())).await;
            assert_eq!(read.changed, 1);
            assert!(read.other);

            // A single line over 16 KiB cannot be checked, so it counts as non-matching.
            let long = changed(&"x".repeat(STDERR_LIMIT));
            let read = read_download_stderr(Some(long.as_bytes())).await;
            assert_eq!(read.changed, 0);
            assert!(read.other);
        });
    }

    #[test]
    fn continues_with_a_warning_when_only_changed_files_and_exit_code_1() {
        let stderr = |text: &str| DownloadStderr {
            kept: text.as_bytes().to_vec(),
            ..DownloadStderr::default()
        };
        let counted = |names: &[&str]| {
            let mut read = DownloadStderr::default();
            for name in names {
                read.line(
                    format!("tar: {name}: file changed as we read it").as_bytes(),
                    false,
                );
            }
            read
        };
        assert_eq!(
            changed_files(Some(&exited("1")), &counted(&["logs/app.log"])).as_deref(),
            Some("1 file changed while it was being read and may be incomplete: logs/app.log")
        );
        assert_eq!(
            changed_files(
                Some(&exited("1")),
                &counted(&["logs/a.log", "logs/b.log", "logs/c.log"])
            )
            .as_deref(),
            Some(
                "3 files changed while they were being read and may be incomplete: logs/a.log, logs/b.log, logs/c.log"
            )
        );
        let six = counted(&["a", "b", "c", "d", "e", "f"]);
        assert_eq!(
            changed_files(Some(&exited("1")), &six).as_deref(),
            Some(
                "6 files changed while they were being read and may be incomplete: a, b, c, d, e, and 1 more"
            )
        );

        // Do not continue when other lines are mixed in, the exit code is 2, how it ended does not
        // arrive, or there are no lines.
        let mut mixed = counted(&["logs/a.log"]);
        mixed.line(b"tar: logs/b.log: Cannot open: Permission denied", false);
        assert_eq!(changed_files(Some(&exited("1")), &mixed), None);
        assert_eq!(
            changed_files(Some(&exited("2")), &counted(&["logs/a.log"])),
            None
        );
        assert_eq!(changed_files(None, &counted(&["logs/a.log"])), None);
        assert_eq!(changed_files(Some(&exited("1")), &stderr("")), None);
        // When not continuing, the failure message is as before.
        let one = counted(&["logs/a.log"]);
        let mut kept = mixed;
        kept.kept = b"tar: logs/b.log: Cannot open: Permission denied\n".to_vec();
        assert_eq!(
            outcome(Some(exited("2")), &kept.kept, "app", DOWNLOAD_UNREPORTED),
            Err("tar: logs/b.log: Cannot open: Permission denied".into())
        );
        assert!(
            outcome(None, &one.kept, "app", DOWNLOAD_UNREPORTED)
                .unwrap_err()
                .contains("connection to the cluster closed")
        );
    }
    /// Wraps script in place of the receiving tar and runs it in a local shell.
    fn wrapped(shell: &str, script: &str) -> std::process::Child {
        std::process::Command::new(shell)
            .args(["-c", STOP_WITH_INPUT, "sh", "sh", "-c", script])
            .stdin(std::process::Stdio::piped())
            .stdout(std::process::Stdio::piped())
            .stderr(std::process::Stdio::piped())
            .spawn()
            .unwrap()
    }

    #[test]
    #[cfg(unix)]
    fn wrapped_command_output_and_exit_code_pass_through_without_shell_messages() {
        for shell in ["dash", "bash"] {
            let mut child = wrapped(shell, "echo out; echo 'tar: a: changed' >&2; exit 3");
            // Keep standard input open until it ends.
            let stdin = child.stdin.take();
            let output = child.wait_with_output().unwrap();
            drop(stdin);
            assert_eq!(output.status.code(), Some(3), "{shell}");
            assert_eq!(output.stdout, b"out\n", "{shell}");
            assert_eq!(output.stderr, b"tar: a: changed\n", "{shell}");
        }
    }

    #[test]
    #[cfg(unix)]
    fn wrapped_command_is_stopped_when_standard_input_ends() {
        for shell in ["dash", "bash"] {
            // Replace with sleep so there is exactly one target the kill reaches.
            let mut child = wrapped(shell, "exec sleep 60");
            let started = Instant::now();
            drop(child.stdin.take());
            assert!(!child.wait().unwrap().success(), "{shell}");
            assert!(started.elapsed() < Duration::from_secs(5), "{shell}");
        }
    }
}
