// Allocation and free per Node, by the requests of Pods.
import { record, text } from "@/domain/json"
import { blockingTaints, isCordoned, taintText } from "@/domain/node-fit"
import { controllerOf } from "@/domain/owners"
import {
  type Amounts,
  addAmounts,
  amountsOf,
  formatAmount,
  holdsResources,
  REQUEST_FIELDS,
  resourceWord,
  scheduledRequests,
} from "@/domain/pod-requests"
import {
  LIST_LIMIT,
  type ResourceRow,
  type ResourceTable,
} from "@/domain/resource"
import { type Gauge, gaugeOf } from "@/domain/usage"

// The Pod fields read for the allocation calculation.
export const HOLD_FIELDS: readonly string[] = [
  ...REQUEST_FIELDS,
  "metadata/ownerReferences",
]

export const CAPACITY_FIELDS: readonly string[] = [
  "status/allocatable",
  "status/capacity",
]

// A Pod placed on a Node and holding resources.
export interface PodHold {
  row: ResourceRow
  node: string
  daemonSet: boolean
  amounts: Amounts
}

export interface NodeAllocation {
  name: string
  // The Node that was read.
  object: unknown
  cordoned: boolean
  // NoSchedule or NoExecute taints. Cordon is not included.
  taints: string[]
  allocatable: Amounts
  capacity: Amounts
  // Held only when all Pods could be read. While null, neither requests nor free is shown.
  held: { requested: Amounts; daemonSets: Amounts; pods: PodHold[] } | null
}

// Unfinished Pods placed on Nodes. The Pod count is also counted as the amount of the pods
// resource.
// null when unreadable or cut off at the limit (a partial total is not shown as the whole total).
export function podHolds(table: ResourceTable | null): PodHold[] | null {
  if (!table || table.truncated) return null
  return table.rows.flatMap((row) => {
    const node = text(record(record(row.object).spec).nodeName)
    if (!node || !holdsResources(row.object)) return []
    return [
      {
        row,
        node,
        daemonSet: controllerOf(row.object)?.kind === "DaemonSet",
        amounts: new Map([...scheduledRequests(row.object), ["pods", 1]]),
      },
    ]
  })
}

// Pass as holds only this Node's Pods.
export function nodeAllocation(
  node: unknown,
  holds: PodHold[] | null,
): NodeAllocation {
  const { allocatable, capacity } = record(record(node).status)
  const sum = (pods: readonly PodHold[]) => {
    const total = new Map<string, number>()
    for (const { amounts } of pods) addAmounts(total, amounts)
    return total
  }
  return {
    name: text(record(record(node).metadata).name),
    object: node,
    cordoned: isCordoned(node),
    taints: blockingTaints(node).map(taintText),
    allocatable: amountsOf(allocatable),
    capacity: amountsOf(capacity),
    held: holds && {
      requested: sum(holds),
      daemonSets: sum(holds.filter(({ daemonSet }) => daemonSet)),
      pods: holds,
    },
  }
}

export function nodeAllocations(
  nodes: ResourceTable,
  pods: ResourceTable | null,
): NodeAllocation[] {
  const holds = podHolds(pods)
  const byNode = new Map<string, PodHold[]>()
  for (const hold of holds ?? []) {
    const found = byNode.get(hold.node)
    if (found) found.push(hold)
    else byNode.set(hold.node, [hold])
  }
  return nodes.rows.map(({ name, object }) =>
    nodeAllocation(object, holds && (byNode.get(name) ?? [])),
  )
}

// Whether it is the name of an extended resource (nvidia.com/gpu and so on). Kubernetes built-in
// resources are not included.
export const isExtendedResource = (name: string): boolean =>
  name.includes("/") && !name.includes("kubernetes.io/")

// The names of extended resources in the cluster. Excludes Kubernetes built-in resources and those
// no Node has any of.
export function extendedResources(nodes: readonly NodeAllocation[]): string[] {
  const names = new Set<string>()
  for (const { allocatable, capacity } of nodes)
    for (const [name, amount] of [...allocatable, ...capacity])
      if (isExtendedResource(name) && amount > 0) names.add(name)
  return [...names].sort()
}

export const requestedOf = (
  { held }: NodeAllocation,
  resource: string,
): number | null => held && (held.requested.get(resource) ?? 0)

// Free. null if the held amount cannot be determined. It can be negative if there are Pods placed
// without checking requests (static Pods and so on).
export function freeOf(node: NodeAllocation, resource: string): number | null {
  const requested = requestedOf(node, resource)
  return requested === null
    ? null
    : (node.allocatable.get(resource) ?? 0) - requested
}

