// The records of operations the backend performed (Operation Log). Same shape as operations.rs in
// Rust.
import { mayHaveApplied, type Purpose } from "@/domain/change"
import { plural } from "@/domain/plural"
import { redactText } from "@/domain/redact"
import { markdownText } from "@/domain/table-text"

// http is an HTTP request this app sends to something other than the cluster API (route testing).
// web is a request to something other than a cluster (update check).
export type OperationKind = "api" | "file" | "command" | "http" | "web"

// What operation on what an API request is. Rust decides it by the rule the API server uses for
// authorization (RequestInfo).
export interface RequestInfo {
  // get, list, watch, create, update, patch, delete, deletecollection
  verb: string
  // core is empty.
  group: string
  version: string
  // Plural form.
  resource: string
  // Null for requests on a Namespace itself.
  namespace: string | null
  // Null for lists.
  name: string | null
  subresource: string | null
}

export interface Operation {
  id: number
  kind: OperationKind
  // The context name of the connection. Null for operations unrelated to a cluster (settings file)
  // and for operations that read or write local files during transfers (the API requests of
  // transfers have it).
  context: string | null
  // ID of the connection that sent the request. Tells apart two connections with the same context.
  // Null if not an API request.
  connectionId: string | null
  // What the API request is for. Null for ordinary reads and non-API operations.
  purpose: Purpose | null
  // The target of the API request. Null if not a kind URL (such as /version).
  request: RequestInfo | null
  // The mark of bulk requests. index is the order sent within them (from 1). Null for single ones.
  batch: { id: string; label: string; index: number } | null
  // The method (GET and so on) for API, read or write for files, run for commands. A run record
  // wraps the whole process of building the Client, so its error also includes failures of the
  // Client preparation done after the command (such as loading certificates).
  action: string
  // The URL for API, the path for files, the command line for commands.
  target: string
  // When it started (UNIX time in milliseconds).
  startedAt: number
  // Time taken. For API, until the response body is read. Null if not finished. Requests upgraded
  // to WebSocket (101: terminal, port forwarding, file transfer) end at the upgrade. Later traffic
  // is not recorded, so even while the connection continues, this is the time until the upgrade.
  durationMs: number | null
  // Status code of the API response. Null before the response arrives.
  status: number | null
  // The Audit-ID of the response. Used to find the same line in the cluster audit log. Null if not
  // in the response or no response arrived.
  auditId: string | null
  // When the API server responded (the response Date, UNIX time in milliseconds, to the second).
  // Null if absent or unreadable.
  answeredAt: number | null
  // Size of the received response body (bytes). Null if not finished. 0 for requests upgraded to
  // WebSocket.
  bytes: number | null
  // Why it failed. cancelled when canceled without waiting for a response. A sentence saying so
  // when cut off by timeout before the response arrived. closed before the end of the response when
  // cut off while reading the body, whether by timeout or cancellation. Cancellation versus failure
  // is distinguished by cancelled, not by this text.
  error: string | null
  // Whether the operation was canceled (such as when the screen was closed). Rust, which knows the
  // reason, decides. A timeout is not a cancellation.
  cancelled: boolean
  // Whether the request is known to have failed before being sent (the command to refresh the token
  // failed).
  unsent: boolean
  // For a status code the caller expected, the sentence saying so (such as already gone for a 404
  // on a Pod that had disappeared). Not a failure even with a status of 400 or above.
  expected: string | null
  // API server warnings attached to the response (deprecated fields, Pod Security, admission
  // notices and so on).
  warnings: string[]
  // Endless requests (log following, watch). Requests upgraded to WebSocket end at the upgrade, so
  // they are not included.
  stream: boolean
}

