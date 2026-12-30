// A Pod not yet placed on a Node, and the unmet conditions per Node.
import { freeOf, type NodeAllocation } from "@/domain/allocation"
import { isRecord, list, record, text } from "@/domain/json"
import { nodeFit } from "@/domain/node-fit"
import {
  formatAmount,
  resourceName,
  scheduledRequests,
} from "@/domain/pod-requests"

export interface ComparedNode {
  name: string
  unmet: string[]
  // Undecidable conditions.
  unknown: string[]
}

const scheduledCondition = (pod: unknown) =>
  list(record(record(pod).status).conditions)
    .filter(isRecord)
    .find(({ type }) => type === "PodScheduled")

// Whether it is a Pod the scheduler cannot place.
export const isUnscheduled = (pod: unknown): boolean =>
  text(record(record(pod).spec).nodeName) === "" &&
  scheduledCondition(pod)?.status === "False"

// The sentence for a Pod with scheduling gates remaining, which the scheduler has not tried yet.
export function gatedNote(pod: unknown): string {
  if (scheduledCondition(pod)?.reason !== "SchedulingGated") return ""
  const gates = list(record(record(pod).spec).schedulingGates)
    .map((gate) => text(record(gate).name))
    .filter((name) => name !== "")
  return `The scheduler has not tried this pod yet. It waits until these scheduling gates are removed: ${gates.join(", ")}.`
}

// The sentences of insufficient resources. Unless Pods are fully read, only what is known to be
// insufficient even with the whole Node goes into unmet.
function shortages(pod: unknown, node: NodeAllocation) {
  const unmet: string[] = []
  const undecided: string[] = []
  const needs = new Map([...scheduledRequests(pod), ["pods", 1] as const])
  for (const [resource, need] of needs) {
    if (need <= 0) continue
    const amount = (value: number) => formatAmount(resource, value)
    const name = resourceName(resource)
    const allocatable = node.allocatable.get(resource) ?? 0
    const free = freeOf(node, resource)
    if (free === null) {
      if (need > allocatable)
        unmet.push(
          `${name}: needs ${amount(need)}, allocatable ${amount(allocatable)}`,
        )
      else undecided.push(name)
    } else if (need > free) {
      const same = amount(need) === amount(free)
      unmet.push(
        `${name}: needs ${amount(need)}, free ${amount(Math.max(free, 0))}${same ? ` (short by ${amount(need - free)})` : ""}`,
      )
    }
  }
  return {
    unmet,
    unknown:
      undecided.length > 0
        ? [`${undecided.join(", ")}: the free amount is unknown`]
        : [],
  }
}

// Ordered by fewest unmet conditions, then fewest undecidable conditions, then name.
export function compareNodes(
  pod: unknown,
  nodes: readonly NodeAllocation[],
): ComparedNode[] {
  return nodes
    .map((node) => {
      const short = shortages(pod, node)
      const fit = nodeFit(record(pod).spec, node.object)
      return {
        name: node.name,
        unmet: [...short.unmet, ...fit.unmet.map(({ text }) => text)],
        unknown: [...short.unknown, ...fit.unknown],
      }
    })
    .sort(
      (a, b) =>
        a.unmet.length - b.unmet.length ||
        a.unknown.length - b.unknown.length ||
        a.name.localeCompare(b.name, undefined, { numeric: true }),
    )
}

// Conditions this Pod uses that are not evaluated here.
export function notEvaluated(pod: unknown): string[] {
  const spec = record(record(pod).spec)
  const { podAffinity, podAntiAffinity } = record(spec.affinity)
  const required = (affinity: unknown) =>
    list(record(affinity).requiredDuringSchedulingIgnoredDuringExecution)
      .length > 0
  const containers = [...list(spec.containers), ...list(spec.initContainers)]
  return [
    ...(required(podAffinity) ? ["pod affinity"] : []),
    ...(required(podAntiAffinity) ? ["pod anti-affinity"] : []),
    ...(list(spec.topologySpreadConstraints).some(
      (entry) => record(entry).whenUnsatisfiable !== "ScheduleAnyway",
    )
      ? ["topology spread"]
      : []),
    // Volumes that may be bound to a Node. ConfigMap and emptyDir do not choose a location.
    ...(list(spec.volumes).some((volume) => {
      const { persistentVolumeClaim, ephemeral, csi } = record(volume)
      return Boolean(persistentVolumeClaim || ephemeral || csi)
    })
      ? ["volumes"]
      : []),
    ...(containers.some((container) =>
      list(record(container).ports).some(
        (port) => Number(record(port).hostPort ?? 0) > 0,
      ),
    )
      ? ["host ports"]
      : []),
    ...(list(spec.resourceClaims).length > 0 ? ["resource claims"] : []),
  ]
}
