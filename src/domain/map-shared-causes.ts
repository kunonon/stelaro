// What they share on the map. Counts whether failed or not-ready Pods are concentrated on the same
// Node, Application or cause. Causes are split the same way as By cause in the Pod list
// (pod-cause.ts).
import {
  type ClusterMapModel,
  isProblem,
  type PodNode,
  type WorkloadNode,
} from "@/domain/cluster-map"
import { podCause, UNREPORTED_CAUSE } from "@/domain/pod-cause"

// The Pods counted. The same as those the map counts toward workload state (see the comment on
// isLive in cluster-map.ts). Finished Pods (evicted, failures of a Job before retrying) are
// included only when there is no running Pod and the row state has a problem.
function countedPods({ pods, live, health }: WorkloadNode): PodNode[] {
  if (live.length > 0) return pods.filter((pod) => live.includes(pod))
  return isProblem(health) ? pods.filter((pod) => pod.health !== "done") : []
}

// The problem Pods of a workload. Empty if the row state has no problem. Filtering with Problems
// only keeps the same ones.
export const problemPods = (workload: WorkloadNode): PodNode[] =>
  isProblem(workload.health)
    ? countedPods(workload).filter(
        (pod) => isProblem(pod.health) && pod.status !== "Terminating",
      )
    : []

export const causeOfPod = (pod: PodNode): string | null =>
  pod.unready === undefined ? null : podCause(pod.unready, [pod.name, pod.uid])

export interface SharedCause {
  // Clicking filters the map by this value of this field.
  by: "node" | "application" | "cause"
  value: string
  label: string
  // The number of matching not-ready Pods, and the number of counted Pods of that Node or
  // Application (for a cause, the number of not-ready Pods).
  count: number
  total: number
}

export interface SharedCauses {
  rows: SharedCause[]
  // Number of not-ready Pods with no Node assigned yet (not included in the Node tally).
  unplaced: number
}

interface Tally {
  by: SharedCause["by"]
  value: string
  label: string
  count: number
  total: number
  workloads: Set<WorkloadNode>
}

// Null unless problem Pods are in 2 or more workloads. Returns only rows spanning 2 or more
// workloads, ordered by number of matching Pods, then ratio.
export function sharedCauses(model: ClusterMapModel): SharedCauses | null {
  const workloads = model.namespaces.flatMap((namespace) => namespace.workloads)
  if (workloads.filter((entry) => problemPods(entry).length > 0).length < 2)
    return null

  const tallies = new Map<string, Tally>()
  const tally = (by: Tally["by"], value: string, label: string) => {
    const key = `${by} ${value}`
    const found = tallies.get(key) ?? {
      by,
      value,
      label,
      count: 0,
      total: 0,
      workloads: new Set<WorkloadNode>(),
    }
    tallies.set(key, found)
    return found
  }

  let unplaced = 0
  let problems = 0
  for (const workload of workloads) {
    const mark = workload.argo[0]
    const troubled = problemPods(workload)
    for (const pod of countedPods(workload)) {
      const groups = [
        ...(pod.node ? [tally("node", pod.node, pod.node)] : []),
        ...(mark ? [tally("application", mark.app, mark.name)] : []),
      ]
      for (const group of groups) group.total += 1
      if (!troubled.includes(pod)) continue
      problems += 1
      if (!pod.node) unplaced += 1
      const cause = causeOfPod(pod)
      if (cause !== null && cause !== UNREPORTED_CAUSE)
        groups.push(tally("cause", cause, cause))
      for (const group of groups) {
        group.count += 1
        group.workloads.add(workload)
      }
    }
  }

  const rows = [...tallies.values()]
    .filter((group) => group.workloads.size > 1)
    .map(({ by, value, label, count, total }) => ({
      by,
      value,
      label,
      count,
      total: by === "cause" ? problems : total,
    }))
    .sort(
      (a, b) =>
        b.count - a.count ||
        b.count / b.total - a.count / a.total ||
        a.label.localeCompare(b.label),
    )
  return { rows, unplaced }
}
