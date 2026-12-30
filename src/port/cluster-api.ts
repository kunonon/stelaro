import type {
  AccessDecision,
  AccessQuestion,
  Identity,
  OwnRules,
} from "@/domain/access"
import type {
  CertificateSummary,
  ClientCertificate,
} from "@/domain/certificate"
import type {
  ChangeOutcome,
  ChangeTarget,
  ObjectChange,
  ObjectDeletion,
  RequestBatch,
  Rollback,
} from "@/domain/change"
import type {
  ClusterConnection,
  ContextList,
  CredentialProblem,
  FolderContexts,
  KubeconfigSource,
} from "@/domain/cluster"
import type { ClusterMapData, MapStep } from "@/domain/cluster-map"
import type { ContainerFolder } from "@/domain/container-folder"
import type { Probe, RunOutcome } from "@/domain/container-run"
import type { SecurityContext, VolumeMount } from "@/domain/debug-profile"
import type { ClusterWatchEvent } from "@/domain/failure-watch"
import type { FieldExamples } from "@/domain/field-examples"
import type {
  HelmChart,
  HelmComparison,
  HelmContent,
  HelmDecoded,
} from "@/domain/helm-release"
import type { EndedRun } from "@/domain/log"
import type { LogPosition } from "@/domain/log-range"
import type { McpServer, McpShared } from "@/domain/mcp"
import type { Operation } from "@/domain/operation"
import type {
  ForwardRequest,
  PortForward,
  StartOutcome,
} from "@/domain/port-forward"
import type {
  KindDiscovery,
  ListCursor,
  ResourceKind,
  ResourceRef,
  ResourceRow,
  ResourceTable,
} from "@/domain/resource"
import type { KindDefinitions } from "@/domain/schema"
import type { ServerVersion } from "@/domain/server-version"
import type { TemporaryPurpose } from "@/domain/temporary-pod"
import type { PodCpuMemoryUsage, PodUsageList } from "@/domain/usage"
import type { WaitEvent } from "@/domain/waiting"
import type { WriteAccess } from "@/domain/write-access"
import type { ConnectionTestApi } from "@/port/connection-test-api"
import type { MetricsApi } from "@/port/metrics-api"

// Whether a manifest is newly created (create) or replaces an existing resource (update). Unlike
// kubectl apply, no merging with existing ones or automatic choice between create and replace. On
// replace, fields not written in the body are removed.
export type ApplyMode = "create" | "update"

// The list of Namespace names. listed is what was read; truncated means the count exceeded the
// limit and only the first part is held. rejected means the API server rejected it, error the
// reason, and retryable that re-reading might succeed (Rust decides by status code; false for 4xx
// except 408 and 429).
export type NamespaceList =
  | { kind: "listed"; names: string[]; truncated: boolean }
  | { kind: "rejected"; error: string; retryable: boolean }

// The result of reading selected fields. readAt is when the response was received (UNIX
// milliseconds). refused means the cluster rejected it or there was no response. code is the HTTP
// code (null if no response), distinguishing 404 and 403. retryable means re-reading might succeed
// (Rust decides; false for 4xx except 408, 410 and 429).
export type ReadOutcome<T> =
  | ({ kind: "read"; readAt: number } & T)
  | {
      kind: "refused"
      code: number | null
      error: string
      retryable: boolean
    }

// One page of a list. next is the continue token, null on the last page.
export interface ListPage {
  table: ResourceTable
  next: string | null
}

// Kinds previously rejected with 403 on the map, and why.
export interface KindRefusal {
  kind: string
  reason: string
}

// How to open a terminal. shell runs a shell, attach connects to the main process, debug adds an
// ephemeral container and connects. temporary waits for a Pod the app created (createTemporaryPod)
// to start and connects like shell (and attach for attach). uid is of the Pod to connect to; if it
// was recreated as another Pod, no container is added and no connection made.
export type TerminalMode =
  | { kind: "shell" }
  | { kind: "attach" }
  | {
      kind: "debug"
      uid: string
      image: string
      securityContext: SecurityContext | null
      volumeMounts: VolumeMount[]
    }
  | { kind: "temporary"; uid: string; attach?: boolean }

export interface TerminalTarget {
  namespace: string
  pod: string
  container: string
  mode: TerminalMode
  // Terminal columns and rows.
  cols: number
  rows: number
}

// Notifications from an opened terminal. data is bytes to output. stdinOnce on connected means
// closing also closes the container's stdin (Attach to a stdinOnce container).
export type TerminalEvent =
  | { kind: "output"; data: Uint8Array }
  | { kind: "status"; message: string }
  | {
      kind: "connected"
      container: string
      input: boolean
      stdinOnce: boolean
    }
  // exited means word arrived that the command finished. false or absent on communication failure
  // and readonly.
  | { kind: "end"; error: string | null; exited?: boolean }