// The heading sentence. Cordoned Nodes are not passed.
export function freeSummary(
  nodes: readonly NodeAllocation[],
  resource: string,
): string[] {
  // Nodes without that resource are not counted in the number of Nodes.
  const having = nodes.filter(
    (node) => (node.allocatable.get(resource) ?? 0) > 0,
  )
  const amount = (value: number) => formatAmount(resource, value)
  const free = (node: NodeAllocation) =>
    Math.max(freeOf(node, resource) ?? 0, 0)
  const sum = (of: readonly NodeAllocation[]) =>
    of.reduce((total, node) => total + free(node), 0)
  if (having.length === 0 || having.some(({ held }) => held === null)) return []
  const allocatable = having.reduce(
    (total, node) => total + (node.allocatable.get(resource) ?? 0),
    0,
  )
  const tainted = having.filter(({ taints }) => taints.length > 0)
  return [
    `${amount(sum(having))} of ${amount(allocatable)} ${resourceWord(resource)} is free on ${having.length === 1 ? "1 node" : `${having.length.toLocaleString("en-US")} nodes`}. The most free on one node is ${amount(Math.max(...having.map(free)))}.`,
    ...(sum(tainted) > 0
      ? [
          `${amount(sum(tainted))} of the free amount is on nodes with taints. Only pods that tolerate them can use it.`,
        ]
      : []),
  ]
}

// A bar whose width is allocatable. The fill is usage and the line is the total of requests.
export interface AllocationCell {
  gauge: Gauge
  // The values of usage, requests and allocatable. Used for the screen reader and descriptions.
  detail: string
  // The ratio to allocatable. null if unknown.
  usageShare: number | null
  requestShare: number | null
}

export function allocationCell(
  resource: string,
  node: NodeAllocation,
  // Usage. null when unreadable and for resources without usage.
  usage: number | null,
): AllocationCell | null {
  const allocatable = node.allocatable.get(resource) ?? 0
  const requested = requestedOf(node, resource)
  const gauge =
    allocatable > 0 ? gaugeOf(usage ?? 0, requested, allocatable) : null
  if (!gauge) return null
  const part = (name: string, value: number) =>
    `${name} ${formatAmount(resource, value)} (${Math.round((value / allocatable) * 100)}%)`
  return {
    gauge,
    detail: [
      ...(usage === null ? [] : [part("Usage", usage)]),
      ...(requested === null ? [] : [part("Requested", requested)]),
      `Allocatable ${formatAmount(resource, allocatable)}`,
    ].join(" · "),
    usageShare: usage === null ? null : usage / allocatable,
    requestShare: requested === null ? null : requested / allocatable,
  }
}

// The ratio written beside the bar (req 3% · used 1%). Meaning is not carried by color and line
// position alone.
export const shareText = ({ usageShare, requestShare }: AllocationCell) =>
  [
    ...(requestShare === null
      ? []
      : [`req ${Math.round(requestShare * 100)}%`]),
    ...(usageShare === null ? [] : [`used ${Math.round(usageShare * 100)}%`]),
  ].join(" · ")

// The resources listed in Node detail. CPU, Memory and Pods always, extended resources when the
// Node has them,
// and other built-in resources (ephemeral-storage, hugepages) only when some Pod holds them.
export function shownResources(node: NodeAllocation): string[] {
  const always = ["cpu", "memory", "pods"]
  const others = [...(node.held?.requested ?? [])]
    .filter(([name, amount]) => amount > 0 && !always.includes(name))
    .map(([name]) => name)
  return [
    ...always,
    ...new Set([...extendedResources([node]), ...others.sort()]),
  ]
}

// The usage of NodeMetrics.
export const nodeUsageOf = (metrics: unknown): Amounts =>
  amountsOf(record(metrics).usage)

// The reason requests and free cannot be shown because Pods were cut off at the limit or
// unreadable. error is the reason it was unreadable.
export const heldNote = (error: string): string =>
  error
    ? `Requests and free amounts are not shown, because pods could not be read: ${error}`
    : `Requests and free amounts are not shown, because only the first ${LIST_LIMIT.toLocaleString("en-US")} pods were read.`

// The sentence for the held amount and the DaemonSet share. Unless all Pods could be read, only
// allocatable is written.
export function heldText(node: NodeAllocation, resource: string): string {
  const amount = (value: number) => formatAmount(resource, value)
  const allocatable = amount(node.allocatable.get(resource) ?? 0)
  if (!node.held) return `${allocatable} allocatable`
  const requested = amount(node.held.requested.get(resource) ?? 0)
  const daemonSets = amount(node.held.daemonSets.get(resource) ?? 0)
  return `${requested} of ${allocatable}${resource === "pods" ? "" : " requested"}, ${daemonSets} by DaemonSets`
}