// Number kept on screen. Counted per shelf (shelfOf), the same number as the backend keeps. The
// rules match Rust's operations.rs. If they differed, the rows remaining on screen and in the
// backend would differ.
export const MAX_OPERATIONS = 1000
export const MAX_CHANGES = 200
export const MAX_FAILED_READS = 200
export const MAX_BATCHED = 500
export const MAX_FORWARDED = 500
export const MAX_MCP_READS = 500

// The shelf a record is kept on.
// change is change requests and the exec and attach the user starts (Shell, Attach, Debug, Upload,
// Download). exec and attach are GET, but the user wants to check them later, so they stay on the
// same shelf as change requests. Checks that change nothing (dry-run and permission queries) are
// not included even when sent with a change method.
// failedRead is reads that ended with 400 or above. Expected ones (expected) are not included.
// batch is requests grouped into one row. One action can produce hundreds, so they are separate so
// as not to push out the change and failure shelves.
// forward is requests sent inside port forwarding. They keep increasing with every TCP connection,
// so they are separate even from the shelf of grouped user changes.
// mcp is reads through the MCP server. The other side's tool sends them continuously, so they are
// separate so as not to push out the shelves of user operations.
// other is the rest. Files and commands go here too.
export type OperationShelf =
  | "change"
  | "failedRead"
  | "batch"
  | "forward"
  | "mcp"
  | "other"

const SHELF_LIMITS: Record<OperationShelf, number> = {
  change: MAX_CHANGES,
  failedRead: MAX_FAILED_READS,
  batch: MAX_BATCHED,
  forward: MAX_FORWARDED,
  mcp: MAX_MCP_READS,
  other: MAX_OPERATIONS,
}

// Same rule as shelf in Rust's operations.rs.
export function shelfOf(operation: Operation): OperationShelf {
  if (operation.kind !== "api") return "other"
  if (operation.purpose === "portForward") return "forward"
  if (operation.purpose === "mcp") return "mcp"
  if (operation.batch !== null) return "batch"
  if (isWrite(operation)) return isChange(operation) ? "change" : "other"
  return operation.status !== null &&
    operation.status >= 400 &&
    operation.expected === null
    ? "failedRead"
    : "other"
}

// A folder listing is exec, but changes nothing and is sent on every navigation, so it is treated
// as a read.
const isWrite = ({ action, target, purpose }: Operation) =>
  action !== "GET" || (runsInPod(target) && purpose !== "browse")

// Whether the request changes the cluster or runs a command in a container. Checks that change
// nothing are not included. Decided by the request itself, not the shelf, so bulk deletions are
// included.
export const isChange = (operation: Operation): boolean =>
  operation.kind === "api" &&
  isWrite(operation) &&
  operation.purpose !== "dryRun" &&
  operation.purpose !== "review"

// Whether the change may or may not have been done: no response arrived (timeout, disconnection,
// cancellation), or the status code can be returned after a write was done. Commands in containers
// are not included, since the Operation Log only knows up to whether it connected.
export function changeUncertain(operation: Operation): boolean {
  if (!isChange(operation) || runsInPod(operation.target)) return false
  if (operation.status !== null) return mayHaveApplied(operation.status)
  return operation.error !== null && !operation.unsent
}

// Whether it is the URL of an exec or attach request: the path before ? ends in /pods/{name}/exec
// or /pods/{name}/attach. Same rule as runs_in_pod in Rust's operations.rs.
function runsInPod(target: string): boolean {
  const [path] = target.split("?")
  return /\/pods\/[^/]+\/(exec|attach)$/.test(path)
}

export type OperationState = "running" | "ok" | "failed" | "cancelled"

export function operationState(operation: Operation): OperationState {
  if (operation.cancelled) return "cancelled"
  if (operation.error !== null) return "failed"
  if (
    operation.status !== null &&
    operation.status >= 400 &&
    operation.expected === null
  )
    return "failed"
  return operation.durationMs === null ? "running" : "ok"
}

