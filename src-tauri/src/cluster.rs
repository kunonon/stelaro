//! Loading kubeconfig, connecting to clusters, listing resources (including the conversion to
//! Table), getting, creating and updating, listing kinds, Pod requests, limits and usage, and
//! following logs.

use std::collections::BTreeMap;
use std::collections::hash_map::RandomState;
use std::ffi::OsStr;
use std::fmt::Display;
use std::future::Future;
use std::hash::{BuildHasher, Hash};
use std::path::{Path, PathBuf};
use std::pin::Pin;
use std::sync::{Arc, OnceLock};
use std::task::{Context, Poll};
use std::time::Duration;

use futures::{AsyncBufRead, AsyncBufReadExt, AsyncReadExt, Stream, StreamExt};
use k8s_openapi::api::core::v1::Pod;
use k8s_openapi::apimachinery::pkg::apis::meta::v1::{APIGroupList, APIResource, APIResourceList};
use kube::api::{Api, GetParams, ListParams, LogParams, PostParams};
use kube::client::{AuthError, ClientBuilder, ConfigExt};
use kube::config::{
    AuthInfo, ExecConfig, KubeConfigOptions, Kubeconfig, KubeconfigError, NamedAuthInfo,
    NamedCluster, NamedContext,
};
use kube::core::{GroupVersionKind, Request};
use kube::discovery;
use kube::{Client, Config};
use serde::de::DeserializeOwned;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use tower_layer::Layer;
use tower_service::Service;

use crate::auth_exec::{self, OutputFn};
use crate::aws_profile;
use crate::change::{self, ChangeOutcome, Destination, FIELD_MANAGER, destination};
use crate::client_certificate::{Certificates, ClientCertificate};
use crate::connect_failure::{Cause, ConnectFailure, Stage, auth_cause, plain};
use crate::kubeconfig_overlap::{self, Overlap, Overlaps};
use crate::operations::{
    Batch, BoxError, OperationKind, OperationLog, Purpose, Recorder, abandon, error_chain,
    expecting, origin,
};
use crate::read;
use crate::request_info::ObjectName;
use crate::retry::{RetryReads, ThrottleFn};
use crate::sign_in::{
    AuthHooks, Authorize, Authorizer, Refuse, SignIn, SignInRequired, Source, layer_source,
};
use crate::wsl;

// By default, connecting waits 30 seconds. Shorten it so that the UI does not look frozen.
const CONNECT_TIMEOUT: Duration = Duration::from_secs(10);
// How long to wait for one request to finish. A log follow never finishes its response, so no read
// timeout is set on the Client. Instead, requests are cut off after this time (reads go through
// within or within_code, and requests that change the cluster through within_write). A follow is
// cut off after this time only until the response starts, and not after it has started. For
// requests that were not wrapped in within, a layer of the Client (HeadTimeout) cuts off after
// HEAD_TIMEOUT the wait until the response head arrives.
const REQUEST_TIMEOUT: Duration = Duration::from_secs(30);
// How long until HeadTimeout cuts off. For requests that go through within, within must always
// expire first. It is longer than REQUEST_TIMEOUT so that the within_write warning message and the
// failure record made by abandon stay as before.
const HEAD_TIMEOUT: Duration = Duration::from_secs(REQUEST_TIMEOUT.as_secs() + 5);
// Upper limit on waiting for the auth command. Once it passes, requests of that Client are stopped
// (sign_in). It expires before REQUEST_TIMEOUT so that it can be told apart from a slow API server.
const AUTH_TIMEOUT: Duration = Duration::from_secs(REQUEST_TIMEOUT.as_secs() - 5);
// Upper limit on continuing to retry reads against a busy API server (retry). It ends before
// REQUEST_TIMEOUT so that, if rejections continue, the API server's reason can be returned instead
// of a timeout message.
const RETRY_LIMIT: Duration = Duration::from_secs(REQUEST_TIMEOUT.as_secs() - 5);

// Number of lines to go back and show when starting a follow and when reading the previous run.
// Keep it the same as MAX_LOG_LINES in src/domain/log.ts (on opening, read up to the limit the UI
// holds).
const LOG_TAIL_LINES: i64 = 5000;
// Upper limit on the lines sent to the UI at once. Even a Pod with a lot of output is not sent line
// by line.
const LOG_CHUNK_LINES: usize = 200;
/// Large enough for the timestamp of the first line (about 30 characters).
const LOG_HEAD_BYTES: i64 = 64;
// Upper limit on the bytes read as one line. The excess goes into the next line.
const LOG_LINE_BYTES: u64 = 64 * 1024;

// Number of items read at a time (same as kubectl).
const PAGE_SIZE: u32 = 500;
// ponytail: reads continuations up to 10 times (5,000 items) per kind and then stops. A kind that
// was cut off is reported to the UI with truncated. The UI text uses LIST_LIMIT in
// src/domain/resource.ts. If the product of these two changes, make that the same value. To handle
// larger clusters, switch to choosing a namespace before reading.
pub(crate) const MAX_PAGES: usize = 10;

// Have the API server create the same columns as kubectl get. This avoids keeping per-kind column
// definitions here.
pub(crate) const TABLE_ACCEPT: &str = "application/json;as=Table;v=v1;g=meta.k8s.io";

/// Source of the kubeconfig. Pasted text contains credentials, so do not derive Debug or write it
/// to logs.
#[derive(Deserialize, Clone)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum KubeconfigSource {
    /// The standard path (the KUBECONFIG environment variable, otherwise ~/.kube/config).
    Default,
    /// One file, or several joined with the same separator as KUBECONFIG (when passed from the
    /// terminal). The latter are merged by the same rules as the standard path.
    File {
        path: String,
    },
    Text {
        text: String,
    },
    /// KUBECONFIG or ~/.kube/config inside a WSL distribution.
    Wsl {
        distribution: String,
    },
}

/// One entry shown in the cluster picker. It corresponds to a context in the kubeconfig.
#[derive(Serialize, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct ClusterContext {
    pub name: String,
    pub server: Option<String>,
    pub current: bool,
    /// The command that may be executed on connecting. A kubeconfig can specify any command, so
    /// show it in the UI. Values of options that look secret are masked as *** (mask_secret_args).
    pub command: Option<String>,
    /// Verification value (built from definition) that decides whether to connect automatically on
    /// the next launch. The UI stores it and sends it back when connecting automatically. The guard
    /// is in Rust, which rebuilds it from the kubeconfig re-read just before connecting and
    /// compares. None if there is no key (no automatic connection).
    pub fingerprint: Option<String>,
    /// Verification value for a manual connection. Like fingerprint, it is built from the whole
    /// connection definition, but the key is a per-process random number and is not stored. The UI
    /// sends it back on Connect, and Rust rebuilds it from the kubeconfig re-read just before
    /// connecting and compares. This also catches rewrites, between reading the candidates and
    /// pressing Connect, of not only the command and server but also proxy-url, CA, TLS settings
    /// and user fields. None if it cannot be built (no manual connection either).
    pub definition_digest: Option<String>,
    /// Expiry of the client certificate written in the kubeconfig. None for a user that does not
    /// use one.
    pub certificate: Option<ClientCertificate>,
    /// Whether an AWS profile can be chosen when connecting (aws_profile::accepts).
    pub accepts_aws_profile: bool,
    /// Another file listed in KUBECONFIG has a definition of this context, cluster or user with
    /// different contents.
    pub overlaps: Vec<Overlap>,
}

/// Key for the verification value (fingerprint) and the source file marker (seal). A 32-byte random
/// number created per machine and kept outside settings.json.
pub type RestoreKey = [u8; 32];

#[derive(Serialize, Debug, PartialEq, Default)]
#[serde(rename_all = "camelCase")]
pub struct ResourceTable {
    pub columns: Vec<String>,
    /// Columns added by kubectl get -o wide (Pod IP, Node and so on). Not shown in the UI by
    /// default. Returned separately from columns so that what search covers does not change.
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub wide_columns: Vec<String>,
    /// Those of columns and wide_columns that the CRD declared as date. The value is an age, which
    /// changes on every read. Age and the like of built-in kinds are not included, because the API
    /// server returns them as string.
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub elapsed_columns: Vec<String>,
    pub rows: Vec<ResourceRow>,
    /// The count exceeds the limit and the rest was not returned.
    pub truncated: bool,
    /// Marker for receiving the continuation of this list with watch. Attached only to a list that
    /// was read to the end and that had no filter passed.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub cursor: Option<ListCursor>,
}

/// The point at which the list was read. The UI does not read the contents and passes it as is to
/// watch_resources (in lib.rs; the watch itself is in listing.rs). It also holds the column
/// definitions. In a watch, column definitions are attached only to the first event, and if that is
/// a bookmark, kube discards it.
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct ListCursor {
    pub resource_version: String,
    pub columns: Vec<TableColumn>,
}

#[derive(Serialize, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct ResourceRow {
    pub key: String,
    pub name: String,
    pub namespace: Option<String>,
    pub cells: Vec<String>,
    /// Values of wide_columns.
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub wide_cells: Vec<String>,
    /// Pod requests and limits. Attached only to Pod lists.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub resources: Option<PodResources>,
    /// Limits of each container (including sidecars) that has limits. Used to determine the
    /// container closest to its limit. Attached only to Pod lists.
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub container_limits: Vec<ContainerLimits>,
    /// Names of containers whose previous run (before restarting) logs can be read. Attached only
    /// to Pod lists.
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub previous_containers: Vec<String>,
    /// The resource reduced to the object fields chosen by `fields` (read::shown). Not attached to
    /// lists that do not pass `fields`.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub object: Option<Value>,
}

/// Pod requests and limits. The sum of the containers and the init containers with restartPolicy:
/// Always (native sidecars), with CPU in millicores and memory in bytes. Ordinary init containers
/// finish first and are not counted. requests is the sum of the containers that specify it. limits
/// has a sum only when every container (including sidecars) specifies it (if even one does not, the
/// Pod as a whole has no limit).
#[derive(Serialize, Debug, PartialEq, Default)]
#[serde(rename_all = "camelCase")]
pub struct PodResources {
    pub cpu_request: Option<f64>,
    pub cpu_limit: Option<f64>,
    pub memory_request: Option<f64>,
    pub memory_limit: Option<f64>,
}

/// Limits of one container. CPU is in millicores, memory in bytes.
#[derive(Serialize, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct ContainerLimits {
    pub name: String,
    pub cpu_limit: Option<f64>,
    pub memory_limit: Option<f64>,
}

/// CPU and memory requests, limits and usage shown in the details. CPU is in millicores, memory in
/// bytes.
#[derive(Serialize, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct CpuMemoryUsage {
    #[serde(flatten)]
    pub resources: PodResources,
    /// Usage. None when it could not be read, and for containers that are not measured (such as not
    /// running).
    pub cpu: Option<f64>,
    pub memory: Option<f64>,
}

/// Requests, limits and usage of one container (including sidecars). One row of Resources in the
/// details.
#[derive(Serialize, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct ContainerCpuMemoryUsage {
    pub name: String,
    /// An init container with restartPolicy: Always (a native sidecar).
    pub sidecar: bool,
    #[serde(flatten)]
    pub usage: CpuMemoryUsage,
}

/// Requests, limits and usage of one Pod. Native sidecars are listed after the containers. Ordinary
/// init containers are not included, as in the list.
#[derive(Serialize, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct PodCpuMemoryUsage {
    pub containers: Vec<ContainerCpuMemoryUsage>,
    /// Total for the Pod. Determined the same way as in the list (limits is present only when every
    /// container specifies it).
    pub total: CpuMemoryUsage,
    /// Why the usage could not be read.
    pub usage_error: Option<String>,
    /// Whether usage may be re-read automatically. false for failures that will not fix themselves
    /// (4xx except 408 and 429).
    pub retryable: bool,
}

/// Usage of the Pods in a list. If it could not be read, pods is empty and the reason goes into
/// usage_error.
#[derive(Serialize, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct PodUsageList {
    pub pods: Vec<PodUsage>,
    pub usage_error: Option<String>,
    /// Whether usage may be re-read automatically. false for failures that will not fix themselves
    /// (4xx except 408 and 429).
    pub retryable: bool,
}

/// Why the usage could not be read, and whether it may be re-read automatically.
type UsageFailure = (String, bool);

fn usage_failure((code, message): (Option<u16>, String)) -> UsageFailure {
    (message, retryable(code))
}

/// When the usage of one running Pod could not be read. A Pod that has just started returns 404
/// until metrics-server measures it, and can be read once measured, so a 404 is re-read.
fn pod_usage_failure((code, message): (Option<u16>, String)) -> UsageFailure {
    (message, code == Some(404) || retryable(code))
}

/// Pod usage. The sum over containers, with CPU in millicores and memory in bytes.
#[derive(Serialize, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct PodUsage {
    pub namespace: String,
    pub name: String,
    pub cpu: f64,
    pub memory: f64,
    /// Usage per container.
    pub containers: Vec<ContainerUsage>,
}

#[derive(Serialize, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct ContainerUsage {
    pub name: String,
    pub cpu: Option<f64>,
    pub memory: Option<f64>,
}

/// Location of one resource. The values come from the UI.
#[derive(Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ResourceRef {
    pub group: String,
    pub version: String,
    pub plural: String,
    pub namespace: Option<String>,
    pub name: String,
}

/// How to send a manifest. Create creates (POST), Update replaces (PUT). There is no merging with
/// the existing object, and no automatic choice between create and update, as kubectl apply does.
#[derive(Deserialize, Clone, Copy)]
#[serde(rename_all = "camelCase")]
pub enum ApplyMode {
    Create,
    Update,
}

/// A log being followed. Lines that arrive are streamed in batches.
pub type LogChunks = Pin<Box<dyn Stream<Item = Vec<std::io::Result<String>>> + Send>>;

/// Connection candidates. missing is the location searched when there was no file at the standard
/// path. skipped is the paths listed in KUBECONFIG that did not exist and were skipped (always
/// empty for File and Pasted text).
#[derive(Serialize, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct ContextList {
    pub contexts: Vec<ClusterContext>,
    pub missing: Option<String>,
    pub skipped: Vec<String>,
    /// Marker of the source file (built from seal_input). The UI stores it and has
    /// list_restored_contexts check it before reading that file on the next launch. Attached only
    /// for File, when there is a key.
    pub seal: Option<String>,
    /// The verification key was created in this launch (it was missing or had the wrong length).
    /// Verification values stored in the previous launch will not match, so the UI shows "cannot
    /// verify" rather than "changed". The command in lib.rs sets it.
    pub key_renewed: bool,
}

/// key is the key for the verification value (fingerprint) and the marker (seal). Without it, the
/// candidates' fingerprint and seal are None.
pub fn list_contexts(
    source: &KubeconfigSource,
    log: &OperationLog,
    key: Option<&RestoreKey>,
) -> Result<ContextList, String> {
    let (kubeconfig, skipped, overlaps) = read_kubeconfig(source, None, log)?;
    Ok(context_list(
        kubeconfig,
        skipped,
        &overlaps,
        match source {
            KubeconfigSource::Wsl { .. } => None,
            _ => std::env::var_os("KUBECONFIG"),
        }
        .as_deref(),
        match source {
            KubeconfigSource::Wsl { distribution } => Some(wsl::default_target(distribution)),
            _ => default_path(),
        },
        source,
        key,
    ))
}

/// Candidates of a file to restore at startup. If the marker does not match, returns Unsealed
/// without reading the file.
#[derive(Serialize, Debug, PartialEq)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum RestoredContexts {
    Listed {
        list: ContextList,
    },
    /// The marker does not match, it is not a file, or there is no key. The file has not been read.
    Unsealed,
}

/// Reads candidates from a file or WSL saved in the previous launch. Reads only when the saved
/// marker matches the one rebuilt with the key. Even if only settings.json is rewritten, this keeps
/// the app from going to read, just by starting, a path the user never chose (such as a Windows UNC
/// path).
pub fn list_restored_contexts(
    source: &KubeconfigSource,
    seal: &str,
    log: &OperationLog,
    key: Option<&RestoreKey>,
) -> Result<RestoredContexts, String> {
    let sealed = match (source, key) {
        (KubeconfigSource::File { path }, Some(key)) => verify_path(key, path, seal),
        (KubeconfigSource::Wsl { distribution }, Some(key)) => {
            verify(key, &wsl_seal_input(distribution), seal)
        }
        _ => false,
    };
    if !sealed {
        return Ok(RestoredContexts::Unsealed);
    }
    list_contexts(source, log, key).map(|list| RestoredContexts::Listed { list })
}

/// Candidates of one file in a folder. Produces the same values as opening it with File.
pub(crate) fn file_contexts(
    kubeconfig: Kubeconfig,
    source: &KubeconfigSource,
    key: Option<&RestoreKey>,
) -> ContextList {
    context_list(Some(kubeconfig), Vec::new(), &[], None, None, source, key)
}

/// Builds candidates from the kubeconfig that was read. If there is no file, returns the searched
/// location in the same text as the Operation Log. source is where it was read from, and key is the
/// key for creating the verification value and marker to store.
fn context_list(
    kubeconfig: Option<Kubeconfig>,
    skipped: Vec<String>,
    overlaps: &[Overlap],
    env: Option<&OsStr>,
    default: Option<PathBuf>,
    source: &KubeconfigSource,
    key: Option<&RestoreKey>,
) -> ContextList {
    let seal = key.and_then(|key| match source {
        KubeconfigSource::File { path } => Some(sign_path(key, path)),
        KubeconfigSource::Wsl { distribution } => Some(sign(key, &wsl_seal_input(distribution))),
        _ => None,
    });
    match kubeconfig {
        Some(kubeconfig) => ContextList {
            contexts: contexts(&kubeconfig, source, key, overlaps),
            missing: None,
            skipped,
            seal,
            key_renewed: false,
        },
        None => ContextList {
            contexts: Vec::new(),
            missing: Some(default_target(env, default)),
            skipped,
            seal,
            key_renewed: false,
        },
    }
}

/// Reads the kubeconfig and records that it was read. The contents of pasted text are not recorded.
/// None if there is no file at the standard path. The second and later values are the same as load.
fn read_kubeconfig(
    source: &KubeconfigSource,
    context: Option<&str>,
    log: &OperationLog,
) -> Result<Loaded, String> {
    let target = match source {
        KubeconfigSource::Default => {
            default_target(std::env::var_os("KUBECONFIG").as_deref(), default_path())
        }
        KubeconfigSource::File { path } => path.clone(),
        KubeconfigSource::Text { .. } => "pasted kubeconfig".to_owned(),
        KubeconfigSource::Wsl { distribution } => {
            format!("kubeconfig in WSL {distribution}")
        }
    };
    log.record(
        OperationKind::File,
        context,
        "read",
        target,
        || match source {
            KubeconfigSource::Wsl { distribution } => wsl::load(distribution),
            _ => load(source).map_err(kubeconfig_message),
        },
    )
}

/// Runs read_kubeconfig on a thread that does not block the async runtime workers. Some locations,
/// such as a home directory on a network, take time to read. If there is no file, returns an empty
/// kubeconfig, and connecting fails with "context not found".
async fn read_kubeconfig_blocking(
    source: &KubeconfigSource,
    context: &str,
    log: &Arc<OperationLog>,
) -> Result<Kubeconfig, String> {
    let (source, context, log) = (source.clone(), context.to_owned(), log.clone());
    tauri::async_runtime::spawn_blocking(move || read_kubeconfig(&source, Some(&context), &log))
        .await
        .map_err(|error| error.to_string())?
        .map(|(kubeconfig, ..)| kubeconfig.unwrap_or_default())
}

/// Context name of the compose development cluster (k3s). The cargo test -- --ignored tests connect
/// to it.
#[cfg(test)]
pub const DEV_CONTEXT: &str = "stelaro-dev";

/// Connects and returns the API server URL (with credentials removed). Fetching the version
/// confirms that it is actually reachable. All requests this Client sends are recorded in log.
/// Connections from the UI go through connect_shown. This is for tests that do not have the shown
/// command.
#[cfg(test)]
pub async fn connect(
    source: &KubeconfigSource,
    context: &str,
    log: &Arc<OperationLog>,
) -> Result<(Client, String), String> {
    let kubeconfig = read_kubeconfig_blocking(source, context, log).await?;
    let (command, _) = context_command(&kubeconfig, context, None);
    let namespace = default_namespace(&kubeconfig, context);
    let config = context_config(kubeconfig, context, namespace).await?;
    let (client, server, _) = connect_with(config, context, command, log, None)
        .await
        .map_err(|failure| failure.message)?;
    Ok((client, server))
}

/// Kubernetes version of the API server. The values are as the API server returned them (minor can
/// also take the form "33+").
#[derive(Serialize, Clone, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct ServerVersion {
    pub git_version: String,
    pub major: String,
    pub minor: String,
}

