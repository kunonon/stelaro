import { Channel, invoke } from "@tauri-apps/api/core"
import { attempt } from "@/adapter/out/tauri-attempt"
import { connectionTestApi } from "@/adapter/out/tauri-connection-test-api"
import { metricsApi } from "@/adapter/out/tauri-metrics-api"
import type {
  AccessDecision,
  AccessQuestion,
  Identity,
  OwnRules,
} from "@/domain/access"
import type { CertificateSummary } from "@/domain/certificate"
import type {
  ChangeOutcome,
  ChangeTarget,
  ObjectChange,
  ObjectDeletion,
  RequestBatch,
  Rollback,
} from "@/domain/change"
import type {
  ContextList,
  CredentialProblem,
  KubeconfigSource,
} from "@/domain/cluster"
import type { ClusterMapData, MapStep } from "@/domain/cluster-map"
import type { ContainerFolder } from "@/domain/container-folder"
import type { Probe, RunOutcome } from "@/domain/container-run"
import type { ClusterWatchEvent } from "@/domain/failure-watch"
import type { FieldExamples } from "@/domain/field-examples"
import type {
  HelmChart,
  HelmComparison,
  HelmContent,
  HelmDecoded,
} from "@/domain/helm-release"
import type { McpServer, McpShared } from "@/domain/mcp"
import type { Operation } from "@/domain/operation"
import type {
  ForwardRequest,
  PortForward,
  StartOutcome,
} from "@/domain/port-forward"
import { RefusedError } from "@/domain/refused"
import type {
  KindDiscovery,
  ListCursor,
  ResourceKind,
  ResourceRef,
  ResourceTable,
} from "@/domain/resource"
import type { KindDefinitions } from "@/domain/schema"
import type { TemporaryPurpose } from "@/domain/temporary-pod"
import type { PodCpuMemoryUsage, PodUsageList } from "@/domain/usage"
import type { WaitEvent } from "@/domain/waiting"
import type { WriteAccess } from "@/domain/write-access"
import type {
  ApiResourceInfo,
  ApplyMode,
  AttemptOptions,
  ClusterApi,
  ConnectOptions,
  ConnectOutcome,
  ConnectProof,
  EvidenceFiles,
  FolderListing,
  KindRefusal,
  ListChange,
  ListPage,
  LogEvent,
  LogFile,
  LogTarget,
  NamespaceList,
  Reachability,
  ReadOutcome,
  Reconnected,
  RestoredContexts,
  RunTarget,
  TerminalEvent,
  TerminalSession,
  TerminalTarget,
  TransferEvent,
  TransferTarget,
  UploadCheck,
  UploadOwner,
} from "@/port/cluster-api"

// The implementation of ClusterApi that calls Rust commands.
// Created in the composition root (main.tsx) and passed to App.
// What Rust streams while the map loads (same shape as MapEvent in map.rs).
type MapEvent =
  | { type: "steps"; steps: MapStep[] }
  | { type: "part"; map: ClusterMapData }

// Turns list and single read failures (ListRefusal in listing.rs) into values with a code and
// rethrows. Failures that did not reach the command are passed as is.
function refuse(
  cause: { code?: number | null; error?: string } | string,
): never {
  if (typeof cause === "object" && typeof cause?.error === "string")
    throw new RefusedError(cause.code ?? null, cause.error)
  throw cause
}

// A Channel that receives the authentication command's stderr. The command always receives it, so
// it is passed even when not watched.
function outputChannel(onOutput: ((text: string) => void) | undefined) {
  const channel = new Channel<string>()
  if (onOutput) channel.onmessage = onOutput
  return channel
}

export class TauriClusterApi implements ClusterApi {
  readonly podAppMetrics = metricsApi.podAppMetrics
  readonly prometheusRange = metricsApi.prometheusRange
  readonly gpuUsage = metricsApi.gpuUsage
  readonly testConnection = connectionTestApi.testConnection
  readonly testRoute = connectionTestApi.testRoute
  readonly createRelay = connectionTestApi.createRelay

  listContexts(source: KubeconfigSource): Promise<ContextList> {
    return invoke<ContextList>("list_contexts", { source })
  }

  listRestoredContexts(
    source: KubeconfigSource,
    seal: string,
  ): Promise<RestoredContexts> {
    return invoke<RestoredContexts>("list_restored_contexts", { source, seal })
  }

  listFolderContexts(
    path: string,
    seal: string | null,
  ): Promise<FolderListing> {
    return invoke<FolderListing>("list_folder_contexts", { path, seal })
  }