// Adds arriving records to the current list. The same ID is replaced by the newer one. Ordered
// oldest first, and per shelf (shelfOf) the oldest beyond the limit are dropped. On the batch
// shelf, successfully finished ones are dropped first, so that which one failed can be checked
// later. The forward shelf does not distinguish (requests continue without end, so it would fill
// with old failures even after recovery).
export function mergeOperations(
  current: Operation[],
  incoming: Operation[],
): Operation[] {
  const byId = new Map(current.map((operation) => [operation.id, operation]))
  for (const operation of incoming) byId.set(operation.id, operation)
  const all = [...byId.values()].sort((a, b) => a.id - b.id)
  const batched = all.filter((operation) => shelfOf(operation) === "batch")
  const dropped = new Set<Operation>()
  while (batched.length > SHELF_LIMITS.batch) {
    const settled = batched.findIndex(
      (operation) => operationState(operation) === "ok",
    )
    dropped.add(batched.splice(Math.max(0, settled), 1)[0])
  }
  const sorted = all.filter((operation) => !dropped.has(operation))
  // Counts from the newest and drops what exceeds the shelf limit.
  const left = { ...SHELF_LIMITS }
  return sorted
    .reverse()
    .filter((operation) => left[shelfOf(operation)]-- > 0)
    .reverse()
}

// Number of unfinished operations. Requests that only end when stopped (log following) are not
// counted.
export function runningCount(operations: Operation[]): number {
  return operations.filter(
    (operation) => !operation.stream && operationState(operation) === "running",
  ).length
}

// Makes a URL readable, turning forms like %3D back into the original characters.
export function readableTarget(target: string): string {
  try {
    return decodeURIComponent(target)
  } catch {
    return target
  }
}

export function formatDuration(durationMs: number | null): string {
  if (durationMs === null) return ""
  if (durationMs < 1000) return `${durationMs} ms`
  return `${(durationMs / 1000).toFixed(1)} s`
}

// The text in the result column: status code, failure reason, or running. Check-only requests are
// written as dry run so they can be told apart from real saves. It does not write that nothing was
// saved (whether an extension API server unaware of dryRun saved it cannot be known from the status
// code).
export function operationResult(operation: Operation): string {
  const result = plainResult(operation)
  // Rust writes the same thing in the timeout sentence.
  return changeUncertain(operation) && !result.includes(MAY_HAVE_APPLIED)
    ? // the reason is long and gets cut off in the table column, so it goes first
      `May have been applied: ${result}`
    : result
}

// Words also in Rust's WRITE_TIMEOUT_NOTE.
const MAY_HAVE_APPLIED = "may have been applied"

function plainResult(operation: Operation): string {
  const state = operationState(operation)
  if (operation.error !== null) return operation.error
  if (operation.status !== null) {
    if (state !== "running") {
      return [
        [
          operation.status,
          ...(operation.purpose === "dryRun" ? ["dry run"] : []),
          ...(operation.expected === null ? [] : [operation.expected]),
        ].join(" "),
        ...(operation.warnings.length === 0
          ? []
          : [plural(operation.warnings.length, "warning")]),
      ].join(", ")
    }
    return `${operation.status}, ${operation.stream ? "streaming" : "receiving"}`
  }
  if (state === "running") return "running"
  return operation.expected ?? "ok"
}

const PURPOSE_NAMES: Record<Exclude<Purpose, "portForward">, string> = {
  save: "Save",
  create: "Create",
  dryRun: "Dry run",
  delete: "Delete",
  kill: "Kill",
  patch: "Patch",
  evict: "Evict",
  exec: "Exec",
  run: "Run command",
  shell: "Shell",
  attach: "Attach",
  debug: "Debug",
  upload: "Upload",
  download: "Download",
  browse: "Browse folder",
  review: "Access check",
  mcp: "MCP read",
}

// What was done. Tells apart Delete and Kill, which are the same DELETE. Reads stay as the method.
// Reads inside forwarding also stay as the method, since the grouped row shows it is forwarding.
export const actionText = ({ purpose, action }: Operation): string =>
  purpose === null || purpose === "portForward"
    ? action
    : PURPOSE_NAMES[purpose]

