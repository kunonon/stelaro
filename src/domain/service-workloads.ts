import type { ClusterMapModel, MapSubject } from "@/domain/cluster-map"
import { list, record, text } from "@/domain/json"
import { mainOwner } from "@/domain/owners"
import { plural } from "@/domain/plural"
import {
  apiGroupOf,
  type RelatedRef,
  type ResourceTable,
} from "@/domain/resource"
import {
  labelsOf,
  type PodPort,
  podPortFor,
  podPortsOf,
  type ServicePort,
  selectsLabels,
  servicePortLabel,
} from "@/domain/service-ports"

// The workloads one Service selects. Selecting several is often an intended setup such as canary,
// so that alone is not a caution.

export interface PodGroup {
  // Key per workload (owner uid).
  key: string
  target: RelatedRef
  pods: { labels: Record<string, string>; ports: readonly PodPort[] }[]
}

export interface SelectedWorkload {
  key: string
  target: RelatedRef
  pods: number
  // Facts about ports.
  facts: string[]
}

export interface SelectedWorkloads {
  rows: SelectedWorkload[]
  // Cautions when only some workloads declare a numeric targetPort.
  cautions: string[]
}

// Labels controllers add per Pod or per revision. Cannot be used to select between workloads.
export const GENERATED_LABELS: readonly string[] = [
  "pod-template-hash",
  "rollouts-pod-template-hash",
  "controller-revision-hash",
  "pod-template-generation",
  "statefulset.kubernetes.io/pod-name",
  "apps.kubernetes.io/pod-index",
  "controller-uid",
  "job-name",
  "batch.kubernetes.io/controller-uid",
  "batch.kubernetes.io/job-name",
  "batch.kubernetes.io/job-completion-index",
]

const nameOf = ({ target }: PodGroup) => `${target.kind} ${target.name}`

// Labels with the same value on all of the workload's Pods.
function commonLabels({ pods }: PodGroup): Map<string, string> {
  const [first, ...rest] = pods
  return new Map(
    Object.entries(first?.labels ?? {}).filter(
      ([key, value]) =>
        !GENERATED_LABELS.includes(key) &&
        rest.every(({ labels }) => labels[key] === value),
    ),
  )
}

// Labels present on all of groups whose values appear on no Pod of rest. Values are [groups value,
// rest value].
function markingLabels(
  groups: readonly PodGroup[],
  rest: readonly PodGroup[],
): Map<string, [string, string]> {
  const own = groups.map(commonLabels)
  return new Map(
    [...(own[0]?.keys() ?? [])].flatMap((key) => {
      const values = [...new Set(own.map((labels) => labels.get(key)))]
      const theirs = new Set(
        rest.flatMap(({ pods }) => pods.map(({ labels }) => labels[key])),
      )
      if (values.some((value) => value === undefined || theirs.has(value)))
        return []
      const shown = [...theirs].map((value) => value ?? "not set").sort()
      return [[key, [values.join(", "), shown.join(", ")]]]
    }),
  )
}

// Labels that distinguish declaring workloads from non-declaring ones. In the form "role (web /
// worker)", with the declaring side's value first. Labels on only one side are also clues, so check
// from both sides.
function labelDifferences(
  declaring: readonly PodGroup[],
  others: readonly PodGroup[],
): string[] {
  const found = markingLabels(declaring, others)
  for (const [key, [theirs, own]] of markingLabels(others, declaring))
    if (!found.has(key)) found.set(key, [own, theirs])
  return [...found].map(([key, [own, theirs]]) => `${key} (${own} / ${theirs})`)
}

export function selectedWorkloads(
  ports: readonly ServicePort[],
  groups: readonly PodGroup[],
): SelectedWorkloads {
  const declares = (
    { pods }: PodGroup,
    { targetPort, protocol }: ServicePort,
  ) =>
    pods.some((pod) =>
      pod.ports.some(
        (port) => port.port === targetPort && port.protocol === protocol,
      ),
    )
  // Numeric targetPorts where declaring and non-declaring workloads are mixed. Two ports going to
  // the same number get one caution.
  const mixed = ports.filter(
    (port, at) =>
      typeof port.targetPort === "number" &&
      groups.some((group) => declares(group, port)) &&
      groups.some((group) => !declares(group, port)) &&
      ports.findIndex(
        ({ targetPort, protocol }) =>
          targetPort === port.targetPort && protocol === port.protocol,
      ) === at,
  )
  return {
    rows: groups.map((group) => ({
      key: group.key,
      target: group.target,
      pods: group.pods.length,
      facts: [
        ...mixed.map(
          (port) =>
            `Port ${port.targetPort} (${port.protocol}) is ${declares(group, port) ? "" : "not "}declared`,
        ),
        // A named targetPort does not include Pods lacking that port.
        ...ports.flatMap((port) => {
          const without = group.pods.filter(
            (pod) => podPortFor(port, pod.ports) === null,
          ).length
          if (without === 0) return []
          const which =
            without === group.pods.length
              ? "No pod has"
              : `${without} of ${plural(group.pods.length, "pod")} ${without === 1 ? "does" : "do"} not have`
          return [
            `${which} a port named ${port.targetPort} (${port.protocol}), so ${without === group.pods.length ? "none is an endpoint" : without === 1 ? "it is not an endpoint" : "they are not endpoints"} for port ${servicePortLabel(port)}`,
          ]
        }),
      ],
    })),
    cautions: mixed.map((port) => {
      const declaring = groups.filter((group) => declares(group, port))
      const others = groups.filter((group) => !declares(group, port))
      const labels = labelDifferences(declaring, others)
      return [
        `Port ${port.targetPort} (${port.protocol}) is declared by ${declaring.map(nameOf).join(", ")} but not by ${others.map(nameOf).join(", ")}.`,
        "Declaring a port is optional, so this may be intended.",
        labels.length > 0
          ? `Labels that tell them apart: ${labels.join("; ")}.`
          : "No single label tells them apart.",
      ].join(" ")
    }),
  }
}

