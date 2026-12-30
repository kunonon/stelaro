import { scalingStateOf } from "@/domain/autoscaler-status"
// Rules for list row coloring and rows that need attention. Decided from the list's column values.
// Only HorizontalPodAutoscaler, whose capping at the limit is not visible in column values, is
// decided from the conditions on the row.
import {
  isSameKind,
  POD_KIND,
  podHealth,
  type ResourceKind,
  type ResourceRow,
} from "@/domain/resource"

// danger has failed; pending is waiting for placement or containers (Pending, ContainerCreating);
// starting is not all ready (Init:1/2, PodInitializing, Running or Deployment without all Ready);
// terminating is being deleted; muted finished successfully.
export type RowTone =
  | "muted"
  | "danger"
  | "pending"
  | "starting"
  | "terminating"

// Not yet started running. Placement is undecided, or images and containers are being prepared.
const PENDING_STATUS = /^(Pending|ContainerCreating|SchedulingGated)$/
// Containers are being started in order. init container progress (Init:1/2) and preparation after
// init.
const STARTING_STATUS = /^(Init:\d+\/\d+|PodInitializing)$/

// status is the value that decides whether to flash a row changed by a re-read. For kinds judged by
// counts it is an empty string, so it flashes only when the color changes.
interface Judged {
  status: string
  tone: RowTone | null
}

// Looks up a column value. null for columns not in the table.
type Cell = (column: string) => string | null

// Kinds decided by the Status column value. Not judged if the column is absent.
const byStatus =
  (tone: (status: string) => RowTone | null) =>
  (cell: Cell): Judged | null => {
    const status = cell("Status")
    return status === null ? null : { status, tone: tone(status) }
  }

const starting = (notReady: boolean): Judged => ({
  status: "",
  tone: notReady ? "starting" : null,
})

// Kinds that compare DESIRED and READY. A row with desired 0 is 0 and 0, so it is not colored.
const byDesired = (cell: Cell): Judged | null => {
  const desired = cell("Desired")
  const ready = cell("Ready")
  if (desired === null || ready === null) return null
  return starting(Number(ready) < Number(desired))
}

// An HPA at its maximum, or unable to read metrics or change its target. Even when REPLICAS equals
// MAXPODS, it may be sufficient.
function byScaling(_: Cell, row: ResourceRow): Judged | null {
  if (!row.object) return null
  const { kind } = scalingStateOf(row.object)
  const tone =
    kind === "metrics" || kind === "failed"
      ? "danger"
      : kind === "max"
        ? "starting"
        : null
  // Uncolored states do not show on screen, so changes between them do not flash.
  return { status: tone ? kind : "", tone }
}

const VOLUME_TONES: Record<string, RowTone> = {
  Pending: "pending",
  Terminating: "terminating",
}

// Kinds are looked up by "group/plural". Not applied to a same-named CRD of another group.
const RULES = new Map<string, (cell: Cell, row: ResourceRow) => Judged | null>([
  [
    "/pods",
    (cell) => {
      const status = cell("Status")
      if (status === null) return null
      const ready = cell("Ready") ?? ""
      const health = podHealth(status, ready)
      const tone =
        health === "done"
          ? "muted"
          : health === "failing"
            ? "danger"
            : status === "Terminating"
              ? "terminating"
              : PENDING_STATUS.test(status)
                ? "pending"
                : STARTING_STATUS.test(status)
                  ? "starting"
                  : // Running, but some container is not ready (same as the map dot's "starting or not ready").
                    status === "Running" &&
                      ready.includes("/") &&
                      health !== "ok"
                    ? "starting"
                    : null
      return { status, tone }
    },
  ],
  [
    "apps/deployments",
    (cell) => {
      const ready = cell("Ready")
      if (ready === null) return null
      const [have, want] = ready.split("/").map(Number)
      // List columns alone cannot tell an update in progress from a failure, so it is not red.
      const updated = cell("Up-to-date")
      return starting(
        have < want || (updated !== null && Number(updated) < want),
      )
    },
  ],
  [
    "apps/statefulsets",
    (cell) => {
      const ready = cell("Ready")
      if (ready === null) return null
      const [have, want] = ready.split("/").map(Number)
      return starting(have < want)
    },
  ],
  ["apps/daemonsets", byDesired],
  ["apps/replicasets", byDesired],
  ["/replicationcontrollers", byDesired],
  ["autoscaling/horizontalpodautoscalers", byScaling],
  [
    "/nodes",
    // SchedulingDisabled is a state the user set on purpose, so it alone is not colored.
    byStatus((status) =>
      status.split(",").includes("NotReady") ? "danger" : null,
    ),
  ],
  [
    "/persistentvolumeclaims",
    byStatus((status) =>
      status === "Lost" ? "danger" : (VOLUME_TONES[status] ?? null),
    ),
  ],
  [
    "/persistentvolumes",
    byStatus((status) =>
      status === "Failed" ? "danger" : (VOLUME_TONES[status] ?? null),
    ),
  ],
  [
    "/namespaces",
    byStatus((status) => (status === "Terminating" ? "terminating" : null)),
  ],
  [
    "batch/jobs",
    byStatus((status) =>
      status === "Failed" || status === "FailureTarget"
        ? "danger"
        : status === "Complete"
          ? "muted"
          : status === "Terminating"
            ? "terminating"
            : null,
    ),
  ],
])

// Other kinds are colored only when the column named Ready is False. CRD column values are up to
// the author, so other values are not judged.
function byReadyColumn(
  columns: readonly string[],
  row: ResourceRow,
): Judged | null {
  const at = columns.findIndex((column) => column.toLowerCase() === "ready")
  if (at < 0) return null
  const value = row.cells[at] ?? ""
  const word = value.toLowerCase()
  return {
    status: ["true", "false", "unknown", ""].includes(word) ? value : "",
    tone: word === "false" ? "starting" : null,
  }
}

function judge(
  target: ResourceKind,
  columns: readonly string[],
  row: ResourceRow,
): Judged | null {
  const rule = RULES.get(`${target.group}/${target.plural}`)
  if (!rule) return byReadyColumn(columns, row)
  return rule((column) => {
    const at = columns.indexOf(column)
    return at < 0 ? null : (row.cells[at] ?? "")
  }, row)
}

// The row's status value. null in a table without the column used to judge. Used to flash rows
// whose value changed.
export function rowStatus(
  target: ResourceKind,
  columns: readonly string[],
  row: ResourceRow,
): string | null {
  return judge(target, columns, row)?.status ?? null
}

export function rowTone(
  target: ResourceKind,
  columns: readonly string[],
  row: ResourceRow,
): RowTone | null {
  return judge(target, columns, row)?.tone ?? null
}

// Text added to the name for kinds whose reason for color is not shown in a column. Color alone
// does not carry meaning.
export function rowNote(target: ResourceKind, row: ResourceRow): string | null {
  if (
    `${target.group}/${target.plural}` !==
    "autoscaling/horizontalpodautoscalers"
  )
    return null
  return byScaling(() => null, row)?.tone
    ? scalingStateOf(row.object).heading
    : null
}

// Rows in the Pod list that may need action: failed, waiting, or Running without all Ready. Those
// in init containers, being deleted, or finished successfully are not included.
export function needsAttention(
  target: ResourceKind,
  columns: readonly string[],
  row: ResourceRow,
): boolean {
  if (!isSameKind(target, POD_KIND)) return false
  const found = judge(target, columns, row)
  if (!found) return false
  return (
    found.tone === "danger" ||
    found.tone === "pending" ||
    (found.tone === "starting" && found.status === "Running")
  )
}
