// Totals per Namespace. Builds the values of the columns added to the list from the tables read.
import { list, record, text } from "@/domain/json"
import { fieldManagersOf } from "@/domain/managed-fields"
import {
  amountsOf,
  containersWithoutRequest,
  formatAmount,
  holdsResources,
  scheduledRequests,
} from "@/domain/pod-requests"
import { parseQuantity } from "@/domain/quantity"
import {
  kindKey,
  type ResourceKind,
  type ResourceRow,
  type ResourceTable,
} from "@/domain/resource"
import { JOB_KIND } from "@/domain/workload-events"

// Column names. Also the names saved in settings.
export const TOTAL_COLUMNS = [
  "CPU requests",
  "CPU usage",
  "Memory requests",
  "Memory usage",
  "Running pods",
  "Workloads",
  "PVCs",
  "Load balancers",
  "Last change",
] as const

export type TotalColumn = (typeof TOTAL_COLUMNS)[number]

const workload = (
  plural: string,
  kind: string,
  group: string,
): ResourceKind => ({
  group,
  version: "v1",
  plural,
  kind,
  namespaced: true,
  label: `${kind}s`,
})

// Workloads counted (and checked for last change). Jobs are counted only if they have no owner.
export const TOTAL_WORKLOAD_KINDS: readonly ResourceKind[] = [
  workload("deployments", "Deployment", "apps"),
  workload("statefulsets", "StatefulSet", "apps"),
  workload("daemonsets", "DaemonSet", "apps"),
  workload("cronjobs", "CronJob", "batch"),
  JOB_KIND,
]

export const PVC_KIND: ResourceKind = {
  group: "",
  version: "v1",
  plural: "persistentvolumeclaims",
  kind: "PersistentVolumeClaim",
  namespaced: true,
  label: "PersistentVolumeClaims",
}

const CHANGE_FIELDS = ["metadata/creationTimestamp", "metadata/managedFields"]
export const WORKLOAD_TOTAL_FIELDS = [
  ...CHANGE_FIELDS,
  "metadata/ownerReferences",
]
export const PVC_TOTAL_FIELDS = [
  ...CHANGE_FIELDS,
  "spec/resources/requests",
  "status/capacity",
]
export const SERVICE_TOTAL_FIELDS = [...CHANGE_FIELDS, "spec/type"]

// The tables read. null is one that could not be read or has not been read yet.
export interface TotalTables {
  pods: ResourceTable | null
  // Pod usage.
  usage: ResourceTable | null
  // In the order of TOTAL_WORKLOAD_KINDS.
  workloads: readonly ResourceTable[] | null
  pvcs: ResourceTable | null
  services: ResourceTable | null
}

export interface TotalCell {
  text: string
  // The value used for sorting. Last change is a time (milliseconds), and the UI builds the text
  // from it.
  value: number | null
}

const UNKNOWN: TotalCell = { text: "Unknown", value: null }
const NONE: TotalCell = { text: "—", value: null }

const count = (value: number): TotalCell => ({
  text: value.toLocaleString("en-US"),
  value,
})

const byNamespace = (rows: readonly ResourceRow[]) => {
  const found = new Map<string, ResourceRow[]>()
  for (const row of rows) {
    const namespace = row.namespace ?? ""
    const known = found.get(namespace)
    if (known) known.push(row)
    else found.set(namespace, [row])
  }
  return found
}

// Totals from tables cut off by the limit are partial. A namespace from which not one item was read
// is unknown.
function partial(
  rows: readonly ResourceRow[],
  truncated: boolean,
  cell: (rows: readonly ResourceRow[]) => TotalCell,
): TotalCell {
  if (!truncated) return cell(rows)
  if (rows.length === 0) return UNKNOWN
  const read = cell(rows)
  return { ...read, text: read.text.replace(/^[^ ]+/, "$&+") }
}

function requestCell(
  resource: "cpu" | "memory",
  rows: readonly ResourceRow[],
): TotalCell {
  const pods = rows.map(({ object }) => object).filter(holdsResources)
  let sum = 0
  let unset = 0
  for (const pod of pods) {
    sum += scheduledRequests(pod).get(resource) ?? 0
    unset += containersWithoutRequest(pod, resource)
  }
  return {
    text: `${formatAmount(resource, sum)}${unset > 0 ? ` (${unset.toLocaleString("en-US")} unset)` : ""}`,
    value: sum,
  }
}

