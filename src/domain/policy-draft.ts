import { dnsReach } from "@/domain/cluster-dns"
import {
  type ClusterMapModel,
  type PodNode,
  subjectOf,
  type WorkloadNode,
} from "@/domain/cluster-map"
import type { Forecast } from "@/domain/forecast"
import { list } from "@/domain/json"
import {
  type Direction,
  evaluate,
  isolatedBy,
  judge,
  noPorts,
  type PolicySource,
  type PortRef,
  representativePods,
  sideAt,
  withPolicies,
} from "@/domain/network-policy"
import { diffForecasts, policyDiff, runToEnd } from "@/domain/policy-diff"
import { labelsOf } from "@/domain/service-ports"
import { GENERATED_LABELS } from "@/domain/service-workloads"

// A NetworkPolicy draft that lets only one port of blocked traffic through. Existing policies are
// not rewritten; one is added on the missing side.

export interface DraftEnd {
  workload: WorkloadNode
  // Pods examined. When a Pod is selected, only that Pod.
  live: PodNode[]
}

export interface PolicyDraft {
  // The missing side.
  side: Direction
  namespace: string
  name: string
  manifest: unknown
}

export type DraftPlan =
  | { error: string }
  | {
      drafts: PolicyDraft[]
      // Traffic that changes if all drafts are added.
      effects: Forecast[]
      // Traffic from the sending side to DNS. Includes undecidable reasons. Empty if neither side
      // is restricted.
      dns: string[]
    }

// Ports declared by destination containers.
export function draftPorts(pods: readonly PodNode[]): PodNode["ports"] {
  const found = new Map<string, PodNode["ports"][number]>()
  for (const port of pods.flatMap(({ ports }) => ports)) {
    const key = `${port.protocol} ${port.port}`
    if (!found.get(key)?.name) found.set(key, port)
  }
  return [...found.values()].sort((a, b) => a.port - b.port)
}

// The selector for a workload's Pods. Labels controllers add per revision or run do not match the
// next Pod and are removed. For kinds without selectors (CronJob, bare Pod) and Jobs that select
// only by assigned labels, it is made from Pod labels. Null if no label remains.
export function workloadSelector({
  selector,
  template,
  live,
}: WorkloadNode): Record<string, unknown> | null {
  const own = (labels: Record<string, string>) =>
    Object.fromEntries(
      Object.entries(labels).filter(([key]) => !GENERATED_LABELS.includes(key)),
    )
  const matchLabels = own(labelsOf(selector?.matchLabels))
  const matchExpressions = list(selector?.matchExpressions)
  const named = Object.keys(matchLabels).length > 0
  if (named || matchExpressions.length > 0)
    return {
      ...(named ? { matchLabels } : {}),
      ...(matchExpressions.length > 0 ? { matchExpressions } : {}),
    }
  const [first, ...rest] = live
  const common = own(
    template ??
      Object.fromEntries(
        Object.entries(first?.labels ?? {}).filter(([key, value]) =>
          rest.every(({ labels }) => labels[key] === value),
        ),
      ),
  )
  return Object.keys(common).length > 0 ? { matchLabels: common } : null
}

// The usable name length.
const MAX_NAME = 253

const refOf = ({ namespace, name }: WorkloadNode) => `${namespace}/${name}`