/// Values from the time of connecting. The connection table holds them so that, when the same
/// connection is retried (reconnect), it can be re-read from the same source and context and
/// checked to have the same command, API server, proxy and TLS settings as when it connected. The
/// text of a pasted kubeconfig, like the credentials the Client holds, stays in memory until the
/// tab is closed.
#[derive(Clone)]
pub struct ConnectionOrigin {
    pub source: KubeconfigSource,
    pub context: String,
    /// Verification value of the command whose execution was approved on connecting (the one shown
    /// in the cluster picker).
    pub command_digest: Option<String>,
    /// The AWS profile chosen on connecting.
    pub aws_profile: Option<String>,
    /// URL of the connected API server (with credentials removed).
    pub server: String,
    /// Names and verification values of the proxy and TLS settings (target_settings).
    pub target_settings: [(&'static str, String); 4],
    /// Where manifests with no namespace are created. It does not change on reconnect, so that it
    /// does not diverge from the UI's namespace.
    pub default_namespace: String,
}

/// The value to compare with the re-read kubeconfig before connecting. If neither matches, refuse
/// without executing anything.
#[derive(Deserialize, Debug)]
#[serde(
    tag = "kind",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
pub enum ConnectProof {
    /// Verification value of the whole connection definition of the candidate the user saw in the
    /// cluster picker before pressing Connect (ClusterContext::definition_digest).
    Shown { definition_digest: String },
    /// Verification value saved in the previous launch, for connecting automatically at startup
    /// (ClusterContext::fingerprint).
    Restored { fingerprint: String },
}

/// Why connect_shown did not connect.
#[derive(Debug, PartialEq)]
pub enum ConnectError {
    /// The verification value (of the shown candidate, or the saved one) does not match the re-read
    /// kubeconfig. The UI shows it distinguishably as "changed" (the message and the next step
    /// depend on which value was sent).
    Changed,
    Failed(ConnectFailure),
}

impl From<ConnectFailure> for ConnectError {
    fn from(failure: ConnectFailure) -> Self {
        Self::Failed(failure)
    }
}

impl From<String> for ConnectError {
    fn from(message: String) -> Self {
        Self::Failed(message.into())
    }
}

/// Same as connect, but compares the kubeconfig re-read for the connection with proof and, if they
/// do not match, refuses without executing anything. Even if the file is rewritten between reading
/// the candidates and connecting, or since the previous launch, no command that was not shown is
/// executed, and no credentials are sent to a destination that was not shown or with TLS settings
/// different from when it was shown. In both cases the verification value is rebuilt with the key
/// from the whole re-read connection definition and compared, and Changed is returned if it
/// differs. aws_profile is the profile to apply to the aws command. It is included in the Restored
/// verification value, so it is refused if it differs from the saved value. The key for Shown is a
/// per-process random number (shown_key), and the key for Restored is the key saved per machine
/// (key). The compared kubeconfig is used as is for the connection and is not re-read after the
/// comparison. hooks is where this Client's authentication state is reported. Dropping the returned
/// Future partway (cancellation) also ends a running auth command. The UI uses the URL to tell
/// apart tabs with the same name, and the namespace to filter the first list.
pub async fn connect_shown(
    source: &KubeconfigSource,
    context: &str,
    proof: &ConnectProof,
    aws_profile: Option<&str>,
    key: Option<&RestoreKey>,
    hooks: Option<AuthHooks>,
    log: &Arc<OperationLog>,
) -> Result<Connected, ConnectError> {
    let (kubeconfig, fingerprint) =
        proven_kubeconfig(source, context, proof, aws_profile, key, log).await?;
    let (command, digest) = context_command(&kubeconfig, context, aws_profile);
    let namespace = context_namespace(&kubeconfig, context);
    let default = default_namespace(&kubeconfig, context);
    let config = context_config(kubeconfig, context, default.clone()).await?;
    let auth = config.auth_info.clone();
    let settings = target_settings(&config);
    let (client, server, version) = connect_with(config, context, command, log, hooks).await?;
    let origin = ConnectionOrigin {
        source: source.clone(),
        context: context.to_owned(),
        command_digest: digest,
        aws_profile: aws_profile.map(str::to_owned),
        server,
        target_settings: settings,
        default_namespace: default,
    };
    Ok(Connected {
        client,
        origin,
        fingerprint,
        namespace,
        certificate: connected_certificate(auth).await,
        version,
    })
}

/// A connection that connect_shown made.
pub struct Connected {
    pub client: Client,
    /// Values from the time of connecting (including the API server URL), used for retrying.
    pub origin: ConnectionOrigin,
    /// Verification value to store for the next launch. It includes the chosen AWS profile. None if
    /// there is no key.
    pub fingerprint: Option<String>,
    /// The namespace written in the context.
    pub namespace: Option<String>,
    pub certificate: Option<ClientCertificate>,
    pub version: ServerVersion,
}

/// The re-read kubeconfig with the AWS profile applied, and the verification value to store.
/// Changed if it does not match the verification value sent, or if the profile could not be
/// applied. Connecting and the request that waits for reachability (reachability.rs) go through the
/// same verification.
pub(crate) async fn proven_kubeconfig(
    source: &KubeconfigSource,
    context: &str,
    proof: &ConnectProof,
    aws_profile: Option<&str>,
    key: Option<&RestoreKey>,
    log: &Arc<OperationLog>,
) -> Result<(Kubeconfig, Option<String>), ConnectError> {
    let mut kubeconfig = read_kubeconfig_blocking(source, context, log).await?;
    let input = |aws_profile| {
        let named = &kubeconfig.contexts;
        let named = named.iter().find(|named| named.name == context)?;
        definition(source, &kubeconfig, named, aws_profile)
    };
    let saving = input(aws_profile);
    // The value shown in the cluster picker is from before the profile was chosen.
    let proven = match proof {
        ConnectProof::Shown { definition_digest } => {
            proves(shown_key(), input(None).as_deref(), definition_digest)
        }
        ConnectProof::Restored { fingerprint } => proves(key, saving.as_deref(), fingerprint),
    };
    if !proven
        || aws_profile.is_some_and(|profile| !aws_profile::apply(&mut kubeconfig, context, profile))
    {
        return Err(ConnectError::Changed);
    }
    let fingerprint = key.zip(saving).map(|(key, input)| sign(key, &input));
    Ok((kubeconfig, fingerprint))
}

/// Client certificate of the connection that was made. kube has already read the same files, so
/// network locations are read too.
async fn connected_certificate(auth: AuthInfo) -> Option<ClientCertificate> {
    tokio::task::spawn_blocking(move || {
        let mut certificates = Certificates::default();
        certificates.network = true;
        certificates.of(&auth)
    })
    .await
    .ok()
    .flatten()
}

// When a reconnect did not find the same command as on connecting. The cluster picker re-reads the
// candidates and shows them again, but a connected tab has no cluster picker. Have the user look at
// the command and then connect in a new tab.
const RECONNECT_COMMAND_CHANGED: &str = "The auth command for this context changed in the kubeconfig after this tab connected, \
     so it was not run. Open a new tab to check the command and connect";

/// Reconnects. Re-reads the kubeconfig from the same source and context as on connecting and
/// creates a new Client. If the command differs from when it connected, or the API server, the
/// proxy or the TLS settings have changed, fails without executing anything. The default namespace
/// keeps the value from the time of connecting. The second value is the re-read API server version
/// (it can be upgraded while connected).
pub async fn reconnect(
    connected: &ConnectionOrigin,
    hooks: Option<AuthHooks>,
    log: &Arc<OperationLog>,
) -> Result<(Client, Option<ClientCertificate>, ServerVersion), ConnectFailure> {
    let (config, command) = reconnect_config(connected, log).await?;
    let auth = config.auth_info.clone();
    let (client, _, version) =
        connect_with(config, &connected.context, command, log, hooks).await?;
    Ok((client, connected_certificate(auth).await, version))
}

/// The checks of reconnect before executing the command. Re-reads, checks in order that the context
/// exists, the command verification value, the API server, and the proxy and TLS settings, and
/// returns the connection config and the masked command used for the record. Check for a missing
/// context first: without the context there is no command either, and the reported reason would
/// wrongly be that the command changed.
async fn reconnect_config(
    connected: &ConnectionOrigin,
    log: &Arc<OperationLog>,
) -> Result<(Config, Option<String>), String> {
    let (_, config, command) = confirmed_context(connected, log).await?;
    Ok((config, command))
}

/// Checks, without executing the command, that the target and the proxy and TLS settings used to
/// reach it are still the same as on connecting, and returns the context entry of the kubeconfig.
/// Used to point an external terminal at the connected target.
pub(crate) async fn confirmed_context(
    connected: &ConnectionOrigin,
    log: &Arc<OperationLog>,
) -> Result<(NamedContext, Config, Option<String>), String> {
    let context = connected.context.as_str();
    let mut kubeconfig = read_kubeconfig_blocking(&connected.source, context, log).await?;
    let Some(named) = kubeconfig
        .contexts
        .iter()
        .find(|named| named.name == context)
        .cloned()
    else {
        return Err(format!(
            "The context {context} is no longer in the kubeconfig. Open a new tab to choose a context"
        ));
    };
    let aws_profile = connected.aws_profile.as_deref();
    if let Some(profile) = aws_profile {
        // If it can no longer be applied, the command verification value does not match.
        aws_profile::apply(&mut kubeconfig, context, profile);
    }
    let (command, digest) = context_command(&kubeconfig, context, aws_profile);
    if digest != connected.command_digest {
        return Err(RECONNECT_COMMAND_CHANGED.to_owned());
    }
    let config = context_config(kubeconfig, context, connected.default_namespace.clone()).await?;
    let server = origin(&config.cluster_url);
    if server != connected.server {
        return Err(format!(
            "The kubeconfig now points this context at a different API server ({server}). \
             Open a new tab to connect to it"
        ));
    }
    let changed: Vec<_> = target_settings(&config)
        .into_iter()
        .filter(|setting| !connected.target_settings.contains(setting))
        .map(|(name, _)| name)
        .collect();
    if !changed.is_empty() {
        return Err(format!(
            "Connection settings of this context changed after this tab connected: {}. \
             Nothing was run. Check them, then open a new tab to connect",
            changed.join(", ")
        ));
    }
    Ok((named, config, command))
}

/// Names and verification values of the settings that decide through what, and with which server
/// verification, credentials are sent. Built from the values the Client uses, not the kubeconfig
/// text, so that the same CA written in another way matches and new contents of the same CA file
/// do not. A proxy URL can contain a password, so only the verification value is kept.
fn target_settings(config: &Config) -> [(&'static str, String); 4] {
    [
        ("proxy-url", digest(&config.proxy_url)),
        ("tls-server-name", digest(&config.tls_server_name)),
        (
            "insecure-skip-tls-verify",
            digest(config.accept_invalid_certs),
        ),
        ("certificate-authority", digest(&config.root_cert)),
    ]
}

/// The command of the context. The first is the masked string used in records and error messages,
/// the second the verification value. aws_profile is the profile applied to the kubeconfig and is
/// shown before the command, as in the cluster picker.
fn context_command(
    kubeconfig: &Kubeconfig,
    context: &str,
    aws_profile: Option<&str>,
) -> (Option<String>, Option<String>) {
    let command = kubeconfig
        .contexts
        .iter()
        .filter(|named| named.name == context)
        .find_map(|named| named.context.as_ref())
        .and_then(|context| user_command(kubeconfig, context));
    (
        command.as_ref().map(|command| {
            let assigned = aws_profile.map(aws_profile::assignment);
            let words = shown_command(&command.words);
            assigned
                .into_iter()
                .chain([words])
                .collect::<Vec<_>>()
                .join(" ")
        }),
        command.as_ref().map(command_digest),
    )
}

/// Where manifests with no namespace are created. The namespace written in the context, or default
/// if absent or empty. context_namespace is the single source of the value, so that it does not
/// diverge from the namespace returned to the UI.
fn default_namespace(kubeconfig: &Kubeconfig, context: &str) -> String {
    context_namespace(kubeconfig, context).unwrap_or_else(|| "default".to_owned())
}

/// The namespace written in the context. None if not written or empty. kube's Config fills in
/// "default" when it is not written, so read it from the kubeconfig to tell whether it was written.
fn context_namespace(kubeconfig: &Kubeconfig, context: &str) -> Option<String> {
    kubeconfig
        .contexts
        .iter()
        .find(|named| named.name == context)
        .and_then(|named| named.context.as_ref())
        .and_then(|context| context.namespace.clone())
        .filter(|namespace| !namespace.is_empty())
}

/// Builds the connection config of the context. Does not execute the command yet. default_namespace
/// is where manifests with no namespace are created (it becomes Client::default_namespace). It is
/// separated from connecting so that a reconnect can check the contents of the config (such as the
/// API server URL) before executing the command.
pub(crate) async fn context_config(
    kubeconfig: Kubeconfig,
    context: &str,
    default_namespace: String,
) -> Result<Config, String> {
    let options = KubeConfigOptions {
        context: Some(context.to_owned()),
        ..Default::default()
    };
    let mut config = Config::from_custom_kubeconfig(kubeconfig, &options)
        .await
        .map_err(|error| error.to_string())?;
    config.connect_timeout = Some(CONNECT_TIMEOUT);
    config.read_timeout = None;
    config.default_namespace = default_namespace;
    Ok(config)
}

/// Creates a Client from the config and confirms that it is reachable. The exec command of the
/// kubeconfig is executed here. command is the masked string used for the record's Target and error
/// messages. hooks is where this Client's authentication state is reported. The second returned
/// value is the API server URL with credentials removed (same rules as the Operation Log Target),
/// and the third is the API server version.
async fn connect_with(
    config: Config,
    context: &str,
    command: Option<String>,
    log: &Arc<OperationLog>,
    hooks: Option<AuthHooks>,
) -> Result<(Client, String, ServerVersion), ConnectFailure> {
    // The shown command does not change with time, but the record that it was executed is kept only
    // when kube actually executes it.
    let command_runs = !uses_cached_gcp_token(&config.auth_info);
    let server = origin(&config.cluster_url);
    let proxy = config.proxy_url.as_ref().map(origin);
    let exec = config.auth_info.exec.clone();

    let mut recorder = Recorder::new(log.clone(), context, &config.cluster_url);
    let mut on_throttled: ThrottleFn = Arc::new(|| {});
    let mut sign_in = SignIn::new(|| {});
    let mut on_output = None;
    if let Some(hooks) = hooks {
        recorder = recorder
            .with_connection(Some(hooks.connection_id))
            .with_status(Some(hooks.on_status));
        on_throttled = hooks.on_throttled;
        sign_in = hooks.sign_in;
        on_output = hooks.on_output;
    }
    // The standard error of a command that exited successfully is not in kube's error value. Keep
    // it as a clue for when the output cannot be read.
    let written = Arc::new(std::sync::Mutex::new(String::new()));
    if let Some(forward) = on_output.take() {
        let written = written.clone();
        on_output = Some(Arc::new(move |text: &str| {
            auth_exec::push_tail(&mut written.lock().unwrap(), text);
            forward(text);
        }));
    }
    let build = async {
        build_client(
            config,
            command.as_deref(),
            &recorder,
            &sign_in,
            AUTH_TIMEOUT,
            on_throttled,
            on_output,
        )
        .await
        .map_err(|error| {
            let written = written.lock().unwrap().clone();
            client_failure(error, command.as_deref(), exec.as_ref(), &written)
        })
    };
    let client = match &command {
        // ponytail: only the execution at connect time is recorded. Re-executions because a token
        // expired are not recorded (a failure remains as the failure of the request that was
        // waiting). The gcp command runs inside kube and cannot be wrapped on its own, so wrap the
        // whole Client creation. Failures such as loading certificates after the command also
        // become the error of this record.
        Some(command) if command_runs => {
            log.record_async(
                OperationKind::Command,
                Some(context),
                "run",
                command.clone(),
                false,
                build,
            )
            .await
        }
        _ => build.await,
    }?;
    // Reading the version also confirms that it is actually reachable. On failure, determine the
    // stage from the error before it is turned into a message.
    let mut failure = None;
    let version = within(futures::TryFutureExt::inspect_err(
        client.apiserver_version(),
        |error| {
            let place = ConnectFailure::request(Some(error), String::new(), proxy.clone());
            failure = Some((place, is_connection_failure(error)));
        },
    ))
    .await
    .map_err(|reason| match failure {
        None => ConnectFailure::request(None, reason, proxy.clone()),
        // An auth command failure already has a message with standard error separated out.
        Some((failure, _)) if !failure.message.is_empty() => failure,
        Some((failure, connection_failed)) => ConnectFailure {
            message: if failure.cause == Some(Cause::TimedOut)
                && failure.stage == Some(Stage::Unknown)
            {
                format!(
                    "no connection to the API server within {} seconds",
                    CONNECT_TIMEOUT.as_secs()
                )
            } else if connection_failed {
                format!("could not connect to the API server: {reason}")
            } else {
                reason
            },
            ..failure
        },
    })?;
    let version = ServerVersion {
        git_version: version.git_version,
        major: version.major,
        minor: version.minor,
    };
    Ok((client, server, version))
}

/// Failure when creating the Client. For an auth command failure, separate standard error from the
/// message. written is the tail of what the command wrote to standard error. Used when it exited
/// successfully but the output could not be read.
fn client_failure(
    error: kube::Error,
    command: Option<&str>,
    exec: Option<&ExecConfig>,
    written: &str,
) -> ConnectFailure {
    let missing = match &error {
        kube::Error::Auth(AuthError::AuthExecStart(error)) => {
            exec.and_then(|exec| auth_exec::missing(exec, error))
        }
        _ => None,
    };
    let (output, cause) = match &error {
        kube::Error::Auth(auth) => (auth_output(auth), auth_cause(auth)),
        _ => (None, None),
    };
    let output = output.or_else(|| {
        (cause == Some(Cause::CommandOutputInvalid) && !written.trim().is_empty())
            .then(|| written.to_owned())
    });
    let cause = missing.map(Into::into).or(cause);
    let from_command = command.is_some() && matches!(error, kube::Error::Auth(_));
    let message = client_message(error, command);
    if from_command {
        ConnectFailure::auth(message, output.as_deref(), cause)
    } else {
        message.into()
    }
}

/// Creates a Client with layers added from the config. If there is a command (masked string),
/// executes the kubeconfig command exactly once here.
///
/// Left to kube, just creating it executes the same command 3 times (the auth layer, the TLS
/// config, the certificate expiry), and afterwards it executes it again on the next request every
/// time it fetches a token, even after a failure. So obtain the credentials first, pass kube the
/// config with authentication settings removed, and attach the token inside Authorize. Client
/// certificate and impersonate settings are kept. exec can also return a certificate, so it is run
/// with auth_exec, while gcp's cmd-path is token only, so kube's auth layer is used. Dropping the
/// returned Future partway ends the command run with auth_exec (gcp's cmd-path cannot be stopped).
pub(crate) async fn build_client(
    mut config: Config,
    command: Option<&str>,
    recorder: &Recorder,
    sign_in: &Arc<SignIn>,
    auth_timeout: Duration,
    on_throttled: ThrottleFn,
    on_output: Option<OutputFn>,
) -> kube::Result<Client> {
    let mut source = None;
    if command.is_some() && config.auth_info.auth_provider.is_none() {
        source = auth_exec::take(&mut config.auth_info, on_output)
            .await
            .map_err(kube::Error::Auth)?;
    }
    let command = command.map(str::to_owned);
    let (recorder, sign_in) = (recorder.clone(), sign_in.clone());
    // Reading certificates and the gcp command block the thread until they finish. Do it on a
    // thread that does not block the async runtime.
    tokio::task::spawn_blocking(move || {
        assemble(
            config,
            source,
            command.as_deref(),
            recorder,
            sign_in,
            auth_timeout,
            on_throttled,
        )
    })
    .await
    .map_err(|error| kube::Error::Service(Box::new(error)))?
}

fn assemble(
    mut config: Config,
    source: Option<Source>,
    command: Option<&str>,
    recorder: Recorder,
    sign_in: Arc<SignIn>,
    auth_timeout: Duration,
    on_throttled: ThrottleFn,
) -> kube::Result<Client> {
    // kube's default retry also retries writes. Retry only reads, with RetryReads.
    config.default_retry = false;
    let source = match command {
        Some(_) if config.auth_info.auth_provider.is_some() => {
            let source = config.auth_layer()?.map(|layer| layer_source(&layer));
            config.auth_info.auth_provider = None;
            source
        }
        _ => source,
    };
    let authorizer = source.zip(command).map(|(source, command)| {
        // Use only one authentication method. If lower-priority settings remain, kube uses them
        // too.
        config.auth_info = AuthInfo {
            exec: None,
            token: None,
            token_file: None,
            username: None,
            password: None,
            ..std::mem::take(&mut config.auth_info)
        };
        Authorizer::new(source, sign_in.clone(), command, auth_timeout)
    });
    // with_layer wraps outside the current stack. RetryReads is inside Authorize, so a retry does
    // not run the auth command each time, and inside Recorder, so a retried request is still one
    // record. HeadTimeout and Authorize are inside Recorder, so timeouts and authentication
    // failures remain as failures in the Operation Log. Refuse is outside, so requests rejected
    // without being sent after stopping are not kept.
    Ok(ClientBuilder::try_from(config)?
        .with_layer(&RetryReads {
            on_throttled,
            limit: RETRY_LIMIT,
        })
        .with_layer(&Authorize(authorizer))
        .with_layer(&HeadTimeout)
        .with_layer(&recorder)
        .with_layer(&Refuse(sign_in))
        .build())
}

/// The HeadTimeout failure meaning the response head did not arrive within HEAD_TIMEOUT. Its
/// message differs from within's, so that if it appears in the UI it is clear that a within wrapper
/// was forgotten.
#[derive(Debug)]
struct NoResponseHead;

impl Display for NoResponseHead {
    fn fmt(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        write!(
            formatter,
            "no response headers from the cluster within {} seconds",
            HEAD_TIMEOUT.as_secs()
        )
    }
}

impl std::error::Error for NoResponseHead {}

/// A layer added to the Client. Cuts off after HEAD_TIMEOUT the wait until the response head
/// (status and headers) arrives. The body after the head arrives is not cut off (so that log
/// follows, terminals and port-forward streams are not broken). The authentication (Authorize) and
/// retry (RetryReads) layers are inside, so token refreshes and retries are included in the time.
#[derive(Clone)]
struct HeadTimeout;

impl<S> Layer<S> for HeadTimeout {
    type Service = HeadTimed<S>;

    fn layer(&self, inner: S) -> HeadTimed<S> {
        HeadTimed(inner)
    }
}

#[derive(Clone)]
struct HeadTimed<S>(S);

impl<S, Req> Service<Req> for HeadTimed<S>
where
    S: Service<Req>,
    S::Future: Send + 'static,
    S::Error: Into<BoxError>,
{
    type Response = S::Response;
    type Error = BoxError;
    type Future = Pin<Box<dyn Future<Output = Result<S::Response, BoxError>> + Send>>;

    fn poll_ready(&mut self, context: &mut Context<'_>) -> Poll<Result<(), BoxError>> {
        self.0.poll_ready(context).map_err(Into::into)
    }

    fn call(&mut self, request: Req) -> Self::Future {
        let response = self.0.call(request);
        Box::pin(async move {
            match tokio::time::timeout(HEAD_TIMEOUT, response).await {
                Ok(result) => result.map_err(Into::into),
                Err(_) => Err(Box::new(NoResponseHead) as BoxError),
            }
        })
    }
}

/// Whether no response could be received. The TLS handshake also happens during connecting, so a
/// certificate mismatch falls here too. Auth layer errors also arrive wrapped in Service, so
/// exclude them. A HeadTimeout timeout also arrives wrapped in Service, but the connection check
/// goes through within, so within expires before the layer.
fn is_connection_failure(error: &kube::Error) -> bool {
    match error {
        kube::Error::Service(inner) => !inner.is::<AuthError>() && !inner.is::<SignInRequired>(),
        kube::Error::HyperError(_) => true,
        _ => false,
    }
}

/// Message for a syntax error. kube attaches an excerpt of the body (which may include a token and
/// the like), so give only the position.
fn parse_message(what: &str, position: Option<(impl Display, impl Display)>) -> String {
    match position {
        Some((line, column)) => format!("failed to parse {what} at line {line}, column {column}"),
        None => format!("failed to parse {what}"),
    }
}

/// Message for a kubeconfig loading error.
pub(crate) fn kubeconfig_message(error: KubeconfigError) -> String {
    match error {
        KubeconfigError::Parse(error) => parse_message(
            "kubeconfig YAML",
            error
                .location()
                .map(|location| (location.line(), location.column())),
        ),
        other => other.to_string(),
    }
}

/// Message for an exec plugin failure. It is also kept in records, so stderr, which may contain
/// secrets, is not included (auth_output reads it separately). kube's message lists the whole
/// command including exec.env values, and stdout, so it is not used. None for errors it does not
/// cover.
pub(crate) fn auth_message(error: &AuthError, command: Option<&str>) -> Option<String> {
    let command = command.map_or_else(
        || "auth exec command".to_owned(),
        |command| format!("auth exec command `{command}`"),
    );
    match error {
        AuthError::AuthExecRun { out, .. } => Some(format!("{command} failed with {}", out.status)),
        AuthError::AuthExecStart(error) => Some(format!("{command} could not be started: {error}")),
        AuthError::AuthExecParse(error) => Some(parse_message(
            "auth exec output",
            error
                .location()
                .map(|location| (location.line(), location.column())),
        )),
        _ => None,
    }
}

/// What the failed plugin wrote to standard error (the tail). Shown only in the UI and not kept in
/// the record.
pub(crate) fn auth_output(error: &AuthError) -> Option<String> {
    let AuthError::AuthExecRun { out, .. } = error else {
        return None;
    };
    let output = String::from_utf8_lossy(&out.stderr).trim().to_owned();
    (!output.is_empty()).then_some(output)
}

/// Message for an error when creating the Client.
fn client_message(error: kube::Error, command: Option<&str>) -> String {
    match &error {
        kube::Error::Auth(auth) => auth_message(auth, command),
        _ => None,
    }
    .unwrap_or_else(|| error.to_string())
}

/// Error message shown in the UI. When the API server returns a reason, use only that text (kube's
/// Display dumps the response struct as is and is hard to read).
pub(crate) fn message_of(error: kube::Error) -> String {
    match error {
        kube::Error::Api(status) if !status.message.is_empty() => status.message,
        // Auth layer errors arrive wrapped in Service. When fetching a token fails after
        // connecting, it becomes a SignInRequired rephrased by sign_in, so error_chain below
        // outputs that reason as is.
        kube::Error::Service(inner) => match inner.downcast_ref::<AuthError>() {
            Some(auth) => auth_message(auth, None).unwrap_or_else(|| auth.to_string()),
            // A communication failure. Without "ServiceError: ", chain through to the cause
            // (connection refused, name resolution, certificate).
            None => plain(error_chain(&*inner)),
        },
        kube::Error::HyperError(error) => plain(error_chain(&error)),
        other => plain(other.to_string()),
    }
}

/// Cuts off a request after REQUEST_TIMEOUT. Requests go through this, within_code or within_write.
/// A follow goes through it only until the response starts (it is not cut off after it starts). For
/// requests that change the cluster, use within_write, whose timeout message says the change may
/// have been made.
pub(crate) async fn within<T>(request: impl Future<Output = kube::Result<T>>) -> Result<T, String> {
    within_code(request).await.map_err(|(_, message)| message)
}

/// Same as within. On failure, also returns the HTTP code the API server returned (None when there
/// was no response). Used when deciding by code whether to retry.
pub(crate) async fn within_code<T>(
    request: impl Future<Output = kube::Result<T>>,
) -> Result<T, (Option<u16>, String)> {
    limited(request, REQUEST_TIMEOUT, "").await
}

/// Whether a failure with a code returned by within_code might succeed on retry. 4xx are errors of
/// input or permission, so do not retry (except 408 and 429). No response and 5xx are retried.
pub(crate) fn retryable(code: Option<u16>) -> bool {
    !matches!(code, Some(400..=499)) || matches!(code, Some(408 | 429))
}

/// Same as within_code. Used for requests that change the cluster. Cutting off does not cancel a
/// request that reached the API server, and retrying can fail with AlreadyExists or a conflict, so
/// the timeout message says the change may have been made.
pub(crate) async fn within_write<T>(
    request: impl Future<Output = kube::Result<T>>,
) -> Result<T, (Option<u16>, String)> {
    limited(request, REQUEST_TIMEOUT, WRITE_TIMEOUT_NOTE).await
}

pub(crate) const WRITE_TIMEOUT_NOTE: &str =
    "; the change may have been applied anyway, so check the resource before trying again";

async fn limited<T>(
    request: impl Future<Output = kube::Result<T>>,
    limit: Duration,
    note: &str,
) -> Result<T, (Option<u16>, String)> {
    // On a timeout, decide ourselves when to drop it, so that it is recorded in the Operation Log
    // as a failure rather than a cancellation.
    let mut request = Box::pin(request);
    match tokio::time::timeout(limit, request.as_mut()).await {
        Ok(Ok(value)) => Ok(value),
        Ok(Err(error)) => {
            let code = match &error {
                kube::Error::Api(status) if status.code != 0 => Some(status.code),
                _ => None,
            };
            Err((code, message_of(error)))
        }
        Err(_) => {
            let message = format!(
                "no response from the cluster within {} seconds{note}",
                limit.as_secs()
            );
            abandon(request, &message);
            Err((None, message))
        }
    }
}

/// Returns the list. If `namespace` is passed, reads only that namespace, otherwise all namespaces.
/// This is because a user allowed to list only inside a namespace cannot read the list across all
/// namespaces. Passing `field_selector` or `label_selector` filters on the API server side.
/// `namespaced` is whether the kind lives inside a namespace. It is not inferred from the rows, so
/// that the Namespace column appears even for a list of 0 items. `form` is how much to have carried
/// in the rows (Table or TableWithObjects). Passing `fields` puts the resource reduced to those
/// fields into the row's object (trimmed per page, with Secret values masked). On failure, also
/// returns the HTTP code the API server returned (None when there was no response).
#[allow(clippy::too_many_arguments)]
pub(crate) async fn list(
    client: &Client,
    group: &str,
    version: &str,
    plural: &str,
    namespaced: bool,
    field_selector: Option<&str>,
    label_selector: Option<&str>,
    namespace: Option<&str>,
    form: PageForm,
    fields: &[String],
) -> Result<ResourceTable, (Option<u16>, String)> {
    let mut params = ListParams::default();
    if let Some(selector) = field_selector {
        params = params.fields(selector);
    }
    if let Some(selector) = label_selector {
        params = params.labels(selector);
    }
    let path = collection_path(group, version, plural, namespace).map_err(|error| (None, error))?;
    // Column definitions from the first page are used. The position used for the row key is counted
    // from the number of items up to the previous page.
    let mut columns: Option<Vec<TableColumn>> = None;
    let mut read = 0;
    // Continuation pages are a snapshot of the same moment as the first page, so use the first
    // page's version.
    let mut version: Option<String> = None;
    let mut rows_of = |mut page: Table| {
        version = version.take().or(page.metadata.resource_version.take());
        match (&columns, &page.column_definitions) {
            (None, definitions) => columns = Some(definitions.clone().unwrap_or_default()),
            // If there are no column definitions from the second page on, read the cells with the
            // first page's columns.
            (Some(first), None) => page.column_definitions = Some(first.clone()),
            // The CRD's printer columns changed partway through reading.
            (Some(first), Some(definitions)) if first != definitions => {
                return Err(COLUMNS_CHANGED.to_owned());
            }
            (Some(_), Some(_)) => {}
        }
        let table = to_resource_table(page, namespaced, read);
        read += table.rows.len();
        Ok(table)
    };
    // Convert to rows page by page before holding them. A row can carry the whole resource, so do
    // not hold 10 pages raw.
    let (pages, end, code) = if fields.is_empty() {
        read_pages_code(client, &path, &params, form, &|_| {}, rows_of).await?
    } else {
        let selected = |page: Table<Value>| {
            let (page, objects) = split_objects(page)?;
            let mut table = rows_of(page)?;
            show_objects(&mut table, objects, group, plural, fields);
            Ok(table)
        };
        read_pages_code(client, &path, &params, form, &|_| {}, selected).await?
    };
    // read_pages_code returns Ok only when the first page was read, so there is always a first
    // page.
    let mut pages = pages.into_iter();
    let mut table = pages.next().unwrap_or_default();
    for page in pages {
        table.rows.extend(page.rows);
    }
    match end {
        PagesEnd::Done => {
            table.cursor = version
                .filter(|version| !version.is_empty())
                .filter(|_| field_selector.is_none() && label_selector.is_none())
                .map(|resource_version| ListCursor {
                    resource_version,
                    columns: columns.unwrap_or_default(),
                });
        }
        PagesEnd::Capped => table.truncated = true,
        // Do not show only a part as the whole. The UI keeps the previously read table and shows
        // the reason.
        PagesEnd::Broken(reason) => {
            return Err((
                code,
                format!(
                    "failed to read the rest of the list after {} items: {reason}",
                    table.rows.len()
                ),
            ));
        }
    }
    Ok(table)
}

/// How much to have carried in the rows for the UI list (list_resources). For Pods, have the whole
/// resource carried in the row, in order to read requests and limits (the default is metadata
/// only). For other kinds, have it carried only when `fields` includes fields outside metadata.
// ponytail: the response for a Pod list gets large (up to the limit of 5,000 items, 500 per page).
// If it becomes slow on clusters with many Pods, read just the needed fields separately.
pub(crate) fn listed_form(group: &str, plural: &str, fields: &[String]) -> PageForm {
    if group.is_empty() && plural == "pods" {
        PageForm::TableWithObjects
    } else {
        read::form_of(fields)
    }
}

/// Splits a page read with the row resources still as JSON into the page that builds the list rows
/// and the per-row resources.
pub(crate) fn split_objects(page: Table<Value>) -> Result<(Table, Vec<Option<Value>>), String> {
    let mut objects = Vec::new();
    let rows = page
        .rows
        .unwrap_or_default()
        .into_iter()
        .map(|row| {
            let known = row.object.as_ref().map(ObjectFields::deserialize);
            objects.push(row.object);
            Ok(TableRow {
                cells: row.cells,
                object: known.transpose().map_err(|error| error.to_string())?,
            })
        })
        .collect::<Result<_, String>>()?;
    let page = Table {
        metadata: page.metadata,
        column_definitions: page.column_definitions,
        rows: Some(rows),
    };
    Ok((page, objects))
}

/// Puts each row's resource, reduced to the fields in `fields`, into the row's object (Secret
/// values are masked).
pub(crate) fn show_objects(
    table: &mut ResourceTable,
    objects: Vec<Option<Value>>,
    group: &str,
    plural: &str,
    fields: &[String],
) {
    for (row, object) in table.rows.iter_mut().zip(objects) {
        row.object = object.map(|object| read::shown(group, plural, object, Some(fields)));
    }
}

/// Reads just one page of a list and returns it with the continuation key (None if there is none).
/// The row shape is the same as list. start is the continuation key (None for the first page) and
/// the number of items read up to the previous page (used for the key of rows with no uid).
#[allow(clippy::too_many_arguments)]
pub(crate) async fn list_page(
    client: &Client,
    group: &str,
    version: &str,
    plural: &str,
    namespaced: bool,
    namespace: Option<&str>,
    fields: &[String],
    start: (Option<&str>, usize),
) -> Result<(ResourceTable, Option<String>), (Option<u16>, String)> {
    let path = collection_path(group, version, plural, namespace).map_err(|error| (None, error))?;
    let (token, offset) = start;
    let form = listed_form(group, plural, fields);
    let page: Table<Value> = read_page(client, &path, &ListParams::default(), form, token).await?;
    let next = page
        .metadata
        .continue_token
        .clone()
        .filter(|token| !token.is_empty());
    let (page, objects) = split_objects(page).map_err(|error| (None, error))?;
    let mut table = to_resource_table(page, namespaced, offset);
    if !fields.is_empty() {
        show_objects(&mut table, objects, group, plural, fields);
    }
    Ok((table, next))
}

/// Reason when the column definitions of a list change while reading continuations.
const COLUMNS_CHANGED: &str =
    "the columns changed while reading the list; refresh to read it again";

#[derive(Deserialize, Default, Clone)]
#[serde(rename_all = "camelCase")]
pub(crate) struct PageMeta {
    #[serde(rename = "continue")]
    pub(crate) continue_token: Option<String>,
    pub(crate) resource_version: Option<String>,
}

/// One batch of a list, with whether there is a continuation.
pub(crate) trait Page {
    fn meta(&self) -> &PageMeta;
    /// Number of items in this page.
    fn len(&self) -> usize;
}

/// The form in which to have the list returned.
#[derive(Clone, Copy)]
pub(crate) enum PageForm {
    /// A list of resources (items).
    Objects,
    /// A Table with the same columns as kubectl get.
    Table,
    /// Also carry the whole resource in the Table rows (includeObject=Object).
    TableWithObjects,
}

/// Why reading continuations ended.
#[derive(Debug, PartialEq)]
pub(crate) enum PagesEnd {
    /// There is no continuation.
    Done,
    /// Read up to MAX_PAGES and there is still a continuation.
    Capped,
    /// A request for the second or a later page failed. An expired continue token (410) falls here
    /// like any other failure. The next refresh reads from the beginning.
    Broken(String),
}

/// Reads the list of one kind, including continuations, up to MAX_PAGES. Returns Err only when the
/// first page fails and when shrink refuses. The filters in params (field_selector, label_selector)
/// are put on the continuation requests too. Each page read is converted by shrink into the needed
/// form before being held. If shrink returns Err (for example, the columns changed partway
/// through), the pages read cannot be used, so fail with that reason without requesting the
/// continuation. on_page receives the item count each time a page is read. Also returns the HTTP
/// code the API server returned for the failed request (None when there was no response). A
/// first-page failure goes into Err, and the code of a continuation failure (Broken) goes into the
/// third value (None if not Broken). Used when deciding by code whether to re-read.
pub(crate) async fn read_pages_code<P: Page + DeserializeOwned, T>(
    client: &Client,
    path: &str,
    params: &ListParams,
    form: PageForm,
    on_page: &(dyn Fn(usize) + Sync),
    mut shrink: impl FnMut(P) -> Result<T, String>,
) -> Result<(Vec<T>, PagesEnd, Option<u16>), (Option<u16>, String)> {
    let mut pages = Vec::new();
    let mut token: Option<String> = None;
    loop {
        let page: P = match read_page(client, path, params, form, token.as_deref()).await {
            Ok(page) => page,
            Err((code, reason)) if !pages.is_empty() => {
                return Ok((pages, PagesEnd::Broken(reason), code));
            }
            Err(failure) => return Err(failure),
        };
        on_page(page.len());
        token = page
            .meta()
            .continue_token
            .clone()
            .filter(|token| !token.is_empty());
        // If refused, fail without reading the remaining pages. It is not a failed response to a
        // request, so no code is attached.
        pages.push(shrink(page).map_err(|reason| (None, reason))?);
        if token.is_none() {
            return Ok((pages, PagesEnd::Done, None));
        }
        if pages.len() == MAX_PAGES {
            return Ok((pages, PagesEnd::Capped, None));
        }
    }
}

/// Reads one page (PAGE_SIZE items) of the list of one kind. token is the continuation key the
/// previous page returned. None for the first page.
async fn read_page<P: DeserializeOwned>(
    client: &Client,
    path: &str,
    params: &ListParams,
    form: PageForm,
    token: Option<&str>,
) -> Result<P, (Option<u16>, String)> {
    let mut params = params.clone().limit(PAGE_SIZE);
    if let Some(token) = token {
        params = params.continue_token(token);
    }
    let mut request = Request::new(path)
        .list(&params)
        .map_err(|error| (None, error.to_string()))?;
    if matches!(form, PageForm::Table | PageForm::TableWithObjects) {
        request.headers_mut().insert(
            http::header::ACCEPT,
            http::HeaderValue::from_static(TABLE_ACCEPT),
        );
    }
    if matches!(form, PageForm::TableWithObjects) {
        request = with_query(request, "includeObject=Object").map_err(|reason| (None, reason))?;
    }
    within_code(client.request(request)).await
}

// Group and version of the usage API.
const METRICS_GROUP_VERSION: &str = "metrics.k8s.io/v1beta1";

/// Reason when the usage API is not in the group list.
const NO_METRICS_API: &str =
    "the cluster does not serve metrics.k8s.io/v1beta1 (metrics-server may not be installed)";

/// Reason when the usage of a Pod that is not running was not read.
const POD_NOT_RUNNING: &str = "the pod is not running";

/// Checks in the group list that the usage API exists. If not, returns NO_METRICS_API. A request to
/// a missing API leaves a failure line in the Operation Log as a 404, so check first, as
/// api_resources and the map do. So that it appears automatically when metrics-server is installed
/// later, re-read even when it is missing (the /apis GET that checks becomes a success line).
async fn metrics_offered(client: &Client) -> Result<(), UsageFailure> {
    let groups = within_code(client.list_api_groups())
        .await
        .map_err(usage_failure)?;
    if offers(&groups, METRICS_GROUP_VERSION) {
        Ok(())
    } else {
        Err((NO_METRICS_API.into(), true))
    }
}

/// Returns Pod usage. If `namespace` is passed, reads only that namespace, otherwise all namespaces
/// (for users who have permissions only inside a namespace, as with list). Requires metrics-server.
/// When the usage API is not in the group list, returns the reason without sending a request. When
/// it is not ready or there is no permission, the reason the API server returned goes into
/// usage_error. In both cases retryable says whether it may be re-read automatically (decided by
/// the same retryable as log following). Pods that are not running (Completed and the like) have no
/// usage and are not included.
pub async fn pod_metrics(client: &Client, namespace: Option<&str>) -> Result<PodUsageList, String> {
    // Return a malformed-namespace error before asking for the group list.
    let path = collection_path("metrics.k8s.io", "v1beta1", "pods", namespace)?;
    let request = http::Request::get(path)
        .body(Vec::new())
        .map_err(|error| error.to_string())?;
    let read = async {
        metrics_offered(client).await?;
        within_code::<PodMetricsList>(client.request(request))
            .await
            .map_err(usage_failure)
    };
    Ok(match read.await {
        Ok(list) => PodUsageList {
            pods: list.items.into_iter().map(usage_of).collect(),
            usage_error: None,
            retryable: true,
        },
        Err((error, retryable)) => PodUsageList {
            pods: Vec::new(),
            usage_error: Some(error),
            retryable,
        },
    })
}

/// One kind the API server provides.
#[derive(Serialize, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct ApiResourceInfo {
    /// Plural name (deployments and so on).
    pub name: String,
    pub kind: String,
    pub namespaced: bool,
}

/// Returns the kinds provided by a group and version (`v1` or `<group>/<version>`). Subresources
/// (such as pods/log) are excluded. Returns None when that group and version does not exist (for
/// example, the CRD is not installed).
pub async fn api_resources(
    client: &Client,
    group_version: &str,
) -> Result<Option<Vec<ApiResourceInfo>>, String> {
    // Return a malformed-input error before asking for the group list.
    group_version_path(group_version)?;
    // Asking for the kind list of a missing group gives a 404, which remains in the Operation Log
    // as a failure. Check for existence in the group list first (core v1 always exists).
    if group_version != "v1" {
        let groups = within(client.list_api_groups()).await?;
        if !offers(&groups, group_version) {
            return Ok(None);
        }
    }
    offered_api_resources(client, group_version)
        .await
        .map_err(|(_, reason)| reason)
}

/// Whether the group list has that group and version.
pub(crate) fn offers(groups: &APIGroupList, group_version: &str) -> bool {
    groups.groups.iter().any(|group| {
        group
            .versions
            .iter()
            .any(|version| version.group_version == group_version)
    })
}

/// Returns the kinds of a group and version confirmed to exist in the group list. Subresources are
/// excluded. Returns None if asking gives a 404.
pub(crate) async fn offered_api_resources(
    client: &Client,
    group_version: &str,
) -> Result<Option<Vec<ApiResourceInfo>>, (Option<u16>, String)> {
    Ok(group_version_resources(client, group_version)
        .await?
        .map(|resources| {
            resources
                .into_iter()
                .map(|resource| ApiResourceInfo {
                    name: resource.name,
                    kind: resource.kind,
                    namespaced: resource.namespaced,
                })
                .collect()
        }))
}

/// Returns the kinds of a group and version in the form the API server returns them. Subresources
/// are excluded. Returns None if asking gives a 404.
async fn group_version_resources(
    client: &Client,
    group_version: &str,
) -> Result<Option<Vec<APIResource>>, (Option<u16>, String)> {
    let request =
        http::Request::get(group_version_path(group_version).map_err(|reason| (None, reason))?)
            .body(Vec::new())
            .map_err(|error| (None, error.to_string()))?;
    let list = within_code(async {
        match client.request::<APIResourceList>(request).await {
            // For a 404 whose body is not a Status ("404 page not found") too, kube returns it with
            // code set.
            Err(kube::Error::Api(status)) if status.code == 404 => Ok(None),
            result => result.map(Some),
        }
    })
    .await?;
    Ok(list.map(|list| {
        list.resources
            .into_iter()
            .filter(|resource| !resource.name.contains('/'))
            .collect()
    }))
}

/// One kind in the cluster. An empty group means the core group (/api/v1).
#[derive(Serialize, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct DiscoveredKind {
    pub group: String,
    pub version: String,
    /// Plural name (deployments and so on).
    pub plural: String,
    pub kind: String,
    pub namespaced: bool,
    /// SHORTNAMES of kubectl api-resources (such as svc). Empty if none.
    pub short_names: Vec<String>,
    /// Whether the API accepts delete. It does not indicate whether the user has permission.
    pub deletable: bool,
}

/// A group and version whose kind list could not be read, and why.
#[derive(Serialize, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct KindFailure {
    pub group_version: String,
    pub reason: String,
}

/// List of kinds in the cluster. Even if some groups cannot be read, returns the kinds of the
/// groups that were read and puts the ones that were not into failed.
#[derive(Serialize, Debug, PartialEq)]
pub struct KindDiscovery {
    pub kinds: Vec<DiscoveredKind>,
    pub failed: Vec<KindFailure>,
}

/// Number of per-group kind lists requested at once. There are dozens of groups, so do not send
/// them all at once.
const DISCOVERY_CONCURRENCY: usize = 8;

/// Returns the listable kinds in the cluster. Reads only core (/api/v1) and the preferred versions
/// of the groups in the group list (/apis). Kinds without the list verb (bindings, tokenreviews and
/// so on) fail every time they are read, so they are excluded. Subresources are excluded too.
/// Per-group failures go into failed and the other groups are returned (even if one aggregated API
/// is down, the rest is not lost). Err if core or the group list itself cannot be read.
pub async fn list_kinds(client: &Client) -> Result<KindDiscovery, String> {
    let groups = within(client.list_api_groups()).await?;
    let mut targets = vec![(String::new(), "v1".to_owned())];
    targets.extend(groups.groups.into_iter().filter_map(|group| {
        // If there is no preferred version, use the first version.
        let preferred = group
            .preferred_version
            .or_else(|| group.versions.into_iter().next())?;
        Some((group.name, preferred.version))
    }));
    // Keep the order (buffered). The order of the results does not change with the order in which
    // requests finish.
    let results: Vec<_> =
        futures::stream::iter(targets.into_iter().map(|(group, version)| async {
            let group_version = if group.is_empty() {
                version.clone()
            } else {
                format!("{group}/{version}")
            };
            let found = group_version_resources(client, &group_version)
                .await
                .map_err(|(_, reason)| reason);
            (group, version, group_version, found)
        }))
        .buffered(DISCOVERY_CONCURRENCY)
        .collect()
        .await;
    let mut discovery = KindDiscovery {
        kinds: Vec::new(),
        failed: Vec::new(),
    };
    for (group, version, group_version, found) in results {
        let resources = match found {
            Ok(resources) => resources.unwrap_or_default(),
            Err(reason) if group.is_empty() => return Err(reason),
            Err(reason) => {
                discovery.failed.push(KindFailure {
                    group_version,
                    reason,
                });
                continue;
            }
        };
        discovery.kinds.extend(
            resources
                .into_iter()
                .filter(|resource| resource.verbs.iter().any(|verb| verb == "list"))
                .map(|resource| DiscoveredKind {
                    group: group.clone(),
                    version: version.clone(),
                    plural: resource.name,
                    kind: resource.kind,
                    namespaced: resource.namespaced,
                    short_names: resource.short_names.unwrap_or_default(),
                    deletable: resource.verbs.iter().any(|verb| verb == "delete"),
                }),
        );
    }
    Ok(discovery)
}

/// List of Namespace names. When the API server rejects, returns rejected instead of a refusal
/// (Err), so that the UI can tell whether it may re-read (retryable) (same shape as ChangeOutcome).
#[derive(Serialize, Debug, PartialEq)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum NamespaceList {
    /// truncated means the count exceeds the limit and only the beginning is held.
    Listed {
        names: Vec<String>,
        truncated: bool,
    },
    Rejected {
        error: String,
        retryable: bool,
    },
}

