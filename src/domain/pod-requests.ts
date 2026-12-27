// How the scheduler and kubectl describe node count Pod requests. The list bars
// (ResourceRow.resources) sum only containers that keep running, to compare with usage. They are
// not mixed with the values here.
import { list, record, text } from "@/domain/json"
import { ceilQuantity } from "@/domain/quantity"
import { formatMemory } from "@/domain/usage"

// Amounts by resource name. cpu is millicores, others integers of the base unit. Unwritten
// resources are not included.
export type Amounts = ReadonlyMap<string, number>

// Fields passed to readObjects.
export const REQUEST_FIELDS: readonly string[] = [
  "spec/nodeName",
  "spec/containers/resources/requests",
  "spec/initContainers/resources/requests",
  "spec/initContainers/restartPolicy",
  "spec/resources/requests",
  "spec/overhead",
  "status/phase",
]

// The fieldSelector when reading Pods for totals. Keeps finished Pods from using up the read limit.
export const HOLDING_PODS = "status.phase!=Succeeded,status.phase!=Failed"

export function amountsOf(resources: unknown): Map<string, number> {
  const amounts = new Map<string, number>()
  for (const [name, value] of Object.entries(record(resources))) {
    const amount = ceilQuantity(value, name === "cpu" ? 1000 : 1)
    if (amount !== null) amounts.set(name, amount)
  }
  return amounts
}

export function addAmounts(into: Map<string, number>, amounts: Amounts): void {
  for (const [name, amount] of amounts)
    into.set(name, (into.get(name) ?? 0) + amount)
}

const raise = (into: Map<string, number>, amounts: Amounts) => {
  for (const [name, amount] of amounts)
    into.set(name, Math.max(into.get(name) ?? 0, amount))
}

// requests and limits. Summed the same way.
type Side = "requests" | "limits"

const sideOf = (container: unknown, side: Side) =>
  amountsOf(record(record(container).resources)[side])
const requestsOf = (container: unknown) => sideOf(container, "requests")

// Whether it is an init container that keeps running (a native sidecar).
const isSidecar = (container: unknown) =>
  record(container).restartPolicy === "Always"

// Resources that can be specified per Pod.
const isPodLevel = (name: string) =>
  name === "cpu" || name === "memory" || name.startsWith("hugepages-")

const podLevel = (spec: Record<string, unknown>, side: Side) =>
  new Map([...sideOf(spec, side)].filter(([name]) => isPodLevel(name)))
const podLevelRequests = (spec: Record<string, unknown>) =>
  podLevel(spec, "requests")

export const scheduledRequests = (pod: unknown): Amounts =>
  scheduled(pod, "requests")
// The sum of limits that ResourceQuota and LimitRange count.
export const scheduledLimits = (pod: unknown): Amounts =>
  scheduled(pod, "limits")

// The larger of the sum of containers and sidecars, and the maximum while running init containers
// one at a time. Pod-level settings replace only their resources, then overhead is added (for
// limits, only to resources with a value).
function scheduled(pod: unknown, side: Side): Amounts {
  const spec = record(record(pod).spec)
  const total = new Map<string, number>()
  for (const container of list(spec.containers))
    addAmounts(total, sideOf(container, side))
  const sidecars = new Map<string, number>()
  const starting = new Map<string, number>()
  for (const container of list(spec.initContainers)) {
    const amounts = sideOf(container, side)
    if (isSidecar(container)) {
      addAmounts(total, amounts)
      addAmounts(sidecars, amounts)
      raise(starting, sidecars)
    } else {
      // Sidecars started earlier are running during this init container too.
      const together = new Map(sidecars)
      addAmounts(together, amounts)
      raise(starting, together)
    }
  }
  raise(total, starting)
  for (const [name, amount] of podLevel(spec, side)) total.set(name, amount)
  addAmounts(
    total,
    new Map(
      [...amountsOf(spec.overhead)].filter(
        ([name]) => side === "requests" || total.has(name),
      ),
    ),
  )
  return total
}

// The requests of one Pod by which HPA divides utilization. HPA sums only regular containers and
// sidecars, not the init maximum or overhead (unlike scheduledRequests). Only when there are
// Pod-level requests is the same total as the scheduler used. If container is passed, only that
// container. A missing value makes it impossible to compute, so the name of the missing place is
// returned.
export function autoscaledRequest(
  pod: unknown,
  resource: string,
  container: string | null = null,
): number | { missing: string } {
  const spec = record(record(pod).spec)
  if (container === null && podLevelRequests(spec).size > 0)
    return scheduledRequests(pod).get(resource) ?? { missing: "the pod" }
  const counted = [
    ...list(spec.containers),
    ...list(spec.initContainers).filter(isSidecar),
  ].filter(
    (entry) => container === null || text(record(entry).name) === container,
  )
  // The pointed container is not in the template.
  if (counted.length === 0) return { missing: `container ${container ?? "?"}` }
  let total = 0
  for (const entry of counted) {
    const amount = requestsOf(entry).get(resource)
    if (amount === undefined)
      return { missing: `container ${text(record(entry).name)}` }
    total += amount
  }
  return total
}

// Whether it reserves Node resources. Finished Pods do not.
export function holdsResources(pod: unknown): boolean {
  const phase = text(record(record(pod).status).phase)
  return phase !== "Succeeded" && phase !== "Failed"
}

// Number of continuously running containers that do not write requests for the resource. 0 with
// Pod-level settings.
export function containersWithoutRequest(
  pod: unknown,
  resource: "cpu" | "memory",
): number {
  const spec = record(record(pod).spec)
  if (podLevelRequests(spec).has(resource)) return 0
  return [
    ...list(spec.containers),
    ...list(spec.initContainers).filter(isSidecar),
  ].filter((container) => !requestsOf(container).has(resource)).length
}

const isBytes = (resource: string) =>
  resource === "memory" ||
  resource === "ephemeral-storage" ||
  resource === "storage" ||
  resource.startsWith("hugepages-")

// How quantities are written. cpu under 1 core as 481m, otherwise in cores like 4.25. Other
// resources are integers.
export function formatAmount(resource: string, amount: number): string {
  if (amount < 0) return `-${formatAmount(resource, -amount)}`
  if (resource === "cpu")
    return amount > 0 && amount < 1000 ? `${amount}m` : String(amount / 1000)
  return isBytes(resource)
    ? formatMemory(amount)
    : amount.toLocaleString("en-US")
}

const NAMES: Record<string, string> = {
  cpu: "CPU",
  memory: "Memory",
  pods: "Pods",
  "ephemeral-storage": "Ephemeral storage",
}

// Resource names written in headings and choices. Extended resources keep their names.
export const resourceName = (resource: string) => NAMES[resource] ?? resource

// Resource names written mid-sentence.
export const resourceWord = (resource: string) =>
  resource === "cpu" ? "CPU" : (NAMES[resource]?.toLowerCase() ?? resource)