  listAwsProfiles(): Promise<string[]> {
    return invoke<string[]>("list_aws_profiles")
  }

  connect(
    source: KubeconfigSource,
    context: string,
    proof: ConnectProof,
    options?: ConnectOptions,
  ): Promise<ConnectOutcome> {
    return attempt(options?.signal, (attempt) =>
      invoke<ConnectOutcome>("connect_cluster", {
        source,
        context,
        proof,
        awsProfile: options?.awsProfile ?? null,
        attempt,
        onOutput: outputChannel(options?.onOutput),
      }),
    )
  }

  waitUntilReachable(
    source: KubeconfigSource,
    context: string,
    proof: ConnectProof,
    {
      once,
      signal,
      awsProfile = null,
    }: { once: boolean } & Pick<ConnectOptions, "signal" | "awsProfile">,
  ): Promise<Reachability> {
    return attempt(signal, (attempt) =>
      invoke<Reachability>("wait_until_reachable", {
        source,
        context,
        proof,
        awsProfile,
        attempt,
        once,
      }),
    )
  }

  disconnect(connectionId: string): Promise<void> {
    return invoke<void>("disconnect_cluster", { connectionId })
  }

  listResources(
    connectionId: string,
    kind: ResourceKind,
    fieldSelector?: string,
    labelSelector?: string,
    namespace?: string,
    fields?: readonly string[],
  ): Promise<ResourceTable> {
    return invoke<ResourceTable>("list_resources", {
      connectionId,
      group: kind.group,
      version: kind.version,
      plural: kind.plural,
      namespaced: kind.namespaced,
      fieldSelector: fieldSelector ?? null,
      labelSelector: labelSelector ?? null,
      namespace: namespace ?? null,
      fields: fields ?? null,
    }).catch(refuse)
  }

  listPage(
    connectionId: string,
    kind: ResourceKind,
    page: { namespace?: string; next: string | null; offset: number },
    fields?: readonly string[],
  ): Promise<ListPage> {
    return invoke<ListPage>("list_page", {
      connectionId,
      group: kind.group,
      version: kind.version,
      plural: kind.plural,
      namespaced: kind.namespaced,
      namespace: page.namespace ?? null,
      fields: fields ?? null,
      next: page.next,
      offset: page.offset,
    }).catch(refuse)
  }

  async watchResources(
    connectionId: string,
    kind: ResourceKind,
    {
      cursor,
      namespace,
      fields = [],
    }: {
      cursor: ListCursor
      namespace?: string
      fields?: readonly string[]
    },
    onChange: (change: ListChange) => void,
  ): Promise<() => void> {
    const channel = new Channel<ListChange>()
    channel.onmessage = onChange
    const watchId = await invoke<number>("watch_resources", {
      connectionId,
      target: {
        group: kind.group,
        version: kind.version,
        plural: kind.plural,
        namespaced: kind.namespaced,
        namespace: namespace ?? null,
        fields,
        cursor,
      },
      onEvent: channel,
    })
    return () => {
      void invoke<void>("stop_watch", { watchId })
    }
  }

  listApiResources(
    connectionId: string,
    groupVersion: string,
  ): Promise<ApiResourceInfo[] | null> {
    return invoke<ApiResourceInfo[] | null>("list_api_resources", {
      connectionId,
      groupVersion,
    })
  }

  hasSubresource(
    connectionId: string,
    groupVersion: string,
    name: string,
  ): Promise<boolean> {
    return invoke<boolean>("has_subresource", {
      connectionId,
      groupVersion,
      name,
    })
  }

  listKinds(connectionId: string): Promise<KindDiscovery> {
    return invoke<KindDiscovery>("list_kinds", { connectionId })
  }

  listNamespaces(connectionId: string): Promise<NamespaceList> {
    return invoke<NamespaceList>("list_namespaces", { connectionId })
  }

  podMetrics(connectionId: string, namespace?: string): Promise<PodUsageList> {
    return invoke<PodUsageList>("pod_metrics", {
      connectionId,
      namespace: namespace ?? null,
    })
  }

  podResourceUsage(
    connectionId: string,
    namespace: string,
    name: string,
  ): Promise<PodCpuMemoryUsage> {
    return invoke<PodCpuMemoryUsage>("pod_resource_usage", {
      connectionId,
      namespace,
      name,
    })
  }