/// Returns Namespace names, reading the same way as lists (continuations up to the limit). When the
/// API server rejects with a status code, returns Rejected and puts into retryable whether it may
/// be re-read (decided by the same retryable as usage and log following). A failure while reading
/// continuations is also Rejected. After an expired continuation token (410), a re-read starts from
/// the beginning and can succeed, so it may be re-read. Err when there was no response or it timed
/// out.
pub async fn namespaces(client: &Client) -> Result<NamespaceList, String> {
    let rejected = |code: Option<u16>, error: String| match code {
        Some(code) => Ok(NamespaceList::Rejected {
            error,
            retryable: code == 410 || retryable(Some(code)),
        }),
        None => Err(error),
    };
    let read = read_pages_code(
        client,
        "/api/v1/namespaces",
        &ListParams::default(),
        PageForm::Table,
        &|_| {},
        |page: Table| {
            Ok(page
                .rows
                .unwrap_or_default()
                .into_iter()
                .filter_map(|row| row.object?.metadata?.name)
                .collect::<Vec<String>>())
        },
    )
    .await;
    match read {
        Ok((pages, PagesEnd::Broken(reason), code)) => {
            let read = pages.iter().map(Vec::len).sum::<usize>();
            rejected(
                code,
                format!("failed to read the rest of the list after {read} items: {reason}"),
            )
        }
        Ok((pages, end, _)) => Ok(NamespaceList::Listed {
            names: pages.into_iter().flatten().collect(),
            truncated: end == PagesEnd::Capped,
        }),
        Err((code, error)) => rejected(code, error),
    }
}

/// Returns per-container requests, limits and usage of one Pod, plus the total for the Pod. Shown
/// in the detail pane. Even when usage cannot be read (no metrics-server, not measured yet, the Pod
/// is not running, and so on), requests and limits are returned, the reason goes into usage_error,
/// and whether it may be re-read automatically goes into retryable. No usage request is sent for a
/// Pod that is not running or for a cluster without the usage API (so as not to leave 404 failure
/// lines).
pub async fn pod_resource_usage(
    client: &Client,
    namespace: &str,
    name: &str,
) -> Result<PodCpuMemoryUsage, String> {
    let get = |group: &str, version: &str| {
        Request::new(collection_path(group, version, "pods", Some(namespace))?)
            .get(path_segment(name)?, &GetParams::default())
            .map_err(|error| error.to_string())
    };
    let pod = within::<PodFields>(client.request(get("", "v1")?)).await?;
    let running = pod
        .status
        .as_ref()
        .and_then(|status| status.phase.as_deref())
        == Some("Running");
    // A Pod that is not running can be read once it starts running, so re-read.
    let metrics = if !running {
        Err((POD_NOT_RUNNING.into(), true))
    } else {
        match metrics_offered(client).await {
            Ok(()) => within_code::<PodMetrics>(client.request(get("metrics.k8s.io", "v1beta1")?))
                .await
                .map_err(pod_usage_failure),
            Err(failure) => Err(failure),
        }
    };
    Ok(resource_usage(&pod.spec.unwrap_or_default(), metrics))
}

/// Returns one resource as the JSON the API server returns.
pub async fn get(client: &Client, target: &ResourceRef) -> Result<Value, String> {
    let path = collection_path(
        &target.group,
        &target.version,
        &target.plural,
        target.namespace.as_deref(),
    )?;
    let request = Request::new(path)
        .get(path_segment(&target.name)?, &GetParams::default())
        .map_err(|error| error.to_string())?;
    within(client.request(request)).await
}

/// Creates or replaces one manifest. Returns the resource as saved. Replacing requires
/// resourceVersion in the body. If it differs from the current value the API server rejects it, so
/// other changes are not silently overwritten (without it in the body, the API server overwrites
/// unconditionally). For a namespaced kind with no namespace in the body, it is created in the
/// Client's default namespace (the context's namespace, or default). The destination is not known
/// until the kind is determined, and changes can stop being allowed while waiting for the answer,
/// so just before sending, pass the actual destination to writable to check, and return the error
/// if it is Err. With dry_run, only the API server validates and nothing is saved. A replace
/// rejected with 409 is reported as conflict (the version differs). However, if one re-read
/// confirms the object differs from the uid in the body, report that it was recreated under the
/// same name (replaced), because an edit of the previous object cannot be sent even after
/// re-reading the version. A 409 on create means an object with the same name exists, which
/// re-reading does not fix, so it is not reported as conflict.
// ponytail: metadata.name is required. Manifests with only generateName are not handled.
pub async fn apply(
    client: &Client,
    manifest: &Value,
    mode: ApplyMode,
    dry_run: bool,
    batch: Option<&Batch>,
    writable: impl Fn(&Destination) -> Result<(), String>,
) -> Result<ChangeOutcome, String> {
    let text = |pointer: &str| {
        manifest
            .pointer(pointer)
            .and_then(Value::as_str)
            .filter(|value| !value.is_empty())
    };
    let api_version = text("/apiVersion").ok_or("apiVersion is required")?;
    let kind = text("/kind").ok_or("kind is required")?;
    let name = text("/metadata/name").ok_or("metadata.name is required")?;
    if matches!(mode, ApplyMode::Update) && text("/metadata/resourceVersion").is_none() {
        return Err("metadata.resourceVersion is required to update".to_owned());
    }
    let (group, version) = api_version.split_once('/').unwrap_or(("", api_version));

    // Ask the API server, from the kind name (Pod), for the plural used in the URL (pods) and
    // whether it is namespaced.
    let kind = GroupVersionKind::gvk(group, version, kind);
    let (resource, capabilities) = within(discovery::pinned_kind(client, &kind)).await?;
    let to = destination(
        &capabilities.scope,
        text("/metadata/namespace"),
        client.default_namespace(),
    );
    let path = collection_path(
        &resource.group,
        &resource.version,
        &resource.plural,
        to.namespace(),
    )?;
    let body = serde_json::to_vec(manifest).map_err(|error| error.to_string())?;
    // Keep, on the API server side (managedFields), who changed the fields.
    let params = PostParams {
        field_manager: Some(FIELD_MANAGER.to_owned()),
        dry_run,
    };
    let request = match mode {
        ApplyMode::Create => Request::new(path).create(&params, body),
        ApplyMode::Update => Request::new(path).replace(path_segment(name)?, &params, body),
    }
    .map_err(|error| error.to_string())?;
    let mut request = strict(request)?;
    // The create URL has no name, so pass the name to keep in the Operation Log.
    if matches!(mode, ApplyMode::Create) {
        request.extensions_mut().insert(ObjectName(name.to_owned()));
    }
    change::mark_batch(&mut request, batch);
    let purpose = match mode {
        _ if dry_run => Purpose::DryRun,
        ApplyMode::Create => Purpose::Create,
        ApplyMode::Update => Purpose::Save,
    };
    writable(&to)?;
    let mut outcome = change::send(client, request, purpose).await?;
    if let ChangeOutcome::Rejected {
        code: 409,
        conflict,
        replaced,
        ..
    } = &mut outcome
    {
        match mode {
            ApplyMode::Create => *conflict = false,
            ApplyMode::Update => {
                let target = ResourceRef {
                    group: resource.group,
                    version: resource.version,
                    plural: resource.plural,
                    namespace: to.namespace().map(str::to_owned),
                    name: name.to_owned(),
                };
                let read = expecting(404, "already gone", get(client, &target)).await;
                let now = read.ok().and_then(|now| uid_of(&now).map(str::to_owned));
                *replaced = now.is_some()
                    && uid_of(manifest).is_some_and(|uid| now.as_deref() != Some(uid));
                *conflict = !*replaced;
            }
        }
    }
    Ok(outcome)
}

fn uid_of(object: &Value) -> Option<&str> {
    let uid = object.pointer("/metadata/uid")?.as_str()?;
    (!uid.is_empty()).then_some(uid)
}

/// Has the API server reject manifests that contain unknown or duplicate fields. This prevents a
/// mistyped field name from being silently dropped. This validation is on by default from
/// Kubernetes 1.25. Earlier API servers ignore the parameter, drop unknown fields and report
/// success. PostParams does not have this parameter, so add it to the URL.
pub(crate) fn strict(request: http::Request<Vec<u8>>) -> Result<http::Request<Vec<u8>>, String> {
    with_query(request, "fieldValidation=Strict")
}

/// Adds one parameter (name=value) to the URL.
pub(crate) fn with_query(
    mut request: http::Request<Vec<u8>>,
    query: &str,
) -> Result<http::Request<Vec<u8>>, String> {
    let uri = request.uri().to_string();
    let separator = match uri {
        ref uri if uri.ends_with('?') => "",
        ref uri if uri.contains('?') => "&",
        _ => "?",
    };
    *request.uri_mut() = format!("{uri}{separator}{query}")
        .parse()
        .map_err(|error: http::uri::InvalidUri| error.to_string())?;
    Ok(request)
}

/// Where to start reading a followed log.
#[derive(Debug, Clone, Copy, PartialEq)]
pub enum LogFrom {
    /// From the last LOG_TAIL_LINES lines.
    Tail,
    /// From the given time (truncated to seconds). Used to read the continuation of lines already
    /// shown (following re-reads from shortly before the newest line sent) and to read from a
    /// chosen time, so it is not cut by line count.
    After(k8s_openapi::jiff::Timestamp),
    /// From the time the container run started. Even for a long run, limited to the last
    /// LOG_TAIL_LINES lines.
    Start(k8s_openapi::jiff::Timestamp),
    /// Only the first LOG_HEAD_BYTES bytes. Used to learn the time of the first remaining line (the
    /// body is cut off partway).
    Head,
}

/// Which run to read, and how.
#[derive(Debug, Clone, Copy, PartialEq)]
pub enum LogRun {
    /// Follow the current run. The stream ends when the container exits or the connection is lost.
    Follow,
    /// Read only the lines the current run has now.
    Current,
    /// Read the run before the restart.
    Previous,
}

/// Reads the Pod's log from from. The API server prefixes each line with a timestamp (RFC 3339) and
/// a space. A Pod with multiple containers needs `container` (without it the API server returns an
/// error). On failure, returns the HTTP code (if any) and the reason.
pub async fn log_chunks(
    client: &Client,
    namespace: &str,
    pod: &str,
    container: Option<String>,
    from: LogFrom,
    run: LogRun,
) -> Result<LogChunks, (Option<u16>, String)> {
    let (since_time, tail_lines, limit_bytes) = match from {
        LogFrom::Tail => (None, Some(LOG_TAIL_LINES), None),
        LogFrom::After(time) => (Some(time), None, None),
        LogFrom::Start(time) => (Some(time), Some(LOG_TAIL_LINES), None),
        LogFrom::Head => (None, None, Some(LOG_HEAD_BYTES)),
    };
    let params = LogParams {
        follow: run == LogRun::Follow,
        previous: run == LogRun::Previous,
        timestamps: true,
        tail_lines,
        since_time,
        limit_bytes,
        container,
        ..Default::default()
    };
    let namespace = path_segment(namespace).map_err(|message| (None, message))?;
    let pod = path_segment(pod).map_err(|message| (None, message))?;
    let pods = Api::<Pod>::namespaced(client.clone(), namespace);
    let reader = within_code(pods.log_stream(pod, &params)).await?;
    Ok(Box::pin(
        log_lines(Box::pin(reader)).ready_chunks(LOG_CHUNK_LINES),
    ))
}

/// Upper limit on the size of the log tail written into the summary. A size at which the UI does
/// not freeze even with long lines.
const LOG_EXCERPT_BYTES: i64 = 1024 * 1024;
/// Text that log_tail appends after text cut at the limit.
pub(crate) const LOG_CUT_NOTE: &str = "\n(cut off after 1 MiB, so the newest lines are missing)\n";

/// Reads the last lines lines of a container log just once. Each line is prefixed with a timestamp.
/// With previous, reads the run that ended just before instead of the current one. When uid is
/// passed, the log of a different Pod recreated under the same name is not returned.
pub async fn log_tail(
    client: &Client,
    namespace: &str,
    pod: &str,
    uid: Option<&str>,
    container: &str,
    lines: i64,
    previous: bool,
) -> Result<String, String> {
    let params = LogParams {
        previous,
        timestamps: true,
        tail_lines: Some(lines),
        limit_bytes: Some(LOG_EXCERPT_BYTES),
        container: Some(container.to_owned()),
        ..Default::default()
    };
    let pods = Api::<Pod>::namespaced(client.clone(), path_segment(namespace)?);
    let pod = path_segment(pod)?;
    // Api::logs fails as a whole if there is even one byte that cannot be read as UTF-8. As in
    // log_lines, turn it into U+FFFD.
    let bytes = within(async {
        let mut reader = Box::pin(pods.log_stream(pod, &params).await?);
        let mut bytes = Vec::new();
        reader
            .read_to_end(&mut bytes)
            .await
            .map_err(kube::Error::ReadEvents)?;
        Ok(bytes)
    })
    .await?;
    let mut text = String::from_utf8_lossy(&bytes).into_owned();
    // As with export (save::write_log), check after reading, and continue if it cannot be read.
    if uid.is_some()
        && let Ok(now) = within(pods.get_metadata(pod)).await
        && now.metadata.uid.as_deref() != uid
    {
        return Err("the pod was replaced by another pod with the same name".to_owned());
    }
    if bytes.len() as i64 >= LOG_EXCERPT_BYTES {
        text.push_str(LOG_CUT_NOTE);
    }
    Ok(text)
}

/// Splits the log into lines. The trailing \n and \r\n are removed. So that a container that writes
/// no newline does not keep using memory, split at LOG_LINE_BYTES and put the rest on the next
/// line. Continuation lines get the timestamp of the split line prefixed again (because
/// logs::follow skips, by timestamp, lines already sent when it re-reads). Bytes that cannot be
/// read as UTF-8 become U+FFFD (re-reading gives the same, so following is not stopped).
// ponytail: if a split falls in the middle of a character, that character becomes U+FFFD on both
// sides. ponytail: if the \r\n of a line exactly at the limit is split at a receive boundary, one
// empty line appears.
fn log_lines(
    reader: impl AsyncBufRead + Unpin + Send,
) -> impl Stream<Item = std::io::Result<String>> + Send {
    // Timestamp to put on the continuation of a split line.
    let head: Option<String> = None;
    futures::stream::try_unfold((reader, head), |(mut reader, head)| async move {
        let mut bytes = Vec::new();
        (&mut reader)
            .take(LOG_LINE_BYTES)
            .read_until(b'\n', &mut bytes)
            .await?;
        if bytes.is_empty() {
            return Ok(None);
        }
        let mut cut = bytes.last() != Some(&b'\n');
        if cut {
            // If a line ends exactly at the limit, only the newline remains. Discard it so that no
            // empty line appears.
            let buf = reader.fill_buf().await?;
            let newline = if buf.starts_with(b"\n") {
                1
            } else if buf.starts_with(b"\r\n") {
                2
            } else {
                0
            };
            if newline > 0 {
                reader.consume_unpin(newline);
                cut = false;
            }
        }
        if !cut {
            if bytes.last() == Some(&b'\n') {
                bytes.pop();
            }
            if bytes.last() == Some(&b'\r') {
                bytes.pop();
            }
        }
        let text = String::from_utf8_lossy(&bytes);
        let line = match &head {
            Some(head) => format!("{head} {text}"),
            None => text.into_owned(),
        };
        let next = match head {
            Some(head) if cut => Some(head),
            None if cut => line
                .split_once(' ')
                .map(|(time, _)| time)
                .filter(|time| time.parse::<k8s_openapi::jiff::Timestamp>().is_ok())
                .map(str::to_owned),
            _ => None,
        };
        Ok(Some((line, (reader, next))))
    })
}

/// The kubeconfig that was read (None if there is no file), the paths listed in KUBECONFIG that did
/// not exist and were skipped, and definitions with the same name but different contents across the
/// files listed in KUBECONFIG.
pub(crate) type Loaded = (Option<Kubeconfig>, Vec<String>, Vec<Overlap>);

fn load(source: &KubeconfigSource) -> Result<Loaded, KubeconfigError> {
    match source {
        KubeconfigSource::Default => {
            load_default(std::env::var_os("KUBECONFIG").as_deref(), default_path())
        }
        // Reading from a path resolves relative paths inside the kubeconfig (certificates, exec
        // commands) against the file's location.
        KubeconfigSource::File { path } => {
            let paths = kubeconfig_paths(path, Path::new(""));
            if paths.len() > 1 {
                return load_files(paths);
            }
            let path = paths.first().map_or(Path::new(path), PathBuf::as_path);
            Kubeconfig::read_from(path).map(|kubeconfig| (Some(kubeconfig), Vec::new(), Vec::new()))
        }
        KubeconfigSource::Text { text } => {
            Kubeconfig::from_yaml(text).map(|kubeconfig| (Some(kubeconfig), Vec::new(), Vec::new()))
        }
        // read_kubeconfig passes this to wsl::load, so this is never reached.
        KubeconfigSource::Wsl { .. } => Ok((None, Vec::new(), Vec::new())),
    }
}

/// ~/.kube/config. Built from the home directory, like kube does.
pub(crate) fn default_path() -> Option<PathBuf> {
    std::env::home_dir().map(|home| home.join(".kube").join("config"))
}

/// The list of absolute paths of the files read at the standard path. Does not check that they
/// exist.
pub(crate) fn default_paths() -> Vec<PathBuf> {
    let listed = env_paths(std::env::var_os("KUBECONFIG").as_deref());
    let paths = if listed.is_empty() {
        default_path().into_iter().collect()
    } else {
        listed
    };
    paths
        .into_iter()
        .map(|path| std::path::absolute(&path).unwrap_or(path))
        .collect()
}

/// Turns a file specification into a list of paths relative to base. If a file of that name exists,
/// it is one file, otherwise split on the same separator as KUBECONFIG (because the separator
/// character can also be used in file names).
pub(crate) fn kubeconfig_paths(list: &str, base: &Path) -> Vec<PathBuf> {
    let whole = base.join(list);
    if whole.exists() {
        return vec![whole];
    }
    env_paths(Some(OsStr::new(list)))
        .into_iter()
        .map(|path| base.join(path))
        .collect()
}

/// Non-empty elements of KUBECONFIG. Like kubectl, empty elements are ignored.
fn env_paths(env: Option<&OsStr>) -> Vec<PathBuf> {
    env.map(|value| {
        std::env::split_paths(value)
            .filter(|path| !path.as_os_str().is_empty())
            .collect()
    })
    .unwrap_or_default()
}

/// The location actually read, shown in the Operation Log.
fn default_target(env: Option<&OsStr>, default: Option<PathBuf>) -> String {
    match env {
        Some(env) if !env_paths(Some(env)).is_empty() => env.to_string_lossy().into_owned(),
        _ => default.map_or_else(
            || "~/.kube/config".to_owned(),
            |path| path.display().to_string(),
        ),
    }
}

fn not_found(error: &KubeconfigError) -> bool {
    matches!(error, KubeconfigError::ReadConfig(error, _) if error.kind() == std::io::ErrorKind::NotFound)
}

/// The kubeconfig at the standard path. None if ~/.kube/config is to be read and does not exist.
fn load_default(env: Option<&OsStr>, default: Option<PathBuf>) -> Result<Loaded, KubeconfigError> {
    let paths = env_paths(env);
    if paths.is_empty() {
        // An environment that does not yet have ~/.kube/config is returned not as an error but as
        // "no file". The UI shows different guidance for this than for the case of 0 contexts.
        let kubeconfig = match default {
            Some(path) => match Kubeconfig::read_from(path) {
                Err(error) if not_found(&error) => None,
                other => Some(other?),
            },
            None => None,
        };
        return Ok((kubeconfig, Vec::new(), Vec::new()));
    }
    load_files(paths)
}

/// Merge the listed files by the KUBECONFIG rules.
fn load_files(paths: Vec<PathBuf>) -> Result<Loaded, KubeconfigError> {
    // kubectl skips files listed in KUBECONFIG that do not exist. If none exist, the specification
    // is wrong, so show it as an error. If only some are missing, return the skipped paths and show
    // them in the UI so that a mistyped path can be noticed.
    let mut merged = Kubeconfig::default();
    let mut missing = None;
    let mut skipped = Vec::new();
    let mut overlaps = Overlaps::default();
    let mut found = false;
    for path in paths {
        match Kubeconfig::read_from(&path) {
            Ok(config) => {
                overlaps.add(&path.display().to_string(), &config);
                merged = merged.merge(config)?;
                found = true;
            }
            Err(error) if not_found(&error) => {
                skipped.push(path.display().to_string());
                missing.get_or_insert(error);
            }
            Err(error) => return Err(error),
        }
    }
    match missing {
        Some(error) if !found => Err(error),
        _ => Ok((Some(merged), skipped, overlaps.finish())),
    }
}

/// source is where it was read from, and key is the key for the verification value to store.
/// Without the key, the candidates' fingerprint is None.
fn contexts(
    kubeconfig: &Kubeconfig,
    source: &KubeconfigSource,
    key: Option<&RestoreKey>,
    overlaps: &[Overlap],
) -> Vec<ClusterContext> {
    let mut certificates = Certificates::default();
    kubeconfig
        .contexts
        .iter()
        .filter_map(|named| {
            let context = named.context.as_ref()?;
            let server = kubeconfig
                .clusters
                .iter()
                .find(|cluster| cluster.name == context.cluster)
                .and_then(|cluster| cluster.cluster.as_ref())
                .and_then(|cluster| cluster.server.clone());
            let user = context_user(kubeconfig, context);
            let command = user.and_then(auth_command);
            // Create it for contexts without exec too (to notice that the API server or TLS
            // settings changed).
            let input = definition(source, kubeconfig, named, None);
            let fingerprint = key.zip(input.as_ref()).map(|(key, input)| sign(key, input));
            let definition_digest = shown_key()
                .zip(input.as_ref())
                .map(|(key, input)| sign(key, input));
            Some(ClusterContext {
                name: named.name.clone(),
                server,
                current: kubeconfig.current_context.as_ref() == Some(&named.name),
                command: command
                    .as_ref()
                    .map(|command| shown_command(&command.words)),
                fingerprint,
                definition_digest,
                certificate: user.and_then(|auth| certificates.of(auth)),
                accepts_aws_profile: user.is_some_and(aws_profile::accepts),
                overlaps: kubeconfig_overlap::of_context(overlaps, named),
            })
        })
        .collect()
}

/// The command kube may execute on connecting, for the user the context points to.
fn user_command(kubeconfig: &Kubeconfig, context: &kube::config::Context) -> Option<AuthCommand> {
    context_user(kubeconfig, context).and_then(auth_command)
}

/// Authentication settings of the user the context points to.
fn context_user<'a>(
    kubeconfig: &'a Kubeconfig,
    context: &kube::config::Context,
) -> Option<&'a AuthInfo> {
    kubeconfig
        .auth_infos
        .iter()
        .find(|auth| Some(&auth.name) == context.user.as_ref())
        .and_then(|auth| auth.auth_info.as_ref())
}

/// Input of the verification value that decides whether to connect automatically on the next
/// launch. The whole connection definition as JSON with its fields sorted by name. It includes the
/// source (kind and path), the whole context entry (including its name), the whole cluster entry
/// the context points to (server, proxy-url, tls-server-name, insecure-skip-tls-verify, CA and so
/// on) and the whole user entry (exec, token, paths to certificate and key files and so on). If
/// anything in the kubeconfig changes, the value changes and there is no automatic connection (this
/// errs on the safe side even for setups that rewrite tokens in place). Only the HMAC of it under
/// the key is stored, so secrets in the input do not remain in settings.json. kube's types have
/// HashMap fields (elements of exec env, auth-provider config and so on) whose order changes
/// between runs if turned into JSON as is, so reorder with sort_all_objects. aws_profile is the
/// chosen AWS profile. If none was chosen, the field is omitted entirely so that stored values do
/// not change.
fn definition(
    source: &KubeconfigSource,
    kubeconfig: &Kubeconfig,
    named: &NamedContext,
    aws_profile: Option<&str>,
) -> Option<Vec<u8>> {
    #[derive(Serialize)]
    struct Definition<'a> {
        source: Value,
        context: &'a NamedContext,
        cluster: Option<&'a NamedCluster>,
        user: Option<&'a NamedAuthInfo>,
        #[serde(rename = "awsProfile", skip_serializing_if = "Option::is_none")]
        aws_profile: Option<&'a str>,
    }
    let source = match source {
        KubeconfigSource::Default => serde_json::json!({ "kind": "default" }),
        KubeconfigSource::File { path } => serde_json::json!({ "kind": "file", "path": path }),
        // Pasted text is not saved, so it is never restored. The text is not part of the input.
        KubeconfigSource::Text { .. } => serde_json::json!({ "kind": "text" }),
        KubeconfigSource::Wsl { distribution } => {
            serde_json::json!({ "kind": "wsl", "distribution": distribution })
        }
    };
    // Like kube when it builds the connection config, use the first one found by name.
    let context = named.context.as_ref();
    let cluster = context.and_then(|context| {
        kubeconfig
            .clusters
            .iter()
            .find(|cluster| cluster.name == context.cluster)
    });
    let user = context
        .and_then(|context| context.user.as_ref())
        .and_then(|user| kubeconfig.auth_infos.iter().find(|auth| &auth.name == user));
    let mut value = serde_json::to_value(Definition {
        source,
        context: named,
        cluster,
        user,
        aws_profile,
    })
    .ok()?;
    value.sort_all_objects();
    let mut input = b"stelaro-restore-v2\0".to_vec();
    input.extend(serde_json::to_vec(&value).ok()?);
    Some(input)
}

/// Whether the saved verification value matches the re-read definition (definition). It does not
/// match if there is no key, there is no context, or the value cannot be read (the safe side).
fn proves(key: Option<&RestoreKey>, input: Option<&[u8]>, saved: &str) -> bool {
    key.zip(input)
        .is_some_and(|(key, input)| verify(key, input, saved))
}

/// Key of the verification value for manual connections (ClusterContext::definition_digest). A
/// random number created per process and not stored. It is separate from the key of the stored
/// verification value (RestoreKey), so that a stored value cannot pass a manual connection and vice
/// versa. None if a random number cannot be created, in which case no verification value for manual
/// connections is attached and manual connection fails too (the safe side).
fn shown_key() -> Option<&'static RestoreKey> {
    static KEY: OnceLock<Option<RestoreKey>> = OnceLock::new();
    KEY.get_or_init(|| {
        let mut key = [0u8; 32];
        ring::rand::SecureRandom::fill(&ring::rand::SystemRandom::new(), &mut key).ok()?;
        Some(key)
    })
    .as_ref()
}

/// Input of the source file marker. It uses the same key as the verification value, so the leading
/// characters separate the kinds of input.
fn seal_input(path: &str) -> Vec<u8> {
    let mut input = b"stelaro-source-v1\0".to_vec();
    input.extend_from_slice(path.as_bytes());
    input
}

/// Input of the WSL distribution marker. The leading characters differ so that it cannot be
/// mistaken for a file marker.
fn wsl_seal_input(distribution: &str) -> Vec<u8> {
    let mut input = b"stelaro-wsl-v1\0".to_vec();
    input.extend_from_slice(distribution.as_bytes());
    input
}

/// Marker of a source file or a kubeconfig folder.
pub(crate) fn sign_path(key: &RestoreKey, path: &str) -> String {
    sign(key, &seal_input(path))
}

pub(crate) fn verify_path(key: &RestoreKey, path: &str, saved: &str) -> bool {
    verify(key, &seal_input(path), saved)
}

/// Creates the HMAC-SHA-256 of input with the key as a hexadecimal string.
fn sign(key: &RestoreKey, input: &[u8]) -> String {
    let tag = ring::hmac::sign(&ring::hmac::Key::new(ring::hmac::HMAC_SHA256, key), input);
    tag.as_ref()
        .iter()
        .map(|byte| format!("{byte:02x}"))
        .collect()
}

/// Whether the saved hexadecimal value equals the value created from input with the key. The
/// comparison is ring::hmac::verify, whose duration does not depend on the contents. A value that
/// cannot be read as hexadecimal does not match.
fn verify(key: &RestoreKey, input: &[u8], saved: &str) -> bool {
    let tag: Option<Vec<u8>> = (0..saved.len())
        .step_by(2)
        .map(|at| u8::from_str_radix(saved.get(at..at + 2)?, 16).ok())
        .collect();
    tag.is_some_and(|tag| {
        ring::hmac::verify(
            &ring::hmac::Key::new(ring::hmac::HMAC_SHA256, key),
            input,
            &tag,
        )
        .is_ok()
    })
}

/// A command kube may execute on connecting. words is the command and arguments before masking,
/// split the way kube passes them. env is the names and values of exec env, listing the items that
/// have both written, in the order written, like kube (gcp has none).
pub(crate) struct AuthCommand {
    pub words: Vec<String>,
    pub env: Vec<(String, String)>,
}

/// The command kube may execute on connecting. There are 2 ways: exec, and cmd-path of
/// auth-provider (gcp). Decides the authentication method in the same order as kube (auth-provider,
/// username and password, token, tokenFile, exec) and returns a command only when the method uses
/// one. gcp does not execute it while the saved access-token is valid, but does once it expires, so
/// it is shown (if the result changed with time, reading and connecting would disagree). Whether it
/// was actually executed is recorded separately with uses_cached_gcp_token.
pub(crate) fn auth_command(auth: &AuthInfo) -> Option<AuthCommand> {
    if let Some(provider) = &auth.auth_provider {
        // kube executes a command only for gcp, and not if there is an id-token.
        if provider.name != "gcp" || provider.config.contains_key("id-token") {
            return None;
        }
        let command = provider.config.get("cmd-path")?;
        // kube trims cmd-args and passes it split on single spaces, so split into words on the same
        // separator. Even when there is no cmd-args, kube splits an empty string the same way and
        // passes one empty argument (kube-client 5.2.0's src/client/auth/mod.rs). Put an empty word
        // here too, so that the shown command and the verification value match the arguments
        // actually passed.
        let args = provider.config.get("cmd-args").map_or("", String::as_str);
        let words = std::iter::once(command.clone())
            .chain(args.trim().split(' ').map(str::to_owned))
            .collect();
        return Some(AuthCommand {
            words,
            env: Vec::new(),
        });
    }
    if (auth.username.is_some() && auth.password.is_some())
        || auth.token.is_some()
        || auth.token_file.is_some()
    {
        return None;
    }
    let exec = auth.exec.as_ref()?;
    let command = exec.command.as_ref()?;
    let words = std::iter::once(command.clone())
        .chain(exec.args.clone().unwrap_or_default())
        .collect();
    let env = exec
        .env
        .iter()
        .flatten()
        .filter_map(|entry| Some((entry.get("name")?.clone(), entry.get("value")?.clone())))
        .collect();
    Some(AuthCommand { words, env })
}

/// The command shown in the UI and records. Values of options that look secret are masked, and
/// quotes are used so that argument boundaries are visible.
fn shown_command(words: &[String]) -> String {
    mask_secret_args(words)
        .iter()
        .map(|word| shell_quote(word))
        .collect::<Vec<_>>()
        .join(" ")
}

/// Text representing a masked value.
const MASK: &str = "***";

/// Masks values of options that look secret as ***. The command name (the first word) and the names
/// of words not starting with - are not looked at. An option name (without the leading -, up to =)
/// looks secret if, lowercased, it contains secret, token, password or key. However, names ending
/// in -dir, -file or -path are not masked, because their value is a path and not the secret itself.
/// For --x=value only the value is masked. For --x without =, the next word is masked whatever it
/// starts with (a secret can start with -). This also masks the word after a boolean option that
/// takes no value, but that errs toward over-masking, so it is accepted. Secrets passed by position
/// cannot be recognized by name and are not masked.
fn mask_secret_args(words: &[String]) -> Vec<String> {
    let mut masked = Vec::with_capacity(words.len());
    let mut hide_next = false;
    for (index, word) in words.iter().enumerate() {
        if hide_next {
            hide_next = false;
            masked.push(MASK.to_owned());
            continue;
        }
        if index == 0 || !word.starts_with('-') {
            masked.push(word.clone());
            continue;
        }
        let (name, has_value) = match word.split_once('=') {
            Some((name, _)) => (name, true),
            None => (word.as_str(), false),
        };
        if !secret_option(name) {
            masked.push(word.clone());
        } else if has_value {
            masked.push(format!("{name}={MASK}"));
        } else {
            masked.push(word.clone());
            hide_next = true;
        }
    }
    masked
}

/// Whether an option name (including the leading -) is likely to take a secret value.
fn secret_option(name: &str) -> bool {
    let name = name.trim_start_matches('-').to_lowercase();
    ["secret", "token", "password", "key"]
        .iter()
        .any(|word| name.contains(word))
        && !["-dir", "-file", "-path"]
            .iter()
            .any(|suffix| name.ends_with(suffix))
}

/// Verification value of a command. It is built from the words before masking and env, so the value
/// changes even when only a masked value or env is rewritten. The words go in as a list (joining
/// them into a string would make "a b" equal to "a" "b").
fn command_digest(command: &AuthCommand) -> String {
    digest((&command.words, &command.env))
}

/// Verification value of what is compared within this process. The key is a random number created
/// per process, and the value means something only within this process (it cannot be used for
/// values that are stored and compared across launches). Even if it remains in the UI's memory,
/// someone who does not know the key can use it neither to guess secrets nor to craft another
/// input with the same value.
fn digest(value: impl Hash) -> String {
    static KEY: OnceLock<RandomState> = OnceLock::new();
    let hash = KEY.get_or_init(RandomState::new).hash_one(value);
    format!("{hash:016x}")
}

/// Whether kube uses the saved access-token without executing gcp's cmd-path. Like kube, uses it if
/// more than 60 seconds remain before expiry.
fn uses_cached_gcp_token(auth: &AuthInfo) -> bool {
    use k8s_openapi::jiff::{SignedDuration, Timestamp};
    let Some(provider) = auth.auth_provider.as_ref().filter(|p| p.name == "gcp") else {
        return false;
    };
    if provider.config.contains_key("id-token") || !provider.config.contains_key("access-token") {
        return false;
    }
    let Some(expiry) = provider.config.get("expiry") else {
        return false;
    };
    match expiry.parse::<Timestamp>() {
        Ok(expiry) => Timestamp::now() + SignedDuration::from_secs(60) < expiry,
        // With an unreadable expiry, kube returns an error without executing the command.
        Err(_) => true,
    }
}

/// Wraps a word containing spaces or quotes in single quotes the way a shell would, so that
/// argument boundaries can be read in the UI.
pub(crate) fn shell_quote(word: &str) -> String {
    let plain = |c: char| !c.is_whitespace() && c != '\'' && c != '"';
    if !word.is_empty() && word.chars().all(plain) {
        return word.to_owned();
    }
    format!("'{}'", word.replace('\'', r"'\''"))
}

/// Checks that a name or namespace can be used as one segment of a URL path. Lets no separators or
/// query symbols through.
pub(crate) fn path_segment(value: &str) -> Result<&str, String> {
    let invalid = value.is_empty()
        || value == "."
        || value == ".."
        || value.chars().any(|character| {
            matches!(character, '/' | '?' | '#' | '%' | '\\')
                || character.is_whitespace()
                || character.is_control()
        });
    if invalid {
        Err(format!("invalid name: {value}"))
    } else {
        Ok(value)
    }
}

