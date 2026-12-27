// Per-container requests, limits, usage and surplus of workloads. Usage is a single measurement, so
// no recommendations are made.
import { list, record, text } from "@/domain/json"
import { amountsOf, formatAmount } from "@/domain/pod-requests"
import { parseQuantity } from "@/domain/quantity"
import type { ResourceRow, ResourceTable } from "@/domain/resource"

export const WORKLOAD_POD_FIELDS = [
  "metadata/ownerReferences",
  "spec/containers/name",
  "spec/containers/resources",
  "spec/initContainers/name",
  "spec/initContainers/resources",
  "spec/initContainers/restartPolicy",
  "status/phase",
]
export const WORKLOAD_SET_FIELDS = ["metadata/uid", "metadata/ownerReferences"]
export const WORKLOAD_USAGE_FIELDS = ["containers", "timestamp"]

export type RequestResource = "cpu" | "memory"

// The range of values per Pod. some is true if some Pod does not write it.
export interface Range {
  min: number
  max: number
  some: boolean
}

export interface ContainerTotals {
  key: string
  // The workload row.
  workload: ResourceRow
  // Empty for workloads without any Pod.
  container: string
  // null when Pods cannot be counted (owners cannot be traced, or none found because the list is
  // cut off).
  pods: number | null
  // The number of running Pods with usage.
  measured: number
  requests: Range | null
  limits: Range | null
  maxUsage: number | null
  // The maximum among Pods of usage share of limits.
  maxShare: number | null
  // Sum of the positive differences between requests and usage. null if no Pod has measured
  // requests.
  unused: number | null
}

const controllerUid = (object: unknown): string => {
  const owners = list(record(record(object).metadata).ownerReferences).map(
    record,
  )
  const owner = owners.find(({ controller }) => controller === true)
  return owner ? text(owner.uid) : ""
}

const range = (values: readonly (number | undefined)[]): Range | null => {
  const found = values.filter((value) => value !== undefined)
  return found.length === 0
    ? null
    : {
        min: Math.min(...found),
        max: Math.max(...found),
        some: found.length < values.length,
      }
}

export const rangeText = (resource: RequestResource, value: Range | null) => {
  if (!value) return "—"
  const { min, max, some } = value
  const written =
    min === max
      ? formatAmount(resource, min)
      : `${formatAmount(resource, min)}–${formatAmount(resource, max)}`
  return some ? `${written} (some unset)` : written
}

// Containers that keep running (containers and sidecars).
const running = (pod: unknown) => {
  const spec = record(record(pod).spec)
  return [
    ...list(spec.containers),
    ...list(spec.initContainers).filter(
      (container) => record(container).restartPolicy === "Always",
    ),
  ].map(record)
}

// Looks up per-container amounts of a Pod and the measurement time from the usage table.
const measurements = (usage: ResourceTable | null) =>
  new Map(
    (usage?.rows ?? []).map(({ namespace, name, object }) => {
      const metrics = record(object)
      return [
        `${namespace}/${name}`,
        {
          at: Date.parse(text(metrics.timestamp)) || null,
          containers: new Map(
            list(metrics.containers).map((container) => [
              text(record(container).name),
              record(record(container).usage),
            ]),
          ),
        },
      ]
    }),
  )

export function workloadRequests({
  workloads,
  pods,
  replicaSets,
  usage,
  resource,
  unread = new Set<string>(),
}: {
  // Rows shown in the list. key is uid.
  workloads: readonly ResourceRow[]
  pods: ResourceTable
  // Used only for Deployment. null for other kinds.
  replicaSets: ResourceTable | null
  usage: ResourceTable | null
  resource: RequestResource
  // Namespaces whose Pods or ReplicaSets could not be read. Workloads there do not count Pods.
  unread?: ReadonlySet<string>
}): { rows: ContainerTotals[]; measuredAt: number | null } {
  const unit = resource === "cpu" ? 1000 : 1
  // From ReplicaSet uid to the owning Deployment uid.
  const parents = new Map(
    (replicaSets?.rows ?? []).map(({ object }) => [
      text(record(record(object).metadata).uid),
      controllerUid(object),
    ]),
  )
  const owned = new Map<string, ResourceRow[]>()
  for (const pod of pods.rows) {
    const uid = controllerUid(pod.object)
    const owner = parents.get(uid) || uid
    const known = owned.get(owner)
    if (known) known.push(pod)
    else owned.set(owner, [pod])
  }
  // If cut off at the limit, not finding a Pod does not necessarily mean there is none.
  const cut = pods.truncated || (replicaSets?.truncated ?? false)
  const measured = measurements(usage)
  let measuredAt: number | null = null

  const rows = workloads.flatMap((workload): ContainerTotals[] => {
    const none = {
      workload,
      container: "",
      measured: 0,
      requests: null,
      limits: null,
      maxUsage: null,
      maxShare: null,
      unused: null,
    }
    if (unread.has(workload.namespace ?? ""))
      return [{ ...none, key: workload.key, pods: null }]
    const mine = (owned.get(workload.key) ?? []).filter(({ object }) => {
      const phase = text(record(record(object).status).phase)
      return phase !== "Succeeded" && phase !== "Failed"
    })
    if (mine.length === 0)
      return [{ ...none, key: workload.key, pods: cut ? null : 0 }]
    const names = [
      ...new Set(
        mine.flatMap(({ object }) => running(object).map((c) => text(c.name))),
      ),
    ]
    return names.map((name) => {
      const requests: (number | undefined)[] = []
      const limits: (number | undefined)[] = []
      let count = 0
      let counted = 0
      let maxUsage: number | null = null
      let maxShare: number | null = null
      let unused: number | null = null
      for (const pod of mine) {
        const container = running(pod.object).find((c) => c.name === name)
        if (!container) continue
        count += 1
        const written = record(container.resources)
        const request = amountsOf(written.requests).get(resource)
        const limit = amountsOf(written.limits).get(resource)
        requests.push(request)
        limits.push(limit)
        const measurement = measured.get(`${pod.namespace}/${pod.name}`)
        const used = parseQuantity(
          measurement?.containers.get(name)?.[resource],
        )
        if (
          used === null ||
          text(record(record(pod.object).status).phase) !== "Running"
        )
          continue
        counted += 1
        const amount = used * unit
        maxUsage = Math.max(maxUsage ?? 0, Math.ceil(amount))
        if (limit) maxShare = Math.max(maxShare ?? 0, amount / limit)
        if (request !== undefined)
          unused = (unused ?? 0) + Math.max(0, request - Math.ceil(amount))
        const at = measurement?.at
        if (at) measuredAt = Math.min(measuredAt ?? at, at)
      }
      return {
        key: `${workload.key}/${name}`,
        workload,
        container: name,
        pods: count,
        measured: counted,
        requests: range(requests),
        limits: range(limits),
        maxUsage,
        maxShare,
        unused,
      }
    })
  })
  return { rows, measuredAt }
}

export type RequestSort = "unused" | "limits"

// By surplus or closeness to limits. Rows without a value go last, and with no usage at all, by
// larger requests.
export function sortedTotals(
  rows: readonly ContainerTotals[],
  sort: RequestSort,
  hasUsage: boolean,
): ContainerTotals[] {
  const value = (row: ContainerTotals) =>
    !hasUsage
      ? (row.requests?.max ?? -1)
      : ((sort === "unused" ? row.unused : row.maxShare) ?? -1)
  return [...rows].sort((a, b) => value(b) - value(a))
}