  clusterMap(
    connectionId: string,
    onProgress?: (steps: MapStep[]) => void,
    onPart?: (data: ClusterMapData) => void,
    namespace?: string,
    refused?: readonly KindRefusal[],
  ): Promise<ClusterMapData> {
    // The command always receives a Channel, so it is passed even when progress is not watched.
    const channel = new Channel<MapEvent>()
    channel.onmessage = (event) => {
      if (event.type === "steps") onProgress?.(event.steps)
      else onPart?.(event.map)
    }
    return invoke<ClusterMapData>("cluster_map", {
      connectionId,
      // When the partial map is not watched, read in parallel without splitting into stages.
      staged: onPart !== undefined,
      namespace: namespace ?? null,
      refused: refused ?? null,
      onProgress: channel,
    })
  }

  async waitForDone(
    connectionId: string,
    target: ResourceRef,
    uid: string,
    onEvent: (event: WaitEvent) => void,
  ): Promise<() => void> {
    const channel = new Channel<WaitEvent>()
    channel.onmessage = onEvent
    const watchId = await invoke<number>("wait_for_done", {
      connectionId,
      target: targetArgument(target),
      uid,
      onEvent: channel,
    })
    return () => {
      void invoke<void>("stop_watch", { watchId })
    }
  }

  async watchCluster(
    connectionId: string,
    namespace: string | null,
    onEvent: (event: ClusterWatchEvent) => void,
  ): Promise<() => void> {
    const channel = new Channel<ClusterWatchEvent>()
    channel.onmessage = onEvent
    const watchId = await invoke<number>("watch_cluster", {
      connectionId,
      namespace,
      onEvent: channel,
    })
    return () => {
      void invoke<void>("stop_watch", { watchId })
    }
  }

  getResource(connectionId: string, target: ResourceRef): Promise<unknown> {
    return invoke<unknown>("get_resource", {
      connectionId,
      target: targetArgument(target),
    }).catch(refuse)
  }

  readLogTail(
    connectionId: string,
    {
      namespace,
      pod,
      uid,
      container,
      previous,
    }: {
      namespace: string
      pod: string
      uid: string | null
      container: string
      previous: boolean
    },
    lines: number,
  ): Promise<string> {
    return invoke<string>("read_log_tail", {
      connectionId,
      namespace,
      pod,
      uid,
      container,
      previous,
      lines,
    })
  }

  applyManifest(
    connectionId: string,
    manifest: unknown,
    mode: ApplyMode,
    dryRun = false,
    batch?: RequestBatch,
  ): Promise<ChangeOutcome> {
    return invoke<ChangeOutcome>("apply_manifest", {
      connectionId,
      manifest,
      mode,
      dryRun,
      batch,
    })
  }

  changeObject(
    connectionId: string,
    target: ChangeTarget,
    change: ObjectChange,
  ): Promise<ChangeOutcome> {
    return invoke<ChangeOutcome>("change_object", {
      connectionId,
      target: changeTargetArgument(target),
      change: { purpose: "patch", ...change },
    })
  }

  rollBack(
    connectionId: string,
    target: ChangeTarget,
    rollback: Rollback,
  ): Promise<ChangeOutcome> {
    return invoke<ChangeOutcome>("roll_back", {
      connectionId,
      target: changeTargetArgument(target),
      rollback,
    })
  }

  deleteObject(
    connectionId: string,
    target: ChangeTarget,
    deletion: ObjectDeletion,
  ): Promise<ChangeOutcome> {
    return invoke<ChangeOutcome>("delete_object", {
      connectionId,
      target: changeTargetArgument(target),
      deletion,
    })
  }

  evictPod(
    connectionId: string,
    target: ChangeTarget,
    batch?: RequestBatch,
  ): Promise<ChangeOutcome> {
    return invoke<ChangeOutcome>("evict_pod", {
      connectionId,
      target: changeTargetArgument(target),
      batch,
    })
  }

  async streamLogs(
    connectionId: string,
    target: LogTarget,
    onEvent: (event: LogEvent) => void,
  ): Promise<() => void> {
    const channel = new Channel<LogEvent>()
    channel.onmessage = onEvent
    const streamId = await invoke<number>("stream_logs", {
      connectionId,
      namespace: target.namespace,
      pod: target.pod,
      uid: target.uid,
      container: target.container,
      read: target.read,
      onEvent: channel,
    })
    return () => {
      void invoke<void>("stop_logs", { streamId })
    }
  }