/// Whether it can be used as a group, version or kind name. Only lowercase letters, digits, `.` and
/// `-` pass, and `..` does not.
fn valid(segment: &str) -> bool {
    segment.starts_with(|first: char| first.is_ascii_lowercase() || first.is_ascii_digit())
        && !segment.contains("..")
        && segment.bytes().all(|byte| {
            byte.is_ascii_lowercase() || byte.is_ascii_digit() || byte == b'.' || byte == b'-'
        })
}

/// Builds, from a group and version (`v1` or `<group>/<version>`), the URL path that returns the
/// list of kinds that version provides. The values come from the UI, so no other form passes.
pub(crate) fn group_version_path(group_version: &str) -> Result<String, String> {
    if group_version == "v1" {
        return Ok("/api/v1".to_owned());
    }
    match group_version.split_once('/') {
        Some((group, version)) if valid(group) && valid(version) => {
            Ok(format!("/apis/{group}/{version}"))
        }
        _ => Err(format!("invalid group version: {group_version}")),
    }
}

/// Builds the URL path of a collection of resources of one kind. Passing `namespace` narrows it to
/// that namespace. The values come from the UI, so path separators and `..` do not pass.
pub(crate) fn collection_path(
    group: &str,
    version: &str,
    plural: &str,
    namespace: Option<&str>,
) -> Result<String, String> {
    if !(group.is_empty() || valid(group)) || !valid(version) || !valid(plural) {
        return Err(format!("invalid resource: {group}/{version}/{plural}"));
    }
    let root = if group.is_empty() {
        format!("/api/{version}")
    } else {
        format!("/apis/{group}/{version}")
    };
    Ok(match namespace {
        Some(namespace) => format!("{root}/namespaces/{}/{plural}", path_segment(namespace)?),
        None => format!("{root}/{plural}"),
    })
}

// The Table (meta.k8s.io/v1) the API server returns. Only the fields used are read. O is how to
// read the row's object; only lists that keep the object fields chosen by `fields` read it as JSON
// (Value).
#[derive(Deserialize, Clone)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Table<O = ObjectFields> {
    #[serde(default)]
    pub(crate) metadata: PageMeta,
    pub(crate) column_definitions: Option<Vec<TableColumn>>,
    pub(crate) rows: Option<Vec<TableRow<O>>>,
}

impl<O> Page for Table<O> {
    fn meta(&self) -> &PageMeta {
        &self.metadata
    }

    fn len(&self) -> usize {
        self.rows.as_ref().map_or(0, Vec::len)
    }
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
pub struct TableColumn {
    name: String,
    #[serde(rename = "type", default)]
    kind: String,
    #[serde(default)]
    priority: i32,
}

#[derive(Deserialize, Clone)]
pub(crate) struct TableRow<O = ObjectFields> {
    pub(crate) cells: Vec<serde_json::Value>,
    pub(crate) object: Option<O>,
}

// The fields read from the object of a Table row. Used for list rows of every kind.
#[derive(Deserialize)]
pub(crate) struct ObjectFields {
    metadata: Option<MetaFields>,
    // Present only in Pod lists requested with includeObject=Object.
    spec: Option<SpecFields>,
    // The names of containers in the Pod status whose previous run logs can be read. The shape of
    // status differs by kind, so read it without fixing a type, and leave it empty if the shape is
    // unexpected (do not fail the loading of the row).
    #[serde(rename = "status", default, deserialize_with = "previous_containers")]
    previous_containers: Vec<String>,
}

/// Extracts from the Pod status the names of containers that have lastState.terminated, in the
/// order of containerStatuses, initContainerStatuses and ephemeralContainerStatuses, as they
/// appear.
fn previous_containers<'de, D: serde::Deserializer<'de>>(
    deserializer: D,
) -> Result<Vec<String>, D::Error> {
    let status = Option::<serde_json::Value>::deserialize(deserializer)?;
    let Some(status) = status else {
        return Ok(Vec::new());
    };
    Ok([
        "containerStatuses",
        "initContainerStatuses",
        "ephemeralContainerStatuses",
    ]
    .into_iter()
    .filter_map(|key| status.get(key)?.as_array())
    .flatten()
    .filter(|container| {
        container
            .pointer("/lastState/terminated")
            .is_some_and(serde_json::Value::is_object)
    })
    .filter_map(|container| Some(container.get("name")?.as_str()?.to_owned()))
    .collect())
}

// The fields used of one Pod read for the details. ObjectFields is used for list rows of every kind
// and cannot read status as a type, so this is separate.
#[derive(Deserialize)]
struct PodFields {
    spec: Option<SpecFields>,
    status: Option<PodStatusFields>,
}

#[derive(Deserialize)]
struct PodStatusFields {
    phase: Option<String>,
}

#[derive(Deserialize, Default)]
#[serde(rename_all = "camelCase")]
struct SpecFields {
    containers: Option<Vec<ContainerFields>>,
    init_containers: Option<Vec<ContainerFields>>,
}

impl SpecFields {
    /// Containers that run as long as the Pod runs. After containers, the init containers with
    /// restartPolicy: Always (native sidecars) in declaration order (the same as how containers are
    /// chosen for the map's ports, the terminal and Files). The second value is whether it is a
    /// sidecar, decided by which list it came from. Ordinary init containers finish first and are
    /// not included.
    fn running(&self) -> impl Iterator<Item = (&ContainerFields, bool)> {
        let containers = self
            .containers
            .iter()
            .flatten()
            .map(|container| (container, false));
        let sidecars = self
            .init_containers
            .iter()
            .flatten()
            .filter(|container| container.restart_policy.as_deref() == Some("Always"))
            .map(|container| (container, true));
        containers.chain(sidecars)
    }
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct ContainerFields {
    name: Option<String>,
    resources: Option<ResourcesFields>,
    restart_policy: Option<String>,
}

#[derive(Deserialize, Default)]
struct ResourcesFields {
    requests: Option<BTreeMap<String, String>>,
    limits: Option<BTreeMap<String, String>>,
}

// PodMetricsList of metrics.k8s.io/v1beta1. Only the fields used are read.
#[derive(Deserialize)]
struct PodMetricsList {
    #[serde(default)]
    items: Vec<PodMetrics>,
}

#[derive(Deserialize)]
struct PodMetrics {
    metadata: MetaFields,
    #[serde(default)]
    containers: Vec<ContainerMetrics>,
}

#[derive(Deserialize)]
struct ContainerMetrics {
    #[serde(default)]
    name: String,
    #[serde(default)]
    usage: BTreeMap<String, String>,
}

/// Turns a Kubernetes quantity ("100m", "70Mi", "1506772n", "32G", "1e3") into a number in base
/// units (cores, bytes).
fn parse_quantity(text: &str) -> Option<f64> {
    let text = text.trim();
    let split = text
        .find(|c: char| !(c.is_ascii_digit() || c == '.' || c == '+' || c == '-'))
        .unwrap_or(text.len());
    let number: f64 = text[..split].parse().ok()?;
    let suffix = &text[split..];
    let scale = match suffix {
        "" => 1.0,
        "n" => 1e-9,
        "u" => 1e-6,
        "m" => 1e-3,
        "k" => 1e3,
        "M" => 1e6,
        "G" => 1e9,
        "T" => 1e12,
        "P" => 1e15,
        "E" => 1e18,
        "Ki" => 1024.0,
        "Mi" => 1024.0 * 1024.0,
        "Gi" => 1024.0 * 1024.0 * 1024.0,
        "Ti" => 1024.0_f64.powi(4),
        "Pi" => 1024.0_f64.powi(5),
        "Ei" => 1024.0_f64.powi(6),
        // Exponent notation (1e3, 12E-1).
        _ => 10.0_f64.powi(suffix.strip_prefix(['e', 'E'])?.parse().ok()?),
    };
    Some(number * scale)
}

/// A pair of CPU (millicores) and memory (bytes).
type CpuAndMemory = (Option<f64>, Option<f64>);

/// Reads CPU (millicores) and memory (bytes) from a quantity map. Missing and unreadable values are
/// None.
fn cpu_and_memory(quantities: Option<&BTreeMap<String, String>>) -> CpuAndMemory {
    let read = |name: &str| quantities?.get(name).and_then(|text| parse_quantity(text));
    (read("cpu").map(|cores| cores * 1000.0), read("memory"))
}

fn pod_resources<'a>(containers: impl IntoIterator<Item = &'a ContainerFields>) -> PodResources {
    let containers: Vec<&ContainerFields> = containers.into_iter().collect();
    // Sum of the containers that specify it. None if none does.
    fn requested(values: &[Option<f64>]) -> Option<f64> {
        values
            .iter()
            .any(Option::is_some)
            .then(|| values.iter().flatten().sum())
    }
    // Sum only when all of them specify it.
    fn limited(values: &[Option<f64>]) -> Option<f64> {
        (!values.is_empty() && values.iter().all(Option::is_some))
            .then(|| values.iter().flatten().sum())
    }
    let of = |pick: fn(&ResourcesFields) -> Option<&BTreeMap<String, String>>| {
        containers
            .iter()
            .map(|container| cpu_and_memory(container.resources.as_ref().and_then(pick)))
            .unzip::<_, _, Vec<_>, Vec<_>>()
    };
    let (cpu_requests, memory_requests) = of(|resources| resources.requests.as_ref());
    let (cpu_limits, memory_limits) = of(|resources| resources.limits.as_ref());
    PodResources {
        cpu_request: requested(&cpu_requests),
        cpu_limit: limited(&cpu_limits),
        memory_request: requested(&memory_requests),
        memory_limit: limited(&memory_limits),
    }
}

/// Combines the requests, limits and measured usage of each long-running container (including
/// sidecars). Usage is looked up by container name.
fn resource_usage(
    spec: &SpecFields,
    metrics: Result<PodMetrics, UsageFailure>,
) -> PodCpuMemoryUsage {
    let containers: Vec<(&ContainerFields, bool)> = spec.running().collect();
    let (metrics, usage_error, retryable) = match metrics {
        Ok(metrics) => (Some(metrics), None, true),
        Err((error, retryable)) => (None, Some(error), retryable),
    };
    let measured: Option<BTreeMap<&str, CpuAndMemory>> = metrics.as_ref().map(|pod| {
        pod.containers
            .iter()
            .map(|container| {
                (
                    container.name.as_str(),
                    cpu_and_memory(Some(&container.usage)),
                )
            })
            .collect()
    });
    // Total when usage was read. Adds only the values of measured containers.
    let sum = |pick: fn(&CpuAndMemory) -> Option<f64>| {
        measured
            .as_ref()
            .map(|by_name| by_name.values().filter_map(pick).sum())
    };
    PodCpuMemoryUsage {
        containers: containers
            .iter()
            .map(|&(container, sidecar)| {
                let name = container.name.clone().unwrap_or_default();
                let (cpu, memory) = measured
                    .as_ref()
                    .and_then(|by_name| by_name.get(name.as_str()).copied())
                    .unwrap_or((None, None));
                ContainerCpuMemoryUsage {
                    name,
                    sidecar,
                    usage: CpuMemoryUsage {
                        resources: pod_resources([container]),
                        cpu,
                        memory,
                    },
                }
            })
            .collect(),
        total: CpuMemoryUsage {
            resources: pod_resources(containers.iter().map(|&(container, _)| container)),
            cpu: sum(|(cpu, _)| *cpu),
            memory: sum(|(_, memory)| *memory),
        },
        usage_error,
        retryable,
    }
}

fn usage_of(pod: PodMetrics) -> PodUsage {
    let containers: Vec<ContainerUsage> = pod
        .containers
        .into_iter()
        .map(|container| {
            let (cpu, memory) = cpu_and_memory(Some(&container.usage));
            ContainerUsage {
                name: container.name,
                cpu,
                memory,
            }
        })
        .collect();
    PodUsage {
        namespace: pod.metadata.namespace.unwrap_or_default(),
        name: pod.metadata.name.unwrap_or_default(),
        cpu: containers
            .iter()
            .filter_map(|container| container.cpu)
            .sum(),
        memory: containers
            .iter()
            .filter_map(|container| container.memory)
            .sum(),
        containers,
    }
}

fn container_limits(spec: &SpecFields) -> Vec<ContainerLimits> {
    spec.running()
        .filter_map(|(container, _)| {
            let resources = pod_resources([container]);
            (resources.cpu_limit.is_some() || resources.memory_limit.is_some()).then(|| {
                ContainerLimits {
                    name: container.name.clone().unwrap_or_default(),
                    cpu_limit: resources.cpu_limit,
                    memory_limit: resources.memory_limit,
                }
            })
        })
        .collect()
}

// The fields read from metadata. Used by ObjectFields and PodMetrics.
#[derive(Deserialize)]
struct MetaFields {
    name: Option<String>,
    namespace: Option<String>,
    uid: Option<String>,
}

/// Turns one page of Table into the form sent to the UI. The key of a row with no uid is its
/// running position from the number of items up to the previous page (offset). truncated is decided
/// by how pages are read (read_pages_code), so it is not set here.
pub(crate) fn to_resource_table(table: Table, namespaced: bool, offset: usize) -> ResourceTable {
    let columns = table.column_definitions.unwrap_or_default();
    let rows = table.rows.unwrap_or_default();
    // Columns with priority 0 are the standard columns of kubectl get. 1 or higher are the -o wide
    // columns and are returned separately.
    let (shown, wide): (Vec<usize>, Vec<usize>) =
        (0..columns.len()).partition(|&index| columns[index].priority == 0);
    // The API server does not return a namespace column, so add it from the row metadata.
    let namespace_of = |row: &TableRow| row.object.as_ref()?.metadata.as_ref()?.namespace.clone();

    let mut names: Vec<String> = shown
        .iter()
        .map(|&index| columns[index].name.clone())
        .collect();
    if namespaced {
        names.insert(0, "Namespace".to_owned());
    }

    let rows = rows
        .iter()
        .enumerate()
        .map(|(position, row)| {
            let mut cells: Vec<String> = shown
                .iter()
                .map(|&index| row.cells.get(index).map(cell_text).unwrap_or_default())
                .collect();
            if namespaced {
                cells.insert(0, namespace_of(row).unwrap_or_default());
            }
            let meta = row
                .object
                .as_ref()
                .and_then(|object| object.metadata.as_ref());
            ResourceRow {
                key: meta
                    .and_then(|meta| meta.uid.clone())
                    .unwrap_or_else(|| (offset + position).to_string()),
                // Take the name from the row metadata, without relying on the column order.
                name: meta.and_then(|meta| meta.name.clone()).unwrap_or_default(),
                namespace: meta.and_then(|meta| meta.namespace.clone()),
                cells,
                wide_cells: wide
                    .iter()
                    .map(|&index| row.cells.get(index).map(cell_text).unwrap_or_default())
                    .collect(),
                resources: row
                    .object
                    .as_ref()
                    .and_then(|object| object.spec.as_ref())
                    // Only Pod rows have spec.containers.
                    .filter(|spec| spec.containers.is_some())
                    .map(|spec| pod_resources(spec.running().map(|(container, _)| container))),
                container_limits: row
                    .object
                    .as_ref()
                    .and_then(|object| object.spec.as_ref())
                    .map(container_limits)
                    .unwrap_or_default(),
                previous_containers: row
                    .object
                    .as_ref()
                    .map(|object| object.previous_containers.clone())
                    .unwrap_or_default(),
                object: None,
            }
        })
        .collect();

    ResourceTable {
        columns: names,
        wide_columns: wide
            .iter()
            .map(|&index| columns[index].name.clone())
            .collect(),
        elapsed_columns: columns
            .iter()
            .filter(|column| column.kind == "date")
            .map(|column| column.name.clone())
            .collect(),
        rows,
        truncated: false,
        cursor: None,
    }
}

pub(crate) fn cell_text(cell: &serde_json::Value) -> String {
    match cell {
        serde_json::Value::String(text) => text.clone(),
        serde_json::Value::Null => String::new(),
        other => other.to_string(),
    }
}

#[cfg(test)]
mod tests {
    use serde_json::json;

    use super::*;

    /// The same reading as the UI list (list_resources), which selects no fields.
    #[allow(clippy::too_many_arguments)]
    async fn list(
        client: &Client,
        group: &str,
        version: &str,
        plural: &str,
        namespaced: bool,
        field_selector: Option<&str>,
        label_selector: Option<&str>,
        namespace: Option<&str>,
    ) -> Result<ResourceTable, String> {
        super::list(
            client,
            group,
            version,
            plural,
            namespaced,
            field_selector,
            label_selector,
            namespace,
            listed_form(group, plural, &[]),
            &[],
        )
        .await
        .map_err(|(_, reason)| reason)
    }

    /// CPU (millicores) goes through a multiplication by 1000, so do not compare f64 for exact
    /// equality.
    fn assert_close(actual: Option<f64>, expected: f64) {
        let actual = actual.unwrap_or_else(|| panic!("None (expected {expected})"));
        assert!(
            (actual - expected).abs() <= expected.abs() * 1e-9,
            "{actual} != {expected}"
        );
    }

    #[test]
    fn shape_of_the_kubeconfig_source_and_apply_mode_received_from_the_ui() {
        let default = json!({ "kind": "default" });
        let file = json!({ "kind": "file", "path": "/kube/config" });
        let text = json!({ "kind": "text", "text": "apiVersion: v1" });
        assert!(matches!(
            serde_json::from_value(default),
            Ok(KubeconfigSource::Default)
        ));
        assert!(matches!(
            serde_json::from_value(file),
            Ok(KubeconfigSource::File { path }) if path == "/kube/config"
        ));
        assert!(matches!(
            serde_json::from_value(text),
            Ok(KubeconfigSource::Text { text }) if text == "apiVersion: v1"
        ));
        assert!(matches!(
            serde_json::from_value(json!("create")),
            Ok(ApplyMode::Create)
        ));
        assert!(matches!(
            serde_json::from_value(json!("update")),
            Ok(ApplyMode::Update)
        ));
        // Values not in the UI's types are not accepted.
        assert!(serde_json::from_value::<KubeconfigSource>(json!({ "kind": "url" })).is_err());
        assert!(serde_json::from_value::<ApplyMode>(json!("Create")).is_err());
    }

    #[test]
    fn list_shape_sent_to_the_ui_omits_empty_wide_columns() {
        let plain = ResourceTable {
            columns: vec!["Name".into()],
            wide_columns: vec![],
            elapsed_columns: vec![],
            rows: vec![ResourceRow {
                key: "app/web".into(),
                name: "web".into(),
                namespace: Some("app".into()),
                cells: vec!["web".into()],
                wide_cells: vec![],
                resources: None,
                container_limits: vec![],
                previous_containers: vec![],
                object: None,
            }],
            truncated: false,
            cursor: None,
        };
        // If no container has a previous run, previousContainers is omitted too.
        assert_eq!(
            serde_json::to_value(plain).unwrap(),
            json!({
                "columns": ["Name"],
                "rows": [{
                    "key": "app/web", "name": "web", "namespace": "app", "cells": ["web"]
                }],
                "truncated": false
            })
        );

        let wide = ResourceTable {
            columns: vec!["Name".into()],
            wide_columns: vec!["IP".into()],
            elapsed_columns: vec![],
            rows: vec![ResourceRow {
                key: "app/web".into(),
                name: "web".into(),
                namespace: None,
                cells: vec!["web".into()],
                wide_cells: vec!["10.0.0.1".into()],
                resources: Some(PodResources {
                    cpu_request: Some(100.0),
                    cpu_limit: None,
                    memory_request: None,
                    memory_limit: Some(1024.0),
                }),
                container_limits: vec![],
                previous_containers: vec!["app".into()],
                object: None,
            }],
            truncated: true,
            cursor: None,
        };
        assert_eq!(
            serde_json::to_value(wide).unwrap(),
            json!({
                "columns": ["Name"],
                "wideColumns": ["IP"],
                "rows": [{
                    "key": "app/web", "name": "web", "namespace": null, "cells": ["web"],
                    "wideCells": ["10.0.0.1"],
                    "resources": {
                        "cpuRequest": 100.0, "cpuLimit": null,
                        "memoryRequest": null, "memoryLimit": 1024.0
                    },
                    "previousContainers": ["app"]
                }],
                "truncated": true
            })
        );
    }

    #[test]
    fn pod_usage_shape_sent_to_the_ui_flattens_the_nested_flatten() {
        let usage = CpuMemoryUsage {
            resources: PodResources {
                cpu_request: Some(100.0),
                cpu_limit: Some(200.0),
                memory_request: None,
                memory_limit: None,
            },
            cpu: Some(50.0),
            memory: None,
        };
        let total = serde_json::to_value(&usage).unwrap();
        assert_eq!(
            total,
            json!({
                "cpuRequest": 100.0, "cpuLimit": 200.0,
                "memoryRequest": null, "memoryLimit": null,
                "cpu": 50.0, "memory": null
            })
        );
        let pod = PodCpuMemoryUsage {
            containers: vec![ContainerCpuMemoryUsage {
                name: "main".into(),
                sidecar: false,
                usage,
            }],
            total: CpuMemoryUsage {
                resources: PodResources::default(),
                cpu: None,
                memory: None,
            },
            usage_error: Some("metrics unavailable".into()),
            retryable: false,
        };
        assert_eq!(
            serde_json::to_value(pod).unwrap(),
            json!({
                "containers": [{
                    "name": "main",
                    "sidecar": false,
                    "cpuRequest": 100.0, "cpuLimit": 200.0,
                    "memoryRequest": null, "memoryLimit": null,
                    "cpu": 50.0, "memory": null
                }],
                "total": {
                    "cpuRequest": null, "cpuLimit": null,
                    "memoryRequest": null, "memoryLimit": null,
                    "cpu": null, "memory": null
                },
                "usageError": "metrics unavailable",
                "retryable": false
            })
        );
        let list = PodUsageList {
            pods: vec![PodUsage {
                namespace: "shop".into(),
                name: "web".into(),
                cpu: 5.0,
                memory: 1.0,
                containers: vec![ContainerUsage {
                    name: "app".into(),
                    cpu: Some(5.0),
                    memory: None,
                }],
            }],
            usage_error: None,
            retryable: true,
        };
        assert_eq!(
            serde_json::to_value(list).unwrap(),
            json!({
                "pods": [{
                    "namespace": "shop", "name": "web", "cpu": 5.0, "memory": 1.0,
                    "containers": [{ "name": "app", "cpu": 5.0, "memory": null }]
                }],
                "usageError": null,
                "retryable": true
            })
        );
    }

    const KUBECONFIG: &str = r#"
apiVersion: v1
kind: Config
current-context: prod
clusters:
  - name: dev-cluster
    cluster:
      server: https://dev.example.com:6443
  - name: prod-cluster
    cluster:
      server: https://prod.example.com
contexts:
  - name: dev
    context:
      cluster: dev-cluster
      user: dev-user
  - name: prod
    context:
      cluster: prod-cluster
      user: prod-user
users:
  - name: dev-user
    user:
      token: dummy
  - name: prod-user
    user:
      exec:
        apiVersion: client.authentication.k8s.io/v1
        command: cloud-auth
        args: ["get-token", "--cluster", "prod"]
"#;

    /// Splits a byte sequence into lines as a log.
    fn read_log_lines(bytes: &[u8]) -> Vec<String> {
        tauri::async_runtime::block_on(log_lines(bytes).map(Result::unwrap).collect())
    }

    #[test]
    fn log_lines_splits_on_newlines_and_removes_trailing_newlines() {
        assert_eq!(
            read_log_lines(b"T1 a\nT2 b\r\nT3 c"),
            ["T1 a", "T2 b", "T3 c"]
        );
    }

    #[test]
    fn log_lines_splits_long_lines_at_the_limit_and_gives_continuations_the_same_time() {
        let time = "2026-12-06T10:00:01.5Z";
        let long = "x".repeat(LOG_LINE_BYTES as usize * 2);
        let lines = read_log_lines(format!("{time} {long}\n{time} y\n").as_bytes());
        assert_eq!(lines.len(), 4);
        for line in &lines {
            assert!(line.starts_with(&format!("{time} ")));
            assert!(line.len() <= LOG_LINE_BYTES as usize + time.len() + 1);
        }
        // Reading the split lines in order gives the original line.
        let text: String = lines[..3]
            .iter()
            .map(|line| &line[time.len() + 1..])
            .collect();
        assert_eq!(text, long);
        assert_eq!(lines[3], format!("{time} y"));
    }

    #[test]
    fn log_lines_adds_nothing_to_continuations_of_a_long_line_without_a_timestamp() {
        let long = "x".repeat(LOG_LINE_BYTES as usize + 1);
        let lines = read_log_lines(format!("{long}\n").as_bytes());
        assert_eq!(lines, [&long[..LOG_LINE_BYTES as usize], "x"]);
    }

    #[test]
    fn log_lines_emits_no_empty_line_after_a_line_exactly_at_the_limit() {
        let exact = "x".repeat(LOG_LINE_BYTES as usize);
        assert_eq!(
            read_log_lines(format!("{exact}\nT2 b\n").as_bytes()),
            [exact.as_str(), "T2 b"]
        );
        assert_eq!(
            read_log_lines(format!("{exact}\r\nT2 b\n").as_bytes()),
            [exact.as_str(), "T2 b"]
        );
    }

    #[test]
    fn log_lines_removes_cr_from_a_crlf_line_ending_1_byte_before_the_limit() {
        let short = "x".repeat(LOG_LINE_BYTES as usize - 1);
        assert_eq!(
            read_log_lines(format!("{short}\r\nT2 b\n").as_bytes()),
            [short.as_str(), "T2 b"]
        );
    }

    #[test]
    fn log_lines_replaces_bytes_that_are_not_utf8_and_continues() {
        assert_eq!(
            read_log_lines(b"T1 caf\xe9\nT2 b\n"),
            ["T1 caf\u{fffd}", "T2 b"]
        );
    }

    /// The verification value for manual connections is built with a per-process key, so its value
    /// cannot be fixed for comparison. Check that it is attached and remove it.
    fn without_definition_digest(contexts: Vec<ClusterContext>) -> Vec<ClusterContext> {
        contexts
            .into_iter()
            .map(|context| {
                assert!(context.definition_digest.is_some());
                ClusterContext {
                    definition_digest: None,
                    certificate: None,
                    ..context
                }
            })
            .collect()
    }

    #[test]
    fn contexts_returns_the_target_and_the_command_to_execute() {
        let source = KubeconfigSource::Text {
            text: KUBECONFIG.to_owned(),
        };

        let log = OperationLog::default();
        assert_eq!(
            without_definition_digest(list_contexts(&source, &log, None).unwrap().contexts),
            vec![
                ClusterContext {
                    name: "dev".to_owned(),
                    server: Some("https://dev.example.com:6443".to_owned()),
                    current: false,
                    command: None,
                    fingerprint: None,
                    definition_digest: None,
                    certificate: None,
                    accepts_aws_profile: false,
                    overlaps: Vec::new(),
                },
                ClusterContext {
                    name: "prod".to_owned(),
                    server: Some("https://prod.example.com".to_owned()),
                    current: true,
                    command: Some("cloud-auth get-token --cluster prod".to_owned()),
                    fingerprint: None,
                    definition_digest: None,
                    certificate: None,
                    accepts_aws_profile: false,
                    overlaps: Vec::new(),
                },
            ]
        );
        // The reading is recorded, but the pasted text (which contains credentials) is not.
        let [read] = log.entries().try_into().unwrap();
        assert_eq!(
            (read.action.as_str(), read.target.as_str()),
            ("read", "pasted kubeconfig")
        );
        assert_eq!(read.error, None);
    }

    /// Text of a kubeconfig with just one named context.
    fn kubeconfig_with(name: &str) -> String {
        format!(
            "apiVersion: v1\nkind: Config\ncontexts:\n  - name: {name}\n    context:\n      cluster: c\n      user: u\n"
        )
    }

    fn names(kubeconfig: &Kubeconfig) -> Vec<String> {
        contexts(kubeconfig, &KubeconfigSource::Default, None, &[])
            .into_iter()
            .map(|c| c.name)
            .collect()
    }

    fn words(words: &[&str]) -> Vec<String> {
        words.iter().map(|word| (*word).to_owned()).collect()
    }