// An opened terminal. send sends typed characters (including control characters).
export interface TerminalSession {
  send(data: string): void
  resize(cols: number, rows: number): void
  close(): void
}

// The target of log reading. For a single-container Pod, container may be null. uid is the Pod uid;
// if passed, a different Pod recreated under the same name is not read and following ends
// (StatefulSet Pods and so on).
export interface LogTarget {
  namespace: string
  pod: string
  uid: string | null
  container: string | null
  read: LogRead
}

// How to read logs. follow follows the current run. previous reads the previous run (before the
// last restart) once without following (kubectl logs --previous). from reads once up to limit lines
// from a time onward, oldest first; if the current run started after that time, the previous run is
// read too. time is RFC 3339 UTC. Passing resume continues from the previously read position (see
// LogPosition).
export type LogRead =
  | { kind: "follow" }
  | { kind: "previous" }
  | ({ kind: "from"; limit: number } & LogPosition)

// One log line. time is the container's write time, with UTC fractional seconds normalized to 9
// digits (comparing as strings gives time order). null for lines whose leading time could not be
// read.
export interface LogLine {
  time: string | null
  text: string
}

// Notifications about a followed log. reconnecting means the connection dropped and it is
// reconnecting, with error as the reason. waiting means waiting for the container to start, with
// reason (CrashLoopBackOff and so on). resumed means reconnected or started reading the awaited
// container. restarted means the container restarted, with at the time the new run started (same
// form as LogLine.time; null if unknown). Usually lines after this are from the new run. But if the
// Pod status lags, it may arrive after sending new-run lines or unread previous-run lines. When
// reading the previous run, it arrives after the previous run's lines as the start of the current
// run. The UI inserts the divider at at and lines at time. missed means there may be runs between
// the previous divider and this one whose lines could not be read (the next run also finished while
// reopening, the previous run's logs were unreadable, and so on). exited shows how the read run
// ended when the previous run was fully read but the current one is not running. The following four
// arrive only when reading from a time. reading is the run (containerID; null if the Pod status is
// unreadable) of following lines. A restart divider belongs to the next reading's run. capped means
// limit lines were read and more remain. oldest means the oldest remaining line was after the
// requested time. gap means reading continued but the previously read line is gone and there may be
// a gap. end means following ended, with a reason if it failed.
export type LogEvent =
  | { kind: "lines"; lines: LogLine[] }
  | { kind: "reconnecting"; error: string }
  | { kind: "waiting"; reason: string }
  | { kind: "resumed" }
  | {
      kind: "restarted"
      at: string | null
      missed: boolean
      // How the run just before the divider ended. null if the run cannot be matched.
      ended: EndedRun | null
    }
  | { kind: "exited"; at: string | null; ended: EndedRun }
  | { kind: "reading"; run: string | null }
  | { kind: "capped" }
  | { kind: "oldest"; time: string }
  | { kind: "gap" }
  | { kind: "end"; error: string | null }

// The container files are transferred with.
export interface TransferTarget {
  namespace: string
  pod: string
  container: string
}

// A log written to a file. One per Pod and container pair. uid is as in LogTarget.
export interface LogFile {
  namespace: string
  pod: string
  uid: string | null
  container: string
  // The file name.
  file: string
  // The name prefixed to the reason it could not be read. None if empty.
  label: string
}

// What goes into investigation notes.
export interface EvidenceFiles {
  documents: readonly { file: string; text: string }[]
  contents: { about: string; notes: readonly string[] }
  // If previous, the previous run's log.
  logs: readonly (LogFile & { previous: boolean })[]
}

// Ownership when placing sent files in the container. container does not restore owners (tar -o).
// archive keeps this computer's uid and gid (same as kubectl cp). Both differ only when tar runs as
// root.
export type UploadOwner = "container" | "archive"

// The result of checking before sending whether the destination has the same names. existing are
// existing names (top-level names of what is sent). checked is false when the container has no ls
// and could not be checked.
export type UploadCheck =
  | { checked: true; existing: string[] }
  | { checked: false }

// File transfer progress. total is the overall size, null if unknown (when downloading). files is
// the number of files done in log export (including unreadable ones). end means the transfer ended,
// with a reason on failure and the placed location in path on success. warning is text when
// successful with something to report (items skipped on download and so on), null if none.
// cancelled means it ended by cancellation (including closing the tab or connection). Not a
// failure, so separate from end.
export type TransferEvent =
  | { kind: "progress"; bytes: number; total: number | null }
  | { kind: "files"; done: number }
  | {
      kind: "end"
      error: string | null
      path: string | null
      warning: string | null
    }
  | { kind: "cancelled" }