  createTemporaryPod(
    connectionId: string,
    purpose: TemporaryPurpose,
    manifest: unknown,
  ): Promise<{ outcome: ChangeOutcome; holdId: number | null }> {
    return invoke("create_temporary_pod", { connectionId, purpose, manifest })
  }

  releaseTemporaryPod(connectionId: string, holdId: number): Promise<void> {
    return invoke<void>("release_temporary_pod", { connectionId, holdId })
  }

  async openTerminal(
    connectionId: string,
    target: TerminalTarget,
    onEvent: (event: TerminalEvent) => void,
  ): Promise<TerminalSession> {
    // Output is sent as bytes, not JSON, and arrives as ArrayBuffer. Other notices arrive as JSON.
    const channel = new Channel<TerminalEvent | ArrayBuffer>()
    channel.onmessage = (message) =>
      onEvent(
        message instanceof ArrayBuffer
          ? { kind: "output", data: new Uint8Array(message) }
          : message,
      )
    const sessionId = await invoke<number>("open_terminal", {
      connectionId,
      namespace: target.namespace,
      pod: target.pod,
      container: target.container,
      mode: target.mode,
      cols: target.cols,
      rows: target.rows,
      onEvent: channel,
    })
    return {
      send: (data) => void invoke<void>("terminal_input", { sessionId, data }),
      resize: (cols, rows) =>
        void invoke<void>("resize_terminal", { sessionId, cols, rows }),
      close: () => void invoke<void>("close_terminal", { sessionId }),
    }
  }

  async watchOperations(
    onOperations: (operations: Operation[]) => void,
  ): Promise<() => void> {
    const channel = new Channel<Operation[]>()
    channel.onmessage = onOperations
    const watchId = await invoke<number>("watch_operations", {
      onEvent: channel,
    })
    return () => {
      void invoke<void>("unwatch_operations", { watchId })
    }
  }

  startPortForward(
    connectionId: string,
    request: ForwardRequest,
  ): Promise<StartOutcome> {
    return invoke<StartOutcome>("start_port_forward", { connectionId, request })
  }

  stopPortForward(forwardId: number): Promise<void> {
    return invoke<void>("stop_port_forward", { forwardId })
  }

  async watchPortForwards(
    onForwards: (forwards: PortForward[]) => void,
  ): Promise<() => void> {
    const channel = new Channel<PortForward[]>()
    channel.onmessage = onForwards
    const watchId = await invoke<number>("watch_port_forwards", {
      onEvent: channel,
    })
    return () => {
      void invoke<void>("unwatch_port_forwards", { watchId })
    }
  }

  startMcpServer(connectionId: string, shared: McpShared): Promise<McpServer> {
    return invoke<McpServer>("start_mcp_server", { connectionId, shared })
  }

  stopMcpServer(serverId: number): Promise<void> {
    return invoke<void>("stop_mcp_server", { serverId })
  }

  async checkUpload(
    connectionId: string,
    target: TransferTarget,
    sources: string[],
    destination: string,
  ): Promise<UploadCheck> {
    // Rust returns null when there is no ls and it could not check.
    const existing = await invoke<string[] | null>("check_upload", {
      connectionId,
      ...target,
      sources,
      destination,
    })
    return existing === null ? { checked: false } : { checked: true, existing }
  }

  uploadToPod(
    connectionId: string,
    target: TransferTarget,
    sources: string[],
    destination: string,
    owner: UploadOwner,
    onEvent: (event: TransferEvent) => void,
  ): Promise<() => void> {
    return this.transfer(onEvent, (channel) =>
      invoke<number>("upload_to_pod", {
        connectionId,
        ...target,
        sources,
        destination,
        owner,
        onEvent: channel,
      }),
    )
  }

  listContainerFolder(
    connectionId: string,
    target: TransferTarget,
    path: string,
  ): Promise<ContainerFolder> {
    return invoke("list_container_folder", { connectionId, ...target, path })
  }

  downloadFromPod(
    connectionId: string,
    target: TransferTarget,
    source: string,
    destination: string,
    onEvent: (event: TransferEvent) => void,
  ): Promise<() => void> {
    return this.transfer(onEvent, (channel) =>
      invoke<number>("download_from_pod", {
        connectionId,
        ...target,
        source,
        destination,
        onEvent: channel,
      }),
    )
  }

  saveLogs(
    connectionId: string,
    sources: readonly LogFile[],
    previous: boolean,
    destination: string,
    name: string,
    onEvent: (event: TransferEvent) => void,
  ): Promise<() => void> {
    return this.transfer(onEvent, (channel) =>
      invoke<number>("save_logs", {
        connectionId,
        sources,
        previous,
        destination,
        name,
        onEvent: channel,
      }),
    )
  }