// The target of the request. The kind name (kind) is not in the URL, so it is written in plural.
export function requestText(request: RequestInfo): string {
  const { resource, group, namespace, name, subresource } = request
  const kind = group ? `${resource}.${group}` : resource
  const path = [namespace, name].filter(Boolean).join("/")
  return [
    kind,
    name === null && namespace !== null ? `in ${namespace}` : path,
    subresource && `(${subresource})`,
  ]
    .filter(Boolean)
    .join(" ")
}

export type OperationFilter = "all" | "changes" | "failed"

// A cluster to filter records by. If connectionId is null, it is the context of only records
// without a connection ID (such as failed connections).
export interface OperationCluster {
  connectionId: string | null
  context: string
}

const inCluster = (operation: Operation, cluster: OperationCluster) =>
  // kubeconfig loads and commands without a connection ID are decided by context name.
  operation.connectionId === null
    ? operation.context === cluster.context
    : operation.connectionId === cluster.connectionId

const passes = (operation: Operation, filter: OperationFilter) =>
  filter === "all" ||
  (filter === "changes"
    ? isChange(operation)
    : operationState(operation) === "failed")

// Clusters in the records, newest appearing first.
export function clustersOf(
  operations: readonly Operation[],
): OperationCluster[] {
  const byKey = new Map<string, OperationCluster>()
  const connected = new Set<string>()
  for (const { connectionId, context } of operations) {
    if (context === null || connectionId === null) continue
    connected.add(context)
    byKey.set(clusterKey({ connectionId, context }), { connectionId, context })
  }
  for (const { connectionId, context } of operations) {
    if (context === null || connectionId !== null || connected.has(context))
      continue
    byKey.set(clusterKey({ connectionId, context }), { connectionId, context })
  }
  return [...byKey.values()]
}

export const clusterKey = ({
  connectionId,
  context,
}: OperationCluster): string => JSON.stringify([connectionId, context])

// One row of the table. Bulk requests become one heading row (batch), with the inner requests
// listed only when expanded.
export type LogRow =
  | { kind: "operation"; key: string; operation: Operation; inside: boolean }
  | {
      kind: "batch"
      key: string
      batchId: string
      label: string
      // Remaining inner requests, newest first.
      kept: readonly Operation[]
      // Those matching the filter.
      shown: readonly Operation[]
      // Number sent, including those dropped by the limit.
      sent: number
      open: boolean
    }

// Rows newest first. A group is placed at the position of its newest request.
export function logRows(
  operations: readonly Operation[],
  {
    filter,
    cluster,
    open,
  }: {
    filter: OperationFilter
    // null means all.
    cluster: OperationCluster | null
    // IDs of expanded groups.
    open: ReadonlySet<string>
  },
): LogRow[] {
  const kept = new Map<string, Operation[]>()
  for (const operation of operations) {
    if (operation.batch === null) continue
    const same = kept.get(operation.batch.id)
    if (same) same.unshift(operation)
    else kept.set(operation.batch.id, [operation])
  }
  const rows: LogRow[] = []
  const done = new Set<string>()
  const row = (operation: Operation, inside: boolean): LogRow => ({
    kind: "operation",
    key: String(operation.id),
    operation,
    inside,
  })
  const visible = (operation: Operation) =>
    passes(operation, filter) &&
    (cluster === null || inCluster(operation, cluster))
  for (let at = operations.length - 1; at >= 0; at--) {
    const operation = operations[at]
    if (operation.batch === null) {
      if (visible(operation)) rows.push(row(operation, false))
      continue
    }
    const { id, label } = operation.batch
    if (done.has(id)) continue
    done.add(id)
    const all = kept.get(id) ?? []
    const shown = all.filter(visible)
    if (shown.length === 0) continue
    rows.push({
      kind: "batch",
      key: `batch/${id}`,
      batchId: id,
      label,
      kept: all,
      shown,
      sent: Math.max(...all.map(({ batch }) => batch?.index ?? 0)),
      open: open.has(id),
    })
    if (open.has(id)) rows.push(...shown.map((inner) => row(inner, true)))
  }
  return rows
}