function usageCell(
  resource: "cpu" | "memory",
  rows: readonly ResourceRow[],
): TotalCell {
  // If no Pod was measured, 0 is not shown.
  if (rows.length === 0) return NONE
  let sum = 0
  for (const { object } of rows)
    for (const container of list(record(object).containers)) {
      const used = parseQuantity(record(record(container).usage)[resource])
      sum += (used ?? 0) * (resource === "cpu" ? 1000 : 1)
    }
  const amount = Math.ceil(sum)
  return { text: formatAmount(resource, amount), value: amount }
}

const isOwned = ({ object }: ResourceRow) =>
  list(record(record(object).metadata).ownerReferences).length > 0

// The time of the last write excluding status and scale. Creation also counts as a write.
function changedAt({ object }: ResourceRow): number {
  const written = fieldManagersOf(object)
    .filter(
      ({ subresource }) => subresource !== "status" && subresource !== "scale",
    )
    .map(({ time }) => Date.parse(time) || 0)
  const created = Date.parse(
    text(record(record(object).metadata).creationTimestamp),
  )
  return Math.max(created || 0, ...written)
}

const storageOf = ({ object }: ResourceRow) => {
  const claim = record(object)
  const bound = record(record(claim.status).capacity).storage
  const requested = record(
    record(record(claim.spec).resources).requests,
  ).storage
  return amountsOf({ storage: bound ?? requested }).get("storage") ?? 0
}

// A function that produces values of namespace columns. Table rows are grouped only once, at the
// call.
export function namespaceTotals(
  tables: TotalTables,
): (column: TotalColumn, namespace: string) => TotalCell {
  const grouped = (table: ResourceTable | null) =>
    table && {
      rows: byNamespace(table.rows),
      truncated: table.truncated,
    }
  const pods = grouped(tables.pods)
  const usage = grouped(tables.usage)
  const pvcs = grouped(tables.pvcs)
  const services = grouped(tables.services)
  const workloads =
    tables.workloads?.map((table, at) => {
      const counted =
        kindKey(TOTAL_WORKLOAD_KINDS[at]) === kindKey(JOB_KIND)
          ? table.rows.filter((row) => !isOwned(row))
          : table.rows
      return { rows: byNamespace(counted), truncated: table.truncated }
    }) ?? null
  const complete = workloads?.every(({ truncated }) => !truncated) ?? false

  return (column, namespace) => {
    const of = (group: { rows: Map<string, ResourceRow[]> }) =>
      group.rows.get(namespace) ?? []
    switch (column) {
      case "CPU requests":
      case "Memory requests": {
        const resource = column === "CPU requests" ? "cpu" : "memory"
        return pods
          ? partial(of(pods), pods.truncated, (rows) =>
              requestCell(resource, rows),
            )
          : UNKNOWN
      }
      case "CPU usage":
      case "Memory usage": {
        const resource = column === "CPU usage" ? "cpu" : "memory"
        return usage
          ? partial(of(usage), usage.truncated, (rows) =>
              usageCell(resource, rows),
            )
          : UNKNOWN
      }
      case "Running pods":
        return pods && !pods.truncated
          ? count(
              of(pods).filter(
                ({ object }) =>
                  text(record(record(object).status).phase) === "Running",
              ).length,
            )
          : UNKNOWN
      case "Workloads": {
        if (!workloads || !complete) return UNKNOWN
        const counts = workloads.map((group) => of(group).length)
        const total = counts.reduce((sum, value) => sum + value, 0)
        const crons =
          counts[TOTAL_WORKLOAD_KINDS.findIndex((k) => k.kind === "CronJob")]
        const cell = count(total)
        return total > 0 && crons === total
          ? { ...cell, text: `${cell.text} (CronJobs only)` }
          : cell
      }
      case "PVCs": {
        if (!pvcs || pvcs.truncated) return UNKNOWN
        const claims = of(pvcs)
        const bytes = claims.reduce((sum, row) => sum + storageOf(row), 0)
        const cell = count(claims.length)
        return claims.length === 0
          ? cell
          : { ...cell, text: `${cell.text}, ${formatAmount("memory", bytes)}` }
      }
      case "Load balancers":
        return services && !services.truncated
          ? count(
              of(services).filter(
                ({ object }) =>
                  record(record(object).spec).type === "LoadBalancer",
              ).length,
            )
          : UNKNOWN
      case "Last change": {
        if (!workloads || !complete || !pvcs || !services) return UNKNOWN
        if (pvcs.truncated || services.truncated) return UNKNOWN
        const latest = Math.max(
          0,
          ...[...workloads, pvcs, services].flatMap((group) =>
            of(group).map(changedAt),
          ),
        )
        return latest > 0 ? { text: "", value: latest } : NONE
      }
    }
  }
}