    #[test]
    fn standard_loading_treats_missing_files_like_kubectl() {
        let dir =
            std::env::temp_dir().join(format!("stelaro-cluster-default-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let (a, b, missing) = (dir.join("a"), dir.join("b"), dir.join("missing"));
        std::fs::write(&a, kubeconfig_with("from-a")).unwrap();
        std::fs::write(&b, kubeconfig_with("from-b")).unwrap();
        let join = |paths: &[&PathBuf]| std::env::join_paths(paths).unwrap();

        // Even if part of KUBECONFIG is missing, read only the files that exist. The skipped paths
        // are returned and shown in the UI.
        let env = join(&[&a, &missing, &b]);
        let (loaded, skipped, _) = load_default(Some(&env), None).unwrap();
        assert_eq!(names(&loaded.unwrap()), ["from-a", "from-b"]);
        assert_eq!(skipped, [missing.display().to_string()]);
        // If all exist, there are no skipped paths.
        let env = join(&[&a, &b]);
        assert!(load_default(Some(&env), None).unwrap().1.is_empty());

        // If none exist, it is an error as a wrong specification.
        let env = join(&[&missing]);
        assert!(matches!(
            load_default(Some(&env), Some(a.clone())),
            Err(KubeconfigError::ReadConfig(..))
        ));

        // A file that exists but cannot be read is an error rather than skipped.
        std::fs::write(dir.join("broken"), "contexts: [").unwrap();
        let env = join(&[&a, &dir.join("broken")]);
        assert!(load_default(Some(&env), None).is_err());

        // If KUBECONFIG consists only of empty elements, it is the same as not set.
        let (loaded, ..) = load_default(Some(OsStr::new("")), Some(a.clone())).unwrap();
        assert_eq!(names(&loaded.unwrap()), ["from-a"]);

        // If there is no KUBECONFIG, read ~/.kube/config. If that is missing too, return "no file"
        // instead of an error.
        let (loaded, ..) = load_default(None, Some(b)).unwrap();
        assert_eq!(names(&loaded.unwrap()), ["from-b"]);
        assert!(
            load_default(None, Some(missing.clone()))
                .unwrap()
                .0
                .is_none()
        );
        assert!(load_default(None, None).unwrap().0.is_none());

        // If there is no file, there are 0 candidates and the searched location is returned.
        let (loaded, skipped, _) = load_default(None, Some(missing.clone())).unwrap();
        assert_eq!(
            context_list(
                loaded,
                skipped,
                &[],
                None,
                Some(missing.clone()),
                &KubeconfigSource::Default,
                None
            ),
            ContextList {
                contexts: Vec::new(),
                missing: Some(missing.display().to_string()),
                skipped: Vec::new(),
                seal: None,
                key_renewed: false,
            }
        );
        let (loaded, skipped, _) = load_default(Some(OsStr::new("")), None).unwrap();
        assert_eq!(
            context_list(
                loaded,
                skipped,
                &[],
                Some(OsStr::new("")),
                None,
                &KubeconfigSource::Default,
                None
            )
            .missing,
            Some("~/.kube/config".to_owned())
        );

        // If the file exists but has 0 contexts, distinguish it from the case of no file.
        let empty = dir.join("empty");
        std::fs::write(&empty, "apiVersion: v1\nkind: Config\n").unwrap();
        let (loaded, skipped, _) = load_default(None, Some(empty.clone())).unwrap();
        assert_eq!(
            context_list(
                loaded,
                skipped,
                &[],
                None,
                Some(empty),
                &KubeconfigSource::Default,
                None
            ),
            ContextList {
                contexts: Vec::new(),
                missing: None,
                skipped: Vec::new(),
                seal: None,
                key_renewed: false,
            }
        );

        std::fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn reports_only_same_names_with_different_contents_with_the_used_and_discarded_paths() {
        let dir = scratch("overlap");
        let config = |server: &str, token: &str| {
            format!(
                r#"
kind: Config
clusters:
  - {{ name: c, cluster: {{ server: "{server}" }} }}
  - {{ name: same, cluster: {{ server: "https://same" }} }}
contexts:
  - {{ name: mine, context: {{ cluster: c, user: u }} }}
  - {{ name: other, context: {{ cluster: same, user: cert }} }}
users:
  - {{ name: u, user: {{ token: "{token}" }} }}
  - {{ name: cert, user: {{ client-certificate: client.pem }} }}
"#
            )
        };
        let paths: Vec<_> = ["a", "b", "c", "sub/d"].map(|name| dir.join(name)).into();
        std::fs::create_dir(dir.join("sub")).unwrap();
        std::fs::write(&paths[0], config("https://a", "SECRET-A")).unwrap();
        std::fs::write(&paths[1], config("https://a", "SECRET-B")).unwrap();
        std::fs::write(&paths[2], config("https://c", "SECRET-B")).unwrap();
        std::fs::write(&paths[3], config("https://a", "SECRET-A")).unwrap();
        let read = |paths: &[PathBuf]| {
            let env = std::env::join_paths(paths).unwrap();
            let (loaded, skipped, overlaps) = load_default(Some(&env), None).unwrap();
            let source = KubeconfigSource::Default;
            context_list(loaded, skipped, &overlaps, None, None, &source, None).contexts
        };
        let shown = |context: &ClusterContext| serde_json::to_value(&context.overlaps).unwrap();
        let path = |at: usize| paths[at].display().to_string();

        let contexts = read(&paths);
        // The definition in the earlier file is used (same as kubectl).
        assert_eq!(contexts[0].server.as_deref(), Some("https://a"));
        assert_eq!(
            shown(&contexts[0]),
            json!([
                { "kind": "user", "name": "u", "used": path(0), "ignored": [path(1), path(2)] },
                { "kind": "cluster", "name": "c", "used": path(0), "ignored": [path(2)] },
            ])
        );
        // Even with relative paths written the same way, files in different directories point to
        // different certificates.
        assert_eq!(
            shown(&contexts[1]),
            json!([{ "kind": "user", "name": "cert", "used": path(0), "ignored": [path(3)] }])
        );
        assert!(
            !serde_json::to_string(&contexts)
                .unwrap()
                .contains("SECRET-")
        );

        // Whether the same file is listed twice or just once, nothing is reported.
        for paths in [vec![paths[0].clone(); 2], vec![paths[0].clone()]] {
            assert!(
                read(&paths)
                    .iter()
                    .all(|context| context.overlaps.is_empty())
            );
        }
    }

    #[test]
    fn standard_source_display_shows_the_location_actually_read() {
        let home = Some(PathBuf::from("/home/u/.kube/config"));
        assert_eq!(
            default_target(Some(OsStr::new("/a:/b")), home.clone()),
            "/a:/b"
        );
        assert_eq!(
            default_target(Some(OsStr::new("")), home.clone()),
            "/home/u/.kube/config"
        );
        assert_eq!(default_target(None, home), "/home/u/.kube/config");
        assert_eq!(default_target(None, None), "~/.kube/config");
    }

    #[test]
    fn contexts_returns_a_command_only_for_the_auth_method_kube_uses() {
        let command_of = |user: &str| {
            let text = format!(
                "apiVersion: v1\nkind: Config\ncontexts:\n  - name: c\n    context:\n      cluster: c\n      user: u\n\
                 users:\n  - name: u\n    user:\n{user}"
            );
            let source = KubeconfigSource::Text { text };
            let found = list_contexts(&source, &OperationLog::default(), None).unwrap();
            let [context] = found.contexts.try_into().unwrap();
            context.command
        };
        let exec = "      exec:\n        apiVersion: client.authentication.k8s.io/v1\n        command: sh\n        args: [\"-c\", \"echo 'hi'\"]\n";
        let provider = |name: &str, extra: &str| {
            format!(
                "      auth-provider:\n        name: {name}\n        config:\n          cmd-path: gcloud\n          cmd-args: config config-helper{extra}\n"
            )
        };

        // Arguments containing spaces or quotes are quoted so that argument boundaries are visible.
        assert_eq!(
            command_of(exec).as_deref(),
            Some(r#"sh -c 'echo '\''hi'\'''"#)
        );
        // If there is a token, kube does not execute exec.
        assert_eq!(command_of(&format!("      token: dummy\n{exec}")), None);
        assert_eq!(
            command_of(&provider("gcp", "")).as_deref(),
            Some("gcloud config config-helper")
        );
        // An auth-provider other than gcp, and a gcp one with id-token, do not execute cmd-path.
        assert_eq!(command_of(&provider("oidc", "")), None);
        assert_eq!(
            command_of(&provider("gcp", "\n          id-token: dummy")),
            None
        );
        // Even for gcp without cmd-args, kube passes one empty argument. The shown string shows it
        // as an empty word too. An empty cmd-args string gives the same list of words.
        let without_args = "      auth-provider:\n        name: gcp\n        config:\n          cmd-path: gcloud\n";
        assert_eq!(command_of(without_args).as_deref(), Some("gcloud ''"));
        let empty_args = format!("{without_args}          cmd-args: \"\"\n");
        assert_eq!(command_of(&empty_args).as_deref(), Some("gcloud ''"));
        let words = |user: &str| {
            let kubeconfig =
                Kubeconfig::from_yaml(&format!("users:\n  - name: u\n    user:\n{user}")).unwrap();
            let auth = kubeconfig.auth_infos[0].auth_info.as_ref().unwrap();
            auth_command(auth).unwrap().words
        };
        assert_eq!(words(without_args), ["gcloud", ""]);
        assert_eq!(words(&empty_args), words(without_args));
        // auth-provider is used before exec.
        let oidc = provider("oidc", "");
        assert_eq!(command_of(&format!("{oidc}{exec}")), None);
        // If exec has no command, there is nothing to execute.
        assert_eq!(
            command_of("      exec:\n        apiVersion: client.authentication.k8s.io/v1\n"),
            None
        );
    }

    #[test]
    fn contexts_returns_a_context_even_if_its_cluster_or_user_is_not_in_the_kubeconfig() {
        let source = KubeconfigSource::Text {
            text: "apiVersion: v1\nkind: Config\ncontexts:\n  - name: orphan\n    context:\n      cluster: gone\n      user: nobody\n".to_owned(),
        };
        let mut list = list_contexts(&source, &OperationLog::default(), None).unwrap();
        list.contexts = without_definition_digest(list.contexts);
        assert_eq!(
            list,
            ContextList {
                contexts: vec![ClusterContext {
                    name: "orphan".to_owned(),
                    server: None,
                    current: false,
                    command: None,
                    fingerprint: None,
                    definition_digest: None,
                    certificate: None,
                    accepts_aws_profile: false,
                    overlaps: Vec::new(),
                }],
                missing: None,
                skipped: Vec::new(),
                seal: None,
                key_renewed: false,
            }
        );
    }

    #[test]
    fn shape_of_candidates_sent_to_the_ui() {
        let list = ContextList {
            contexts: vec![ClusterContext {
                name: "prod".to_owned(),
                server: Some("https://prod.example.com".to_owned()),
                current: true,
                command: Some("aws --token=***".to_owned()),
                fingerprint: Some("ab12".to_owned()),
                definition_digest: Some("ef56".to_owned()),
                certificate: None,
                accepts_aws_profile: false,
                overlaps: Vec::new(),
            }],
            missing: None,
            skipped: vec!["/home/u/.kube/typo".to_owned()],
            seal: Some("cd34".to_owned()),
            key_renewed: true,
        };
        let listed = json!({
            "contexts": [{
                "name": "prod",
                "server": "https://prod.example.com",
                "current": true,
                "command": "aws --token=***",
                "fingerprint": "ab12",
                "definitionDigest": "ef56",
                "certificate": null,
                "acceptsAwsProfile": false,
                "overlaps": [],
            }],
            "missing": null,
            "skipped": ["/home/u/.kube/typo"],
            "seal": "cd34",
            "keyRenewed": true,
        });
        assert_eq!(serde_json::to_value(&list).unwrap(), listed);
        assert_eq!(
            serde_json::to_value(RestoredContexts::Listed { list }).unwrap(),
            json!({ "kind": "listed", "list": listed })
        );
        assert_eq!(
            serde_json::to_value(RestoredContexts::Unsealed).unwrap(),
            json!({ "kind": "unsealed" })
        );
    }

    #[test]
    fn shape_of_the_connection_proof_received_from_the_ui() {
        let shown: ConnectProof = serde_json::from_value(json!({
            "kind": "shown",
            "definitionDigest": "00ff",
        }))
        .unwrap();
        assert!(matches!(
            shown,
            ConnectProof::Shown { ref definition_digest } if definition_digest == "00ff"
        ));
        let restored: ConnectProof =
            serde_json::from_value(json!({ "kind": "restored", "fingerprint": "ab12" })).unwrap();
        assert!(matches!(
            restored,
            ConnectProof::Restored { ref fingerprint } if fingerprint == "ab12"
        ));
    }

    #[test]
    fn verification_value_is_stable_for_the_same_input_and_changes_with_any_part_of_the_definition()
    {
        let key = [7u8; 32];
        let source = |text: &str| KubeconfigSource::Text {
            text: text.to_owned(),
        };
        let value_of = |source: &KubeconfigSource, key: &RestoreKey, context: &str| {
            list_contexts(source, &OperationLog::default(), Some(key))
                .unwrap()
                .contexts
                .into_iter()
                .find(|candidate| candidate.name == context)
                .unwrap()
                .fingerprint
                .unwrap()
        };
        let value = value_of(&source(KUBECONFIG), &key, "prod");
        assert_eq!(value.len(), 64);
        assert_eq!(value, value_of(&source(KUBECONFIG), &key, "prod"));
        let others = [
            value_of(&source(KUBECONFIG), &key, "dev"),
            value_of(&source(KUBECONFIG), &[8u8; 32], "prod"),
            value_of(
                &source(&KUBECONFIG.replace("https://prod.example.com", "https://b")),
                &key,
                "prod",
            ),
            value_of(
                &source(&KUBECONFIG.replace(r#""prod"]"#, r#""prod", "--x"]"#)),
                &key,
                "prod",
            ),
            value_of(
                &source(&KUBECONFIG.replace(
                    r#"["get-token", "--cluster", "prod"]"#,
                    r#"["get-token --cluster", "prod"]"#,
                )),
                &key,
                "prod",
            ),
            value_of(
                &source(&KUBECONFIG.replace(
                    "cluster: prod-cluster",
                    "cluster: prod-cluster\n      namespace: a",
                )),
                &key,
                "prod",
            ),
            // The kind of source is also part of the input.
            value_of(
                &{
                    let dir = scratch("fingerprint-source");
                    let path = dir.join("config");
                    std::fs::write(&path, KUBECONFIG).unwrap();
                    KubeconfigSource::File {
                        path: path.display().to_string(),
                    }
                },
                &key,
                "prod",
            ),
        ];
        for other in &others {
            assert_ne!(&value, other);
        }
    }

    #[test]
    fn verification_input_is_unchanged_from_the_version_that_made_the_stored_value() {
        // The expected value was made with the code of the version that wrote the 0.5.0 form of the
        // settings file. Do not regenerate it with the current code. If this fails, all saved tabs
        // stop connecting automatically. When adding items to the input (such as the AWS profile),
        // do not change the input for tabs that lack that item.
        let kubeconfig = Kubeconfig::from_yaml(KUBECONFIG).unwrap();
        let prod = kubeconfig
            .contexts
            .iter()
            .find(|context| context.name == "prod")
            .unwrap();
        let input = definition(&KubeconfigSource::Default, &kubeconfig, prod, None).unwrap();
        assert_eq!(
            sign(&[7u8; 32], &input),
            "d3d6c95f1a88d7117dd1510a851c398319e189f2d2e4934b5d7f128526b7a335"
        );
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn aws_profile_is_in_the_command_env_record_verification_value_and_reconnect() {
        use std::os::unix::fs::PermissionsExt;

        let dir = scratch("aws-profile");
        let (ran, config) = (dir.join("ran"), dir.join("config"));
        let aws = dir.join("aws");
        let script = format!(
            "#!/bin/sh\necho \"$AWS_PROFILE\" >> '{}'\necho '{{\"kind\":\"ExecCredential\",\"apiVersion\":\"client.authentication.k8s.io/v1\",\"status\":{{\"token\":\"t\"}}}}'\n",
            ran.display()
        );
        std::fs::write(&aws, script).unwrap();
        std::fs::set_permissions(&aws, std::fs::Permissions::from_mode(0o755)).unwrap();
        let server = crate::sign_in::tests::ApiServer::start(|_| {
            (200, r#"{"major":"1","minor":"37","gitVersion":"v1.37.0","gitCommit":"","gitTreeState":"","buildDate":"","goVersion":"","compiler":"","platform":""}"#.into())
        });
        let write = |args: &str| {
            let text = format!(
                r#"
kind: Config
clusters: [{{ name: c, cluster: {{ server: "{}" }} }}]
contexts: [{{ name: prod, context: {{ cluster: c, user: u }} }}]
users:
  - name: u
    user:
      exec: {{ apiVersion: client.authentication.k8s.io/v1, command: "{}", args: [{args}], interactiveMode: Never }}
"#,
                server.url,
                aws.display()
            );
            std::fs::write(&config, text).unwrap();
        };
        write("eks, get-token");
        let key = [3u8; 32];
        let source = KubeconfigSource::File {
            path: config.display().to_string(),
        };
        let log = Arc::<OperationLog>::default();
        let [context] = list_contexts(&source, &log, Some(&key))
            .unwrap()
            .contexts
            .try_into()
            .unwrap();
        assert!(context.accepts_aws_profile);
        let connect = async |proof: ConnectProof, profile: Option<&str>| {
            connect_shown(&source, "prod", &proof, profile, Some(&key), None, &log).await
        };
        let shown = || ConnectProof::Shown {
            definition_digest: context.definition_digest.clone().unwrap(),
        };
        let restored = |fingerprint: &Option<String>| ConnectProof::Restored {
            fingerprint: fingerprint.clone().unwrap(),
        };

        let connected = connect(shown(), Some("my dev")).await.unwrap();
        assert_eq!(std::fs::read_to_string(&ran).unwrap(), "my dev\n");
        let commands = || -> Vec<String> {
            let entries = log.entries().into_iter();
            let runs = entries.filter(|entry| entry.kind == OperationKind::Command);
            runs.map(|entry| entry.target).collect()
        };
        let command = format!("AWS_PROFILE='my dev' {} eks get-token", aws.display());
        assert_eq!(commands(), [command.as_str()]);
        assert_ne!(connected.fingerprint, context.fingerprint);
        // If none is chosen, the stored value stays the candidate's value.
        let plain = connect(shown(), None).await.unwrap();
        assert_eq!(plain.fingerprint, context.fingerprint);

        // When restoring from the previous launch, connect only when the combination of saved value
        // and profile matches.
        assert!(
            connect(restored(&connected.fingerprint), Some("my dev"))
                .await
                .is_ok()
        );
        let before = commands().len();
        for (fingerprint, profile) in [
            (&connected.fingerprint, Some("other")),
            (&connected.fingerprint, None),
            (&context.fingerprint, Some("my dev")),
        ] {
            assert!(matches!(
                connect(restored(fingerprint), profile).await,
                Err(ConnectError::Changed)
            ));
        }
        assert_eq!(commands().len(), before);

        // Reconnect uses the same profile too.
        reconnect(&connected.origin, None, &log).await.unwrap();
        assert_eq!(commands().last(), Some(&command));

        // Once the kubeconfig decides the profile, refuse instead of applying one.
        write("--profile, ops, eks, get-token");
        let failure = reconnect(&connected.origin, None, &log)
            .await
            .err()
            .unwrap();
        assert_eq!(failure.message, RECONNECT_COMMAND_CHANGED);
        let [now] = list_contexts(&source, &log, Some(&key))
            .unwrap()
            .contexts
            .try_into()
            .unwrap();
        assert!(!now.accepts_aws_profile);
        let proof = ConnectProof::Shown {
            definition_digest: now.definition_digest.unwrap(),
        };
        assert!(matches!(
            connect(proof, Some("my dev")).await,
            Err(ConnectError::Changed)
        ));
        assert_eq!(commands().len(), before + 1);
        std::fs::remove_dir_all(&dir).unwrap();
    }

    /// A kubeconfig used to check verification values. The exec command creates a file at marker if
    /// it runs.
    fn exec_kubeconfig(marker: &std::path::Path) -> String {
        format!(
            r#"
apiVersion: v1
kind: Config
clusters:
  - name: c
    cluster:
      server: https://127.0.0.1:1
contexts:
  - name: prod
    context:
      cluster: c
      user: u
users:
  - name: u
    user:
      exec:
        apiVersion: client.authentication.k8s.io/v1beta1
        command: sh
        args: ["-c", "touch '{}'; exit 1"]
        env:
          - name: A
            value: "1"
          - name: B
            value: "2"
"#,
            marker.display()
        )
    }

    /// An empty directory for each test.
    fn scratch(name: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!("stelaro-{name}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        dir
    }

    /// Reads candidates using the file at path as the source and returns the verification value of
    /// prod.
    fn saved_fingerprint(path: &std::path::Path, key: &RestoreKey) -> String {
        let source = KubeconfigSource::File {
            path: path.display().to_string(),
        };
        list_contexts(&source, &OperationLog::default(), Some(key))
            .unwrap()
            .contexts
            .into_iter()
            .find(|context| context.name == "prod")
            .unwrap()
            .fingerprint
            .unwrap()
    }

    /// Connects automatically with the saved verification value. Returns the result and whether the
    /// exec command ran.
    fn restored_connect(
        path: &std::path::Path,
        fingerprint: &str,
        key: Option<&RestoreKey>,
        marker: &std::path::Path,
    ) -> (Result<(), ConnectError>, bool) {
        let source = KubeconfigSource::File {
            path: path.display().to_string(),
        };
        let proof = ConnectProof::Restored {
            fingerprint: fingerprint.to_owned(),
        };
        let log = Arc::new(OperationLog::default());
        let connected = tauri::async_runtime::block_on(connect_shown(
            &source, "prod", &proof, None, key, None, &log,
        ))
        .map(|_| ());
        (connected, marker.exists())
    }

    #[cfg(unix)]
    #[test]
    fn runs_the_exec_command_only_when_the_saved_verification_value_matches() {
        let dir = scratch("restore-exec");
        let marker = dir.join("ran");
        let path = dir.join("config");
        let key = [3u8; 32];
        let original = exec_kubeconfig(&marker);
        std::fs::write(&path, &original).unwrap();
        let saved = saved_fingerprint(&path, &key);

        // For a value that does not match, a non-hexadecimal value, no key, or a different key,
        // returns Changed without running the command.
        for (fingerprint, key) in [
            ("00".repeat(32), Some(&key)),
            ("zz".to_owned(), Some(&key)),
            (saved.clone(), None),
            (saved.clone(), Some(&[4u8; 32])),
        ] {
            let (connected, ran) = restored_connect(&path, &fingerprint, key, &marker);
            assert_eq!(connected, Err(ConnectError::Changed));
            assert!(!ran);
        }

        // Changing just any one part of the connection definition makes it not match.
        let changes = [
            original.replace(
                "server: https://127.0.0.1:1",
                "server: https://127.0.0.1:1\n      proxy-url: http://127.0.0.1:3128",
            ),
            original.replace(
                "server: https://127.0.0.1:1",
                "server: https://127.0.0.1:1\n      certificate-authority-data: Zm9v",
            ),
            original.replace(
                "server: https://127.0.0.1:1",
                "server: https://127.0.0.1:1\n      insecure-skip-tls-verify: true",
            ),
            original.replace(
                "server: https://127.0.0.1:1",
                "server: https://127.0.0.1:1\n      tls-server-name: other",
            ),
            original.replace(r#"value: "2""#, r#"value: "3""#),
        ];
        for changed in changes {
            assert_ne!(changed, original);
            std::fs::write(&path, &changed).unwrap();
            let (connected, ran) = restored_connect(&path, &saved, Some(&key), &marker);
            assert_eq!(connected, Err(ConnectError::Changed));
            assert!(!ran);
        }

        // Even with the same contents, a file in a different location does not match.
        let moved = dir.join("moved");
        std::fs::write(&moved, &original).unwrap();
        let (connected, ran) = restored_connect(&moved, &saved, Some(&key), &marker);
        assert_eq!(connected, Err(ConnectError::Changed));
        assert!(!ran);

        // Control: with the same kubeconfig, verification passes and the command runs (the server
        // is unreachable, so the connection fails).
        std::fs::write(&path, &original).unwrap();
        let (connected, ran) = restored_connect(&path, &saved, Some(&key), &marker);
        assert!(matches!(connected, Err(ConnectError::Failed(_))));
        assert!(ran);
    }

    #[test]
    fn verification_value_does_not_depend_on_hash_map_order() {
        let key = [5u8; 32];
        // The auth-provider config and the elements of exec env are HashMaps. Their order can
        // change on every read.
        let text = r#"
apiVersion: v1
kind: Config
clusters:
  - name: c
    cluster:
      server: https://a
contexts:
  - name: prod
    context:
      cluster: c
      user: u
users:
  - name: u
    user:
      auth-provider:
        name: oidc
        config:
          a: "1"
          b: "2"
          c: "3"
          d: "4"
          e: "5"
          f: "6"
"#;
        let source = KubeconfigSource::Text {
            text: text.to_owned(),
        };
        let values: Vec<_> = (0..20)
            .map(|_| {
                list_contexts(&source, &OperationLog::default(), Some(&key))
                    .unwrap()
                    .contexts[0]
                    .fingerprint
                    .clone()
                    .unwrap()
            })
            .collect();
        assert!(values.iter().all(|value| value == &values[0]));
    }

    /// Connects manually with the verification value of the candidate shown in the cluster picker.
    /// Returns the result and whether the exec command ran.
    fn shown_connect(
        source: &KubeconfigSource,
        shown: &ClusterContext,
        marker: &std::path::Path,
    ) -> (Result<(), ConnectError>, bool) {
        let proof = ConnectProof::Shown {
            definition_digest: shown.definition_digest.clone().unwrap(),
        };
        let log = Arc::new(OperationLog::default());
        let connected = tauri::async_runtime::block_on(connect_shown(
            source, "prod", &proof, None, None, None, &log,
        ))
        .map(|_| ());
        (connected, marker.exists())
    }

    #[cfg(unix)]
    #[test]
    fn a_definition_rewritten_after_showing_candidates_refuses_manual_connect_without_running_anything()
     {
        let dir = scratch("shown-definition");
        let marker = dir.join("ran");
        let path = dir.join("config");
        let original = exec_kubeconfig(&marker);
        std::fs::write(&path, &original).unwrap();
        let source = KubeconfigSource::File {
            path: path.display().to_string(),
        };
        let [shown] = list_contexts(&source, &OperationLog::default(), None)
            .unwrap()
            .contexts
            .try_into()
            .unwrap();

        // Even when only fields not shown in the cluster picker are rewritten, returns Changed
        // without running exec or connecting.
        let changes = [
            original.replace("https://127.0.0.1:1", "https://127.0.0.2:1"),
            original.replace(
                "server: https://127.0.0.1:1",
                "server: https://127.0.0.1:1\n      proxy-url: http://127.0.0.1:3128",
            ),
            original.replace(
                "server: https://127.0.0.1:1",
                "server: https://127.0.0.1:1\n      certificate-authority-data: Zm9v",
            ),
            original.replace(
                "server: https://127.0.0.1:1",
                "server: https://127.0.0.1:1\n      insecure-skip-tls-verify: true",
            ),
            original.replace(
                "server: https://127.0.0.1:1",
                "server: https://127.0.0.1:1\n      tls-server-name: other",
            ),
            original.replace(r#"value: "2""#, r#"value: "3""#),
        ];
        for changed in changes {
            assert_ne!(changed, original);
            std::fs::write(&path, &changed).unwrap();
            let (connected, ran) = shown_connect(&source, &shown, &marker);
            assert_eq!(connected, Err(ConnectError::Changed));
            assert!(!ran);
        }

        // Sending the stored verification value (a different key) does not pass either.
        let key = [8u8; 32];
        std::fs::write(&path, &original).unwrap();
        let saved = saved_fingerprint(&path, &key);
        let proof = ConnectProof::Shown {
            definition_digest: saved,
        };
        let log = Arc::new(OperationLog::default());
        let connected = tauri::async_runtime::block_on(connect_shown(
            &source,
            "prod",
            &proof,
            None,
            Some(&key),
            None,
            &log,
        ))
        .map(|_| ());
        assert_eq!(connected, Err(ConnectError::Changed));
        assert!(!marker.exists());

        // Control: without rewriting, verification passes and the command runs (the server is
        // unreachable, so the connection fails).
        let (connected, ran) = shown_connect(&source, &shown, &marker);
        assert!(matches!(connected, Err(ConnectError::Failed(_))));
        assert!(ran);
    }

    #[test]
    fn reads_a_saved_file_only_when_the_marker_matches() {
        let dir = scratch("restore-seal");
        let path = dir.join("config");
        std::fs::write(&path, KUBECONFIG).unwrap();
        let source = KubeconfigSource::File {
            path: path.display().to_string(),
        };
        let key = [6u8; 32];
        let seal = list_contexts(&source, &OperationLog::default(), Some(&key))
            .unwrap()
            .seal
            .unwrap();
        assert_eq!(seal.len(), 64);

        // A marker that does not match, no key, a different path, and a source that is not a file
        // return Unsealed without reading.
        let other = KubeconfigSource::File {
            path: dir.join("other").display().to_string(),
        };
        for (source, seal, key) in [
            (&source, "00".repeat(32), Some(&key)),
            (&source, seal.clone(), None),
            (&other, seal.clone(), Some(&key)),
            (&KubeconfigSource::Default, seal.clone(), Some(&key)),
        ] {
            let log = OperationLog::default();
            assert_eq!(
                list_restored_contexts(source, &seal, &log, key),
                Ok(RestoredContexts::Unsealed)
            );
            assert!(log.entries().is_empty());
        }

        // If it matches, read and return the same marker.
        let log = OperationLog::default();
        let RestoredContexts::Listed { list } =
            list_restored_contexts(&source, &seal, &log, Some(&key)).unwrap()
        else {
            panic!("did not read although the marker matches");
        };
        assert_eq!(list.contexts.len(), 2);
        assert_eq!(list.seal.as_deref(), Some(seal.as_str()));
        assert_eq!(log.entries().len(), 1);

        // No marker is created unless it is a file.
        let text = KubeconfigSource::Text {
            text: KUBECONFIG.to_owned(),
        };
        assert_eq!(
            list_contexts(&text, &OperationLog::default(), Some(&key))
                .unwrap()
                .seal,
            None
        );
    }

    #[test]
    fn candidates_get_a_verification_value_with_a_key_and_none_without() {
        let source = KubeconfigSource::Text {
            text: KUBECONFIG.to_owned(),
        };
        let key = [1u8; 32];
        let with_key = list_contexts(&source, &OperationLog::default(), Some(&key)).unwrap();
        assert!(with_key.contexts.iter().all(|context| {
            context
                .fingerprint
                .as_ref()
                .is_some_and(|value| value.len() == 64)
        }));
        let without = list_contexts(&source, &OperationLog::default(), None).unwrap();
        assert!(
            without
                .contexts
                .iter()
                .all(|context| context.fingerprint.is_none())
        );
    }

    #[test]
    fn masks_only_values_of_options_that_look_secret() {
        let masked = |line: &[&str]| mask_secret_args(&words(line));

        // When the value is attached with =, mask only the value; without =, mask the next word.
        assert_eq!(
            masked(&[
                "kubelogin",
                "--oidc-client-secret=x",
                "--client-secret",
                "y"
            ]),
            [
                "kubelogin",
                "--oidc-client-secret=***",
                "--client-secret",
                "***"
            ]
        );
        assert_eq!(
            masked(&["c", "--password", "x"]),
            ["c", "--password", "***"]
        );
        // Uppercase names and names with a single - are checked too.
        assert_eq!(masked(&["c", "-API-KEY=x"]), ["c", "-API-KEY=***"]);
        // Even if the value starts with -, the next word is masked.
        assert_eq!(
            masked(&["c", "--client-secret", "-abc"]),
            ["c", "--client-secret", "***"]
        );
        // Names ending in -dir, -file or -path are not masked, because their value is a path.
        assert_eq!(
            masked(&[
                "c",
                "--token-cache-dir",
                "/p",
                "--token-file=/t",
                "--key-path",
                "/k"
            ]),
            [
                "c",
                "--token-cache-dir",
                "/p",
                "--token-file=/t",
                "--key-path",
                "/k"
            ]
        );
        // The command name and words not starting with - are not masked (secrets passed by position
        // cannot be recognized).
        assert_eq!(
            masked(&["--token", "get-token", "secret-value"]),
            ["--token", "get-token", "secret-value"]
        );
        // Names that do not look secret are not masked.
        assert_eq!(
            masked(&["aws", "eks", "get-token", "--cluster-name", "prod"]),
            ["aws", "eks", "get-token", "--cluster-name", "prod"]
        );
        // The word after a boolean option that takes no value is masked too (accepted as an error
        // toward over-masking).
        assert_eq!(
            masked(&["c", "--oidc-use-access-token", "--cluster", "prod"]),
            ["c", "--oidc-use-access-token", "***", "prod"]
        );
    }

    #[test]
    fn command_in_the_ui_is_masked() {
        let candidate = |user: &str| {
            let text = format!(
                "apiVersion: v1\nkind: Config\ncontexts:\n  - name: c\n    context:\n      cluster: c\n      user: u\n\
                 users:\n  - name: u\n    user:\n{user}"
            );
            let source = KubeconfigSource::Text { text };
            let found = list_contexts(&source, &OperationLog::default(), None).unwrap();
            let [context] = found.contexts.try_into().unwrap();
            context
        };
        let exec = |args: &str, env: &str| {
            format!(
                "      exec:\n        apiVersion: client.authentication.k8s.io/v1\n        command: kubelogin\n        args: [{args}]\n{env}"
            )
        };

        let first = candidate(&exec(r#""get-token", "--client-secret", "one""#, ""));
        assert_eq!(
            first.command.as_deref(),
            Some("kubelogin get-token --client-secret ***")
        );
        // Changing only a masked value leaves the string in the UI the same.
        let changed = candidate(&exec(r#""get-token", "--client-secret", "two""#, ""));
        assert_eq!(changed.command, first.command);

        // gcp's cmd-args is masked as words split on spaces, like kube.
        let gcp = candidate(
            "      auth-provider:\n        name: gcp\n        config:\n          cmd-path: helper\n          cmd-args: get --password hunter2\n",
        );
        assert_eq!(gcp.command.as_deref(), Some("helper get --password ***"));
    }

    #[test]
    fn command_verification_value_notices_differences_in_masked_values_env_and_word_boundaries() {
        let command = |words: &[&str], env: &str| AuthCommand {
            words: words.iter().map(|word| (*word).to_owned()).collect(),
            env: vec![("AWS_PROFILE".to_owned(), env.to_owned())],
        };
        let first = command(&["get-token", "--client-secret", "one"], "dev");
        assert_eq!(
            command_digest(&first),
            command_digest(&command(&["get-token", "--client-secret", "one"], "dev"))
        );
        for other in [
            command(&["get-token", "--client-secret", "two"], "dev"),
            command(&["get-token --client-secret", "one"], "dev"),
            command(&["get-token", "--client-secret", "one"], "prod"),
        ] {
            assert_ne!(command_digest(&first), command_digest(&other));
        }
    }

    #[test]
    fn client_built_from_the_config_has_the_context_namespace_as_default_namespace() {
        let kubeconfig = |namespace: &str| {
            Kubeconfig::from_yaml(&format!(
                "apiVersion: v1\nkind: Config\nclusters:\n  - name: c\n    cluster:\n      server: https://127.0.0.1:1\n\
                 contexts:\n  - name: c\n    context:\n      cluster: c\n      user: u\n{namespace}\
                 users:\n  - name: u\n    user:\n      token: dummy\n"
            ))
            .unwrap()
        };
        // Creates a Client by the same path as connecting (context_config and ClientBuilder). No
        // request is sent.
        let client_namespace = |kubeconfig: Kubeconfig| {
            tauri::async_runtime::block_on(async {
                let namespace = default_namespace(&kubeconfig, "c");
                let config = context_config(kubeconfig, "c", namespace).await.unwrap();
                Client::try_from(config)
                    .unwrap()
                    .default_namespace()
                    .to_owned()
            })
        };
        assert_eq!(
            client_namespace(kubeconfig("      namespace: team-a\n")),
            "team-a"
        );
        assert_eq!(client_namespace(kubeconfig("")), "default");
    }

    #[test]
    fn default_namespace_is_the_context_namespace_or_default_if_absent_or_empty() {
        let kubeconfig = |namespace: &str| {
            Kubeconfig::from_yaml(&format!(
                "apiVersion: v1\nkind: Config\ncontexts:\n  - name: c\n    context:\n      cluster: c\n      user: u\n{namespace}"
            ))
            .unwrap()
        };
        assert_eq!(
            default_namespace(&kubeconfig("      namespace: team-a\n"), "c"),
            "team-a"
        );
        assert_eq!(default_namespace(&kubeconfig(""), "c"), "default");
        assert_eq!(
            default_namespace(&kubeconfig("      namespace: \"\"\n"), "c"),
            "default"
        );
    }

    #[test]
    fn judges_that_cmd_path_is_skipped_only_while_the_saved_gcp_token_is_valid() {
        let auth_of = |extra: &str| {
            let text = format!(
                "apiVersion: v1\nkind: Config\nusers:\n  - name: u\n    user:\n      auth-provider:\n        name: gcp\n        config:\n          cmd-path: gcloud\n{extra}"
            );
            let kubeconfig = Kubeconfig::from_yaml(&text).unwrap();
            kubeconfig.auth_infos[0].auth_info.clone().unwrap()
        };
        let token = "          access-token: dummy\n";

        assert!(uses_cached_gcp_token(&auth_of(&format!(
            "{token}          expiry: \"2999-01-01T00:00:00Z\"\n"
        ))));
        // If expired, kube executes the command.
        assert!(!uses_cached_gcp_token(&auth_of(&format!(
            "{token}          expiry: \"2000-01-01T00:00:00Z\"\n"
        ))));
        // An access-token with no expiry is not used, and the command is executed.
        assert!(!uses_cached_gcp_token(&auth_of(token)));
        assert!(!uses_cached_gcp_token(&auth_of("")));
        // With an unreadable expiry, kube returns an error without executing the command.
        assert!(uses_cached_gcp_token(&auth_of(&format!(
            "{token}          expiry: not-a-time\n"
        ))));
    }

    #[test]
    fn connecting_with_a_saved_gcp_token_records_no_command_execution() {
        let text = r#"
apiVersion: v1
kind: Config
clusters:
  - name: c
    cluster:
      server: https://127.0.0.1:1
contexts:
  - name: c
    context:
      cluster: c
      user: u
users:
  - name: u
    user:
      auth-provider:
        name: gcp
        config:
          cmd-path: gcloud
          access-token: dummy
          expiry: "2999-01-01T00:00:00Z"
"#;
        let source = KubeconfigSource::Text {
            text: text.to_owned(),
        };
        let log = Arc::new(OperationLog::default());

        // The shown command does not change with time, so connect as if gcloud had been shown.
        // There is no cmd-args, so it is shown with one empty argument appended, like kube.
        let [shown] = list_contexts(&source, &OperationLog::default(), None)
            .unwrap()
            .contexts
            .try_into()
            .unwrap();
        assert_eq!(shown.command.as_deref(), Some("gcloud ''"));
        let proof = ConnectProof::Shown {
            definition_digest: shown.definition_digest.unwrap(),
        };
        let connected = connect_shown(&source, "c", &proof, None, None, None, &log);
        // The server is unreachable, so the connection fails, but whether the command runs is
        // decided before that.
        assert!(tauri::async_runtime::block_on(connected).is_err());
        assert!(log.entries().iter().all(|entry| entry.action != "run"));
    }

    #[test]
    fn refuses_without_running_anything_if_the_shown_value_does_not_match_the_re_read_definition() {
        let source = KubeconfigSource::Text {
            text: KUBECONFIG.to_owned(),
        };
        let log = Arc::new(OperationLog::default());

        // Try to connect to prod with the value from when a different context (dev, with no
        // command) was shown.
        let dev = list_contexts(&source, &OperationLog::default(), None)
            .unwrap()
            .contexts
            .into_iter()
            .find(|context| context.name == "dev")
            .unwrap();
        let proof = ConnectProof::Shown {
            definition_digest: dev.definition_digest.unwrap(),
        };
        let connected = connect_shown(&source, "prod", &proof, None, None, None, &log);
        let message = tauri::async_runtime::block_on(connected).err().unwrap();

        assert_eq!(message, ConnectError::Changed);
        // Records only that it was read, and does not execute the command.
        let [read] = log.entries().try_into().unwrap();
        assert_eq!(read.action, "read");
    }

    #[test]
    fn a_kubeconfig_with_only_a_masked_value_rewritten_also_fails_without_running_anything() {
        let source = |secret: &str| KubeconfigSource::Text {
            text: KUBECONFIG.replace(r#""prod"]"#, &format!(r#""prod", "--token={secret}"]"#)),
        };
        let shown = list_contexts(&source("one"), &OperationLog::default(), None)
            .unwrap()
            .contexts
            .into_iter()
            .find(|context| context.name == "prod")
            .unwrap();
        assert_eq!(
            shown.command.as_deref(),
            Some("cloud-auth get-token --cluster prod --token=***")
        );
        let log = Arc::new(OperationLog::default());

        // Even though the string shown in the UI is the same, the verification value differs, so
        // refuse.
        let rewritten = source("two");
        let proof = ConnectProof::Shown {
            definition_digest: shown.definition_digest.unwrap(),
        };
        let connected = connect_shown(&rewritten, "prod", &proof, None, None, None, &log);
        let message = tauri::async_runtime::block_on(connected).err().unwrap();

        assert_eq!(message, ConnectError::Changed);
        let [read] = log.entries().try_into().unwrap();
        assert_eq!(read.action, "read");
    }

    /// Values from when connected to prod of KUBECONFIG. The body is replaced with `text`, so that
    /// is what gets re-read.
    fn connected_to_prod(text: &str) -> ConnectionOrigin {
        let kubeconfig = Kubeconfig::from_yaml(KUBECONFIG).unwrap();
        let config = context_config(kubeconfig, "prod", "team-a".to_owned());
        let config = tauri::async_runtime::block_on(config).unwrap();
        ConnectionOrigin {
            source: KubeconfigSource::Text {
                text: text.to_owned(),
            },
            context: "prod".to_owned(),
            command_digest: Some(command_digest(&AuthCommand {
                words: words(&["cloud-auth", "get-token", "--cluster", "prod"]),
                env: Vec::new(),
            })),
            aws_profile: None,
            server: "https://prod.example.com".to_owned(),
            target_settings: target_settings(&config),
            default_namespace: "team-a".to_owned(),
        }
    }

    /// The result of reconnect_config (connection config and masked command).
    type Checked = Result<(Config, Option<String>), String>;

    /// Performs the reconnect checks and returns the result and the action of the recorded
    /// operation.
    fn checked_reconnect(text: &str) -> (Checked, Vec<String>) {
        let log = Arc::new(OperationLog::default());
        let checked =
            tauri::async_runtime::block_on(reconnect_config(&connected_to_prod(text), &log));
        let actions = log
            .entries()
            .into_iter()
            .map(|entry| entry.action)
            .collect();
        (checked, actions)
    }

    #[test]
    fn listed_file_source_is_merged_by_the_same_rules_as_the_standard_path() {
        let directory = std::env::temp_dir().join(format!("stelaro-list-{}", std::process::id()));
        std::fs::create_dir_all(&directory).unwrap();
        let file = |name: &str, context: &str| {
            let path = directory.join(name);
            let text = format!("contexts: [{{name: {context}, context: {{cluster: c}}}}]");
            std::fs::write(&path, text).unwrap();
            path
        };
        let (a, b) = (file("a", "one"), file("b", "two"));
        let names = |path: String| {
            let (kubeconfig, skipped, _) = load(&KubeconfigSource::File { path }).unwrap();
            let contexts = kubeconfig.unwrap().contexts;
            let names: Vec<_> = contexts.into_iter().map(|named| named.name).collect();
            (names, skipped.len())
        };
        let list = std::env::join_paths([&a, &directory.join("none"), &b]).unwrap();
        assert_eq!(
            names(list.into_string().unwrap()),
            (vec!["one".to_owned(), "two".to_owned()], 1)
        );
        // If a file whose name contains the separator character exists, read it as one file without
        // splitting.
        #[cfg(unix)]
        {
            let odd = file("a:b", "odd");
            assert_eq!(
                names(odd.display().to_string()),
                (vec!["odd".to_owned()], 0)
            );
        }
        std::fs::remove_dir_all(&directory).unwrap();
    }

    #[test]
    fn wsl_marker_and_verification_value_differ_per_distribution() {
        let key: RestoreKey = [7; 32];
        let kubeconfig = Kubeconfig::from_yaml(KUBECONFIG).unwrap();
        let of = |distribution: &str| {
            let source = KubeconfigSource::Wsl {
                distribution: distribution.to_owned(),
            };
            let list = file_contexts(kubeconfig.clone(), &source, Some(&key));
            (
                list.seal.unwrap(),
                list.contexts[0].fingerprint.clone().unwrap(),
            )
        };
        let (ubuntu, debian) = (of("Ubuntu"), of("Debian"));
        assert_ne!(ubuntu.0, debian.0);
        assert_ne!(ubuntu.1, debian.1);
        // The marker of a file with the same characters cannot be used as a WSL marker.
        assert_ne!(ubuntu.0, sign_path(&key, "Ubuntu"));
        // If the marker does not match, do not go to read WSL.
        let source = KubeconfigSource::Wsl {
            distribution: "Debian".to_owned(),
        };
        let log = OperationLog::default();
        assert_eq!(
            list_restored_contexts(&source, &ubuntu.0, &log, Some(&key)),
            Ok(RestoredContexts::Unsealed)
        );
        assert!(log.entries().is_empty());
    }

    #[test]
    fn reconnect_fails_without_running_anything_if_the_context_is_gone() {
        let text = KUBECONFIG.replace(
            "  - name: prod\n    context:",
            "  - name: other\n    context:",
        );
        let (checked, actions) = checked_reconnect(&text);
        assert_eq!(
            checked.err().unwrap(),
            "The context prod is no longer in the kubeconfig. Open a new tab to choose a context"
        );
        assert_eq!(actions, ["read"]);
    }

    #[test]
    fn reconnect_fails_without_running_anything_if_the_command_differs_from_when_connected() {
        let text = KUBECONFIG.replace(r#""prod"]"#, r#""prod", "--verbose"]"#);
        let (checked, actions) = checked_reconnect(&text);
        assert_eq!(checked.err().unwrap(), RECONNECT_COMMAND_CHANGED);
        assert_eq!(actions, ["read"]);
    }

    #[test]
    fn reconnect_fails_without_running_anything_if_the_api_server_changed() {
        let text = KUBECONFIG.replace("https://prod.example.com", "https://other.example.com:6443");
        let (checked, actions) = checked_reconnect(&text);
        assert_eq!(
            checked.err().unwrap(),
            "The kubeconfig now points this context at a different API server \
             (https://other.example.com:6443). Open a new tab to connect to it"
        );
        assert_eq!(actions, ["read"]);
    }

    const ISSUER: &str = include_str!("../testdata/certificate/issuer.pem");

    /// The value of certificate-authority-data for a PEM.
    fn ca_data(pem: &str) -> Value {
        serde_json::to_value(k8s_openapi::ByteString(pem.into())).unwrap()
    }

    fn settings_changed(names: &str) -> String {
        format!(
            "Connection settings of this context changed after this tab connected: {names}. \
             Nothing was run. Check them, then open a new tab to connect"
        )
    }

    #[test]
    fn reconnect_fails_without_running_anything_if_a_proxy_or_tls_setting_changed() {
        let ca = format!("certificate-authority-data: {}", ca_data(ISSUER));
        let settings = [
            (
                "proxy-url",
                "proxy-url: http://someone:hidden@127.0.0.1:3128",
            ),
            ("tls-server-name", "tls-server-name: other"),
            ("insecure-skip-tls-verify", "insecure-skip-tls-verify: true"),
            ("certificate-authority", ca.as_str()),
        ];
        let with = |lines: &[&str]| {
            let server = "server: https://prod.example.com";
            let lines = [&[server], lines].concat().join("\n      ");
            checked_reconnect(&KUBECONFIG.replace(server, &lines))
        };
        for (name, line) in settings {
            let (checked, actions) = with(&[line]);
            // The message has only the name, never the value (a proxy URL can contain a password).
            assert_eq!(checked.err().unwrap(), settings_changed(name));
            assert_eq!(actions, ["read"]);
        }
        let (checked, _) = with(&settings.map(|(_, line)| line));
        assert_eq!(
            checked.err().unwrap(),
            settings_changed(&settings.map(|(name, _)| name).join(", "))
        );
        // Writing out the default value changes nothing.
        let (checked, _) = with(&["insecure-skip-tls-verify: false"]);
        assert!(checked.is_ok());
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn reconnect_compares_the_ca_contents_and_allows_new_user_credentials() {
        let dir = scratch("reconnect-settings");
        let server = crate::sign_in::tests::ApiServer::start(|_| {
            (200, r#"{"major":"1","minor":"37","gitVersion":"v1.37.0","gitCommit":"","gitTreeState":"","buildDate":"","goVersion":"","compiler":"","platform":""}"#.into())
        });
        let config = dir.join("config");
        let write = |ca: &str, token: &str| {
            let text = format!(
                r#"
kind: Config
clusters: [{{ name: c, cluster: {{ server: "{}", {ca} }} }}]
contexts: [{{ name: prod, context: {{ cluster: c, user: u }} }}]
users: [{{ name: u, user: {{ token: {token} }} }}]
"#,
                server.url
            );
            std::fs::write(&config, text).unwrap();
        };
        std::fs::write(dir.join("ca.pem"), ISSUER).unwrap();
        write("certificate-authority: ca.pem", "one");
        let source = KubeconfigSource::File {
            path: config.display().to_string(),
        };
        let log = Arc::<OperationLog>::default();
        let [context] = list_contexts(&source, &log, None)
            .unwrap()
            .contexts
            .try_into()
            .unwrap();
        let proof = ConnectProof::Shown {
            definition_digest: context.definition_digest.unwrap(),
        };
        let connected = connect_shown(&source, "prod", &proof, None, None, None, &log)
            .await
            .unwrap();
        let again = async || reconnect(&connected.origin, None, &log).await.map(|_| ());

        write("certificate-authority: ca.pem", "two");
        again().await.unwrap();
        // The same CA written in another way.
        std::fs::write(dir.join("moved.pem"), ISSUER).unwrap();
        write("certificate-authority: moved.pem", "two");
        again().await.unwrap();
        write(
            &format!("certificate-authority-data: {}", ca_data(ISSUER)),
            "two",
        );
        again().await.unwrap();
        // Another CA in the same file.
        write("certificate-authority: ca.pem", "two");
        let other = include_str!("../testdata/certificate/rsa.pem");
        std::fs::write(dir.join("ca.pem"), other).unwrap();
        assert_eq!(
            again().await.err().unwrap().message,
            settings_changed("certificate-authority")
        );
        std::fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn reconnect_config_keeps_the_default_namespace_from_connect_and_runs_no_command_while_checking()
     {
        // Even if the namespace in the kubeconfig has changed, use the value from the time of
        // connecting (team-a).
        let text = KUBECONFIG.replace(
            "      cluster: prod-cluster\n      user: prod-user\n",
            "      cluster: prod-cluster\n      user: prod-user\n      namespace: team-b\n",
        );
        let (checked, actions) = checked_reconnect(&text);
        let (config, command) = checked.unwrap();
        assert_eq!(config.default_namespace, "team-a");
        assert_eq!(
            command.as_deref(),
            Some("cloud-auth get-token --cluster prod")
        );
        assert_eq!(actions, ["read"]);
    }

    #[test]
    fn text_that_cannot_be_read_as_a_kubeconfig_is_an_error() {
        let source = KubeconfigSource::Text {
            text: "clusters: [".to_owned(),
        };

        let log = OperationLog::default();
        assert!(list_contexts(&source, &log, None).is_err());
        assert!(log.entries()[0].error.is_some());
    }

    #[test]
    fn syntax_error_message_and_record_contain_no_excerpt_of_the_text() {
        let text = "users:\n  - name: u\n    user:\n      token: SECRET-TOKEN-VALUE\n   broken: ["
            .to_owned();
        let log = OperationLog::default();

        let message = list_contexts(&KubeconfigSource::Text { text }, &log, None).unwrap_err();

        assert!(
            message.starts_with("failed to parse kubeconfig YAML"),
            "{message}"
        );
        let recorded = log.entries()[0].error.clone().unwrap();
        assert_eq!(recorded, message);
        assert!(!message.contains("SECRET-TOKEN-VALUE"), "{message}");
    }

    #[test]
    fn communication_failure_chains_to_the_cause_and_auth_failure_is_not_a_connection_failure() {
        use crate::operations::tests::ConnectError;

        let cause = std::io::Error::other("dns error");
        let error = kube::Error::Service(Box::new(ConnectError(cause)));
        assert!(is_connection_failure(&error));
        assert_eq!(message_of(error), "client error (Connect): dns error");

        let auth = kube::Error::Service(Box::new(AuthError::MissingCommand));
        assert!(!is_connection_failure(&auth));
        assert_eq!(
            message_of(auth),
            "command must be specified to use exec authentication plugin"
        );
    }

    #[test]
    fn connecting_to_an_unreachable_api_server_shows_the_cause_and_records_it() {
        // Port 1 on 127.0.0.1 has no listener and refuses immediately.
        let text = r#"
apiVersion: v1
kind: Config
clusters:
  - name: closed
    cluster:
      server: https://127.0.0.1:1
contexts:
  - name: closed
    context:
      cluster: closed
      user: u
users:
  - name: u
    user:
      token: dummy
"#
        .to_owned();
        let log = Arc::new(OperationLog::default());

        let result = tauri::async_runtime::block_on(connect(
            &KubeconfigSource::Text { text },
            "closed",
            &log,
        ));

        let Err(message) = result else {
            panic!("should not be able to connect");
        };
        assert!(
            message.starts_with("could not connect to the API server: client error (Connect): "),
            "{message}"
        );
        assert!(
            message.to_lowercase().contains("connection refused"),
            "{message}"
        );
        let request = log
            .entries()
            .into_iter()
            .find(|operation| operation.kind == OperationKind::Api)
            .unwrap();
        let recorded = request.error.unwrap();
        assert!(
            recorded.to_lowercase().contains("connection refused"),
            "{recorded}"
        );
    }

    #[cfg(unix)]
    #[test]
    fn exec_failure_message_and_record_contain_no_stderr_or_env_values() {
        let kubeconfig = |script: &str, mode: &str| KubeconfigSource::Text {
            text: format!(
                r#"
apiVersion: v1
kind: Config
current-context: c
clusters:
  - name: c
    cluster:
      server: https://127.0.0.1:1
contexts:
  - name: c
    context:
      cluster: c
      user: u
users:
  - name: u
    user:
      exec:
        apiVersion: client.authentication.k8s.io/v1
        command: sh
        args: ["-c", "{script}"]
        interactiveMode: {mode}
        env:
          - name: PLUGIN_SECRET
            value: SECRET-ENV-VALUE
"#
            ),
        };
        tauri::async_runtime::block_on(async {
            // Receives stderr even in an interactive-capable setting.
            for mode in ["Never", "IfAvailable"] {
                let log = Arc::new(OperationLog::default());
                // The reason is output in a form that does not appear in args (the same words would
                // appear in the command display).
                let source = kubeconfig("echo please-re$(echo login) >&2; exit 3", mode);
                let shown = list_contexts(&source, &log, None)
                    .unwrap()
                    .contexts
                    .remove(0);
                let proof = ConnectProof::Shown {
                    definition_digest: shown.definition_digest.unwrap(),
                };
                let connected = connect_shown(&source, "c", &proof, None, None, None, &log).await;
                let Err(ConnectError::Failed(failure)) = connected else {
                    panic!("should fail");
                };
                assert_eq!(failure.output.as_deref(), Some("please-relogin"));
                let message = failure.message;
                assert!(message.ends_with("failed with exit status: 3"), "{message}");
                assert!(!message.contains("SECRET-ENV-VALUE"), "{message}");
                let recorded = log
                    .entries()
                    .into_iter()
                    .find_map(|operation| operation.error);
                assert_eq!(recorded.as_deref(), Some(message.as_str()));
            }
        });
    }

    #[cfg(unix)]
    #[test]
    fn exec_failure_message_and_record_target_mask_secret_looking_arguments() {
        let text = r#"
apiVersion: v1
kind: Config
clusters:
  - name: c
    cluster:
      server: https://127.0.0.1:1
contexts:
  - name: c
    context:
      cluster: c
      user: u
users:
  - name: u
    user:
      exec:
        apiVersion: client.authentication.k8s.io/v1
        command: sh
        args: ["-c", "exit 3", "--token=SECRET-ARG"]
        interactiveMode: Never
"#;
        let log = Arc::new(OperationLog::default());
        let message = tauri::async_runtime::block_on(connect(
            &KubeconfigSource::Text {
                text: text.to_owned(),
            },
            "c",
            &log,
        ))
        .err()
        .unwrap();

        assert!(
            message.starts_with("auth exec command `sh -c 'exit 3' --token=***` failed"),
            "{message}"
        );
        assert!(!message.contains("SECRET-ARG"), "{message}");
        let run = log
            .entries()
            .into_iter()
            .find(|operation| operation.action == "run")
            .unwrap();
        assert_eq!(run.target, "sh -c 'exit 3' --token=***");
    }

    #[cfg(unix)]
    #[test]
    fn stderr_of_an_auth_command_with_unreadable_output_is_returned_apart_from_the_recorded_message()
     {
        let failure = |error| {
            client_failure(
                kube::Error::Auth(error),
                Some("login"),
                None,
                "warning: using a cached session\n",
            )
        };
        let unread = failure(AuthError::AuthExec("malformed".to_owned()));
        assert_eq!(unread.cause, Some(Cause::CommandOutputInvalid));
        assert_eq!(
            unread.output.as_deref(),
            Some("warning: using a cached session")
        );
        assert!(!unread.message.contains("cached session"));
        // Not for a command that could not be started.
        assert_eq!(failure(AuthError::MissingCommand).output, None);
    }

    #[test]
    fn no_secrets_leak_when_refetching_or_parsing_output_fails() {
        use std::os::unix::process::ExitStatusExt;

        let run = AuthError::AuthExecRun {
            cmd: "plugin env=SECRET-ENV-VALUE".to_owned(),
            out: Box::new(std::process::Output {
                status: std::process::ExitStatus::from_raw(3 << 8),
                stdout: b"SECRET-STDOUT".to_vec(),
                stderr: b"session expired\n".to_vec(),
            }),
        };
        assert_eq!(auth_output(&run).as_deref(), Some("session expired"));
        let message = message_of(kube::Error::Service(Box::new(run)));
        assert_eq!(message, "auth exec command failed with exit status: 3");

        // For a stdout parse failure, excerpts around the error position may include a token, so
        // give only the position. Take a real serde_saphyr error from a kubeconfig syntax error.
        let Err(KubeconfigError::Parse(error)) =
            Kubeconfig::from_yaml("token: SECRET-TOKEN\n   broken: [")
        else {
            panic!("should be a syntax error");
        };
        let message = client_message(
            kube::Error::Auth(AuthError::AuthExecParse(error)),
            Some("plugin"),
        );
        assert!(
            message.starts_with("failed to parse auth exec output"),
            "{message}"
        );
        assert!(!message.contains("SECRET-TOKEN"), "{message}");
    }

    #[test]
    fn table_shows_only_standard_columns_and_adds_a_namespace_column() {
        let table: Table = serde_json::from_str(
            r#"{
              "kind": "Table",
              "metadata": { "continue": "next-page" },
              "columnDefinitions": [
                { "name": "Name", "type": "string", "priority": 0 },
                { "name": "Ready", "type": "string", "priority": 0 },
                { "name": "Available", "type": "integer", "priority": 0 },
                { "name": "Images", "type": "string", "priority": 1 }
              ],
              "rows": [
                {
                  "cells": ["coredns", "1/1", 1, "coredns:1.15"],
                  "object": { "metadata": { "name": "coredns", "namespace": "kube-system", "uid": "u-1" } }
                }
              ]
            }"#,
        )
        .unwrap();

        assert_eq!(
            to_resource_table(table, true, 0),
            ResourceTable {
                columns: vec![
                    "Namespace".into(),
                    "Name".into(),
                    "Ready".into(),
                    "Available".into()
                ],
                wide_columns: vec!["Images".into()],
                elapsed_columns: vec![],
                rows: vec![ResourceRow {
                    key: "u-1".into(),
                    name: "coredns".into(),
                    namespace: Some("kube-system".into()),
                    cells: vec![
                        "kube-system".into(),
                        "coredns".into(),
                        "1/1".into(),
                        "1".into()
                    ],
                    wide_cells: vec!["coredns:1.15".into()],
                    resources: None,
                    container_limits: vec![],
                    previous_containers: vec![],
                    object: None,
                }],
                // Even if there is a continuation, it is not set here. Whether it was cut off at
                // the limit is decided by how pages are read (read_pages_code).
                truncated: false,
                cursor: None,
            }
        );
    }

    #[test]
    fn table_adds_no_column_for_kinds_without_namespaces_and_reads_an_empty_list() {
        let nodes: Table = serde_json::from_str(
            r#"{
              "metadata": {},
              "columnDefinitions": [{ "name": "Name", "type": "string", "priority": 0 }],
              "rows": [{ "cells": ["node-1"], "object": { "metadata": { "name": "node-1", "uid": "u-2" } } }]
            }"#,
        )
        .unwrap();
        let empty: Table =
            serde_json::from_str(r#"{ "columnDefinitions": [], "rows": null }"#).unwrap();

        assert_eq!(
            to_resource_table(nodes, false, 0).columns,
            vec!["Name".to_owned()]
        );
        assert_eq!(to_resource_table(empty, false, 0).rows, vec![]);
    }

    #[test]
    fn table_adds_a_namespace_column_for_namespaced_kinds_even_with_0_items() {
        let empty: Table = serde_json::from_str(
            r#"{ "columnDefinitions": [{ "name": "Name", "type": "string", "priority": 0 }], "rows": [] }"#,
        )
        .unwrap();

        let table = to_resource_table(empty, true, 0);
        assert_eq!(
            table.columns,
            vec!["Namespace".to_owned(), "Name".to_owned()]
        );
        assert_eq!(table.rows, vec![]);
    }

    #[test]
    fn table_returns_names_of_columns_the_crd_declared_as_date_including_wide_ones() {
        let table: Table = serde_json::from_str(
            r#"{ "columnDefinitions": [
                { "name": "Name", "type": "string", "priority": 0 },
                { "name": "CPU", "type": "string", "priority": 0 },
                { "name": "Last Backup", "type": "date", "priority": 0 },
                { "name": "Expires", "type": "date", "priority": 1 }
            ], "rows": [] }"#,
        )
        .unwrap();

        assert_eq!(
            to_resource_table(table, false, 0).elapsed_columns,
            vec!["Last Backup".to_owned(), "Expires".to_owned()]
        );
    }

    #[test]
    fn table_keys_rows_without_an_object_by_position_and_pads_short_rows() {
        let table: Table = serde_json::from_str(
            r#"{
              "metadata": { "continue": "" },
              "columnDefinitions": [
                { "name": "Name", "type": "string", "priority": 0 },
                { "name": "Ready", "type": "string", "priority": 0 },
                { "name": "Node", "type": "string", "priority": 1 }
              ],
              "rows": [
                { "cells": ["bare"] },
                { "cells": ["web", "1/1", "node-1"], "object": { "metadata": { "name": "web", "uid": "u-1" } } }
              ]
            }"#,
        )
        .unwrap();

        let table = to_resource_table(table, true, 0);
        assert_eq!(
            table.rows,
            vec![
                ResourceRow {
                    key: "0".into(),
                    name: String::new(),
                    namespace: None,
                    cells: vec![String::new(), "bare".into(), String::new()],
                    wide_cells: vec![String::new()],
                    resources: None,
                    container_limits: vec![],
                    previous_containers: vec![],
                    object: None,
                },
                ResourceRow {
                    key: "u-1".into(),
                    name: "web".into(),
                    namespace: None,
                    cells: vec![String::new(), "web".into(), "1/1".into()],
                    wide_cells: vec!["node-1".into()],
                    resources: None,
                    container_limits: vec![],
                    previous_containers: vec![],
                    object: None,
                },
            ]
        );
    }

    #[test]
    fn pod_rows_list_only_containers_with_a_terminated_last_state_as_previous() {
        let table: Table = serde_json::from_value(json!({
            "columnDefinitions": [{ "name": "Name", "type": "string", "priority": 0 }],
            "rows": [{
                "cells": ["web"],
                "object": {
                    "metadata": { "name": "web", "uid": "u-1" },
                    "status": {
                        "containerStatuses": [
                            { "name": "app", "lastState": { "terminated": { "exitCode": 1 } } },
                            { "name": "fresh", "lastState": {} },
                            { "name": "sidecar", "lastState": { "terminated": { "exitCode": 137 } } }
                        ],
                        "initContainerStatuses": [
                            { "name": "init", "lastState": { "terminated": { "exitCode": 1 } } }
                        ],
                        "ephemeralContainerStatuses": [
                            { "name": "debug", "lastState": { "terminated": { "exitCode": 0 } } },
                            { "name": "debug-2" }
                        ]
                    }
                }
            }]
        }))
        .unwrap();
        assert_eq!(
            to_resource_table(table, false, 0).rows[0].previous_containers,
            ["app", "sidecar", "init", "debug"]
        );
    }

    #[test]
    fn reads_the_list_with_empty_previous_for_non_pod_rows_and_missing_or_odd_status() {
        let table: Table = serde_json::from_value(json!({
            "columnDefinitions": [{ "name": "Name", "type": "string", "priority": 0 }],
            "rows": [
                // A row other than a Pod (metadata only).
                { "cells": ["svc"], "object": { "metadata": { "name": "svc", "uid": "u-1" } } },
                // status is null.
                { "cells": ["a"], "object": { "metadata": { "name": "a", "uid": "u-2" }, "status": null } },
                // status with a shape that differs by kind.
                { "cells": ["b"], "object": { "metadata": { "name": "b", "uid": "u-3" }, "status": "Ready" } },
                { "cells": ["c"], "object": { "metadata": { "name": "c", "uid": "u-4" },
                    "status": { "containerStatuses": "none", "initContainerStatuses": [1, "x", { "lastState": "gone" }],
                                "ephemeralContainerStatuses": [{ "name": 3, "lastState": { "terminated": {} } }] } } },
                { "cells": ["d"], "object": { "metadata": { "name": "d", "uid": "u-5" }, "status": [1, 2] } }
            ]
        }))
        .unwrap();
        let rows = to_resource_table(table, false, 0).rows;
        assert_eq!(
            rows.iter().map(|row| row.name.as_str()).collect::<Vec<_>>(),
            ["svc", "a", "b", "c", "d"]
        );
        assert!(rows.iter().all(|row| row.previous_containers.is_empty()));
    }

    #[test]
    fn converts_quantities_with_units_to_numbers_in_base_units() {
        let close = |text: &str, expected: f64| {
            let value = parse_quantity(text).unwrap();
            assert!(
                (value - expected).abs() < expected.abs() * 1e-9,
                "{text}: {value}"
            );
        };
        close("100m", 0.1);
        close("2", 2.0);
        close("1.5", 1.5);
        close("1506772n", 0.001506772);
        close("250u", 0.00025);
        close("70Mi", 70.0 * 1024.0 * 1024.0);
        close("23444Ki", 23444.0 * 1024.0);
        close("1Gi", 1024.0 * 1024.0 * 1024.0);
        close("10M", 10_000_000.0);
        close("32G", 32e9);
        close("1e3", 1000.0);
        close("12E-1", 1.2);
        assert_eq!(parse_quantity(""), None);
        assert_eq!(parse_quantity("abc"), None);
        assert_eq!(parse_quantity("1Xi"), None);
    }

    #[test]
    fn pod_requests_are_summed_and_limits_only_when_every_container_has_them() {
        let table: Table = serde_json::from_str(
            r#"{
              "columnDefinitions": [{ "name": "Name", "type": "string", "priority": 0 }],
              "rows": [
                {
                  "cells": ["web"],
                  "object": {
                    "metadata": { "name": "web", "namespace": "shop", "uid": "u-1" },
                    "spec": { "containers": [
                      { "resources": { "requests": { "cpu": "100m", "memory": "64Mi" }, "limits": { "cpu": "1", "memory": "128Mi" } } },
                      { "resources": { "requests": { "cpu": "50m" }, "limits": { "memory": "128Mi" } } }
                    ] }
                  }
                },
                {
                  "cells": ["bare"],
                  "object": {
                    "metadata": { "name": "bare", "namespace": "shop", "uid": "u-2" },
                    "spec": { "containers": [{ "resources": {} }, {}] }
                  }
                }
              ]
            }"#,
        )
        .unwrap();
        let rows = to_resource_table(table, true, 0).rows;

        let web = rows[0].resources.as_ref().unwrap();
        assert_close(web.cpu_request, 150.0);
        // The second container has no CPU limits, so the Pod as a whole has no limit.
        assert_eq!(web.cpu_limit, None);
        assert_eq!(web.memory_request, Some(64.0 * 1024.0 * 1024.0));
        assert_eq!(web.memory_limit, Some(256.0 * 1024.0 * 1024.0));
        assert_eq!(rows[1].resources, Some(PodResources::default()));
    }

    #[test]
    fn usage_is_the_sum_over_containers() {
        let list: PodMetricsList = serde_json::from_str(
            r#"{
              "kind": "PodMetricsList",
              "items": [{
                "metadata": { "name": "web", "namespace": "shop" },
                "window": "12.4s",
                "containers": [
                  { "name": "app", "usage": { "cpu": "1500000n", "memory": "1024Ki" } },
                  { "name": "helper", "usage": { "cpu": "500000n", "memory": "1024Ki" } }
                ]
              }]
            }"#,
        )
        .unwrap();
        let usage: Vec<PodUsage> = list.items.into_iter().map(usage_of).collect();

        assert_eq!(usage.len(), 1);
        assert_eq!(
            (usage[0].namespace.as_str(), usage[0].name.as_str()),
            ("shop", "web")
        );
        assert!((usage[0].cpu - 2.0).abs() < 1e-9, "{}", usage[0].cpu);
        assert_eq!(usage[0].memory, 2.0 * 1024.0 * 1024.0);
    }

    #[test]
    fn pod_detail_usage_is_looked_up_by_container_name_and_unreadable_still_returns_requests_and_limits()
     {
        let spec: SpecFields = serde_json::from_str(
            r#"{ "containers": [
              { "name": "app", "resources": { "requests": { "cpu": "100m" }, "limits": { "cpu": "500m", "memory": "128Mi" } } },
              { "name": "helper" }
            ] }"#,
        )
        .unwrap();
        let metrics: PodMetrics = serde_json::from_str(
            r#"{
              "metadata": { "name": "web", "namespace": "shop" },
              "containers": [
                { "name": "helper", "usage": { "cpu": "5m", "memory": "1Mi" } },
                { "name": "app", "usage": { "cpu": "250m", "memory": "64Mi" } }
              ]
            }"#,
        )
        .unwrap();
        let mebibyte = 1024.0 * 1024.0;

        let read = resource_usage(&spec, Ok(metrics));
        assert_eq!(read.usage_error, None);
        assert!(read.retryable);
        let app = &read.containers[0];
        assert_eq!(app.name, "app");
        assert_close(app.usage.resources.cpu_request, 100.0);
        assert_close(app.usage.resources.cpu_limit, 500.0);
        assert_eq!(app.usage.resources.memory_request, None);
        assert_eq!(app.usage.resources.memory_limit, Some(128.0 * mebibyte));
        assert_close(app.usage.cpu, 250.0);
        assert_eq!(app.usage.memory, Some(64.0 * mebibyte));
        assert_close(read.containers[1].usage.cpu, 5.0);
        assert_eq!(read.containers[1].usage.resources, PodResources::default());
        // helper has no limits, so the Pod as a whole has no limit.
        let total = &read.total;
        assert_close(total.resources.cpu_request, 100.0);
        assert_eq!(total.resources.cpu_limit, None);
        assert_eq!(total.resources.memory_request, None);
        assert_eq!(total.resources.memory_limit, None);
        assert_close(total.cpu, 255.0);
        assert_eq!(total.memory, Some(65.0 * mebibyte));

        let unread = resource_usage(&spec, Err(("not found".into(), false)));
        assert_eq!(unread.usage_error.as_deref(), Some("not found"));
        assert!(!unread.retryable);
        assert_eq!(unread.containers[0].usage.cpu, None);
        assert_close(unread.containers[0].usage.resources.cpu_limit, 500.0);
        assert_eq!(unread.total.memory, None);
    }

    // spec of a Pod with a sidecar. The sidecar has no limits, and the ordinary init container has
    // large requests.
    const SIDECAR_SPEC: &str = r#"{
      "initContainers": [
        { "name": "setup", "resources": { "requests": { "cpu": "1" }, "limits": { "cpu": "1" } } },
        { "name": "proxy", "restartPolicy": "Always", "resources": { "requests": { "cpu": "50m", "memory": "32Mi" } } }
      ],
      "containers": [
        { "name": "app", "resources": { "requests": { "cpu": "100m" }, "limits": { "cpu": "500m" } } }
      ]
    }"#;

    #[test]
    fn list_row_requests_and_limits_count_sidecars_and_not_ordinary_init_containers() {
        let table: Table = serde_json::from_value(json!({
            "columnDefinitions": [{ "name": "Name", "type": "string", "priority": 0 }],
            "rows": [{
                "cells": ["web"],
                "object": {
                    "metadata": { "name": "web", "namespace": "shop", "uid": "u-1" },
                    "spec": serde_json::from_str::<Value>(SIDECAR_SPEC).unwrap()
                }
            }]
        }))
        .unwrap();
        let rows = to_resource_table(table, true, 0).rows;

        let web = rows[0].resources.as_ref().unwrap();
        assert_close(web.cpu_request, 150.0);
        assert_eq!(web.memory_request, Some(32.0 * 1024.0 * 1024.0));
        // The sidecar has no limits, so the Pod as a whole has no limit.
        assert_eq!(web.cpu_limit, None);
        // Per-container limits list only the containers that have them (ordinary init containers
        // are not included).
        assert_eq!(rows[0].container_limits.len(), 1);
        assert_eq!(rows[0].container_limits[0].name, "app");
        assert_close(rows[0].container_limits[0].cpu_limit, 500.0);
        assert_eq!(rows[0].container_limits[0].memory_limit, None);
    }

    #[test]
    fn detail_rows_list_marked_sidecars_after_containers_and_count_them_in_the_total() {
        let spec: SpecFields = serde_json::from_str(SIDECAR_SPEC).unwrap();
        let metrics: PodMetrics = serde_json::from_str(
            r#"{
              "metadata": { "name": "web", "namespace": "shop" },
              "containers": [
                { "name": "proxy", "usage": { "cpu": "5m", "memory": "1Mi" } },
                { "name": "app", "usage": { "cpu": "250m", "memory": "64Mi" } }
              ]
            }"#,
        )
        .unwrap();

        let read = resource_usage(&spec, Ok(metrics));
        let rows: Vec<(&str, bool)> = read
            .containers
            .iter()
            .map(|container| (container.name.as_str(), container.sidecar))
            .collect();
        assert_eq!(rows, [("app", false), ("proxy", true)]);
        assert_close(read.containers[1].usage.cpu, 5.0);
        assert_close(read.total.resources.cpu_request, 150.0);
        assert_eq!(read.total.resources.cpu_limit, None);
        assert_close(read.total.cpu, 255.0);
    }

    // Actually connects to the development cluster (the k3s of compose). Run with cargo test --
    // --ignored.
    #[test]
    #[ignore = "requires the development cluster"]
    fn reads_requests_and_usage_of_development_cluster_pods() {
        tauri::async_runtime::block_on(async {
            let client = dev_client().await;
            let pods = list(&client, "", "v1", "pods", true, None, None, None)
                .await
                .unwrap();

            // The requests and limits values are the contents of manifests that the k3s version
            // ships, so do not hard-code them; check that fetching details matches the list values.
            let coredns = pods
                .rows
                .iter()
                .find(|row| row.name.starts_with("coredns-"))
                .expect("a coredns Pod");
            // The list and the details are computed by the same function, so matching alone does
            // not show the API response was read. k3s's coredns has requests, so also check that at
            // least one of them was read.
            let resources = coredns.resources.as_ref().expect("resources of coredns");
            assert!(
                resources.cpu_request.is_some() || resources.memory_request.is_some(),
                "{resources:?}"
            );
            // The -o wide columns are returned separately from the standard columns.
            assert!(
                pods.wide_columns.contains(&"Node".to_owned()),
                "{:?}",
                pods.wide_columns
            );
            assert_eq!(coredns.wide_cells.len(), pods.wide_columns.len());
            // Right after make up, metrics-server does not yet return usage, so wait until it does.
            let mut used = None;
            for _ in 0..60 {
                if let Ok(usage) = pod_metrics(&client, None).await {
                    used = usage.pods.into_iter().find(|pod| pod.name == coredns.name);
                    if used.is_some() {
                        break;
                    }
                }
                tokio::time::sleep(std::time::Duration::from_secs(1)).await;
            }
            let used = used.expect("metrics-server returns coredns usage");
            assert!(used.memory > 0.0);
            // The total in the details is the same as in the list, and per-container values and
            // usage are returned too.
            let namespace = coredns.namespace.as_deref().unwrap();
            let detail = pod_resource_usage(&client, namespace, &coredns.name)
                .await
                .unwrap();
            assert_eq!(Some(&detail.total.resources), coredns.resources.as_ref());
            assert_eq!(detail.containers[0].name, "coredns");
            assert_eq!(detail.usage_error, None);
            assert!(detail.containers[0].usage.memory.unwrap_or(0.0) > 0.0);
            // A nonexistent Pod is an error.
            assert!(
                pod_resource_usage(&client, namespace, "no-such-pod")
                    .await
                    .is_err()
            );
            // Kinds other than Pod do not get requests.
            let nodes = list(&client, "", "v1", "nodes", false, None, None, None)
                .await
                .unwrap();
            assert!(nodes.rows.iter().all(|row| row.resources.is_none()));
        });
    }

    #[test]
    #[ignore = "requires the development cluster"]
    fn connects_to_the_development_cluster_and_lists_pods() {
        tauri::async_runtime::block_on(async {
            let log = Arc::new(OperationLog::default());
            let (client, server) = connect(&KubeconfigSource::Default, DEV_CONTEXT, &log)
                .await
                .unwrap();
            let pods = list(&client, "", "v1", "pods", true, None, None, None)
                .await
                .unwrap();
            let nodes = list(&client, "", "v1", "nodes", false, None, None, None)
                .await
                .unwrap();

            assert!(server.starts_with("https://"), "{server}");
            // Records the kubeconfig loading, the connection check (/version) and the list request.
            // If the kubeconfig has an exec command there are more records, so search by kind, not
            // position.
            let operations = log.entries();
            assert!(operations.iter().any(
                |operation| operation.action == "read" && operation.kind == OperationKind::File
            ));
            let version_request = operations
                .iter()
                .find(|operation| operation.target.ends_with("/version"))
                .expect("the /version request");
            assert_eq!(version_request.action, "GET");
            assert!(
                version_request.target.starts_with("https://"),
                "{}",
                version_request.target
            );
            assert_eq!(version_request.status, Some(200));
            assert!(version_request.bytes.unwrap() > 0);
            assert!(
                operations.iter().any(|operation| operation.action == "GET"
                    && operation.target.contains("/api/v1/pods?"))
            );
            assert!(
                operations
                    .iter()
                    .all(|operation| operation.context.as_deref() == Some(DEV_CONTEXT))
            );
            assert_eq!(pods.columns[..2], ["Namespace", "Name"]);
            assert!(!pods.rows.is_empty());
            assert_eq!(nodes.columns[0], "Name");
        });
    }

    #[test]
    fn list_url_shape_differs_for_core_and_groups_and_rejects_invalid_values() {
        assert_eq!(
            collection_path("", "v1", "pods", None).unwrap(),
            "/api/v1/pods"
        );
        assert_eq!(
            collection_path("networking.k8s.io", "v1", "ingresses", None).unwrap(),
            "/apis/networking.k8s.io/v1/ingresses"
        );
        for (group, version, plural) in [
            ("", "v1", "../secrets"),
            ("", "v1", ".."),
            ("", "v1", "pods/exec"),
            ("", "v1", "pods?watch=true"),
            ("apps/v1", "v1", "deployments"),
            ("", "", "pods"),
            ("", "v1", "Pods"),
        ] {
            assert!(
                collection_path(group, version, plural, None).is_err(),
                "{group}/{version}/{plural}"
            );
        }
    }

    #[test]
    fn collection_path_narrows_to_a_namespace_and_rejects_invalid_names() {
        assert_eq!(
            collection_path("", "v1", "pods", Some("kube-system")).unwrap(),
            "/api/v1/namespaces/kube-system/pods"
        );
        assert_eq!(
            collection_path("apps", "v1", "deployments", Some("default")).unwrap(),
            "/apis/apps/v1/namespaces/default/deployments"
        );
        for name in [
            "", ".", "..", "a/b", "a?b=c", "a#b", "a%2Fb", "a b", "a\nb", "a\\b",
        ] {
            assert!(path_segment(name).is_err(), "{name:?}");
            assert!(
                collection_path("", "v1", "pods", Some(name)).is_err(),
                "{name:?}"
            );
        }
        // Names containing colons, such as RBAC resources, pass.
        assert_eq!(path_segment("system:node").unwrap(), "system:node");
    }

    #[test]
    fn group_version_accepts_only_v1_and_grouped_forms_and_rejects_invalid_values() {
        assert_eq!(group_version_path("v1").unwrap(), "/api/v1");
        assert_eq!(group_version_path("apps/v1").unwrap(), "/apis/apps/v1");
        assert_eq!(
            group_version_path("argoproj.io/v1alpha1").unwrap(),
            "/apis/argoproj.io/v1alpha1"
        );
        for group_version in [
            "",
            "v2",
            "apps",
            "apps/",
            "/v1",
            "apps/v1/pods",
            "../v1",
            "apps/..",
            "Apps/v1",
            "apps/v1?watch=true",
            "apps/v1#x",
            "apps/v 1",
            "apps/v1%2F",
        ] {
            assert!(
                group_version_path(group_version).is_err(),
                "{group_version:?}"
            );
        }
    }

    // Actually connects to the development cluster (the k3s of compose). Run with cargo test --
    // --ignored.
    #[test]
    #[ignore = "requires the development cluster"]
    fn reads_the_kind_list_on_the_development_cluster_and_a_missing_group_is_none() {
        tauri::async_runtime::block_on(async {
            let client = dev_client().await;

            let apps = api_resources(&client, "apps/v1").await.unwrap().unwrap();
            let deployments = apps
                .iter()
                .find(|resource| resource.name == "deployments")
                .unwrap();
            assert_eq!(deployments.kind, "Deployment");
            assert!(deployments.namespaced);
            // Subresources (such as deployments/scale) are not included.
            assert!(apps.iter().all(|resource| !resource.name.contains('/')));

            let core = api_resources(&client, "v1").await.unwrap().unwrap();
            assert!(
                core.iter()
                    .any(|resource| resource.name == "namespaces" && !resource.namespaced)
            );

            // A missing group. Whether Argo CD exists differs by cluster, so check with a name that
            // never exists.
            assert_eq!(
                api_resources(&client, "stelaro.invalid/v1").await.unwrap(),
                None
            );
        });
    }

    /// A fake API server that returns a Status with a given code to every request. Records the
    /// method and path of requests received.
    struct Answers(u16, Arc<std::sync::Mutex<Vec<String>>>);

    impl tower_service::Service<http::Request<kube::client::Body>> for Answers {
        type Response = http::Response<kube::client::Body>;
        type Error = std::convert::Infallible;
        type Future = std::future::Ready<Result<Self::Response, Self::Error>>;

        fn poll_ready(
            &mut self,
            _: &mut std::task::Context<'_>,
        ) -> std::task::Poll<Result<(), Self::Error>> {
            std::task::Poll::Ready(Ok(()))
        }

        fn call(&mut self, request: http::Request<kube::client::Body>) -> Self::Future {
            self.1
                .lock()
                .unwrap()
                .push(format!("{} {}", request.method(), request.uri().path()));
            let body = json!({
                "kind": "Status", "apiVersion": "v1", "status": "Failure",
                "message": format!("answered {}", self.0), "code": self.0
            });
            std::future::ready(Ok(http::Response::builder()
                .status(self.0)
                .body(kube::client::Body::from(body.to_string().into_bytes()))
                .unwrap()))
        }
    }

    /// A fake API server that returns a given body per path with 200. Returns 404 for undefined
    /// paths. Records the paths of requests received.
    struct Paths(
        Vec<(&'static str, Value)>,
        Arc<std::sync::Mutex<Vec<String>>>,
    );

    impl tower_service::Service<http::Request<kube::client::Body>> for Paths {
        type Response = http::Response<kube::client::Body>;
        type Error = std::convert::Infallible;
        type Future = std::future::Ready<Result<Self::Response, Self::Error>>;

        fn poll_ready(
            &mut self,
            _: &mut std::task::Context<'_>,
        ) -> std::task::Poll<Result<(), Self::Error>> {
            std::task::Poll::Ready(Ok(()))
        }

        fn call(&mut self, request: http::Request<kube::client::Body>) -> Self::Future {
            let path = request.uri().path().to_owned();
            self.1.lock().unwrap().push(path.clone());
            let (code, body) = match self.0.iter().find(|(known, _)| *known == path) {
                Some((_, body)) => (200, body.clone()),
                None => (
                    404,
                    json!({ "kind": "Status", "status": "Failure", "message": "not found", "code": 404 }),
                ),
            };
            std::future::ready(Ok(http::Response::builder()
                .status(code)
                .body(kube::client::Body::from(body.to_string().into_bytes()))
                .unwrap()))
        }
    }

    fn groups(group_versions: &[&str]) -> Value {
        json!({
            "kind": "APIGroupList",
            "apiVersion": "v1",
            "groups": group_versions.iter().map(|group_version| {
                let group = group_version.split('/').next().unwrap();
                json!({
                    "name": group,
                    "versions": [{ "groupVersion": group_version, "version": "v1beta1" }]
                })
            }).collect::<Vec<_>>()
        })
    }

    fn pod(phase: &str) -> Value {
        json!({
            "kind": "Pod",
            "apiVersion": "v1",
            "metadata": { "name": "web", "namespace": "shop" },
            "spec": { "containers": [{ "name": "app" }] },
            "status": { "phase": phase }
        })
    }

    const POD_PATH: &str = "/api/v1/namespaces/shop/pods/web";
    const POD_METRICS_PATH: &str = "/apis/metrics.k8s.io/v1beta1/namespaces/shop/pods/web";

    fn answered_by<T>(
        answers: Vec<(&'static str, Value)>,
        run: impl AsyncFnOnce(&Client) -> T,
    ) -> (T, Vec<String>) {
        let requests = Arc::new(std::sync::Mutex::new(Vec::new()));
        let result = tauri::async_runtime::block_on(async {
            let client = Client::new(Paths(answers, requests.clone()), "default");
            run(&client).await
        });
        let requests = requests.lock().unwrap().clone();
        (result, requests)
    }

    #[test]
    fn without_the_usage_api_in_the_group_list_returns_the_reason_without_requesting_list_usage() {
        let (result, requests) =
            answered_by(vec![("/apis", groups(&["apps/v1"]))], async |client| {
                pod_metrics(client, None).await
            });
        // So that it appears automatically when metrics-server is installed later, mark it for
        // re-reading.
        assert_eq!(
            result,
            Ok(PodUsageList {
                pods: Vec::new(),
                usage_error: Some(NO_METRICS_API.to_owned()),
                retryable: true,
            })
        );
        assert_eq!(requests, ["/apis"]);
    }

    #[test]
    fn a_4xx_on_the_list_usage_get_marks_the_reason_as_not_to_be_re_read() {
        // It is listed in the group list, but the usage GET returns 404 (the fake API server
        // returns 404 for undefined paths).
        let (result, requests) = answered_by(
            vec![("/apis", groups(&[METRICS_GROUP_VERSION]))],
            async |client| pod_metrics(client, None).await,
        );
        let list = result.unwrap();
        assert_eq!(list.usage_error.as_deref(), Some("not found"));
        assert!(!list.retryable);
        assert_eq!(requests, ["/apis", "/apis/metrics.k8s.io/v1beta1/pods"]);
    }

    #[test]
    fn group_list_failures_with_5xx_408_429_are_marked_retryable_and_other_4xx_are_not() {
        for (code, retry) in [
            (503, true),
            (500, true),
            (408, true),
            (429, true),
            (403, false),
            (401, false),
        ] {
            let result = tauri::async_runtime::block_on(async {
                let client = Client::new(Answers(code, Arc::default()), "default");
                pod_metrics(&client, None).await
            });
            let list = result.unwrap();
            assert_eq!(list.usage_error, Some(format!("answered {code}")), "{code}");
            assert_eq!(list.retryable, retry, "{code}");
            assert!(list.pods.is_empty(), "{code}");
        }
    }

    #[test]
    fn with_the_usage_api_in_the_group_list_requests_list_usage() {
        let (result, requests) = answered_by(
            vec![
                ("/apis", groups(&[METRICS_GROUP_VERSION])),
                (
                    "/apis/metrics.k8s.io/v1beta1/pods",
                    json!({ "kind": "PodMetricsList", "items": [] }),
                ),
            ],
            async |client| pod_metrics(client, None).await,
        );
        assert_eq!(
            result,
            Ok(PodUsageList {
                pods: Vec::new(),
                usage_error: None,
                retryable: true,
            })
        );
        assert_eq!(requests, ["/apis", "/apis/metrics.k8s.io/v1beta1/pods"]);
    }

    #[test]
    fn usage_with_a_namespace_is_read_from_that_namespace_url() {
        let path = "/apis/metrics.k8s.io/v1beta1/namespaces/team-a/pods";
        let (result, requests) = answered_by(
            vec![
                ("/apis", groups(&[METRICS_GROUP_VERSION])),
                (path, json!({ "kind": "PodMetricsList", "items": [] })),
            ],
            async |client| pod_metrics(client, Some("team-a")).await,
        );
        assert_eq!(
            result,
            Ok(PodUsageList {
                pods: Vec::new(),
                usage_error: None,
                retryable: true,
            })
        );
        assert_eq!(requests, ["/apis", path]);
    }

    #[test]
    fn a_separator_symbol_in_the_usage_namespace_fails_without_requesting_anything() {
        let (result, requests) = answered_by(Vec::new(), async |client| {
            pod_metrics(client, Some("a/b")).await
        });
        assert_eq!(result, Err("invalid name: a/b".to_owned()));
        assert!(requests.is_empty());
    }

    /// A fake API server that returns a given code and body per path. Returns 404 for undefined
    /// paths. Records the paths of requests received.
    struct Coded(
        Vec<(&'static str, u16, Value)>,
        Arc<std::sync::Mutex<Vec<String>>>,
    );

    impl tower_service::Service<http::Request<kube::client::Body>> for Coded {
        type Response = http::Response<kube::client::Body>;
        type Error = std::convert::Infallible;
        type Future = std::future::Ready<Result<Self::Response, Self::Error>>;

        fn poll_ready(
            &mut self,
            _: &mut std::task::Context<'_>,
        ) -> std::task::Poll<Result<(), Self::Error>> {
            std::task::Poll::Ready(Ok(()))
        }

        fn call(&mut self, request: http::Request<kube::client::Body>) -> Self::Future {
            let path = request.uri().path().to_owned();
            self.1.lock().unwrap().push(path.clone());
            let (code, body) = match self.0.iter().find(|(known, _, _)| *known == path) {
                Some((_, code, body)) => (*code, body.clone()),
                None => (
                    404,
                    json!({ "kind": "Status", "status": "Failure", "message": "not found", "code": 404 }),
                ),
            };
            std::future::ready(Ok(http::Response::builder()
                .status(code)
                .body(kube::client::Body::from(body.to_string().into_bytes()))
                .unwrap()))
        }
    }

    /// A fake API server that returns a given byte sequence to every request. The second field
    /// records the URIs of requests received.
    struct Raw(Vec<u8>, Arc<std::sync::Mutex<Vec<String>>>);

    impl tower_service::Service<http::Request<kube::client::Body>> for Raw {
        type Response = http::Response<kube::client::Body>;
        type Error = std::convert::Infallible;
        type Future = std::future::Ready<Result<Self::Response, Self::Error>>;

        fn poll_ready(
            &mut self,
            _: &mut std::task::Context<'_>,
        ) -> std::task::Poll<Result<(), Self::Error>> {
            std::task::Poll::Ready(Ok(()))
        }

        fn call(&mut self, request: http::Request<kube::client::Body>) -> Self::Future {
            self.1.lock().unwrap().push(request.uri().to_string());
            std::future::ready(Ok(http::Response::new(self.0.clone().into())))
        }
    }

    #[test]
    fn reads_the_log_tail_even_with_non_utf_8_bytes() {
        tauri::async_runtime::block_on(async {
            // Exactly at the limit, cut in the middle of the last character.
            let mut cut = vec![b'a'; LOG_EXCERPT_BYTES as usize - 1];
            cut.push(0xe3);
            for (body, start, end) in [
                (b"caf\xe9 ok\n".to_vec(), "caf\u{fffd} ok", "ok\n"),
                (cut, "aaa", "so the newest lines are missing)\n"),
            ] {
                let client = Client::new(Raw(body, Arc::default()), "default");
                let text = log_tail(&client, "default", "web", None, "app", 100, false)
                    .await
                    .unwrap();
                assert!(text.starts_with(start) && text.ends_with(end));
            }
        });
    }

    #[test]
    fn log_tail_reads_the_previous_run_only_when_asked() {
        tauri::async_runtime::block_on(async {
            for (previous, query) in [(true, true), (false, false)] {
                let requests = Arc::new(std::sync::Mutex::new(Vec::new()));
                let client = Client::new(Raw(b"line\n".to_vec(), requests.clone()), "default");
                log_tail(&client, "a", "web", None, "app", 20, previous)
                    .await
                    .unwrap();
                let sent = requests.lock().unwrap().join(" ");
                assert!(
                    sent.contains("/pods/web/log?") && sent.contains("tailLines=20"),
                    "{sent}"
                );
                assert_eq!(sent.contains("previous=true"), query, "{sent}");
            }
        });
    }

    /// Reads the kind list against Coded. The second return value is the paths of requests received
    /// (order does not matter, so sorted by name).
    fn discovered(
        answers: Vec<(&'static str, u16, Value)>,
    ) -> (Result<KindDiscovery, String>, Vec<String>) {
        let requests = Arc::new(std::sync::Mutex::new(Vec::new()));
        let result = tauri::async_runtime::block_on(async {
            let client = Client::new(Coded(answers, requests.clone()), "default");
            list_kinds(&client).await
        });
        let mut requests = requests.lock().unwrap().clone();
        requests.sort();
        (result, requests)
    }

    fn resource(name: &str, kind: &str, verbs: &[&str], short_names: Option<&[&str]>) -> Value {
        json!({
            "name": name, "singularName": "", "kind": kind, "namespaced": true,
            "verbs": verbs, "shortNames": short_names
        })
    }

    fn resource_list(group_version: &str, resources: Vec<Value>) -> Value {
        json!({ "kind": "APIResourceList", "groupVersion": group_version, "resources": resources })
    }

    /// apps has v1 as its preferred version, and example.com specifies no preferred version (its
    /// first version, v2, is used).
    fn discovery_groups() -> Value {
        json!({
            "kind": "APIGroupList",
            "groups": [
                {
                    "name": "apps",
                    "versions": [
                        { "groupVersion": "apps/v1beta1", "version": "v1beta1" },
                        { "groupVersion": "apps/v1", "version": "v1" }
                    ],
                    "preferredVersion": { "groupVersion": "apps/v1", "version": "v1" }
                },
                {
                    "name": "example.com",
                    "versions": [
                        { "groupVersion": "example.com/v2", "version": "v2" },
                        { "groupVersion": "example.com/v1", "version": "v1" }
                    ]
                }
            ]
        })
    }

    #[test]
    fn kind_list_reads_core_and_preferred_versions_without_unlistable_kinds_and_returns_short_names()
     {
        let all = ["get", "list", "watch"];
        let deletable = ["delete", "get", "list", "watch"];
        let (result, requests) = discovered(vec![
            ("/apis", 200, discovery_groups()),
            (
                "/api/v1",
                200,
                resource_list(
                    "v1",
                    vec![
                        resource("pods", "Pod", &deletable, Some(&["po"])),
                        resource("pods/log", "Pod", &["get"], None),
                        resource("bindings", "Binding", &["create"], None),
                    ],
                ),
            ),
            (
                "/apis/apps/v1",
                200,
                resource_list(
                    "apps/v1",
                    vec![resource(
                        "deployments",
                        "Deployment",
                        &all,
                        Some(&["deploy"]),
                    )],
                ),
            ),
            (
                "/apis/example.com/v2",
                200,
                resource_list(
                    "example.com/v2",
                    vec![resource("widgets", "Widget", &all, None)],
                ),
            ),
        ]);
        let discovery = result.unwrap();
        let found: Vec<(&str, &str, &str, &str, &[String])> = discovery
            .kinds
            .iter()
            .map(|kind| {
                (
                    kind.group.as_str(),
                    kind.version.as_str(),
                    kind.plural.as_str(),
                    kind.kind.as_str(),
                    kind.short_names.as_slice(),
                )
            })
            .collect();
        assert_eq!(
            found,
            [
                ("", "v1", "pods", "Pod", &["po".to_owned()][..]),
                (
                    "apps",
                    "v1",
                    "deployments",
                    "Deployment",
                    &["deploy".to_owned()][..]
                ),
                ("example.com", "v2", "widgets", "Widget", &[][..]),
            ]
        );
        // Only kinds that accept delete are deletable.
        let deletable: Vec<bool> = discovery.kinds.iter().map(|kind| kind.deletable).collect();
        assert_eq!(deletable, [true, false, false]);
        assert!(discovery.failed.is_empty());
        // Non-preferred versions (apps/v1beta1, example.com/v1) are not read.
        assert_eq!(
            requests,
            ["/api/v1", "/apis", "/apis/apps/v1", "/apis/example.com/v2"]
        );
    }

    #[test]
    fn kind_list_returns_other_groups_when_1_group_fails_and_reports_the_failed_one_with_a_reason()
    {
        let (result, _) = discovered(vec![
            ("/apis", 200, discovery_groups()),
            ("/api/v1", 200, resource_list("v1", Vec::new())),
            (
                "/apis/apps/v1",
                503,
                json!({ "kind": "Status", "status": "Failure", "message": "the server is currently unable to handle the request", "code": 503 }),
            ),
            (
                "/apis/example.com/v2",
                200,
                resource_list(
                    "example.com/v2",
                    vec![resource("widgets", "Widget", &["list"], None)],
                ),
            ),
        ]);
        let discovery = result.unwrap();
        assert_eq!(discovery.kinds.len(), 1);
        assert_eq!(discovery.kinds[0].plural, "widgets");
        assert_eq!(
            discovery.failed,
            [KindFailure {
                group_version: "apps/v1".to_owned(),
                reason: "the server is currently unable to handle the request".to_owned(),
            }]
        );
    }

    #[test]
    fn kind_list_fails_if_the_group_list_or_core_cannot_be_read() {
        let (result, requests) = discovered(vec![(
            "/apis",
            500,
            json!({ "kind": "Status", "status": "Failure", "message": "etcd is busy", "code": 500 }),
        )]);
        assert_eq!(result, Err("etcd is busy".to_owned()));
        assert_eq!(requests, ["/apis"]);

        let (result, _) = discovered(vec![
            ("/apis", 200, discovery_groups()),
            (
                "/api/v1",
                403,
                json!({ "kind": "Status", "status": "Failure", "message": "forbidden", "code": 403 }),
            ),
        ]);
        assert_eq!(result, Err("forbidden".to_owned()));
    }

    /// Page `page` of a Namespace Table that returns 2 named rows each. A continuation token is
    /// attached unless `last`.
    fn namespace_page(page: usize, last: bool) -> Value {
        json!({
            "kind": "Table",
            "metadata": { "continue": if last { String::new() } else { format!("page-{}", page + 1) } },
            "columnDefinitions": name_column(),
            "rows": (0..2)
                .map(|row| json!({
                    "cells": [format!("ns-{page}-{row}")],
                    "object": { "metadata": { "name": format!("ns-{page}-{row}") } }
                }))
                .collect::<Vec<_>>()
        })
    }

    /// Reads Namespace names against Pager.
    fn namespaces_answered(
        answer: fn(usize) -> Result<Value, u16>,
    ) -> Result<NamespaceList, String> {
        tauri::async_runtime::block_on(async {
            let client = Client::new(Pager(answer, Arc::default()), "default");
            namespaces(&client).await
        })
    }

    #[test]
    fn namespace_names_follow_continuations_and_set_truncated_when_cut_at_the_limit() {
        assert_eq!(
            namespaces_answered(|page| Ok(namespace_page(page, page == 1))),
            Ok(NamespaceList::Listed {
                names: ["ns-0-0", "ns-0-1", "ns-1-0", "ns-1-1"]
                    .map(str::to_owned)
                    .to_vec(),
                truncated: false,
            })
        );
        let capped = namespaces_answered(|page| Ok(namespace_page(page, false))).unwrap();
        let NamespaceList::Listed { names, truncated } = capped else {
            panic!("{capped:?}");
        };
        assert_eq!(names.len(), MAX_PAGES * 2);
        assert!(truncated);
    }

    #[test]
    fn rejected_namespace_names_return_reason_and_retryability_and_a_410_continuation_is_retryable()
    {
        for (code, retry) in [
            (403, false),
            (401, false),
            (404, false),
            (500, true),
            (429, true),
        ] {
            let result = tauri::async_runtime::block_on(async {
                let client = Client::new(Answers(code, Arc::default()), "default");
                namespaces(&client).await
            });
            assert_eq!(
                result,
                Ok(NamespaceList::Rejected {
                    error: format!("answered {code}"),
                    retryable: retry,
                }),
                "{code}"
            );
        }

        // A failure partway through the continuations is also returned as rejected, with the number
        // of items read and the reason.
        assert_eq!(
            namespaces_answered(|page| if page == 0 {
                Ok(namespace_page(0, false))
            } else {
                Err(410)
            }),
            Ok(NamespaceList::Rejected {
                error: "failed to read the rest of the list after 2 items: etcd is busy".to_owned(),
                retryable: true,
            })
        );
        assert_eq!(
            namespaces_answered(|page| if page == 0 {
                Ok(namespace_page(0, false))
            } else {
                Err(403)
            }),
            Ok(NamespaceList::Rejected {
                error: "failed to read the rest of the list after 2 items: etcd is busy".to_owned(),
                retryable: false,
            })
        );
    }

    #[test]
    #[ignore = "requires the development cluster"]
    fn reads_listable_kinds_on_the_development_cluster_with_short_names() {
        tauri::async_runtime::block_on(async {
            let client = dev_client().await;
            let discovery = list_kinds(&client).await.unwrap();
            let find = |group: &str, plural: &str| {
                discovery
                    .kinds
                    .iter()
                    .find(|kind| kind.group == group && kind.plural == plural)
            };
            assert_eq!(find("", "pods").unwrap().short_names, ["po"]);
            assert_eq!(find("apps", "deployments").unwrap().version, "v1");
            assert!(find("", "bindings").is_none());
            assert!(
                discovery
                    .kinds
                    .iter()
                    .all(|kind| !kind.plural.contains('/'))
            );
        });
    }

    fn table() -> Value {
        json!({ "kind": "Table", "apiVersion": "meta.k8s.io/v1", "columnDefinitions": [], "rows": [] })
    }

    #[test]
    fn list_reads_the_namespace_url_when_given_a_namespace_and_the_all_namespaces_url_otherwise() {
        let (result, requests) = answered_by(
            vec![
                ("/api/v1/namespaces/team-a/pods", table()),
                ("/api/v1/pods", table()),
                ("/apis/apps/v1/namespaces/team-a/deployments", table()),
            ],
            async |client| {
                list(client, "", "v1", "pods", true, None, None, Some("team-a")).await?;
                list(client, "", "v1", "pods", true, None, None, None).await?;
                list(
                    client,
                    "apps",
                    "v1",
                    "deployments",
                    true,
                    None,
                    None,
                    Some("team-a"),
                )
                .await
            },
        );
        assert!(result.is_ok(), "{result:?}");
        assert_eq!(
            requests,
            [
                "/api/v1/namespaces/team-a/pods",
                "/api/v1/pods",
                "/apis/apps/v1/namespaces/team-a/deployments",
            ]
        );
    }

    #[test]
    fn an_empty_or_separator_containing_list_namespace_fails_without_requesting_anything() {
        for namespace in ["", "a/b", "..", "a b", "a%2Fb"] {
            let (result, requests) = answered_by(Vec::new(), async |client| {
                list(client, "", "v1", "pods", true, None, None, Some(namespace)).await
            });
            assert_eq!(
                result.err(),
                Some(format!("invalid name: {namespace}")),
                "{namespace}"
            );
            assert!(requests.is_empty(), "{namespace}");
        }
    }

    #[test]
    fn namespace_returned_with_the_connection_is_only_the_one_written_in_the_context() {
        let kubeconfig = Kubeconfig::from_yaml(
            r#"
apiVersion: v1
kind: Config
contexts:
  - name: team
    context:
      cluster: c
      namespace: team-a
  - name: plain
    context:
      cluster: c
  - name: empty
    context:
      cluster: c
      namespace: ""
"#,
        )
        .unwrap();
        assert_eq!(
            context_namespace(&kubeconfig, "team").as_deref(),
            Some("team-a")
        );
        // If not written, None rather than the "default" kube fills in.
        assert_eq!(context_namespace(&kubeconfig, "plain"), None);
        assert_eq!(context_namespace(&kubeconfig, "empty"), None);
        assert_eq!(context_namespace(&kubeconfig, "missing"), None);
    }

    #[test]
    fn details_do_not_request_usage_of_a_pod_that_is_not_running() {
        let (result, requests) = answered_by(
            vec![
                (POD_PATH, pod("Pending")),
                ("/apis", groups(&[METRICS_GROUP_VERSION])),
            ],
            async |client| pod_resource_usage(client, "shop", "web").await,
        );
        let usage = result.unwrap();
        assert_eq!(usage.usage_error.as_deref(), Some(POD_NOT_RUNNING));
        // It can be read once it starts running, so re-read.
        assert!(usage.retryable);
        assert_eq!(usage.containers.len(), 1);
        assert_eq!(requests, [POD_PATH]);
    }

    #[test]
    fn details_do_not_request_usage_without_the_usage_api_even_for_a_running_pod() {
        let (result, requests) = answered_by(
            vec![(POD_PATH, pod("Running")), ("/apis", groups(&["apps/v1"]))],
            async |client| pod_resource_usage(client, "shop", "web").await,
        );
        let usage = result.unwrap();
        assert_eq!(usage.usage_error.as_deref(), Some(NO_METRICS_API));
        assert!(usage.retryable);
        assert_eq!(requests, [POD_PATH, "/apis"]);
    }

    #[test]
    fn running_pod_usage_is_re_read_on_404_and_not_on_other_4xx() {
        for (code, retry) in [(404, true), (403, false), (401, false), (503, true)] {
            let (_, retryable) = pod_usage_failure((Some(code), "refused".into()));
            assert_eq!(retryable, retry, "{code}");
        }
    }

    #[test]
    fn details_mark_a_usage_404_of_a_not_yet_measured_pod_as_retryable() {
        let (result, requests) = answered_by(
            vec![
                (POD_PATH, pod("Running")),
                ("/apis", groups(&[METRICS_GROUP_VERSION])),
            ],
            async |client| pod_resource_usage(client, "shop", "web").await,
        );
        let usage = result.unwrap();
        assert_eq!(usage.usage_error.as_deref(), Some("not found"));
        assert!(usage.retryable);
        assert_eq!(requests, [POD_PATH, "/apis", POD_METRICS_PATH]);
    }

    #[test]
    fn details_request_usage_of_a_running_pod() {
        let (result, requests) = answered_by(
            vec![
                (POD_PATH, pod("Running")),
                ("/apis", groups(&[METRICS_GROUP_VERSION])),
                (
                    POD_METRICS_PATH,
                    json!({
                        "kind": "PodMetrics",
                        "metadata": { "name": "web", "namespace": "shop" },
                        "containers": [{ "name": "app", "usage": { "cpu": "5m", "memory": "1Mi" } }]
                    }),
                ),
            ],
            async |client| pod_resource_usage(client, "shop", "web").await,
        );
        let usage = result.unwrap();
        assert_eq!(usage.usage_error, None);
        assert!(usage.retryable);
        assert!(usage.total.cpu.is_some());
        assert_eq!(requests, [POD_PATH, "/apis", POD_METRICS_PATH]);
    }

    #[test]
    fn a_replace_without_resource_version_is_refused_without_sending_anything() {
        let requests = Arc::new(std::sync::Mutex::new(Vec::new()));
        let refused = tauri::async_runtime::block_on(async {
            let client = Client::new(Answers(200, requests.clone()), "default");
            let manifest = |version: Value| {
                json!({
                    "apiVersion": "v1",
                    "kind": "ConfigMap",
                    "metadata": { "name": "web", "namespace": "shop", "resourceVersion": version }
                })
            };
            [
                apply(
                    &client,
                    &manifest(Value::Null),
                    ApplyMode::Update,
                    false,
                    None,
                    |_| Ok(()),
                )
                .await,
                apply(
                    &client,
                    &manifest(json!("")),
                    ApplyMode::Update,
                    false,
                    None,
                    |_| Ok(()),
                )
                .await,
            ]
        });
        for result in refused {
            assert_eq!(
                result.unwrap_err(),
                "metadata.resourceVersion is required to update"
            );
        }
        assert!(requests.lock().unwrap().is_empty());
    }

    /// Checks that the apply result is a save and returns the resource as saved.
    fn saved(outcome: Result<ChangeOutcome, String>) -> Value {
        match outcome {
            Ok(ChangeOutcome::Done { object, .. }) => object,
            other => panic!("should be saved: {other:?}"),
        }
    }

    /// A fake API server that answers kind queries (GET) with ConfigMap (namespaced) and Namespace
    /// (not), and answers create (POST) and replace (PUT) with a given status code. Records the
    /// method and path of requests received. A ConfigMap web with uid now is treated as existing.
    struct Applies(u16, Arc<std::sync::Mutex<Vec<String>>>);

    impl tower_service::Service<http::Request<kube::client::Body>> for Applies {
        type Response = http::Response<kube::client::Body>;
        type Error = std::convert::Infallible;
        type Future = std::future::Ready<Result<Self::Response, Self::Error>>;

        fn poll_ready(
            &mut self,
            _: &mut std::task::Context<'_>,
        ) -> std::task::Poll<Result<(), Self::Error>> {
            std::task::Poll::Ready(Ok(()))
        }

        fn call(&mut self, request: http::Request<kube::client::Body>) -> Self::Future {
            // A request with a batch marker also keeps the label.
            let batch = request
                .extensions()
                .get::<Batch>()
                .map(|batch| format!(" [{}: {}]", batch.id, batch.label))
                .unwrap_or_default();
            self.1.lock().unwrap().push(format!(
                "{} {}{batch}",
                request.method(),
                request.uri().path()
            ));
            let (code, body) = if request.uri().path().ends_with("/configmaps/web")
                && request.method() == http::Method::GET
            {
                (
                    200,
                    json!({ "apiVersion": "v1", "kind": "ConfigMap", "metadata": { "name": "web", "uid": "now" } }),
                )
            } else if request.method() == http::Method::GET {
                let resource = |name: &str, kind: &str, namespaced: bool| {
                    json!({
                        "name": name, "singularName": "", "namespaced": namespaced,
                        "kind": kind, "verbs": ["create", "update"]
                    })
                };
                (
                    200,
                    json!({
                        "kind": "APIResourceList", "apiVersion": "v1", "groupVersion": "v1",
                        "resources": [
                            resource("configmaps", "ConfigMap", true),
                            resource("namespaces", "Namespace", false),
                        ]
                    }),
                )
            } else if self.0 < 300 {
                (
                    self.0,
                    json!({ "apiVersion": "v1", "kind": "ConfigMap", "metadata": { "name": "web" } }),
                )
            } else {
                (
                    self.0,
                    json!({
                        "kind": "Status", "apiVersion": "v1", "status": "Failure",
                        "message": format!("answered {}", self.0), "code": self.0
                    }),
                )
            };
            std::future::ready(Ok(http::Response::builder()
                .status(code)
                .body(kube::client::Body::from(body.to_string().into_bytes()))
                .unwrap()))
        }
    }

    /// Applies to a fake API server that answers create with code, using a Client whose default
    /// namespace is team-a. Returns the result and the create requests the server received.
    fn apply_answered(code: u16, manifest: Value) -> (Result<ChangeOutcome, String>, Vec<String>) {
        let requests = Arc::new(std::sync::Mutex::new(Vec::new()));
        let result = tauri::async_runtime::block_on(async {
            let client = Client::new(Applies(code, requests.clone()), "team-a");
            apply(&client, &manifest, ApplyMode::Create, false, None, |_| {
                Ok(())
            })
            .await
        });
        let posts = requests
            .lock()
            .unwrap()
            .iter()
            .filter(|line| line.starts_with("POST "))
            .cloned()
            .collect();
        (result, posts)
    }

    #[test]
    fn a_body_without_namespace_is_created_in_the_default_namespace_and_one_with_it_in_that_one() {
        let config_map = |metadata: Value| json!({ "apiVersion": "v1", "kind": "ConfigMap", "metadata": metadata });

        let (result, posts) = apply_answered(201, config_map(json!({ "name": "web" })));
        saved(result);
        assert_eq!(posts, ["POST /api/v1/namespaces/team-a/configmaps"]);

        // An empty namespace is the same as not writing one.
        let (_, posts) = apply_answered(201, config_map(json!({ "name": "web", "namespace": "" })));
        assert_eq!(posts, ["POST /api/v1/namespaces/team-a/configmaps"]);

        let (_, posts) = apply_answered(
            201,
            config_map(json!({ "name": "web", "namespace": "shop" })),
        );
        assert_eq!(posts, ["POST /api/v1/namespaces/shop/configmaps"]);

        // A kind with no namespace is created at a URL without a namespace.
        let (_, posts) = apply_answered(
            201,
            json!({ "apiVersion": "v1", "kind": "Namespace", "metadata": { "name": "shop" } }),
        );
        assert_eq!(posts, ["POST /api/v1/namespaces"]);
    }

    #[test]
    fn batch_create_requests_carry_a_batch_marker() {
        let requests = Arc::new(std::sync::Mutex::new(Vec::new()));
        let batch = Batch {
            id: "b1".into(),
            label: "Create 2 resources".into(),
        };
        saved(tauri::async_runtime::block_on(async {
            let client = Client::new(Applies(201, requests.clone()), "team-a");
            let manifest =
                json!({ "apiVersion": "v1", "kind": "ConfigMap", "metadata": { "name": "web" } });
            apply(
                &client,
                &manifest,
                ApplyMode::Create,
                false,
                Some(&batch),
                |_| Ok(()),
            )
            .await
        }));
        // The read that asks about the kind is not part of the batch.
        assert_eq!(
            *requests.lock().unwrap(),
            [
                "GET /api/v1",
                "POST /api/v1/namespaces/team-a/configmaps [b1: Create 2 resources]"
            ]
        );
    }

    #[test]
    fn writability_is_checked_against_the_destination_after_the_kind_is_known_not_the_body() {
        let checked = |kind: &str, metadata: Value| {
            let requests = Arc::new(std::sync::Mutex::new(Vec::new()));
            let asked = std::sync::Mutex::new(Vec::new());
            let refused = tauri::async_runtime::block_on(async {
                let client = Client::new(Applies(201, requests.clone()), "team-a");
                let manifest = json!({ "apiVersion": "v1", "kind": kind, "metadata": metadata });
                apply(&client, &manifest, ApplyMode::Create, false, None, |to| {
                    asked.lock().unwrap().push(to.clone());
                    Err("not allowed there".to_owned())
                })
                .await
            });
            assert_eq!(refused, Err("not allowed there".to_owned()));
            // If rejected, it ends having only asked about the kind.
            let requests = requests.lock().unwrap();
            assert!(
                requests.iter().all(|line| line.starts_with("GET ")),
                "{requests:?}"
            );
            asked.into_inner().unwrap()
        };
        assert_eq!(
            checked("Namespace", json!({ "name": "web", "namespace": "shop" })),
            [Destination::Cluster]
        );
        assert_eq!(
            checked("ConfigMap", json!({ "name": "web" })),
            [Destination::Namespace("team-a".into())]
        );
        assert_eq!(
            checked("ConfigMap", json!({ "name": "web", "namespace": "shop" })),
            [Destination::Namespace("shop".into())]
        );
    }

    fn rejected(code: u16, conflict: bool) -> ChangeOutcome {
        ChangeOutcome::Rejected {
            code,
            error: format!("answered {code}"),
            conflict,
            replaced: false,
            changed: false,
            causes: Vec::new(),
        }
    }

    #[test]
    fn a_rejected_apply_returns_reason_and_conflict_and_a_successful_one_returns_the_saved_resource()
     {
        let manifest =
            json!({ "apiVersion": "v1", "kind": "ConfigMap", "metadata": { "name": "web" } });

        let (result, _) = apply_answered(201, manifest.clone());
        assert_eq!(saved(result)["metadata"]["name"], "web");
        // A 409 on create means an object with the same name exists, so it is not called a
        // conflict.
        assert_eq!(
            apply_answered(409, manifest.clone()).0,
            Ok(rejected(409, false))
        );
        let replace = |uid: Value| {
            let mut read = manifest.clone();
            read["metadata"]["resourceVersion"] = json!("1");
            read["metadata"]["uid"] = uid;
            tauri::async_runtime::block_on(async {
                let client = Client::new(Applies(409, Arc::default()), "team-a");
                apply(&client, &read, ApplyMode::Update, false, None, |_| Ok(())).await
            })
        };
        // If the body has no uid, it is not reported as recreated.
        assert_eq!(replace(Value::Null), Ok(rejected(409, true)));
        assert_eq!(replace(json!("now")), Ok(rejected(409, true)));
        // It was recreated under the same name after being read. Re-reading the version does not
        // make it sendable, so it is not called a conflict.
        let Ok(ChangeOutcome::Rejected {
            conflict: false,
            replaced: true,
            ..
        }) = replace(json!("before"))
        else {
            panic!("should be recognized as recreated");
        };
        assert_eq!(apply_answered(422, manifest).0, Ok(rejected(422, false)));
    }

    #[tokio::test(start_paused = true)]
    async fn a_write_timeout_says_the_change_may_have_been_made() {
        let message = within_write(std::future::pending::<kube::Result<()>>())
            .await
            .unwrap_err();
        assert_eq!(
            message,
            (
                None,
                "no response from the cluster within 30 seconds; the change may have been applied anyway, so check the resource before trying again".to_owned()
            )
        );
    }

    /// An API server that does not return a response head. When given the first part of a body, it
    /// returns the head and that part, then sends the second part after 40 seconds and ends.
    struct Stalled(Option<&'static str>);

    /// A body that sends the first part, pauses 40 seconds, then sends the second and ends.
    struct SlowBody {
        first: Option<bytes::Bytes>,
        wait: Pin<Box<tokio::time::Sleep>>,
        second: Option<bytes::Bytes>,
    }

    impl http_body::Body for SlowBody {
        type Data = bytes::Bytes;
        type Error = BoxError;

        fn poll_frame(
            mut self: Pin<&mut Self>,
            context: &mut Context<'_>,
        ) -> Poll<Option<Result<http_body::Frame<bytes::Bytes>, BoxError>>> {
            if let Some(first) = self.first.take() {
                return Poll::Ready(Some(Ok(http_body::Frame::data(first))));
            }
            if self.second.is_none() {
                return Poll::Ready(None);
            }
            std::task::ready!(self.wait.as_mut().poll(context));
            Poll::Ready(
                self.second
                    .take()
                    .map(|second| Ok(http_body::Frame::data(second))),
            )
        }
    }

    impl Service<http::Request<kube::client::Body>> for Stalled {
        type Response = http::Response<SlowBody>;
        type Error = BoxError;
        type Future = Pin<Box<dyn Future<Output = Result<Self::Response, BoxError>> + Send>>;

        fn poll_ready(&mut self, _: &mut Context<'_>) -> Poll<Result<(), BoxError>> {
            Poll::Ready(Ok(()))
        }

        fn call(&mut self, _: http::Request<kube::client::Body>) -> Self::Future {
            match self.0 {
                None => Box::pin(std::future::pending()),
                Some(first) => Box::pin(std::future::ready(Ok(http::Response::new(SlowBody {
                    first: Some(bytes::Bytes::from_static(first.as_bytes())),
                    wait: Box::pin(tokio::time::sleep(Duration::from_secs(40))),
                    second: Some(bytes::Bytes::from_static(b"second\n")),
                })))),
            }
        }
    }

    /// A Client with the same ordering as production (HeadTimeout inside, Recorder outside).
    fn head_limited(service: Stalled) -> (Client, Arc<OperationLog>) {
        let log = Arc::new(OperationLog::default());
        let recorder = Recorder::new(
            log.clone(),
            "stelaro-dev",
            &"https://k3s:6443".parse().unwrap(),
        );
        let client = ClientBuilder::new(service, "default")
            .with_layer(&HeadTimeout)
            .with_layer(&recorder)
            .build();
        (client, log)
    }

    fn get_version() -> http::Request<Vec<u8>> {
        http::Request::get("/version").body(Vec::new()).unwrap()
    }

    #[tokio::test(start_paused = true)]
    async fn a_request_not_wrapped_in_within_is_cut_off_by_the_layer_at_35_seconds_and_recorded() {
        let (client, log) = head_limited(Stalled(None));
        let started = tokio::time::Instant::now();
        let error = client.request_text(get_version()).await.unwrap_err();
        assert_eq!(started.elapsed(), HEAD_TIMEOUT);
        assert_eq!(
            message_of(error),
            "no response headers from the cluster within 35 seconds"
        );
        let [recorded] = log.entries().try_into().unwrap();
        assert_eq!(
            recorded.error.as_deref(),
            Some("no response headers from the cluster within 35 seconds")
        );
    }

    #[tokio::test(start_paused = true)]
    async fn a_request_wrapped_in_within_is_cut_off_by_within_at_30_seconds_before_the_layer() {
        let (client, log) = head_limited(Stalled(None));
        let message = within(client.request_text(get_version()))
            .await
            .unwrap_err();
        assert_eq!(message, "no response from the cluster within 30 seconds");
        let [recorded] = log.entries().try_into().unwrap();
        assert_eq!(recorded.error.as_deref(), Some(message.as_str()));
    }

    #[tokio::test(start_paused = true)]
    async fn a_request_timed_out_by_within_mid_body_is_recorded_as_a_failure_not_a_cancellation() {
        // kube's request future includes reading the body to the end, so a timeout in the middle of
        // the body also goes through abandon.
        let (client, log) = head_limited(Stalled(Some("first\n")));
        let message = within(client.request_text(get_version()))
            .await
            .unwrap_err();
        assert_eq!(message, "no response from the cluster within 30 seconds");
        let [recorded] = log.entries().try_into().unwrap();
        assert_eq!(recorded.status, Some(200));
        assert_eq!(
            recorded.error.as_deref(),
            Some("closed before the end of the response")
        );
        assert!(!recorded.cancelled);
    }

    #[tokio::test(start_paused = true)]
    async fn keeps_reading_the_body_past_35_seconds_after_the_response_head_arrives() {
        let (client, _log) = head_limited(Stalled(Some("first\n")));
        let mut lines = client.request_stream(get_version()).await.unwrap().lines();
        assert_eq!(lines.next().await.unwrap().unwrap(), "first");
        let started = tokio::time::Instant::now();
        assert_eq!(lines.next().await.unwrap().unwrap(), "second");
        assert!(started.elapsed() > HEAD_TIMEOUT);
        assert!(lines.next().await.is_none());
    }

    #[test]
    fn ui_error_message_uses_the_api_server_reason_and_falls_back_to_the_kube_message_if_empty() {
        let status = |message: &str| {
            kube::Error::Api(kube::core::Status::failure(message, "Forbidden").boxed())
        };
        assert_eq!(message_of(status("pods is forbidden")), "pods is forbidden");
        let fallback = message_of(status(""));
        assert!(fallback.starts_with("ApiError: "), "{fallback}");
    }

    #[tokio::test(start_paused = true)]
    async fn a_read_timeout_reports_only_the_seconds_waited() {
        let message = within_code(std::future::pending::<kube::Result<()>>())
            .await
            .unwrap_err();
        assert_eq!(
            message,
            (
                None,
                "no response from the cluster within 30 seconds".to_owned()
            )
        );
    }

    #[test]
    fn kind_list_is_none_on_404_and_other_failures_are_returned_as_is() {
        let read = |code: u16| {
            tauri::async_runtime::block_on(async {
                let client = Client::new(Answers(code, Arc::default()), "default");
                offered_api_resources(&client, "apps/v1").await
            })
        };
        assert_eq!(read(404), Ok(None));
        assert_eq!(read(403), Err((Some(403), "answered 403".to_owned())));
    }

    #[test]
    fn strict_adds_the_strict_validation_parameter_to_the_url() {
        let uri_of = |path: &str| {
            let request = http::Request::builder().uri(path).body(Vec::new()).unwrap();
            strict(request).unwrap().uri().to_string()
        };
        assert_eq!(
            uri_of("/api/v1/pods"),
            "/api/v1/pods?fieldValidation=Strict"
        );
        assert_eq!(
            uri_of("/api/v1/pods?"),
            "/api/v1/pods?fieldValidation=Strict"
        );
        assert_eq!(
            uri_of("/api/v1/pods?dryRun=All"),
            "/api/v1/pods?dryRun=All&fieldValidation=Strict"
        );
    }

    /// An API server that decides which page from the continuation token ("page-N") and returns
    /// answer's response. Records the URL (including the query) and Accept of requests received.
    struct Pager(
        fn(usize) -> Result<Value, u16>,
        Arc<std::sync::Mutex<Vec<(String, String)>>>,
    );

    impl Service<http::Request<kube::client::Body>> for Pager {
        type Response = http::Response<kube::client::Body>;
        type Error = std::convert::Infallible;
        type Future = std::future::Ready<Result<Self::Response, Self::Error>>;

        fn poll_ready(&mut self, _: &mut Context<'_>) -> Poll<Result<(), Self::Error>> {
            Poll::Ready(Ok(()))
        }

        fn call(&mut self, request: http::Request<kube::client::Body>) -> Self::Future {
            let uri = request.uri().to_string();
            let accept = request
                .headers()
                .get(http::header::ACCEPT)
                .map(|accept| accept.to_str().unwrap().to_owned())
                .unwrap_or_default();
            self.1.lock().unwrap().push((uri.clone(), accept));
            let page = uri
                .split(['?', '&'])
                .find_map(|pair| pair.strip_prefix("continue=page-"))
                .map_or(0, |page| page.parse().unwrap());
            let (code, body) = match (self.0)(page) {
                Ok(body) => (200, body),
                Err(code) => (
                    code,
                    json!({ "kind": "Status", "status": "Failure", "message": "etcd is busy", "code": code }),
                ),
            };
            std::future::ready(Ok(http::Response::builder()
                .status(code)
                .body(kube::client::Body::from(body.to_string().into_bytes()))
                .unwrap()))
        }
    }

    /// Page `page` of a Table with `rows` rows without uid. A continuation token is attached unless
    /// `last`.
    fn table_page(page: usize, rows: usize, last: bool, columns: Value) -> Value {
        json!({
            "kind": "Table",
            "metadata": { "continue": if last { String::new() } else { format!("page-{}", page + 1) } },
            "columnDefinitions": columns,
            "rows": (0..rows)
                .map(|row| json!({ "cells": [format!("p{page}-r{row}")] }))
                .collect::<Vec<_>>()
        })
    }

    fn name_column() -> Value {
        json!([{ "name": "Name", "type": "string", "priority": 0 }])
    }

    /// Reads the list against Pager. The second return value is the URL and Accept of requests
    /// received.
    fn listed(
        answer: fn(usize) -> Result<Value, u16>,
        plural: &str,
        selectors: (Option<&str>, Option<&str>),
    ) -> (Result<ResourceTable, String>, Vec<(String, String)>) {
        let requests = Arc::new(std::sync::Mutex::new(Vec::new()));
        let result = tauri::async_runtime::block_on(async {
            let client = Client::new(Pager(answer, requests.clone()), "default");
            let (fields, labels) = selectors;
            list(
                &client,
                "",
                "v1",
                plural,
                false,
                fields,
                labels,
                Some("shop"),
            )
            .await
        });
        let requests = requests.lock().unwrap().clone();
        (result, requests)
    }

    #[test]
    fn read_item_limit_matches_the_value_in_the_ui_text() {
        // Keep it the same as LIST_LIMIT in src/domain/resource.ts.
        assert_eq!(PAGE_SIZE as usize * MAX_PAGES, 5000);
    }

    #[test]
    fn list_follows_continuations_into_one_table_and_keys_rows_without_uid_by_running_position() {
        let (result, requests) = listed(
            |page| Ok(table_page(page, 2, page == 2, name_column())),
            "configmaps",
            (None, None),
        );
        let table = result.unwrap();
        assert_eq!(requests.len(), 3);
        assert_eq!(table.columns, ["Name"]);
        let keys: Vec<&str> = table.rows.iter().map(|row| row.key.as_str()).collect();
        assert_eq!(keys, ["0", "1", "2", "3", "4", "5"]);
        assert_eq!(table.rows[5].cells, ["p2-r1"]);
        assert!(!table.truncated);
        // Continuation requests carry the same item limit as the first, plus the token.
        assert!(requests[1].0.contains("limit=500"), "{requests:?}");
        assert!(requests[1].0.contains("continue=page-1"), "{requests:?}");
    }

    #[test]
    fn continuation_marker_is_only_on_complete_unfiltered_lists_with_the_first_page_version() {
        fn versioned(page: usize, last: bool) -> Value {
            let mut table = table_page(page, 1, last, name_column());
            table["metadata"]["resourceVersion"] = json!(format!("{}", 70 + page));
            table
        }
        let cursor = |answer, selectors| listed(answer, "configmaps", selectors).0.unwrap().cursor;
        assert_eq!(
            cursor(|page| Ok(versioned(page, page == 1)), (None, None)),
            Some(ListCursor {
                resource_version: "70".to_owned(),
                columns: vec![TableColumn {
                    name: "Name".to_owned(),
                    kind: "string".to_owned(),
                    priority: 0
                }],
            })
        );
        // Cut off at the limit, filtered, or with no version.
        assert_eq!(
            cursor(|page| Ok(versioned(page, false)), (None, None)),
            None
        );
        assert_eq!(
            cursor(|page| Ok(versioned(page, true)), (Some("a=b"), None)),
            None
        );
        assert_eq!(
            cursor(|page| Ok(versioned(page, true)), (None, Some("a=b"))),
            None
        );
        assert_eq!(
            cursor(
                |page| Ok(table_page(page, 1, true, name_column())),
                (None, None)
            ),
            None
        );
    }

    #[test]
    fn list_stops_at_the_page_limit_and_sets_truncated() {
        let (result, requests) = listed(
            |page| Ok(table_page(page, 1, false, name_column())),
            "configmaps",
            (None, None),
        );
        let table = result.unwrap();
        assert_eq!(requests.len(), MAX_PAGES);
        assert_eq!(table.rows.len(), MAX_PAGES);
        assert!(table.truncated);

        // Ending at exactly the maximum number of pages is not a cutoff.
        let (result, _) = listed(
            |page| Ok(table_page(page, 1, page + 1 == MAX_PAGES, name_column())),
            "configmaps",
            (None, None),
        );
        assert!(!result.unwrap().truncated);
    }

    #[test]
    fn a_failure_partway_through_continuations_fails_with_the_count_read_and_the_reason() {
        let (result, _) = listed(
            |page| match page {
                0 => Ok(table_page(page, 2, false, name_column())),
                _ => Err(500),
            },
            "configmaps",
            (None, None),
        );
        assert_eq!(
            result,
            Err("failed to read the rest of the list after 2 items: etcd is busy".to_owned())
        );

        // A first-page failure is returned as is.
        let (result, _) = listed(|_| Err(500), "configmaps", (None, None));
        assert_eq!(result, Err("etcd is busy".to_owned()));
    }

    #[test]
    fn uses_page_1_columns_if_page_2_has_none_and_fails_if_they_differ() {
        let (result, _) = listed(
            |page| {
                let columns = if page == 0 {
                    name_column()
                } else {
                    Value::Null
                };
                Ok(table_page(page, 1, page == 1, columns))
            },
            "configmaps",
            (None, None),
        );
        let table = result.unwrap();
        assert_eq!(table.columns, ["Name"]);
        assert_eq!(table.rows[1].cells, ["p1-r0"]);

        // The name differs.
        let (result, _) = listed(
            |page| {
                let columns = if page == 0 {
                    name_column()
                } else {
                    json!([{ "name": "Title", "type": "string", "priority": 0 }])
                };
                Ok(table_page(page, 1, page == 1, columns))
            },
            "configmaps",
            (None, None),
        );
        assert_eq!(result, Err(COLUMNS_CHANGED.to_owned()));

        // The name is the same, but priority (standard column or -o wide column) differs.
        let (result, _) = listed(
            |page| {
                let priority = if page == 0 { 0 } else { 1 };
                let columns = json!([{ "name": "Name", "type": "string", "priority": priority }]);
                Ok(table_page(page, 1, page == 1, columns))
            },
            "configmaps",
            (None, None),
        );
        assert_eq!(result, Err(COLUMNS_CHANGED.to_owned()));

        // Once it is known that the columns changed, do not request the remaining pages even if
        // there is a continuation.
        let (result, requests) = listed(
            |page| {
                let columns = if page == 0 {
                    name_column()
                } else {
                    json!([{ "name": "Title", "type": "string", "priority": 0 }])
                };
                Ok(table_page(page, 1, page == 4, columns))
            },
            "configmaps",
            (None, None),
        );
        assert_eq!(result, Err(COLUMNS_CHANGED.to_owned()));
        assert_eq!(requests.len(), 2);
    }

    #[test]
    fn only_pod_lists_carry_objects_on_every_page_and_filters_go_on_continuations() {
        let answer = |page| Ok(table_page(page, 1, page == 1, name_column()));
        let (result, requests) = listed(
            answer,
            "pods",
            (Some("status.phase=Running"), Some("app=web")),
        );
        result.unwrap();
        assert_eq!(requests.len(), 2);
        for (uri, accept) in &requests {
            assert_eq!(accept, TABLE_ACCEPT);
            assert!(uri.contains("includeObject=Object"), "{uri}");
            assert!(
                uri.contains("fieldSelector=status.phase%3DRunning"),
                "{uri}"
            );
            assert!(uri.contains("labelSelector=app%3Dweb"), "{uri}");
        }

        // Other kinds ask only for the Table.
        let (_, requests) = listed(answer, "configmaps", (None, None));
        for (uri, accept) in &requests {
            assert_eq!(accept, TABLE_ACCEPT);
            assert!(!uri.contains("includeObject"), "{uri}");
        }
    }

    async fn dev_client() -> Client {
        connect(&KubeconfigSource::Default, DEV_CONTEXT, &Arc::default())
            .await
            .unwrap()
            .0
    }

    // Delete the test namespace together with its contents.
    async fn delete_namespace(client: &Client, name: &str) -> Result<Value, kube::Error> {
        let request = Request::new("/api/v1/namespaces")
            .delete(name, &Default::default())
            .unwrap();
        client.request(request).await
    }

    #[test]
    #[ignore = "requires the development cluster"]
    fn development_cluster_create_get_replace_work_and_old_versions_or_unknown_fields_fail() {
        use futures::FutureExt;
        tauri::async_runtime::block_on(async {
            let client = dev_client().await;
            let namespace = format!("stelaro-test-{}", std::process::id());
            let target = ResourceRef {
                group: String::new(),
                version: "v1".into(),
                plural: "configmaps".into(),
                namespace: Some(namespace.clone()),
                name: "sample".into(),
            };

            // Delete the test namespace even if it fails partway.
            let checked = std::panic::AssertUnwindSafe(async {
                // Creates a kind without a namespace (Namespace) and one with (ConfigMap).
                let space = json!({ "apiVersion": "v1", "kind": "Namespace", "metadata": { "name": namespace } });
                saved(apply(&client, &space, ApplyMode::Create, false, None, |_| Ok(())).await);
                let sample = json!({
                    "apiVersion": "v1",
                    "kind": "ConfigMap",
                    "metadata": { "name": "sample", "namespace": namespace },
                    "data": { "color": "red" }
                });
                let created = saved(apply(&client, &sample, ApplyMode::Create, false, None, |_| Ok(())).await);
                assert_eq!(get(&client, &target).await.unwrap()["data"]["color"], "red");

                // The UI shows it with managedFields removed. Even when replacing without it, the
                // value on the API server side remains.
                let mut edited = created.clone();
                edited["metadata"]
                    .as_object_mut()
                    .unwrap()
                    .remove("managedFields");
                edited["data"]["color"] = json!("blue");
                let updated = saved(apply(&client, &edited, ApplyMode::Update, false, None, |_| Ok(())).await);
                assert_eq!(updated["data"]["color"], "blue");
                assert!(
                    updated["metadata"]["managedFields"]
                        .as_array()
                        .is_some_and(|fields| !fields.is_empty())
                );

                // A replace that still has the old resourceVersion is rejected as a conflict.
                let stale = apply(&client, &edited, ApplyMode::Update, false, None, |_| Ok(())).await;
                let Ok(ChangeOutcome::Rejected {
                    error: stale,
                    conflict: true,
                    ..
                }) = stale
                else {
                    panic!("should be rejected as a conflict: {stale:?}");
                };
                assert!(stale.contains("modified"), "{stale}");
                // A different object recreated under the same name is not replaced even with a new
                // version, and is reported as recreated.
                let mut other = updated.clone();
                other["metadata"]["uid"] = json!("00000000-0000-0000-0000-000000000000");
                let recreated = apply(&client, &other, ApplyMode::Update, false, None, |_| Ok(())).await;
                assert!(
                    matches!(
                        recreated,
                        Ok(ChangeOutcome::Rejected {
                            code: 409,
                            replaced: true,
                            conflict: false,
                            ..
                        })
                    ),
                    "{recreated:?}"
                );

                // A manifest with an unknown field is rejected for a reason other than conflict.
                let mut typo = updated.clone();
                typo["dataa"] = json!({});
                let unknown = apply(&client, &typo, ApplyMode::Update, false, None, |_| Ok(())).await;
                let Ok(ChangeOutcome::Rejected {
                    error: unknown,
                    conflict: false,
                    ..
                }) = unknown
                else {
                    panic!("should be rejected: {unknown:?}");
                };
                assert!(unknown.contains("dataa"), "{unknown}");
                assert_eq!(
                    get(&client, &target).await.unwrap()["data"]["color"],
                    "blue"
                );
            })
            .catch_unwind()
            .await;
            let deleted = delete_namespace(&client, &namespace).await;
            if let Err(panic) = checked {
                std::panic::resume_unwind(panic);
            }
            deleted.unwrap();
        });
    }

    #[test]
    #[ignore = "requires the development cluster"]
    fn reads_a_1200_item_list_on_the_development_cluster_by_following_continuations() {
        use futures::FutureExt;
        tauri::async_runtime::block_on(async {
            // The create requests and the check requests below are sent with a separate Client that
            // does not count records.
            let helper = dev_client().await;
            let log = Arc::new(OperationLog::default());
            let (client, _) = connect(&KubeconfigSource::Default, DEV_CONTEXT, &log)
                .await
                .unwrap();
            // Use a name distinct from the namespace of other tests running in parallel in the same
            // process (stelaro-test-{pid}).
            let namespace = format!("stelaro-test-list-{}", std::process::id());

            // Delete the test namespace even if it fails partway.
            let checked = std::panic::AssertUnwindSafe(async {
                let space = json!({ "apiVersion": "v1", "kind": "Namespace", "metadata": { "name": namespace } });
                saved(apply(&helper, &space, ApplyMode::Create, false, None, |_| Ok(())).await);
                // Creating them in order is slow, so create them in parallel.
                futures::stream::iter(0..1200)
                    .map(|index| {
                        let map = json!({
                            "apiVersion": "v1",
                            "kind": "ConfigMap",
                            "metadata": { "name": format!("cm-{index:04}"), "namespace": namespace }
                        });
                        let helper = &helper;
                        async move {
                            apply(helper, &map, ApplyMode::Create, false, None, |_| Ok(()))
                                .await
                                .unwrap();
                        }
                    })
                    .buffer_unordered(32)
                    .collect::<Vec<_>>()
                    .await;

                let table = list(
                    &client,
                    "",
                    "v1",
                    "configmaps",
                    true,
                    None,
                    None,
                    Some(&namespace),
                )
                .await
                .unwrap();
                // Creating a namespace also creates kube-root-ca.crt separately (it may not exist
                // yet when the list is read).
                let made = table
                    .rows
                    .iter()
                    .filter(|row| row.name.starts_with("cm-"))
                    .count();
                assert_eq!(made, 1200);
                assert!(table.rows.len() <= 1201, "{}", table.rows.len());
                assert!(!table.truncated);
                let keys: std::collections::HashSet<&str> =
                    table.rows.iter().map(|row| row.key.as_str()).collect();
                assert_eq!(keys.len(), table.rows.len());
                // Read with 3 requests of 500 items each.
                let pages = log
                    .entries()
                    .iter()
                    .filter(|entry| {
                        entry.action == "GET"
                            && entry
                                .target
                                .contains(&format!("/api/v1/namespaces/{namespace}/configmaps?"))
                            && entry.target.contains("limit=500")
                    })
                    .count();
                assert_eq!(pages, 3);

                // The second page of a Table also carries the column definitions (how the map's
                // Pods and list columns are read relies on this).
                let page = async |token: Option<&str>| -> Value {
                    let mut params = ListParams::default().limit(1);
                    if let Some(token) = token {
                        params = params.continue_token(token);
                    }
                    let mut request = Request::new(format!("/api/v1/namespaces/{namespace}/configmaps"))
                        .list(&params)
                        .unwrap();
                    request.headers_mut().insert(
                        http::header::ACCEPT,
                        http::HeaderValue::from_static(TABLE_ACCEPT),
                    );
                    helper.request(request).await.unwrap()
                };
                let first = page(None).await;
                let token = first["metadata"]["continue"].as_str().unwrap().to_owned();
                let second = page(Some(&token)).await;
                assert!(
                    second["columnDefinitions"]
                        .as_array()
                        .is_some_and(|columns| !columns.is_empty()),
                    "{second}"
                );
            })
            .catch_unwind()
            .await;
            let deleted = delete_namespace(&helper, &namespace).await;
            if let Err(panic) = checked {
                std::panic::resume_unwind(panic);
            }
            deleted.unwrap();
        });
    }

    #[test]
    #[ignore = "requires the development cluster"]
    fn reads_events_and_logs_of_a_target_on_the_development_cluster() {
        tauri::async_runtime::block_on(async {
            let client = dev_client().await;
            let pods = list(
                &client,
                "",
                "v1",
                "pods",
                true,
                Some("status.phase=Running"),
                None,
                None,
            )
            .await
            .unwrap();
            let pod = pods
                .rows
                .iter()
                .find(|row| row.name.starts_with("coredns"))
                .expect("coredns is running");

            // A list of events narrowed to a target. It does not fail when nothing matches. A
            // namespaced target reads within its namespace, and a Node, which has no namespace,
            // reads everything.
            let namespace = pod.namespace.as_deref().unwrap();
            let selector = format!("involvedObject.uid={}", pod.key);
            list(
                &client,
                "",
                "v1",
                "events",
                true,
                Some(&selector),
                None,
                Some(namespace),
            )
            .await
            .unwrap();
            let nodes = list(&client, "", "v1", "nodes", false, None, None, None)
                .await
                .unwrap();
            let selector = format!("involvedObject.uid={}", nodes.rows[0].key);
            list(
                &client,
                "",
                "v1",
                "events",
                true,
                Some(&selector),
                None,
                None,
            )
            .await
            .unwrap();

            // Narrowing by label within a namespace, the same as choosing the Pods under a
            // Deployment.
            let selected = list(
                &client,
                "",
                "v1",
                "pods",
                true,
                None,
                Some("k8s-app=kube-dns"),
                Some(namespace),
            )
            .await
            .unwrap();
            assert!(!selected.rows.is_empty());
            assert!(
                selected
                    .rows
                    .iter()
                    .all(|row| row.name.starts_with("coredns"))
            );
            let none = list(
                &client,
                "",
                "v1",
                "pods",
                true,
                None,
                Some("k8s-app in (no-such-app)"),
                Some(namespace),
            )
            .await
            .unwrap();
            assert!(none.rows.is_empty());

            let (container, uid) = ("coredns", Some(pod.key.as_str()));
            let tail = log_tail(&client, namespace, &pod.name, uid, container, 2, false)
                .await
                .unwrap();
            assert!((1..=2).contains(&tail.lines().count()), "{tail}");
            let replaced = log_tail(
                &client,
                namespace,
                &pod.name,
                Some("other"),
                container,
                2,
                false,
            )
            .await
            .unwrap_err();
            assert!(replaced.contains("replaced"), "{replaced}");

            let mut chunks = log_chunks(
                &client,
                namespace,
                &pod.name,
                None,
                LogFrom::Tail,
                LogRun::Follow,
            )
            .await
            .unwrap();
            // It follows, so it does not end unless lines arrive. Fail rather than hang.
            let first = tokio::time::timeout(std::time::Duration::from_secs(10), chunks.next())
                .await
                .expect("a log line arrives within 10 seconds")
                .expect("the log has at least 1 line");
            assert!(first[0].as_ref().is_ok_and(|line| !line.is_empty()));
        });
    }
}
