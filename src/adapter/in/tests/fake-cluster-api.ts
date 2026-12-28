// The fake ports and fixtures shared by App tests. Not named .test, so vitest does not read this
// itself as a test.
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react"
import { createElement } from "react"
import { expect } from "vitest"
import { App } from "@/adapter/in/App"
import { LINES_INTERVAL_MS } from "@/adapter/in/hooks/log-follow"
import { fakeDesktopApi } from "@/adapter/in/tests/fake-desktop-api"
import type {
  ChangeTarget,
  ObjectChange,
  RequestBatch,
  Rollback,
} from "@/domain/change"
import type { ClusterContext, CredentialProblem } from "@/domain/cluster"
import type { ClusterMapData } from "@/domain/cluster-map"
import type { ContainerFolder } from "@/domain/container-folder"
import type { Operation } from "@/domain/operation"
import type { PortForward } from "@/domain/port-forward"
import { apiVersionOf, RESOURCE_KINDS } from "@/domain/resource"
import { DEFAULT_SETTINGS, type Settings } from "@/domain/settings"
import type { TemporaryPurpose } from "@/domain/temporary-pod"
import { mapPod } from "@/domain/tests/cluster-map-data"
import { READ_ONLY, type WriteAccess } from "@/domain/write-access"
import type {
  ClusterApi,
  EvidenceFiles,
  LogEvent,
  LogFile,
  LogTarget,
  TerminalEvent,
  TerminalTarget,
  TransferEvent,
  TransferTarget,
  UploadCheck,
} from "@/port/cluster-api"
import type { DesktopApi } from "@/port/desktop-api"
import type { SettingsStore } from "@/port/settings-store"

export const CONTEXTS: ClusterContext[] = [
  {
    name: "dev",
    server: "https://dev.example.com",
    current: true,
    command: null,
    definitionDigest: "definition-dev",
  },
  {
    name: "prod",
    server: "https://prod.example.com",
    current: false,
    command: "cloud-auth get-token",
    definitionDigest: "definition-prod",
  },
]

// API server version on connect
export const VERSION = { gitVersion: "v1.33.4-gke.1", major: "1", minor: "33" }

// Source of the map. shop has a Deployment web (one Pod failing) and a standalone Pod db.
// db accepts only TCP 5432 from web.
export const MAP: ClusterMapData = {
  namespaces: ["ops", "shop"].map((name) => ({
    kind: "Namespace",
    metadata: { name, uid: `ns-${name}` },
  })),
  pods: [
    ...["web-a", "web-b"].map((name) =>
      mapPod("shop", name, {
        labels: { app: "web" },
        owner: { kind: "ReplicaSet", name: "web-5d", uid: "rs-web" },
        ...(name === "web-b"
          ? { status: "CrashLoopBackOff", ready: "0/1", restarts: "4" }
          : {}),
      }),
    ),
    mapPod("shop", "db", { labels: { app: "db" } }),
    mapPod("ops", "tool"),
  ],
  workloads: [
    {
      kind: "Deployment",
      metadata: { name: "web", namespace: "shop", uid: "deploy-web" },
      spec: { replicas: 2 },
      status: { readyReplicas: 1 },
    },
    {
      kind: "ReplicaSet",
      metadata: {
        name: "web-5d",
        namespace: "shop",
        uid: "rs-web",
        ownerReferences: [
          {
            kind: "Deployment",
            name: "web",
            uid: "deploy-web",
            controller: true,
          },
        ],
      },
    },
  ],
  services: [
    {
      kind: "Service",
      metadata: { name: "web", namespace: "shop", uid: "svc-web" },
      spec: {
        selector: { app: "web" },
        type: "ClusterIP",
        ports: [{ port: 80 }],
      },
    },
  ],
  ingresses: [],
  networkPolicies: [
    {
      kind: "NetworkPolicy",
      metadata: { name: "db-ingress", namespace: "shop", uid: "np-db" },
      spec: {
        podSelector: { matchLabels: { app: "db" } },
        policyTypes: ["Ingress"],
        ingress: [
          {
            from: [{ podSelector: { matchLabels: { app: "web" } } }],
            ports: [{ port: 5432 }],
          },
        ],
      },
    },
  ],
  failed: [],
  truncated: [],
  otherPolicyApis: [],
  // The real thing sends null even on clusters without Argo CD
  argoCd: null,
}