  saveEvidence(
    connectionId: string,
    { documents, contents, logs }: EvidenceFiles,
    destination: string,
    name: string,
    onEvent: (event: TransferEvent) => void,
  ): Promise<() => void> {
    return this.transfer(onEvent, (channel) =>
      invoke<number>("save_evidence", {
        connectionId,
        documents,
        contents,
        logs,
        destination,
        name,
        onEvent: channel,
      }),
    )
  }

  // Starts a transfer and returns a function to cancel it.
  private async transfer(
    onEvent: (event: TransferEvent) => void,
    start: (channel: Channel<TransferEvent>) => Promise<number>,
  ): Promise<() => void> {
    const channel = new Channel<TransferEvent>()
    channel.onmessage = onEvent
    const transferId = await start(channel)
    return () => {
      void invoke<void>("cancel_transfer", { transferId })
    }
  }

  setWriteAccess(
    connectionId: string,
    access: WriteAccess,
    seen: WriteAccess,
  ): Promise<void> {
    return invoke<void>("set_write_access", { connectionId, access, seen })
  }

  async watchWriteAccess(
    onChange: (states: Record<string, WriteAccess>) => void,
  ): Promise<() => void> {
    const channel = new Channel<Record<string, WriteAccess>>()
    channel.onmessage = onChange
    const watchId = await invoke<number>("watch_write_access", {
      onEvent: channel,
    })
    return () => {
      void invoke<void>("unwatch_write_access", { watchId })
    }
  }

  reconnect(
    connectionId: string,
    options?: AttemptOptions,
  ): Promise<Reconnected> {
    return attempt(options?.signal, (attempt) =>
      invoke<Reconnected>("reconnect_cluster", {
        connectionId,
        attempt,
        onOutput: outputChannel(options?.onOutput),
      }),
    )
  }

  async watchUnauthorized(
    onChange: (problems: CredentialProblem[]) => void,
  ): Promise<() => void> {
    const channel = new Channel<CredentialProblem[]>()
    channel.onmessage = onChange
    const watchId = await invoke<number>("watch_unauthorized", {
      onEvent: channel,
    })
    return () => {
      void invoke<void>("unwatch_unauthorized", { watchId })
    }
  }

  async watchThrottled(
    onThrottled: (connectionId: string) => void,
  ): Promise<() => void> {
    const channel = new Channel<string>()
    channel.onmessage = onThrottled
    const watchId = await invoke<number>("watch_throttled", {
      onEvent: channel,
    })
    return () => {
      void invoke<void>("unwatch_throttled", { watchId })
    }
  }

  readObjects(
    connectionId: string,
    kind: ResourceKind,
    options: {
      namespace?: string
      labelSelector?: string
      fieldSelector?: string
      fields: readonly string[]
    },
  ): Promise<ReadOutcome<{ table: ResourceTable }>> {
    return invoke<ReadOutcome<{ table: ResourceTable }>>("read_objects", {
      connectionId,
      group: kind.group,
      version: kind.version,
      plural: kind.plural,
      namespaced: kind.namespaced,
      namespace: options.namespace ?? null,
      labelSelector: options.labelSelector ?? null,
      fieldSelector: options.fieldSelector ?? null,
      fields: options.fields,
    })
  }

  readObject(
    connectionId: string,
    target: ResourceRef,
    fields?: readonly string[],
  ): Promise<ReadOutcome<{ object: unknown }>> {
    return invoke<ReadOutcome<{ object: unknown }>>("read_object", {
      connectionId,
      target: targetArgument(target),
      fields: fields ?? null,
    })
  }

  readSchema(
    connectionId: string,
    { group, version, kind }: Pick<ResourceKind, "group" | "version" | "kind">,
  ): Promise<ReadOutcome<KindDefinitions>> {
    return invoke<ReadOutcome<KindDefinitions>>("read_schema", {
      connectionId,
      group,
      version,
      kind,
    })
  }

  fieldExamples(
    connectionId: string,
    { group, version, plural }: ResourceKind,
    namespace: string | null,
    path: readonly string[],
  ): Promise<ReadOutcome<FieldExamples>> {
    return invoke<ReadOutcome<FieldExamples>>("field_examples", {
      connectionId,
      group,
      version,
      plural,
      namespace,
      path,
    })
  }