type BatchRow = Extract<LogRow, { kind: "batch" }>

// The state of a group. Failed if even one failed, running if any of the rest is running.
export function batchState({ kept }: BatchRow): OperationState {
  const states = new Set(kept.map(operationState))
  return (
    (["failed", "running", "cancelled"] as const).find((state) =>
      states.has(state),
    ) ?? "ok"
  )
}

// The result sentence of a group. Numbers are of the whole group, regardless of the filter.
export function batchResult({ kept, shown, sent }: BatchRow): string {
  const count = (state: OperationState) =>
    kept.filter((operation) => operationState(operation) === state).length
  const failed = count("failed")
  const running = count("running")
  const cancelled = count("cancelled")
  // For forwarding, writes that these are requests to the API, so they are not mistaken for the
  // number of the user's HTTP requests.
  const requests = plural(
    sent,
    kept[0]?.purpose === "portForward" ? "API request" : "request",
  )
  return [
    sent > kept.length ? `${kept.length} of ${requests} kept` : requests,
    failed > 0 && `${failed} failed`,
    cancelled > 0 && `${cancelled} cancelled`,
    running > 0 && `${running} running`,
    shown.length < kept.length && `${shown.length} shown`,
  ]
    .filter(Boolean)
    .join(", ")
}

// The sentence saying the limit has been reached and old ones may have been pushed out.
export function keptNotes(
  operations: readonly Operation[],
  filter: OperationFilter,
): string[] {
  const names: Record<OperationShelf, string> = {
    change: "changes",
    failedRead: "failed reads",
    batch: "grouped requests",
    forward: "port forward requests",
    mcp: "MCP reads",
    other: "other operations",
  }
  const shelves: OperationShelf[] =
    filter === "changes"
      ? ["change", "batch"]
      : ["change", "failedRead", "batch", "forward", "mcp", "other"]
  return shelves
    .filter(
      (shelf) =>
        operations.filter((operation) => shelfOf(operation) === shelf).length >=
        SHELF_LIMITS[shelf],
    )
    .map(
      (shelf) =>
        `Only the latest ${SHELF_LIMITS[shelf].toLocaleString("en-US")} ${names[shelf]} are kept. Older ones may be missing.`,
    )
}

// Turns the visible rows into an oldest-first table. Writes only target names and secret-masked
// text.
export function operationsMarkdown(
  rows: readonly LogRow[],
  {
    notes,
    time,
    clusterOf,
  }: {
    notes: string[]
    // A time with a time zone.
    time: (at: number) => string
    clusterOf: (operation: Operation) => string
  },
): string {
  const cells: string[][] = []
  // Requests inside an expanded group follow the heading, oldest first.
  let inside: string[][] = []
  for (const row of [...rows].reverse()) {
    if (row.kind === "batch") {
      const [newest] = row.shown
      cells.push(
        [
          time(newest.startedAt),
          clusterOf(newest),
          row.label,
          "",
          batchResult(row),
        ],
        ...inside,
      )
      inside = []
      continue
    }
    const { operation } = row
    const line = [
      time(operation.startedAt),
      clusterOf(operation),
      actionText(operation),
      operation.request
        ? requestText(operation.request)
        : redactText(readableTarget(operation.target)).text,
      redactText(operationResult(operation)).text,
    ]
    if (row.inside) inside.push(line)
    else cells.push(line)
  }
  return markdownText(notes, [
    { columns: ["Time", "Cluster", "Action", "Target", "Result"], rows: cells },
  ]).trimStart()
}