// Continuation of a list. changes are rows to add or replace and rows removed (with their last
// contents), batched over a short time. alive means no changes but still connected (about every
// minute). Nothing arrives after end. end reasons: closed is time-limit closing (about every 5
// minutes), expired means continuation is no longer available (re-read the list to continue),
// refused means this kind cannot be watched (no permission and so on), failed is a communication
// failure.
export type ListChange =
  | { kind: "changes"; rows: ResourceRow[]; removed: ResourceRow[] }
  | { kind: "alive" }
  | {
      kind: "end"
      reason: "closed" | "expired" | "refused" | "failed"
      error: string | null
    }

// One kind returned by API server discovery. name is the plural (applications and so on).
export interface ApiResourceInfo {
  name: string
  kind: string
  namespaced: boolean
}

// Values compared with the kubeconfig Rust re-reads before connecting. If either differs, returns
// changed. shown is the match value (ClusterContext.definitionDigest) of the candidate the user saw
// on the picker and pressed Connect on. restored is the value saved at the previous launch, when
// auto-connecting at startup.
export type ConnectProof =
  | { kind: "shown"; definitionDigest: string }
  | { kind: "restored"; fingerprint: string }

// The connection result. changed means the sent match value did not match the re-read kubeconfig
// (nothing was executed).
export type ConnectOutcome =
  // fingerprint is the match value saved for next launch, including the chosen AWS profile. null
  // without a key. Rust always sends it. Omitted is the same as null.
  | {
      kind: "connected"
      connection: ClusterConnection
      fingerprint?: string | null
    }
  | { kind: "changed" }

// The API server version and client certificate expiry newly read by reconnecting (null for users
// without one).
export interface Reconnected {
  version: ServerVersion
  certificate: ClientCertificate | null
}

// The target of a one-off command. Not run if the uid differs (recreated).
export interface RunTarget extends TransferTarget {
  uid: string
}

// Passed to connect and reconnect attempts.
export interface AttemptOptions {
  // Setting it cancels. Also ends the running auth command and its child processes.
  signal?: AbortSignal
  // Receives text the auth command writes to stderr as it arrives. It may contain secrets, so do
  // not send it anywhere but the screen.
  onOutput?: (text: string) => void
}

// Passed to a new connection attempt.
export interface ConnectOptions extends AttemptOptions {
  // Profile passed to the aws command. null or omitted keeps the kubeconfig as is.
  awsProfile?: string | null
}

// The result of waiting for reachability. unreached means not reached when checked once. changed is
// as in connect.
export type Reachability =
  | { kind: "reached" }
  | { kind: "unreached" }
  | { kind: "changed" }

// Candidates of files saved at the previous launch. unsealed means the file was not read because
// the mark does not match or there is no key.
export type RestoredContexts =
  | { kind: "listed"; list: ContextList }
  | { kind: "unsealed" }

// Folder candidates. unsealed is as in RestoredContexts.
export type FolderListing =
  | { kind: "listed"; folder: FolderContexts }
  | { kind: "unsealed" }