  readSecret(
    connectionId: string,
    namespace: string,
    name: string,
  ): Promise<
    ReadOutcome<{ object: unknown; registries: readonly string[] | null }>
  > {
    return invoke("read_secret", { connectionId, namespace, name })
  }

  helmChart(
    connectionId: string,
    namespace: string,
    secret: string,
  ): Promise<ReadOutcome<HelmDecoded<HelmChart>>> {
    return invoke("helm_chart", { connectionId, namespace, secret })
  }

  helmRelease(
    connectionId: string,
    namespace: string,
    secret: string,
    reveal: boolean,
  ): Promise<ReadOutcome<HelmDecoded<HelmContent>>> {
    return invoke("helm_release", { connectionId, namespace, secret, reveal })
  }

  helmCompare(
    connectionId: string,
    namespace: string,
    from: string,
    to: string,
    reveal: boolean,
  ): Promise<ReadOutcome<HelmDecoded<HelmComparison>>> {
    return invoke("helm_compare", { connectionId, namespace, from, to, reveal })
  }

  measureContainer(
    connectionId: string,
    { namespace, pod, uid, container }: RunTarget,
    probe: Probe,
    signal: AbortSignal,
  ): Promise<RunOutcome> {
    return attempt(signal, (runId) =>
      invoke<RunOutcome>("measure_container", {
        connectionId,
        runId,
        namespace,
        pod,
        uid,
        container,
        probe,
      }),
    )
  }

  runInPod(
    connectionId: string,
    { namespace, pod, uid, container }: RunTarget,
    {
      command,
      seconds,
      batch,
    }: { command: string; seconds: number; batch?: RequestBatch },
    signal: AbortSignal,
  ): Promise<RunOutcome> {
    return attempt(signal, (runId) =>
      invoke<RunOutcome>("run_in_pod", {
        connectionId,
        runId,
        namespace,
        pod,
        uid,
        container,
        command,
        seconds,
        batch: batch ?? null,
      }),
    )
  }

  podDiskUsage(
    connectionId: string,
    node: string,
    uids: readonly string[],
  ): Promise<ReadOutcome<{ pod: unknown }>> {
    return invoke<ReadOutcome<{ pod: unknown }>>("pod_disk_usage", {
      connectionId,
      node,
      uids,
    })
  }

  kueuePendingWorkloads(
    connectionId: string,
    namespace: string,
    localQueue: string,
  ): Promise<ReadOutcome<{ items: { name: string; position: number }[] }>> {
    return invoke<ReadOutcome<{ items: { name: string; position: number }[] }>>(
      "kueue_pending_workloads",
      { connectionId, namespace, localQueue },
    )
  }

  checkSecret(
    connectionId: string,
    namespace: string,
    name: string,
    keys: readonly string[],
  ): Promise<ReadOutcome<{ missing: readonly string[] }>> {
    return invoke("check_secret", { connectionId, namespace, name, keys })
  }

  whoAmI(connectionId: string): Promise<ReadOutcome<Identity>> {
    return invoke("who_am_i", { connectionId })
  }

  ownRules(
    connectionId: string,
    namespace: string | null,
  ): Promise<ReadOutcome<OwnRules>> {
    return invoke("own_rules", { connectionId, namespace })
  }

  reviewAccess(
    connectionId: string,
    question: AccessQuestion,
    subject?: { user: string; groups: readonly string[] },
  ): Promise<ReadOutcome<AccessDecision>> {
    return invoke("review_access", {
      connectionId,
      question,
      subject: subject ?? null,
    })
  }

  summarizeCertificate(
    certificate: string,
    key: string | null,
  ): Promise<CertificateSummary> {
    return invoke<CertificateSummary>("summarize_certificate", {
      certificate,
      key,
    })
  }

  readCertificate(
    connectionId: string,
    namespace: string,
    name: string,
  ): Promise<
    ReadOutcome<{ summary: CertificateSummary | null; problem: string | null }>
  > {
    return invoke("read_certificate", { connectionId, namespace, name })
  }
}

// The shape of Rust's ResourceRef.
function targetArgument({ kind, namespace, name }: ResourceRef) {
  return {
    group: kind.group,
    version: kind.version,
    plural: kind.plural,
    namespace,
    name,
  }
}

// The shape of Rust's ChangeTarget.
function changeTargetArgument(target: ChangeTarget) {
  return {
    ...targetArgument(target),
    uid: target.uid,
    resourceVersion: target.resourceVersion ?? null,
  }
}