export const REPLICA_SET_OWNER_FIELDS: readonly string[] = [
  "metadata/uid",
  "metadata/ownerReferences",
]

interface Owner {
  apiVersion: string
  kind: string
  name: string
  uid: string
  controller: boolean
}

const ownersIn = (object: unknown): Owner[] =>
  list(record(record(object).metadata).ownerReferences)
    .map(record)
    .map((owner) => ({
      apiVersion: text(owner.apiVersion),
      kind: text(owner.kind),
      name: text(owner.name),
      uid: text(owner.uid),
      controller: owner.controller === true,
    }))

const isReplicaSet = ({ kind, apiVersion }: Owner) =>
  kind === "ReplicaSet" && apiGroupOf(apiVersion) === "apps"

// Groups Pods by owner. A ReplicaSet is lifted to its owner (Deployment and so on) if read.
// Finished Pods are not endpoints, so not counted. unresolved is the uids of ReplicaSets not in
// replicaSets.
export function podGroupsOf(
  pods: ResourceTable,
  replicaSets: ResourceTable | null,
): { groups: PodGroup[]; replicaSetPods: boolean; unresolved: string[] } {
  const parents = new Map(
    (replicaSets?.rows ?? []).map(({ object }) => [
      text(record(record(object).metadata).uid),
      mainOwner(ownersIn(object)),
    ]),
  )
  const groups = new Map<string, PodGroup>()
  const seen = new Set<string>()
  for (const { name, namespace, object } of pods.rows) {
    const metadata = record(record(object).metadata)
    const phase = text(record(record(object).status).phase)
    if (phase === "Succeeded" || phase === "Failed") continue
    const direct = mainOwner(ownersIn(object))
    if (direct && isReplicaSet(direct)) seen.add(direct.uid)
    // Node-owned Pods (static Pods) are treated as standalone Pods, as on the map.
    const owner =
      direct && direct.kind !== "Node"
        ? (parents.get(direct.uid) ?? direct)
        : null
    const key = owner?.uid ?? text(metadata.uid)
    const group = groups.get(key) ?? {
      key,
      target: {
        group: owner ? apiGroupOf(owner.apiVersion) : "",
        kind: owner?.kind ?? "Pod",
        namespace,
        name: owner?.name ?? name,
      },
      pods: [],
    }
    group.pods.push({
      labels: labelsOf(metadata.labels),
      ports: podPortsOf(object),
    })
    groups.set(key, group)
  }
  return {
    groups: [...groups.values()].sort((a, b) =>
      nameOf(a).localeCompare(nameOf(b)),
    ),
    replicaSetPods: seen.size > 0,
    unresolved: [...seen].filter((uid) => !parents.has(uid)).sort(),
  }
}

// Services of the thing selected on the map that also select other workloads. If some ReplicaSet
// was not lifted to an owner (unowned), one Deployment's old and new revisions look like different
// workloads, so no caution (same as Overview).
export function sharedServices(
  model: ClusterMapModel,
  { services, namespace }: MapSubject,
): (SelectedWorkloads & { key: string; name: string; unowned: boolean })[] {
  const workloads =
    model.namespaces.find(({ name }) => name === namespace)?.workloads ?? []
  return services.flatMap((service) => {
    const selected = workloads.filter((workload) =>
      workload.services.some(({ key }) => key === service.key),
    )
    const unowned = selected.some((workload) => workload.unowned)
    const groups = selected.map((workload) => ({
      key: workload.key,
      target: {
        group: workload.group,
        kind: workload.kind,
        namespace,
        name: workload.name,
      },
      pods: workload.live.filter((pod) =>
        selectsLabels(service.selector, pod.labels),
      ),
    }))
    if (groups.length < 2) return []
    const { rows, cautions } = selectedWorkloads(service.servicePorts, groups)
    return [
      {
        key: service.key,
        name: service.name,
        rows,
        cautions: unowned ? [] : cautions,
        unowned,
      },
    ]
  })
}