// The boundary for loading kubeconfig, querying the cluster, and app state held by the backend
// (Rust) (readonly, operation records, port forwards). OS features live in DesktopApi.
// Implementations are in adapter/out, and the UI and hooks depend only on this interface. Failures
// reject with the string returned by Rust commands (no Error thrown). Hooks use errorText for
// standalone text and errorMessage (or String(cause)) for prefixed text.
export interface ClusterApi extends MetricsApi, ConnectionTestApi {
  // Reads kubeconfig and returns connection candidates. Only reads; commands specified by
  // kubeconfig are not run.
  listContexts(source: KubeconfigSource): Promise<ContextList>
  // Reads candidates from files saved at the previous launch. Rust verifies the saved seal and, if
  // it does not match, returns unsealed without reading the file. Files restored at startup are
  // read with this, not listContexts.
  listRestoredContexts(
    source: KubeconfigSource,
    seal: string,
  ): Promise<RestoredContexts>
  // Reads kubeconfigs directly in the folder, per file. seal is the mark saved in the settings
  // file; if it does not match, the folder is not read. null if it is the folder the user just
  // chose.
  listFolderContexts(path: string, seal: string | null): Promise<FolderListing>
  // Profile names in the local AWS configuration. Values such as keys are not read.
  listAwsProfiles(): Promise<string[]>
  // Connects. If kubeconfig specifies commands, they run here. proof is compared with the
  // kubeconfig Rust re-reads; if it does not match, nothing runs. New connections always start
  // readonly (only setWriteAccess makes them writable). Failures reject with ConnectFailed
  // (domain/connect-failure.ts), holding the stage where it stopped.
  connect(
    source: KubeconfigSource,
    context: string,
    proof: ConnectProof,
    options?: ConnectOptions,
  ): Promise<ConnectOutcome>
  // Sends requests without credentials, without running auth commands, at intervals until the API
  // server is reachable. Any response counts as reached. proof is verified as in connect. With
  // once, checks only once.
  waitUntilReachable(
    source: KubeconfigSource,
    context: string,
    proof: ConnectProof,
    options: { once: boolean } & Pick<ConnectOptions, "signal" | "awsProfile">,
  ): Promise<Reachability>
  disconnect(connectionId: string): Promise<void>
  // List. With namespace, reads only that namespace; without, all namespaces (users allowed list
  // only within a namespace cannot read all-namespace lists). With fieldSelector or labelSelector,
  // the API server filters. With fields, puts the resource with only those fields into the row
  // object (written as in readObjects). On failure rejects with a RefusedError holding the HTTP
  // code (to identify 403 by code, not text).
  listResources(
    connectionId: string,
    kind: ResourceKind,
    fieldSelector?: string,
    labelSelector?: string,
    namespace?: string,
    fields?: readonly string[],
  ): Promise<ResourceTable>
  // Reads just one page (500 items) of a list. Called repeatedly to search a list cut off at the
  // limit to the end. next is the continue token returned by the previous page (null first), offset
  // the number read through the previous page. Row and failure shapes are as in listResources. When
  // the continue token expires, rejects with a RefusedError of code 410.
  listPage(
    connectionId: string,
    kind: ResourceKind,
    page: { namespace?: string; next: string | null; offset: number },
    fields?: readonly string[],
  ): Promise<ListPage>
  // Starts receiving changes after a read list. Calling the returned function stops it. cursor,
  // namespace and fields are those of that list read. The implementation does not reconnect if
  // communication drops. When end arrives, re-read the list and start over.
  watchResources(
    connectionId: string,
    kind: ResourceKind,
    list: {
      cursor: ListCursor
      namespace?: string
      fields?: readonly string[]
    },
    onChange: (change: ListChange) => void,
  ): Promise<() => void>
  // The list of kinds in a group/version (argoproj.io/v1alpha1 and so on). null if the
  // group/version is not in the cluster.
  listApiResources(
    connectionId: string,
    groupVersion: string,
  ): Promise<ApiResourceInfo[] | null>
  // Whether a group/version (v1 and so on) has a subresource (pods/resize and so on). Not in kind
  // lists, so checked separately. If unreadable, fails with a reason rather than saying absent.
  hasSubresource(
    connectionId: string,
    groupVersion: string,
    name: string,
  ): Promise<boolean>
  // Listable kinds in the cluster (preferred versions of core and each group, only those with the
  // list verb). Even if some groups are unreadable, returns what was read (unreadable groups and
  // reasons go into failed). If the core or group list cannot be read, fails with a reason.
  listKinds(connectionId: string): Promise<KindDiscovery>
  // The list of Namespace names. Reads continuations up to the limit like lists. When the API
  // server rejects, returns rejected rather than rejecting. On no response or timeout, rejects with
  // a string.
  listNamespaces(connectionId: string): Promise<NamespaceList>
  // Pod usage. With namespace, only that namespace; without, all namespaces. Non-running Pods are
  // not included. If unreadable (no metrics-server, no permission and so on), returns the reason in
  // usageError and whether it may be re-read automatically in retryable (Rust decides).
  podMetrics(connectionId: string, namespace?: string): Promise<PodUsageList>
  // Per-container requests, limits and usage of one Pod. Fails if the Pod cannot be read. When only
  // usage is unreadable (no metrics-server, non-running Pod and so on), returns the reason in
  // usageError and whether it may be re-read automatically in retryable.
  podResourceUsage(
    connectionId: string,
    namespace: string,
    name: string,
  ): Promise<PodCpuMemoryUsage>
  // Cluster-wide resources underlying the map. With namespace, reads only that namespace's URLs (if
  // no Namespace has that name, returns missing without reading the rest). Even if some kinds are
  // unreadable, returns what was read (unreadable kinds and reasons go into failed; kinds failing
  // while reading continuations go in too, with partial). If nothing can be read, returns
  // unreadable rather than rejecting. refused kinds were previously rejected with 403; returns the
  // same reason without requesting. Loading progress is passed to onProgress on each change. With
  // onPart, reads in stages in the order Namespace, workloads, Pods, rest (Service and so on),
  // passing the map so far to onPart after each stage (unread kinds go into pending). Without it,
  // reads all kinds side by side (shorter until done).
  clusterMap(
    connectionId: string,
    onProgress?: (steps: MapStep[]) => void,
    onPart?: (data: ClusterMapData) => void,
    namespace?: string,
    refused?: readonly KindRefusal[],
  ): Promise<ClusterMapData>
  // Returns one resource in the shape the API server returns. If unreadable, rejects with
  // RefusedError. code is 404 only when there is no object by that name (null when the kind or API
  // version is absent).
  getResource(connectionId: string, target: ResourceRef): Promise<unknown>
  // Reads every 10 seconds until the resource of that uid finishes (rolled out, completed, ready),
  // fails definitively, or disappears. end ends it, after which nothing arrives. Calling the
  // returned function stops it without anything arriving. Continues across reconnects.
  waitForDone(
    connectionId: string,
    target: ResourceRef,
    uid: string,
    onEvent: (event: WaitEvent) => void,
  ): Promise<() => void>
  // Reads only workloads and Pods of the map every 60 seconds (longer for large clusters). Ends
  // when stopped arrives. Calling the returned function stops it.
  watchCluster(
    connectionId: string,
    namespace: string | null,
    onEvent: (event: ClusterWatchEvent) => void,
  ): Promise<() => void>
  // Creates or replaces a manifest. On success returns the saved resource with done. Bodies without
  // namespace are created in the connected context's namespace (default if none). Returns rejected
  // when the API server rejects, unanswered on no response or timeout after sending. conflict is
  // rejection with 409 (version mismatch on replace, same name exists on create). Failures before
  // sending (body validation, readonly) reject with a string. With dryRun, only has the API server
  // check and saves nothing. While the connection is readonly, the implementation (Rust) rejects
  // even dryRun. batch is a group mark in the Operation Log when creating many in a row.
  applyManifest(
    connectionId: string,
    manifest: unknown,
    mode: ApplyMode,
    dryRun?: boolean,
    batch?: RequestBatch,
  ): Promise<ChangeOutcome>
  // Changes one object by PATCH. uid is always verified, so a different object recreated under the
  // same name is not changed (returned as replaced). While the connection is readonly, the
  // implementation (Rust) refuses.
  changeObject(
    connectionId: string,
    target: ChangeTarget,
    change: ObjectChange,
  ): Promise<ChangeOutcome>
  // Rolls a workload's Pod template back to that of a previous revision (ReplicaSet or
  // ControllerRevision). The implementation (Rust) reads the value to write from the original
  // revision. rollback.seen is used only for verification, so pass the unprocessed value. If the
  // current template differs from seen.current, changes nothing and returns changed. uid
  // verification and readonly handling are as in changeObject.
  rollBack(
    connectionId: string,
    target: ChangeTarget,
    rollback: Rollback,
  ): Promise<ChangeOutcome>
  // Deletes one object. uid verification as in changeObject. If already gone, counts as deleted and
  // returns done (object null). While the connection is readonly, the implementation (Rust)
  // refuses.
  deleteObject(
    connectionId: string,
    target: ChangeTarget,
    deletion: ObjectDeletion,
  ): Promise<ChangeOutcome>
  // Deletes one Pod respecting PodDisruptionBudgets (Eviction API). uid verification, already-gone
  // and readonly handling as in deleteObject. Even if rejected, the implementation does not retry.
  // Read results through evictionOutcome in domain/eviction.ts.
  evictPod(
    connectionId: string,
    target: ChangeTarget,
    batch?: RequestBatch,
  ): Promise<ChangeOutcome>
  // Creates a temporary Pod (domain/temporary-pod.ts) and registers it for deletion on disconnect
  // and app exit. Refuses bodies whose TEMPORARY_LABEL mark differs from purpose, and bodies with
  // no or too long activeDeadlineSeconds. holdId is the registration ID. If creation succeeded but
  // it is null, it became Read-only during creation, so it remains after disconnect. Switching to
  // Read-only removes the registration, and only stopsOnReadOnly purpose Pods are deleted there by
  // the implementation. Delete with deleteObject, then call releaseTemporaryPod.
  createTemporaryPod(
    connectionId: string,
    purpose: TemporaryPurpose,
    manifest: unknown,
  ): Promise<{ outcome: ChangeOutcome; holdId: number | null }>
  // Removes the registration (deleted, or decided to keep). Does not touch the cluster.
  releaseTemporaryPod(connectionId: string, holdId: number): Promise<void>
  // Opens a terminal in a Pod. Progress until connected and output are passed to onEvent. While the
  // connection is readonly, the implementation (Rust) refuses (anything can run inside, and Debug
  // changes the Pod). Switching the connection to readonly while open makes the implementation
  // close it and pass onEvent an end with error (see setWriteAccess).
  openTerminal(
    connectionId: string,
    target: TerminalTarget,
    onEvent: (event: TerminalEvent) => void,
  ): Promise<TerminalSession>
  // Starts following Pod logs. Calling the returned function stops it. If communication drops, the
  // implementation (Rust) reconnects from after the last sent line.
  streamLogs(
    connectionId: string,
    target: LogTarget,
    onEvent: (event: LogEvent) => void,
  ): Promise<() => void>
  // Reads the last lines lines of a Pod container log once. Each line starts with a time (RFC 3339)
  // and a space. If previous, reads the run that just ended rather than the current one (kubectl
  // logs --previous). uid as in LogTarget. If unreadable, rejects with a reason string.
  readLogTail(
    connectionId: string,
    target: Pick<LogTarget, "namespace" | "pod" | "uid"> & {
      container: string
      previous: boolean
    },
    lines: number,
  ): Promise<string>
  // Subscribes to records of operations the backend performed (API requests, file reads and writes,
  // command execution). Passes the remaining records, then each time records are added or change.
  // Calling the returned function stops it. Only one subscription; a new one stops delivery to the
  // previous (errors are not passed either). Call from one place in the whole UI.
  watchOperations(
    onOperations: (operations: Operation[]) => void,
  ): Promise<() => void>
  // Forwards a port of a Pod, Service or workload to 127.0.0.1:localPort on this computer. If
  // localPort is null, a free number is chosen. For other than Pods, one ready Pod is picked, and
  // if it becomes unusable another is picked from the next TCP connection. Reasons it cannot start
  // are returned as result values rather than rejections. Continues until stopped, the cluster tab
  // is closed or the app exits. Usable while the connection is readonly (it does not change the
  // cluster).
  startPortForward(
    connectionId: string,
    request: ForwardRequest,
  ): Promise<StartOutcome>
  stopPortForward(forwardId: number): Promise<void>
  // Subscribes to running port forwards of all clusters. Passes the current list at once, then the
  // whole list on each change. Calling the returned function stops it.
  watchPortForwards(
    onForwards: (forwards: PortForward[]) => void,
  ): Promise<() => void>
  // Starts an MCP server, on a free 127.0.0.1 port, that lets only that connection be read. It only
  // reads, so usable while readonly. Continues until stopped, the cluster tab is closed or the app
  // exits. The token can be received only this once.
  startMcpServer(connectionId: string, shared: McpShared): Promise<McpServer>
  // Returns after closing the listener and connected peers.
  stopMcpServer(serverId: number): Promise<void>
  // Before sending, checks whether the container's destination (folder) already has the same
  // top-level names as sources. Part of Upload, so the implementation (Rust) refuses while the
  // connection is readonly.
  checkUpload(
    connectionId: string,
    target: TransferTarget,
    sources: string[],
    destination: string,
  ): Promise<UploadCheck>
  // Sends files of this computer (several files, or one folder) to the container's destination
  // (folder). owner is what to do with the ownership of the placed files. Progress and end are
  // passed to onEvent. Calling the returned function cancels. While the connection is readonly, the
  // implementation (Rust) refuses. Switching the connection to readonly also cancels uploads in
  // progress.
  uploadToPod(
    connectionId: string,
    target: TransferTarget,
    sources: string[],
    destination: string,
    owner: UploadOwner,
    onEvent: (event: TransferEvent) => void,
  ): Promise<() => void>
  // Reads the contents of the folder at the container's path (absolute) with the container's ls.
  // Usable while the connection is readonly. If it cannot be opened, rejects with a reason.
  listContainerFolder(
    connectionId: string,
    target: TransferTarget,
    path: string,
  ): Promise<ContainerFolder>
  // Downloads the container's source (file or folder) into this computer's destination (folder). If
  // something of the same name is already in destination, fails without overwriting. Usable while
  // the connection is readonly.
  downloadFromPod(
    connectionId: string,
    target: TransferTarget,
    source: string,
    destination: string,
    onEvent: (event: TransferEvent) => void,
  ): Promise<() => void>
  // Writes logs, from the first line the API returns without cutting by line count, into this
  // computer's destination (folder). With one sources entry creates a file named name; with two or
  // more, a folder named name. If previous, writes the previous run. Even if some are unreadable,
  // places what was read and puts reasons one per line into end's warning. Fails if none can be
  // read. Nothing appears in destination until everything is written, and nothing remains if
  // canceled. Usable while the connection is readonly.
  saveLogs(
    connectionId: string,
    sources: readonly LogFile[],
    previous: boolean,
    destination: string,
    name: string,
    onEvent: (event: TransferEvent) => void,
  ): Promise<() => void>
  // Writes investigation notes into a folder named name in this computer's destination (folder).
  // documents are bodies built by the UI (YAML, events); about and notes are sentences written into
  // the list of what was exported (contents.txt), notes being the unreadable and cut-off things.
  // Log reading, end and cancellation are as in saveLogs, but the rest is placed even if no log can
  // be read.
  saveEvidence(
    connectionId: string,
    evidence: EvidenceFiles,
    destination: string,
    name: string,
    onEvent: (event: TransferEvent) => void,
  ): Promise<() => void>
  // Changes the scope and expiry in which this connection may change the cluster. The
  // implementation (Rust) owns the value and decides refusals; the UI's value is not changed
  // (render from values arriving via watchWriteAccess). Fails if there is no connection. seen is
  // the value rendered when this operation was issued. Making Writable or changing the expiry fails
  // if it differs from the current value (an "extend" arriving right after expiry does not make it
  // Writable again). The scope cannot be changed while staying Writable. Switching to Read-only
  // (also when the expiry arrives) closes the connection's open terminals, passing onEvent an end
  // with error, and cancels uploads in progress on the connection. Downloads and port forwards
  // continue.
  setWriteAccess(
    connectionId: string,
    access: WriteAccess,
    seen: WriteAccess,
  ): Promise<void>
  // Subscribes to the writable scope and expiry per connection. Passes the current table
  // (connection ID to state) at once, then the whole table when a connection is added or closed or
  // a value changes. Calling the returned function stops it.
  watchWriteAccess(
    onChange: (states: Record<string, WriteAccess>) => void,
  ): Promise<() => void>
  // Reconnects with the same source and context and replaces that connection's credentials. The
  // connection ID and the writable scope and expiry do not change. kubeconfig commands run only
  // when identical to those shown at connect. If they differ, or the API server, the proxy or the
  // TLS settings (including the CA) changed, fails without replacing anything. Open terminals and
  // transfers continue with the previous credentials. Port forwards use the new credentials from
  // the next TCP connection, log following from the next reconnect. Failures reject with the same
  // ConnectFailed as connect.
  reconnect(
    connectionId: string,
    options?: AttemptOptions,
  ): Promise<Reconnected>
  // Subscribes to connections whose credentials cannot be used (the API server rejected with 401,
  // or the auth command failed and requests were stopped). Passes the current array at once, then
  // the whole on each change. Calling the returned function stops it.
  watchUnauthorized(
    onChange: (problems: CredentialProblem[]) => void,
  ): Promise<() => void>
  // Subscribes to the API server rejecting because it is busy (429). Passes the connection ID on
  // each rejection, for reads and writes (reads are retried by the implementation after waiting;
  // writes are not retried). Calling the returned function stops it.
  watchThrottled(
    onThrottled: (connectionId: string) => void,
  ): Promise<() => void>
  // Reads a list keeping only the fields entries in the row object. Limit and continuation as in
  // listResources. fields names the entries to keep joined with "/" ("spec/template",
  // "status/containerStatuses"). If an array is in the middle, the rest applies per element
  // ("spec/containers/resources"). Entries with "/" in the key are written "~1"
  // ("metadata/annotations/example.com~1name"). Missing entries are omitted. Within metadata only,
  // the API server response does not grow. But writing just "metadata" includes managedFields and
  // is heavy, so write like "metadata/labels". In that case Pod rows do not get resources and
  // previousContainers either. For Secrets, whatever is requested, data and stringData values are
  // null and the last-applied-configuration annotation is removed. When the cluster rejects or does
  // not respond, returns refused rather than rejecting. No connection or malformed names reject
  // with a string.
  readObjects(
    connectionId: string,
    kind: ResourceKind,
    options: {
      namespace?: string
      labelSelector?: string
      fieldSelector?: string
      fields: readonly string[]
    },
  ): Promise<ReadOutcome<{ table: ResourceTable }>>
  // Reads one object keeping only the fields entries. Without fields, returns the whole. Secret
  // handling and failure returns as in readObjects. Absence (404) is returned as refused with code
  // 404 and is not a failure in the Operation Log. Only getResource reads Secret values.
  readObject(
    connectionId: string,
    target: ResourceRef,
    fields?: readonly string[],
  ): Promise<ReadOutcome<{ object: unknown }>>
  // Reads kind definitions (OpenAPI v3). Rust reads once per connection and group/version and
  // remembers until reconnecting. Unpublished group/versions (all on clusters before 1.27) return
  // refused with code 404.
  readSchema(
    connectionId: string,
    kind: Pick<ResourceKind, "group" | "version" | "kind">,
  ): Promise<ReadOutcome<KindDefinitions>>
  // Collects values resources of the same kind write in a field. List positions in path are "*". If
  // all namespaces cannot be read (403), reads only within the namespace. Rust removes Secrets,
  // environment variable values and values of secret-looking names. Fields not covered are rejected
  // with a reason string.
  fieldExamples(
    connectionId: string,
    kind: ResourceKind,
    namespace: string | null,
    path: readonly string[],
  ): Promise<ReadOutcome<FieldExamples>>
  // Reads whether a referenced Secret exists, key names, write times and registry names for which
  // it has pull credentials. Does not return values. object has only metadata (creationTimestamp
  // and managedFields), type, immutable and data (values null). registries is null if the Secret is
  // not of that form or unreadable. Failure returns as in readObject.
  readSecret(
    connectionId: string,
    namespace: string,
    name: string,
  ): Promise<
    ReadOutcome<{ object: unknown; registries: readonly string[] | null }>
  >
  // Contents of a Helm release revision Secret. If the Secret type differs or it cannot be decoded,
  // problem has the reason. Failure returns as in readObject. helmChart returns only the chart name
  // and version.
  helmChart(
    connectionId: string,
    namespace: string,
    secret: string,
  ): Promise<ReadOutcome<HelmDecoded<HelmChart>>>
  // If reveal is false, Rust returns all values and the secrets in the description text and
  // manifest masked. true only when the user presses Reveal. Then, to return quickly, resources is
  // empty and unparsed is 0.
  helmRelease(
    connectionId: string,
    namespace: string,
    secret: string,
    reveal: boolean,
  ): Promise<ReadOutcome<HelmDecoded<HelmContent>>>
  // Differences between two revisions. Even masked, changed values become "<hidden, changed>".
  helmCompare(
    connectionId: string,
    namespace: string,
    from: string,
    to: string,
    reveal: boolean,
  ): Promise<ReadOutcome<HelmDecoded<HelmComparison>>>
  // Runs a fixed read-only command once in the container. Usable while readonly. Setting signal
  // stops it inside the container too before returning the result. Rejects only when refused before
  // sending.
  measureContainer(
    connectionId: string,
    target: RunTarget,
    probe: Probe,
    signal: AbortSignal,
  ): Promise<RunOutcome>
  // Runs a one-line command the user wrote once in the container. seconds is how long to wait (up
  // to 300). It can change the cluster, so refused while readonly and outside the write scope. The
  // command is masked in records.
  runInPod(
    connectionId: string,
    target: RunTarget,
    run: { command: string; seconds: number; batch?: RequestBatch },
    signal: AbortSignal,
  ): Promise<RunOutcome>
  // Disk usage, measured by the Node's kubelet, of Pods matching any of uids. Requires get on
  // nodes/proxy. pod is null if the kubelet response lacks that Pod.
  podDiskUsage(
    connectionId: string,
    node: string,
    uids: readonly string[],
  ): Promise<ReadOutcome<{ pod: unknown }>>
  // Order (from 0) of Workloads waiting for quota in a Kueue LocalQueue. Up to the first 1,000.
  // Without the visibility API, returns refused with code 404.
  kueuePendingWorkloads(
    connectionId: string,
    namespace: string,
    localQueue: string,
  ): Promise<ReadOutcome<{ items: { name: string; position: number }[] }>>
  // Checks only whether a referenced Secret exists and which of keys are missing. Does not return
  // other key names. Failure returns as in readObject.
  checkSecret(
    connectionId: string,
    namespace: string,
    name: string,
    keys: readonly string[],
  ): Promise<ReadOutcome<{ missing: readonly string[] }>>
  // The three below query the API server's authentication and authorization. They change nothing,
  // so usable while readonly. The user of this connection as the API server sees it.
  whoAmI(connectionId: string): Promise<ReadOutcome<Identity>>
  // Rules that apply to yourself. If namespace is null, only cluster-wide ones. Rules within a
  // namespace also include cluster-wide kinds that have no effect even if allowed by a RoleBinding.
  ownRules(
    connectionId: string,
    namespace: string | null,
  ): Promise<ReadOutcome<OwnRules>>
  // Whether one operation is allowed now. With subject, asks about that subject rather than
  // yourself (needs permission to ask).
  reviewAccess(
    connectionId: string,
    question: AccessQuestion,
    subject?: { user: string; groups: readonly string[] },
  ): Promise<ReadOutcome<AccessDecision>>
  // Reads the certificate and private key the UI holds (both base64 PEM) and returns a summary. No
  // communication or records. If the certificate cannot be read, rejects with a reason string
  // without the contents.
  summarizeCertificate(
    certificate: string,
    key: string | null,
  ): Promise<CertificateSummary>
  // Reads a Secret's tls.crt and tls.key and returns only a summary. If the certificate cannot be
  // read, summary is null and problem has the reason. Failure returns as in readObject.
  readCertificate(
    connectionId: string,
    namespace: string,
    name: string,
  ): Promise<
    ReadOutcome<{ summary: CertificateSummary | null; problem: string | null }>
  >
}
