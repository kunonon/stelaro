import {
  type ClusterMapModel,
  type MapRow,
  WORKLOAD_KINDS,
  type WorkloadNode,
} from "@/domain/cluster-map"
import { selectsLabels } from "@/domain/service-ports"

// Workloads that lose ready Pods right after a Node stops and its Pods drop out.
export interface NodeLoss {
  workload: WorkloadNode
  // The number of ready Pods on that Node, and the total.
  lost: number
  ready: number
  // There are 2 or more ready Pods, all on this Node. Not said when there is only one Node.
  concentrated: boolean
  // Services that lose all backends (not those where Pods of another workload remain), and the
  // hosts that send to them.
  services: { name: string; hosts: string[] }[]
}

export interface NodeImpact {
  all: NodeLoss[]
  some: NodeLoss[]
}

const workloadsOf = (model: ClusterMapModel) =>
  model.namespaces.flatMap(({ workloads }) => workloads)

// Names of the Nodes that Pods are on.
export const mapNodes = (model: ClusterMapModel): string[] =>
  [
    ...new Set(
      workloadsOf(model).flatMap(({ pods }) =>
        pods.flatMap(({ node }) => (node ? [node] : [])),
      ),
    ),
  ].sort((a, b) => a.localeCompare(b))

// Those that place one per Node (DaemonSet) and those the Node itself holds (static Pods). Stopping
// with the Node is expected, so they are not counted.
const isPerNode = ({ kind, group, pods }: WorkloadNode) =>
  (kind === "DaemonSet" && (group === "apps" || group === "")) ||
  (kind === "Pod" && pods.some(({ owner }) => owner?.kind === "Node"))

// nodes is the number of Nodes in the cluster. Null if it could not be read, in which case the
// number of Nodes holding Pods on the map is used instead.
export function nodeImpact(
  model: ClusterMapModel,
  node: string,
  nodes: number | null,
): NodeImpact {
  const workloads = workloadsOf(model)
  const isReady = ({ health }: { health: string }) => health === "ok"
  const several = (nodes ?? mapNodes(model).length) > 1
  const losses = workloads.flatMap((workload): NodeLoss[] => {
    if (isPerNode(workload)) return []
    const ready = workload.live.filter(isReady)
    const lost = ready.filter((pod) => pod.node === node)
    if (lost.length === 0) return []
    const services = workload.services.filter((service) => {
      const behind = (pods: WorkloadNode["live"]) =>
        pods.filter(
          (pod) => isReady(pod) && selectsLabels(service.selector, pod.labels),
        )
      return (
        behind(lost).length > 0 &&
        workloads
          .filter(({ namespace }) => namespace === service.namespace)
          .flatMap(({ live }) => behind(live))
          .every((pod) => pod.node === node)
      )
    })
    return [
      {
        workload,
        lost: lost.length,
        ready: ready.length,
        concentrated:
          several && ready.length > 1 && lost.length === ready.length,
        services: services.map(({ name, ingresses, routes }) => ({
          name,
          hosts: [
            ...new Set([...ingresses, ...routes].flatMap(({ hosts }) => hosts)),
          ],
        })),
      },
    ]
  })
  return {
    all: losses.filter(({ lost, ready }) => lost === ready),
    some: losses.filter(({ lost, ready }) => lost < ready),
  }
}

// Sentences added to the impact list about what could not be fully read. kinds are those that were
// unreadable or only partly read.
export function impactGaps(kinds: readonly string[]): string[] {
  const has = (names: readonly string[]) =>
    kinds.some((kind) => names.includes(kind))
  return [
    ...(has(WORKLOAD_KINDS)
      ? [
          "Not all workloads could be read, so one workload may be listed as several.",
        ]
      : []),
    ...(has(["Service"])
      ? ["Not all Services could be read, so more of them may lose all Pods."]
      : []),
    ...(has(["Ingress", "HTTPRoute", "GRPCRoute", "Gateway API"])
      ? ["Not all Ingresses and Routes could be read, so hosts may be missing."]
      : []),
  ]
}

// Keys of rows with no Pods on the Node. Service and Route rows follow the workload above them.
export function rowsOffNode(rows: readonly MapRow[], node: string): string[] {
  let on = false
  return rows.flatMap((row) => {
    if (row.type === "workload")
      on = row.workload.pods.some((pod) => pod.node === node)
    else if (row.type === "application" || row.type === "loose") on = false
    return on ? [] : [row.key]
  })
}