// The settings file location and the location returned as where Reset settings moved it
export const SETTINGS_FILE = "/config/settings.json"
export const SETTINGS_BACKUP =
  "/config/settings.json.unreadable-20261212T010203Z"

// A fake port that records saved and rewritten settings. The caller can decide the load result.
export function fakeSettings(
  load: () => Promise<Settings> = async () => DEFAULT_SETTINGS,
) {
  const saved: Settings[] = []
  const resets: Settings[] = []
  const store: SettingsStore = {
    load,
    save: async (settings) => {
      saved.push(settings)
    },
    reset: async (settings) => {
      resets.push(settings)
      return SETTINGS_BACKUP
    },
    filePath: async () => SETTINGS_FILE,
  }
  return { store, saved, resets }
}

// Log lines without time
export const logLines = (...texts: string[]) =>
  texts.map((text) => ({ time: null, text }))
// Log lines appear together on the next frame after a delay, so wait until then
export const nextFrame = () =>
  act(
    () =>
      new Promise<void>((resolve) =>
        setTimeout(
          () => requestAnimationFrame(() => resolve()),
          LINES_INTERVAL_MS,
        ),
      ),
  )

// A fake port that returns a new ID per connection and records what was called
// Metrics reading for tests that do not try it
const unanswered = async () => ({
  kind: "refused" as const,
  code: null,
  error: "not answered in this test",
  retryable: false,
})

