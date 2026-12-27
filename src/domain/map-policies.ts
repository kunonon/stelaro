import {
  type ClusterMapModel,
  SELECTS_NOTHING,
  type WorkloadNode,
} from "@/domain/cluster-map"
import {
  conditionsHold,
  type Direction,
  type Policy,
  peersMatch,
} from "@/domain/network-policy"
import { conditionText } from "@/domain/policy-explain"

export interface PolicyRow {
  name: string
  // The directions it acts on (Ingress, Egress).
  directions: string
  // The selection criteria.
  selects: string
  // The selected workloads. running false means it matches only the template and there are no
  // running Pods.
  workloads: { workload: WorkloadNode; running: boolean }[]
  // The explanation when no workload is selected. warning is a warning that the policy has no
  // effect.
  note: string
  warning: boolean
  // Rules with no matching peer Pod. This happens normally with permissions for optional
  // components, so it is not a warning.
  facts: string[]
}

// The NetworkPolicies of the namespace and the workloads each selects.
export function policyRows(
  model: ClusterMapModel,
  namespace: string,
): PolicyRow[] {
  const node = model.namespaces.find(({ name }) => name === namespace)
  const live = model.namespaces.flatMap(({ workloads }) =>
    workloads.flatMap((workload) => workload.live),
  )
  const idle = new Set(
    node?.loose
      .filter(({ kind }) => kind === "NetworkPolicy")
      .map(({ name }) => name),
  )
  const withoutPeers = (policy: Policy, direction: Direction) =>
    (policy[direction] ?? []).flatMap((rule, index) => {
      const known =
        rule.peers !== null &&
        !model.selectionUnsure &&
        rule.peers.every(
          (peer) =>
            // ipBlock, which can also point outside the cluster, and unread namespaces cannot be
            // said to have none.
            peer.ipBlock === null &&
            (model.scope === null || peer.namespaces === null),
        )
      return !known ||
        live.some(
          (pod) =>
            peersMatch(rule.peers, namespace, pod, model.policies) !== false,
        )
        ? []
        : [
            `${LABELS[direction]} rule ${index + 1}: no pod matches its peers right now`,
          ]
    })
  return (model.policies.policies.get(namespace) ?? [])
    .map((policy): PolicyRow => {
      const name = policy.name.slice(namespace.length + 1)
      const chosen = (labels: Record<string, string>) =>
        conditionsHold(policy.selector, labels)
      const workloads = (node?.workloads ?? []).flatMap((workload) => {
        const running = workload.live.some((pod) => chosen(pod.labels))
        return running ||
          (workload.template !== null && chosen(workload.template))
          ? [{ workload, running }]
          : []
      })
      const warning = idle.has(name)
      return {
        name,
        directions: (["ingress", "egress"] as const)
          .filter((direction) => policy[direction] !== null)
          .map((direction) => LABELS[direction])
          .join(", "),
        selects:
          policy.selector.map(conditionText).join(", ") ||
          "every pod in this namespace",
        workloads,
        note:
          workloads.length > 0
            ? ""
            : warning
              ? SELECTS_NOTHING
              : model.selectionUnsure
                ? "No pod on the map matches"
                : policy.selector.length === 0 || !node?.workloads.length
                  ? "No pods in this namespace right now"
                  : "Matches only finished pods or an old ReplicaSet",
        warning,
        facts: [
          ...withoutPeers(policy, "ingress"),
          ...withoutPeers(policy, "egress"),
        ],
      }
    })
    .sort((a, b) => a.name.localeCompare(b.name))
}

const LABELS: Record<Direction, string> = {
  ingress: "Ingress",
  egress: "Egress",
}