// A draft that lets `port` through from `from` to `to`. ponytail: computes the difference without
// yielding midway. Only pairs of Pods the draft selects are examined, about the same as
// reachability for the selected target (accessMap). If it gets heavy, chunk it as usePolicyPreview
// does.
export function draftPolicies(
  model: ClusterMapModel,
  from: DraftEnd,
  to: DraftEnd,
  port: PortRef,
): DraftPlan {
  const { policy } = model
  if (policy === null) return { error: "Not all policies could be read." }
  const found = representativePods(from.live, policy).flatMap((sender) =>
    representativePods(to.live, policy).flatMap((receiver) =>
      sender === receiver ? [] : [{ sender, receiver }],
    ),
  )
  const results = found.map(({ sender, receiver }) =>
    evaluate(sender, receiver, policy),
  )
  if (results.some(({ hostNetwork }) => hostNetwork))
    return {
      error:
        "Some of these pods use the host network. Whether NetworkPolicy applies to them depends on the network plugin.",
    }
  const lacking = (["egress", "ingress"] as const).filter((side) =>
    results.some((result) => noPorts(sideAt(result[side], port).sure)),
  )
  const label = `${port.protocol} ${port.port}`
  if (lacking.length === 0) return { error: `${label} is already allowed.` }

  const ends = { egress: from.workload, ingress: to.workload }
  const selectors = {
    egress: workloadSelector(from.workload),
    ingress: workloadSelector(to.workload),
  }
  for (const side of ["egress", "ingress"] as const)
    if (selectors[side] === null)
      return {
        error: `No label identifies the pods of ${refOf(ends[side])}, so a policy cannot select them.`,
      }
  const crosses = from.workload.namespace !== to.workload.namespace
  // Selects the peer namespace by its name label.
  const NAME = "kubernetes.io/metadata.name"
  const drafts: PolicyDraft[] = []
  for (const side of lacking) {
    const { namespace } = ends[side]
    const peerSide = side === "egress" ? "ingress" : "egress"
    const peer = ends[peerSide].namespace
    if (crosses && policy.namespaces.get(peer)?.[NAME] !== peer)
      return {
        error: `The ${NAME} label of namespace ${peer} could not be read, so a policy cannot select it.`,
      }
    const taken =
      model.namespaces.find((entry) => entry.name === namespace)?.policies ?? []
    const base =
      `allow-${from.workload.name}-to-${to.workload.name}-${port.port}-${side}`
        .toLowerCase()
        .slice(0, MAX_NAME - 4)
        .replace(/[^a-z0-9]+$/, "")
    let name = base
    for (let next = 2; taken.includes(name); next += 1) name = `${base}-${next}`
    drafts.push({
      side,
      namespace,
      name,
      manifest: {
        apiVersion: "networking.k8s.io/v1",
        kind: "NetworkPolicy",
        metadata: { name, namespace },
        spec: {
          podSelector: selectors[side],
          policyTypes: [side === "egress" ? "Egress" : "Ingress"],
          [side]: [
            {
              // Namespace and Pod conditions go in one element. Separating them means "either",
              // widening the range.
              [side === "egress" ? "to" : "from"]: [
                {
                  ...(crosses
                    ? { namespaceSelector: { matchLabels: { [NAME]: peer } } }
                    : {}),
                  podSelector: selectors[peerSide],
                },
              ],
              ports: [{ protocol: port.protocol, port: port.port }],
            },
          ],
        },
      },
    })
  }

  const after = withPolicies(
    policy,
    [],
    drafts.map(({ manifest }) => manifest as PolicySource),
  )
  const afterText = drafts.length > 1 ? "with both drafts" : "with this draft"
  const effects = diffForecasts(
    runToEnd(
      policyDiff(
        model.namespaces.flatMap((namespace) => namespace.workloads),
        policy,
        after,
        drafts.map(({ namespace, name }) => `${namespace}/${name}`),
        afterText,
      ),
    ),
    afterText,
  )
  const left = found
    .map(
      ({ sender, receiver }) =>
        judge(evaluate(sender, receiver, after), port).state,
    )
    .filter((state) => state !== "allowed")
  const blocked = left.filter((state) => state === "blocked").length
  const note = (id: string, text: string): Forecast => ({
    id: `draft:${id}`,
    group: "traffic",
    tone: "note",
    text,
    details: [],
  })
  const subject = subjectOf(model, {
    type: "workload",
    key: from.workload.key,
  })
  const dns =
    subject &&
    dnsReach({ ...model, policy: after }, { ...subject, live: from.live })
  return {
    drafts,
    effects: [
      ...(left.length === 0
        ? []
        : [
            {
              ...note(
                "blocked",
                blocked === 0
                  ? `Cannot tell whether ${label} passes for every pod ${afterText}`
                  : `${label} stays blocked for ${blocked === found.length ? "all" : "some"} pods ${afterText}`,
              ),
              tone: "warning" as const,
            },
          ]),
      ...effects,
      ...(model.scope === null
        ? []
        : [
            note(
              "scope",
              `Only namespace ${model.scope} was read. Effects on other namespaces are not shown.`,
            ),
          ]),
      ...(model.selectionUnsure
        ? [
            note(
              "partial",
              "Not all pods and workloads were read. Effects on the others are not shown.",
            ),
          ]
        : []),
    ],
    dns:
      dns &&
      (dns.caution ||
        from.live.some((pod) => isolatedBy("egress", pod, after).length > 0))
        ? dns.lines
        : [],
  }
}