export function fakeApi() {
  const listed: string[] = []
  const disconnected: string[] = []
  const applied: { manifest: unknown; mode: string }[] = []
  // The connection ID passed to setWriteAccess and whether it is Read-only. Use accessCalls to
  // check scope and expiry too.
  const readOnlyCalls: [string, boolean][] = []
  const accessCalls: WriteAccess[] = []
  const startedLogs: string[] = []
  const stoppedLogs: string[] = []
  // The target when following started (including whether to read the previous run)
  const logTargets: LogTarget[] = []
  // emit feeds notices to the last started follow, byPod to the follow per Pod
  const logs = {
    emit: (_event: LogEvent) => {},
    byPod: new Map<string, (event: LogEvent) => void>(),
  }
  const operations = { emit: (_operations: Operation[]) => {} }
  const terminals = {
    opened: [] as TerminalTarget[],
    sent: [] as string[],
    resized: [] as { cols: number; rows: number }[],
    closed: 0,
    emit: (_event: TerminalEvent) => {},
  }
  // The bodies and purposes of temporary Pods created and unregistered ones. Replacing next lets a
  // test decide the creation result (delay, reject).
  const temporaryPods = {
    created: [] as unknown[],
    purposes: [] as TemporaryPurpose[],
    released: [] as number[],
    next: async (
      manifest: unknown,
    ): ReturnType<ClusterApi["createTemporaryPod"]> => {
      const { metadata, ...rest } = manifest as { metadata: object }
      return {
        outcome: {
          kind: "done",
          warnings: [],
          object: { ...rest, metadata: { ...metadata, uid: "uid-of-copy" } },
        },
        holdId: temporaryPods.created.length,
      }
    },
  }
  const deleted: {
    namespace: string
    name: string
    uid: string
    force: boolean
  }[] = []
  const changed: { target: ChangeTarget; change: ObjectChange }[] = []
  const evicted: { target: ChangeTarget; batch?: RequestBatch }[] = []
  const rolledBack: { target: ChangeTarget; rollback: Rollback }[] = []
  // Running port forwards. Sends the whole list to all subscribers on every change.
  const portForwards = {
    list: [] as PortForward[],
    listeners: new Set<(forwards: PortForward[]) => void>(),
    // Number of times watchPortForwards was called
    watches: 0,
    started: [] as unknown[][],
    stopped: [] as number[],
    set(list: PortForward[]) {
      portForwards.list = list
      for (const listener of portForwards.listeners) listener(list)
    },
  }
  // File transfers. What is chosen in dialogs is decided by picked of fakeDesktopApi.
  const transfers = {
    // The arguments (target, sources, destination) of the destination check before sending, and the
    // result returned. Tests can change the result.
    checks: [] as unknown[][],
    // Listed folders (target, path) and the content returned. Tests can change the content.
    folders: [] as unknown[][],
    folder: (_path: string): ContainerFolder => ({ kind: "noLs" }),
    check: { checked: true, existing: [] } as UploadCheck,
    uploads: [] as unknown[][],
    downloads: [] as unknown[][],
    evidence: [] as {
      files: EvidenceFiles
      destination: string
      name: string
    }[],
    saves: [] as {
      sources: readonly LogFile[]
      previous: boolean
      destination: string
      name: string
    }[],
    cancelled: 0,
    // When false, no end is sent even on cancel, to check the screen until the end arrives
    endOnCancel: true,
    emit: (_event: TransferEvent) => {},
  }
  const startTransfer = async (onEvent: (event: TransferEvent) => void) => {
    transfers.emit = onEvent
    // As in Rust, canceling notifies a canceled end
    return () => {
      transfers.cancelled += 1
      if (transfers.endOnCancel) onEvent({ kind: "cancelled" })
    }
  }
  // Writable scope and expiry per connection. As in Rust, sends the whole table to all subscribers
  // when a connection is added, closed or changed.
  const readOnly = {
    states: {} as Record<string, WriteAccess>,
    listeners: new Set<(states: Record<string, WriteAccess>) => void>(),
    set(states: Record<string, WriteAccess>) {
      readOnly.states = states
      for (const listener of readOnly.listeners) listener(states)
    },
  }
  // Connections whose credentials do not work and the reasons. As in Rust, sends the whole list to
  // all subscribers on every change.
  const unauthorized = {
    problems: [] as CredentialProblem[],
    listeners: new Set<(problems: CredentialProblem[]) => void>(),
    set(problems: CredentialProblem[]) {
      unauthorized.problems = problems
      for (const listener of unauthorized.listeners) listener(problems)
    },
    // Removes that connection from the list
    clear(connectionId: string) {
      const rest = unauthorized.problems.filter(
        (problem) => problem.connectionId !== connectionId,
      )
      if (rest.length < unauthorized.problems.length) unauthorized.set(rest)
    },
  }
  // Connection IDs passed to reconnect. Replacing next lets a test decide the reconnect result
  // (delay, fail).
  const reconnects = {
    calls: [] as string[],
    next: (_connectionId: string): Promise<void> => Promise.resolve(),
  }
  let connections = 0
  const api: ClusterApi = {
    listContexts: async () => ({
      contexts: CONTEXTS,
      missing: null,
      skipped: [],
    }),
    // Marks are not checked. Paths that check marks are verified by replacing this per test.
    listRestoredContexts: async () => ({
      kind: "listed",
      list: { contexts: CONTEXTS, missing: null, skipped: [] },
    }),
    listFolderContexts: async () => ({
      kind: "listed",
      folder: { files: [], failed: [], others: 0, unchecked: 0, seal: null },
    }),
    listAwsProfiles: async () => [],
    connect: async (_source, context) => {
      connections += 1
      const id = `c${connections}`
      // As in Rust, a new connection always starts readonly
      readOnly.set({ ...readOnly.states, [id]: READ_ONLY })
      // By default, a kubeconfig with no namespace in the context.
      // The API server URL comes from the re-read kubeconfig (here the same as the candidate), as
      // in Rust.
      return {
        kind: "connected",
        connection: {
          id,
          context,
          server:
            CONTEXTS.find((candidate) => candidate.name === context)?.server ??
            "https://unknown.example.com",
          namespace: null,
          version: VERSION,
        },
      }
    },
    disconnect: async (id) => {
      disconnected.push(id)
      if (id in readOnly.states) {
        const { [id]: _, ...rest } = readOnly.states
        readOnly.set(rest)
      }
      unauthorized.clear(id)
    },
    listPage: async () => {
      throw "listPage is not faked"
    },
    // The fake lists return no cursor, so it is not called
    watchResources: async () => {
      throw "watchResources is not faked"
    },
    listResources: async (
      connectionId,
      kind,
      fieldSelector,
      labelSelector,
      namespace,
    ) => {
      // Lists read within a namespace are recorded with the namespace before the kind
      const scope = namespace ? `${namespace}/` : ""
      // A label-filtered Pod list is the owned Pods
      if (kind.kind === "Pod" && labelSelector) {
        listed.push(
          `${connectionId}:${scope}${kind.plural}?${[fieldSelector, labelSelector].filter(Boolean).join("&")}`,
        )
        return {
          columns: ["Namespace", "Name"],
          rows: ["web-1", "web-2"].map((name) => ({
            key: name,
            name,
            namespace: "kube-system",
            cells: ["kube-system", name],
          })),
          truncated: false,
        }
      }
      if (fieldSelector) {
        // Record after matching, so that filters with no decided response are not logged
        const record = () =>
          listed.push(`${connectionId}:${scope}${kind.plural}?${fieldSelector}`)
        // A list filtered by namespace returns that namespace's rows regardless of kind
        const scoped = /^metadata\.namespace=(.+)$/.exec(fieldSelector)
        if (scoped) {
          record()
          return {
            columns: ["Namespace", "Name"],
            rows: [
              {
                key: `${kind.plural}-1`,
                name: `${kind.plural}-1`,
                namespace: scoped[1],
                cells: [scoped[1], `${kind.plural}-1`],
              },
            ],
            truncated: false,
          }
        }
        // Pods placed on that Node. Read from all namespaces.
        if (
          kind.kind === "Pod" &&
          !namespace &&
          fieldSelector.startsWith("spec.nodeName=")
        ) {
          record()
          return {
            columns: ["Namespace", "Name"],
            rows: [
              {
                key: "coredns-1",
                name: "coredns-1",
                namespace: "kube-system",
                cells: ["kube-system", "coredns-1"],
              },
            ],
            truncated: false,
          }
        }
        // The event list of the target
        if (
          kind.kind === "Event" &&
          (fieldSelector.startsWith("involvedObject.uid=") ||
            fieldSelector.startsWith("involvedObject.kind=Node,"))
        ) {
          record()
          return {
            columns: ["Reason", "Message"],
            rows: [
              {
                key: "e1",
                name: "e1",
                namespace: "kube-system",
                cells: ["Started", "Started container app"],
              },
            ],
            truncated: false,
          }
        }
      }
      // A filter with no decided response fails instead of returning another filter's rows, so one
      // notices it should be added to the fake port
      if (fieldSelector || labelSelector) {
        throw new Error(
          `fakeApi has no response for ${kind.kind}?${[fieldSelector, labelSelector].filter(Boolean).join("&")}`,
        )
      }
      listed.push(`${connectionId}:${scope}${kind.plural}`)
      if (kind.plural === "namespaces") {
        return {
          columns: ["Name", "Status"],
          rows: ["default", "kube-system"].map((name) => ({
            key: name,
            name,
            namespace: null,
            cells: [name, "Active"],
          })),
          truncated: false,
        }
      }
      const name = `${kind.plural}-1`
      // A list read on a namespace URL returns that namespace's rows
      const rowNamespace = namespace ?? "kube-system"
      return {
        columns: ["Namespace", "Name"],
        rows: [
          {
            key: "u1",
            name,
            namespace: rowNamespace,
            cells: [rowNamespace, name],
            // In reality resources is attached only on Pod lists
            ...(kind.kind === "Pod"
              ? {
                  resources: {
                    cpuRequest: 500,
                    cpuLimit: 1000,
                    memoryRequest: null,
                    memoryLimit: null,
                  },
                }
              : {}),
          },
        ],
        truncated: false,
      }
    },
    // By default, a cluster without Argo CD
    listApiResources: async () => null,
    hasSubresource: async () => true,
    // By default, a cluster with only the fixed kinds (no CRDs and no built-in kinds missing from
    // the fixed list)
    listKinds: async () => ({
      kinds: RESOURCE_KINDS.map((kind) => ({
        group: kind.group,
        version: kind.version,
        plural: kind.plural,
        kind: kind.kind,
        namespaced: kind.namespaced,
        shortNames: [...(kind.shortNames ?? [])],
      })),
      failed: [],
    }),
    // Records as when Namespaces are read by list, and returns the same names
    listNamespaces: async (connectionId) => {
      listed.push(`${connectionId}:namespaces`)
      return {
        kind: "listed",
        names: ["default", "kube-system"],
        truncated: false,
      }
    },
    podMetrics: async (_connectionId, namespace) => ({
      pods: [
        {
          namespace: namespace ?? "kube-system",
          name: "pods-1",
          cpu: 250,
          memory: 128 * 1024 * 1024,
        },
      ],
      usageError: null,
      retryable: true,
    }),
    podResourceUsage: async () => {
      const mebibyte = 1024 * 1024
      const entry = {
        cpuRequest: 100,
        cpuLimit: 500,
        memoryRequest: 64 * mebibyte,
        memoryLimit: null,
        cpu: 250,
        memory: 128 * mebibyte,
      }
      return {
        containers: [{ name: "app", sidecar: false, ...entry }],
        total: entry,
        usageError: null,
        retryable: true,
      }
    },
    createTemporaryPod: async (_connectionId, purpose, manifest) => {
      temporaryPods.created.push(manifest)
      temporaryPods.purposes.push(purpose)
      return temporaryPods.next(manifest)
    },
    releaseTemporaryPod: async (_connectionId, holdId) => {
      temporaryPods.released.push(holdId)
    },
    openTerminal: async (_connectionId, target, onEvent) => {
      terminals.opened.push(target)
      terminals.emit = onEvent
      return {
        send: (data) => {
          terminals.sent.push(data)
        },
        resize: (cols, rows) => {
          terminals.resized.push({ cols, rows })
        },
        close: () => {
          terminals.closed += 1
        },
      }
    },
    clusterMap: async () => MAP,
    waitForDone: async () => () => {},
    watchCluster: async () => () => {},
    getResource: async (_connectionId, target) => ({
      apiVersion: apiVersionOf(target.kind),
      kind: target.kind.kind,
      metadata: {
        name: target.name,
        namespace: target.namespace,
        // A value different from the list row key, to verify that the event filter uses the uid of
        // the body
        uid: "uid-of-body",
        resourceVersion: "7",
        managedFields: [{ manager: "kubectl" }],
      },
      // Other than Pod and Deployment, use a minimal spec and status independent of the body shape
      ...(target.kind.kind === "Deployment"
        ? {
            spec: {
              selector: { matchLabels: { app: "web" } },
              template: {
                spec: { containers: [{ name: "app", image: "nginx:latest" }] },
              },
            },
            status: { phase: "Running" },
          }
        : target.kind.kind === "Pod"
          ? {
              spec: {
                containers: [
                  {
                    name: "app",
                    image: "nginx:latest",
                    // UDP ports cannot be forwarded, so they are not listed
                    ports: [
                      { name: "http", containerPort: 8080 },
                      { name: "dns", containerPort: 53, protocol: "UDP" },
                    ],
                  },
                ],
              },
              status: {
                phase: "Running",
                conditions: [{ type: "Ready", status: "True" }],
              },
            }
          : target.kind.kind === "Lease"
            ? { spec: { renewTime: "2026-12-06T10:00:00.000000Z" } }
            : { spec: {}, status: {} }),
    }),
    applyManifest: async (_connectionId, manifest, mode, dryRun) => {
      // A check-only request returns it at the sent version without saving
      if (dryRun) return { kind: "done", warnings: [], object: manifest }
      applied.push({ manifest, mode })
      const saved = manifest as { metadata: Record<string, unknown> }
      return {
        kind: "done",
        warnings: [],
        object: {
          ...saved,
          metadata: { ...saved.metadata, resourceVersion: "8" },
        },
      }
    },
    streamLogs: async (_connectionId, target, onEvent) => {
      startedLogs.push(target.pod)
      logTargets.push(target)
      logs.emit = onEvent
      logs.byPod.set(target.pod, onEvent)
      return () => {
        stoppedLogs.push(target.pod)
      }
    },
    setWriteAccess: async (connectionId, value) => {
      readOnlyCalls.push([connectionId, value.kind === "readOnly"])
      accessCalls.push(value)
      // As in Rust, reject a connection not in the table
      if (!(connectionId in readOnly.states))
        throw "connection not found; reopen the tab"
      readOnly.set({ ...readOnly.states, [connectionId]: value })
    },
    watchWriteAccess: async (onChange) => {
      readOnly.listeners.add(onChange)
      onChange(readOnly.states)
      return () => {
        readOnly.listeners.delete(onChange)
      }
    },
    reconnect: async (connectionId) => {
      reconnects.calls.push(connectionId)
      // As in Rust, reject a connection not in the table
      if (!(connectionId in readOnly.states))
        throw "connection not found; reopen the tab"
      await reconnects.next(connectionId)
      // The mark of the replaced Client is cleared, so as in Rust, remove it from the list and send
      unauthorized.clear(connectionId)
      return { certificate: null, version: VERSION }
    },
    waitUntilReachable: async () => ({ kind: "reached" }),
    watchUnauthorized: async (onChange) => {
      unauthorized.listeners.add(onChange)
      onChange(unauthorized.problems)
      return () => {
        unauthorized.listeners.delete(onChange)
      }
    },
    // Bundles that use the field-picking read path in App tests replace it with the response they
    // need
    readObjects: async () => ({
      kind: "refused",
      code: 404,
      error: "not found",
      retryable: false,
    }),
    // Left unanswered. A screen without a definition shows neither explanation nor checks.
    readSchema: () => new Promise(() => {}),
    fieldExamples: async () => ({
      kind: "read",
      readAt: 0,
      values: [],
      more: 0,
      withheld: 0,
      long: 0,
      read: 0,
      truncated: false,
      incomplete: null,
      namespace: null,
    }),
    readObject: async () => ({
      kind: "refused",
      code: 404,
      error: "not found",
      retryable: false,
    }),
    checkSecret: async () => ({
      kind: "refused",
      code: 404,
      error: "not found",
      retryable: false,
    }),
    helmChart: async () => ({
      kind: "refused",
      code: 404,
      error: "not found",
      retryable: false,
    }),
    helmRelease: async () => ({
      kind: "refused",
      code: 404,
      error: "not found",
      retryable: false,
    }),
    helmCompare: async () => ({
      kind: "refused",
      code: 404,
      error: "not found",
      retryable: false,
    }),
    readSecret: async () => ({
      kind: "refused",
      code: 404,
      error: "not found",
      retryable: false,
    }),
    podAppMetrics: unanswered,
    prometheusRange: unanswered,
    gpuUsage: unanswered,
    testConnection: async () => ({
      kind: "notStarted" as const,
      code: null,
      error: "",
      noShell: false,
    }),
    testRoute: async () => ({ kind: "unreachable" as const }),
    createRelay: async () => ({
      outcome: { kind: "unanswered" as const, error: "" },
      holdId: null,
    }),
    measureContainer: async () => ({
      kind: "finished",
      readAt: 0,
      exitCode: 0,
      stdout: "",
      stderr: "",
      truncated: false,
    }),
    runInPod: async () => ({
      kind: "finished",
      readAt: 0,
      exitCode: 0,
      stdout: "",
      stderr: "",
      truncated: false,
    }),
    podDiskUsage: async () => ({
      kind: "read",
      readAt: 0,
      pod: null,
    }),
    kueuePendingWorkloads: async () => ({
      kind: "refused",
      code: 404,
      error: "not found",
      retryable: false,
    }),
    // A user who can do anything. Tests checking permissions replace the response.
    whoAmI: async () => ({
      kind: "read",
      readAt: 0,
      supported: true,
      username: "alice",
      uid: "",
      groups: ["dev", "system:authenticated"],
      extra: {},
    }),
    ownRules: async () => ({
      kind: "read",
      readAt: Date.now(),
      rules: [
        { verbs: ["*"], apiGroups: ["*"], resources: ["*"], resourceNames: [] },
      ],
      incomplete: false,
    }),
    reviewAccess: async () => ({
      kind: "read",
      readAt: 0,
      allowed: true,
      reason: "",
      evaluationError: "",
    }),
    summarizeCertificate: async () => {
      throw "The certificate is not valid PEM"
    },
    readCertificate: async () => ({
      kind: "refused",
      code: 404,
      error: "not found",
      retryable: false,
    }),
    watchOperations: async (onOperations) => {
      operations.emit = onOperations
      return () => {}
    },
    deleteObject: async (_connectionId, target, deletion) => {
      deleted.push({
        namespace: target.namespace ?? "",
        name: target.name,
        uid: target.uid,
        force: deletion.gracePeriodSeconds === 0,
      })
      return { kind: "done", object: null, warnings: [] }
    },
    evictPod: async (_connectionId, target, batch) => {
      evicted.push({ target, batch })
      return { kind: "done", object: {}, warnings: [] }
    },
    rollBack: async (_connectionId, target, rollback) => {
      rolledBack.push({ target, rollback })
      return { kind: "done", object: null, warnings: [] }
    },
    changeObject: async (_connectionId, target, change) => {
      changed.push({ target, change })
      return { kind: "done", object: {}, warnings: [] }
    },
    watchThrottled: async () => () => {},
    startMcpServer: async () => ({
      id: 1,
      url: "http://127.0.0.1:49200/mcp",
      token: "mark-token",
    }),
    stopMcpServer: async () => {},
    startPortForward: async (connectionId, request) => {
      portForwards.started.push([connectionId, request])
      const { namespace, target, port, localPort } = request
      const forward: PortForward = {
        id: portForwards.started.length,
        connectionId,
        namespace,
        target,
        // For Services and workloads, pretend one Pod was chosen
        pod: target.kind === "/Pod" ? target.name : `${target.name}-0`,
        port,
        // When asked to choose a free port, pretend 49152 was chosen
        localPort: localPort ?? 49152,
        tcpConnections: 0,
        error: null,
        failures: 0,
        lastFailure: null,
      }
      portForwards.set([...portForwards.list, forward])
      return { kind: "started", forward }
    },
    stopPortForward: async (forwardId) => {
      // As in a round trip with Rust, deliver the list after the press handling finishes.
      // Delivering within the same handling removes the pressed button before the focus move is
      // seen, and the Popover mistakes it for moving outside and closes.
      await Promise.resolve()
      portForwards.stopped.push(forwardId)
      portForwards.set(
        portForwards.list.filter((forward) => forward.id !== forwardId),
      )
    },
    watchPortForwards: async (onForwards) => {
      portForwards.watches += 1
      portForwards.listeners.add(onForwards)
      onForwards(portForwards.list)
      return () => {
        portForwards.listeners.delete(onForwards)
      }
    },
    checkUpload: async (
      _connectionId,
      target: TransferTarget,
      sources,
      destination,
    ) => {
      transfers.checks.push([target, sources, destination])
      return transfers.check
    },
    uploadToPod: (
      _connectionId,
      target: TransferTarget,
      sources,
      destination,
      owner,
      onEvent,
    ) => {
      transfers.uploads.push([target, sources, destination, owner])
      return startTransfer(onEvent)
    },
    listContainerFolder: async (_connectionId, target, path) => {
      transfers.folders.push([target, path])
      return transfers.folder(path)
    },
    downloadFromPod: (
      _connectionId,
      target: TransferTarget,
      source,
      destination,
      onEvent,
    ) => {
      transfers.downloads.push([target, source, destination])
      return startTransfer(onEvent)
    },
    saveLogs: (
      _connectionId,
      sources,
      previous,
      destination,
      name,
      onEvent,
    ) => {
      transfers.saves.push({ sources, previous, destination, name })
      return startTransfer(onEvent)
    },
    readLogTail: async (_connectionId, { container }) => `${container} log\n`,
    saveEvidence: (_connectionId, files, destination, name, onEvent) => {
      transfers.evidence.push({ files, destination, name })
      return startTransfer(onEvent)
    },
  }
  return {
    api,
    operations,
    listed,
    disconnected,
    applied,
    readOnly,
    readOnlyCalls,
    accessCalls,
    unauthorized,
    reconnects,
    startedLogs,
    stoppedLogs,
    logTargets,
    logs,
    terminals,
    temporaryPods,
    deleted,
    changed,
    evicted,
    rolledBack,
    portForwards,
    transfers,
  }
}

