// A DaemonSet's Pod per Node, and the reasons Nodes are excluded from targets.
import { record } from "@/domain/json"
import { daemonTolerations, nodeFit, targetNodeOf } from "@/domain/node-fit"
import type { ResourceTable } from "@/domain/resource"
import type { WorkloadPod } from "@/domain/workload-pods"

export type DaemonNodeState =
  | "running"
  | "notReady"
  | "pending"
  | "noPod"
  | "notTargeted"
  | "unknown"

export interface DaemonNode {
  name: string
  state: DaemonNodeState
  pod: WorkloadPod | null
  // The reasons the state was decided, such as condition text.
  reasons: string[]
}

// States needing care are listed first.
const RANK: Record<DaemonNodeState, number> = {
  noPod: 0,
  pending: 1,
  notReady: 2,
  unknown: 3,
  running: 4,
  notTargeted: 5,
}

// Old and new Pods may sit on the same Node (mid-update). Picks the running one.
const weight = ({ terminating, finished, health }: WorkloadPod) =>
  (finished ? 4 : 0) + (terminating ? 2 : 0) + (health === "ok" ? 0 : 1)

export function daemonNodes(
  daemonSet: unknown,
  nodes: ResourceTable,
  // Pods underneath. null when not read or cut off at the limit (cannot say there is no Pod).
  pods: readonly WorkloadPod[] | null,
): DaemonNode[] {
  const podSpec = record(record(record(record(daemonSet).spec).template).spec)
  const tolerations = daemonTolerations(podSpec)
  const placed = new Map<string, WorkloadPod>()
  for (const pod of pods ?? []) {
    // The destination of a Pod not yet scheduled is written in the required node affinity.
    const node = pod.node || targetNodeOf(record(pod.row.object).spec)
    const before = placed.get(node)
    if (node && (!before || weight(pod) < weight(before))) placed.set(node, pod)
  }
  return nodes.rows
    .map(({ name, object }): DaemonNode => {
      const fit = nodeFit(podSpec, object, tolerations)
      const unmet = fit.unmet.map(({ text }) => text)
      const reasons = [...unmet, ...fit.unknown]
      const pod = placed.get(name) ?? null
      if (pod) {
        const state = !pod.node
          ? "pending"
          : pod.health === "ok" && !pod.terminating
            ? "running"
            : "notReady"
        // Text identical to the state name is not repeated.
        const status =
          state === "running" || pod.status === DAEMON_STATE[state]
            ? []
            : [pod.status]
        if (unmet.length === 0) return { name, state, pod, reasons: status }
        const leaves = fit.unmet.some(({ evicts }) => evicts)
        return {
          name,
          state,
          pod,
          reasons: [
            ...status,
            leaves
              ? "No longer matches. The controller is expected to remove this pod."
              : pod.node
                ? "No longer matches. The running pod stays."
                : "No longer matches.",
            ...unmet,
          ],
        }
      }
      if (pods === null)
        return {
          name,
          state: "unknown",
          pod,
          reasons: ["Pods were not fully read", ...reasons],
        }
      return {
        name,
        state:
          unmet.length > 0
            ? "notTargeted"
            : fit.unknown.length > 0
              ? "unknown"
              : "noPod",
        pod,
        reasons,
      }
    })
    .sort(
      (a, b) =>
        RANK[a.state] - RANK[b.state] ||
        a.name.localeCompare(b.name, undefined, { numeric: true }),
    )
}

export const DAEMON_STATE: Record<DaemonNodeState, string> = {
  running: "Running",
  notReady: "Not ready",
  pending: "Pending",
  noPod: "No pod",
  notTargeted: "Not targeted",
  unknown: "Cannot tell",
}

// The number of Nodes per state, like "3 running, 1 not targeted".
export const daemonSummary = (nodes: readonly DaemonNode[]): string =>
  (Object.keys(RANK) as DaemonNodeState[])
    .map((state) => ({
      state,
      count: nodes.filter((node) => node.state === state).length,
    }))
    .filter(({ count }) => count > 0)
    .map(
      ({ state, count }) =>
        `${count.toLocaleString("en-US")} ${DAEMON_STATE[state].toLowerCase()}`,
    )
    .join(", ")