// Opens a cluster and advances until the Pods list appears.
// Tests checking OS features pass the desktop of fakeDesktopApi().
// A new tab opens Read-only, so by default make it Writable with the tab's button and wait until
// the delivered table switches it (there is nothing to close, so no question is asked). Tests
// starting Read-only pass writable: false.
// Makes a cluster where your own permissions allow only reading.
export const canOnlyRead = (api: ClusterApi) => {
  api.ownRules = async () => ({
    kind: "read",
    readAt: Date.now(),
    incomplete: false,
    rules: [
      {
        verbs: ["get", "list"],
        apiGroups: ["*"],
        resources: ["*"],
        resourceNames: [],
      },
    ],
  })
}

export async function openCluster(
  api: ClusterApi,
  store: SettingsStore = fakeSettings().store,
  desktop: DesktopApi = fakeDesktopApi().desktop,
  { writable = true }: { writable?: boolean } = {},
) {
  render(createElement(App, { api, desktop, settingsStore: store }))
  await screen.findByDisplayValue("dev")
  fireEvent.click(screen.getByRole("button", { name: "Connect" }))
  await screen.findByRole("cell", { name: "pods-1" })
  if (!writable) return
  // It cannot be made Writable until settings are read
  const toggle = await screen.findByRole("button", { name: "Read-only" })
  await waitFor(() =>
    expect(toggle.getAttribute("aria-disabled")).not.toBe("true"),
  )
  fireEvent.click(toggle)
  await screen.findByRole("button", { name: "Writable" })
}

export const last = <T>(values: T[]) => values[values.length - 1]

export const manifestText = () =>
  screen.getByRole<HTMLTextAreaElement>("textbox", { name: "Manifest" }).value

// Chooses an operation from the detail pane's Actions menu. The operation runs after the menu
// finishes closing, so wait until then.
// Returns the button that was opened (where focus returns after the operation).
export async function chooseAction(name: string) {
  const trigger = screen.getByRole("button", { name: "Actions" })
  trigger.focus()
  fireEvent.click(trigger)
  fireEvent.click(await screen.findByRole("menuitem", { name }))
  await waitFor(() => expect(screen.queryByRole("menu")).toBeNull())
  await act(async () => {})
  return trigger
}

export async function openPod() {
  fireEvent.click(screen.getByRole("cell", { name: "pods-1" }))
  await screen.findByText("Running")
}

// Checks the edited body and presses Save on the review screen
export async function reviewAndSave() {
  fireEvent.click(screen.getByRole("button", { name: "Review and save" }))
  fireEvent.click(await screen.findByRole("button", { name: "Save" }))
}
