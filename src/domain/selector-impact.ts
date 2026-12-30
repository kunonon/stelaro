import {
  type AppliedReads,
  type Selecting,
  type SelectorKind,
  selectingLabels,
} from "@/domain/applied"
import type { Forecast, ManifestChange } from "@/domain/forecast"
import { isRecord, list, record, text } from "@/domain/json"
import { controllerOf } from "@/domain/owners"
import { plural } from "@/domain/plural"
import { apiGroupOf } from "@/domain/resource"
import {
  labelsOf,
  type PodPort,
  podPortFor,
  podPortsOf,
  selectsLabels,
  servicePortLabel,
  servicePortsOf,
} from "@/domain/service-ports"

// What drops out of selection and what newly matches when labels, selectors or port names change.

// The lists that were read. Unread kinds are null.
export type SelectorReads = Omit<AppliedReads, "autoscalers">

export interface SelectorChanges {
  leaves: Selecting[]
  joins: Selecting[]
  stays: Selecting[]
}

// What drops out, newly matches and stays the same when Pod labels change from before to after.
export function selectorChanges(
  before: Record<string, string>,
  after: Record<string, string>,
  reads: SelectorReads,
): SelectorChanges {
  const was = selectingLabels(before, reads)
  const will = selectingLabels(after, reads)
  const has = (entries: Selecting[], { kind, name }: Selecting) =>
    entries.some((entry) => entry.kind === kind && entry.name === name)
  return {
    leaves: was.filter((entry) => !has(will, entry)),
    joins: will.filter((entry) => !has(was, entry)),
    stays: will.filter((entry) => has(was, entry)),
  }
}

// Labels and ports of the Pods the body creates.
interface PodShape {
  labels: Record<string, string>
  ports: PodPort[]
}

export type SelectorEdit =
  | { type: "pods"; before: PodShape; after: PodShape; labels: boolean }
  | { type: "service"; before: unknown; after: unknown }

const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b)
const sorted = (labels: Record<string, string>) =>
  Object.entries(labels).sort(([a], [b]) => (a < b ? -1 : 1))

const isKind = (object: unknown, group: string, kind: string) => {
  const found = record(object)
  return found.kind === kind && apiGroupOf(text(found.apiVersion)) === group
}
export const isCronJob = (object: unknown) => isKind(object, "batch", "CronJob")
const isPod = (object: unknown) => isKind(object, "", "Pod")

// Kinds (group/kind) that create Pods from spec.template. A CRD's spec.template is not necessarily
// a Pod template (in SealedSecret it is a Secret template), so only known kinds are checked.
const TEMPLATE_KINDS = new Set([
  "apps/Deployment",
  "apps/StatefulSet",
  "apps/DaemonSet",
  "apps/ReplicaSet",
  "/ReplicationController",
  "batch/Job",
  "argoproj.io/Rollout",
])

function podShapeOf(object: unknown): PodShape | null {
  const { apiVersion, kind } = record(object)
  if (
    !isPod(object) &&
    !isCronJob(object) &&
    !TEMPLATE_KINDS.has(`${apiGroupOf(text(apiVersion))}/${text(kind)}`)
  )
    return null
  const { spec } = record(object)
  const pod = isPod(object)
    ? object
    : record(isCronJob(object) ? record(record(spec).jobTemplate).spec : spec)
        .template
  return isRecord(pod)
    ? { labels: labelsOf(record(pod.metadata).labels), ports: podPortsOf(pod) }
    : null
}

const portNames = ({ ports }: PodShape) =>
  ports
    .filter(({ name }) => name !== "")
    .map(({ name, protocol }) => `${name}/${protocol}`)
    .sort()

// Whether the change needs a warning. Returns only when Pod labels or named ports, or a Service's
// selector or targetPort, change.
export function selectorEdit({
  before,
  after,
}: ManifestChange): SelectorEdit | null {
  if (isKind(after, "", "Service")) {
    const partsOf = (object: unknown) => {
      const { selector, ...spec } = record(record(object).spec)
      return [
        sorted(labelsOf(selector)),
        // The Service-side number does not change which Pod or port is reached. If targetPort is
        // omitted, the number becomes targetPort.
        servicePortsOf(spec)
          .map(({ protocol, targetPort }) =>
            JSON.stringify([protocol, targetPort]),
          )
          .sort(),
      ]
    }
    return record(record(after).spec).type === "ExternalName" ||
      same(partsOf(before), partsOf(after))
      ? null
      : { type: "service", before, after }
  }
  const was = podShapeOf(before)
  const will = podShapeOf(after)
  if (was === null || will === null) return null
  const labels = !same(sorted(was.labels), sorted(will.labels))
  return labels || !same(portNames(was), portNames(will))
    ? { type: "pods", before: was, after: will, labels }
    : null
}

const isLive = (pod: unknown) => {
  const { phase } = record(record(pod).status)
  return phase !== "Succeeded" && phase !== "Failed"
}
const metadataOf = (object: unknown) => record(record(object).metadata)
const podLabels = (pod: unknown) => labelsOf(metadataOf(pod).labels)

// Whether the Pod belongs to the edited resource. Deployment and CronJob have ReplicaSet and Job
// between, so decide by the names controllers give.
function isOwn(pod: unknown, object: unknown): boolean {
  const { name, uid } = metadataOf(object)
  if (isPod(object)) return metadataOf(pod).uid === uid
  const owner = controllerOf(pod)
  if (!owner) return false
  if (owner.uid === uid) return true
  if (isCronJob(object))
    return (
      owner.kind === "Job" &&
      owner.name.startsWith(`${name}-`) &&
      /^\d+$/.test(owner.name.slice(text(name).length + 1))
    )
  const labels = podLabels(pod)
  return (
    owner.kind === "ReplicaSet" &&
    ["pod-template-hash", "rollouts-pod-template-hash"].some(
      (key) => labels[key] && owner.name === `${name}-${labels[key]}`,
    )
  )
}

const forecast = (
  id: string,
  tone: Forecast["tone"],
  text: string,
  details: string[] = [],
): Forecast => ({
  id: `selector:${id}`,
  group: "traffic",
  tone,
  text: `Selector impact: ${text}`,
  details: [...new Set(details)],
})

const names = (entries: { name: string }[]) =>
  entries.map(({ name }) => name).join(", ")
const PLURALS: Record<SelectorKind, string> = {
  Service: "Services",
  PodDisruptionBudget: "PodDisruptionBudgets",
  NetworkPolicy: "NetworkPolicies",
}
const verb = (entries: unknown[], one: string) =>
  entries.length === 1 ? `${one}s` : one
const subject = (kind: SelectorKind, entries: Selecting[]) =>
  `${entries.length === 1 ? kind : PLURALS[kind]} ${names(entries)}`

export interface PodList {
  items: readonly unknown[] | null
  // Why it was not read completely. Empty if it was.
  gap: string
}

// Whether there is a Service that drops out and it must be checked whether other Pods remain.
export const needsOtherPods = (
  edit: SelectorEdit,
  reads: SelectorReads,
): boolean =>
  edit.type === "service" ||
  (edit.labels &&
    selectorChanges(edit.before.labels, edit.after.labels, reads).leaves.some(
      ({ kind }) => kind === "Service",
    ))

// Changes to a Pod template or a standalone Pod.
export function podSelectorForecasts(
  object: unknown,
  { before, after }: Extract<SelectorEdit, { type: "pods" }>,
  reads: SelectorReads,
  pods: PodList,
  // Whether all three kinds were read completely. If not, do not say "there are no others".
  complete: boolean,
  // When it takes effect. If omitted, the text for saving the body.
  when = isPod(object)
    ? "Takes effect as soon as you save."
    : isCronJob(object)
      ? "Takes effect from the next Job."
      : "Takes effect as pods are replaced.",
): Forecast[] {
  const { leaves, joins, stays } = selectorChanges(
    before.labels,
    after.labels,
    reads,
  )
  const of = (entries: Selecting[], kind: SelectorKind) =>
    entries.filter((entry) => entry.kind === kind)
  const declares = (
    shape: PodShape,
    port: { targetPort: number | string; protocol: string },
  ) => podPortFor(port, shape.ports) !== null

  // Whether other Pods remain. If not, endpoints vanish.
  const lost = of(leaves, "Service").map(({ name, object: service }) => {
    const selector = labelsOf(record(record(service).spec).selector)
    const others = (pods.items ?? []).filter(
      (pod) =>
        isLive(pod) &&
        !isOwn(pod, object) &&
        selectsLabels(selector, podLabels(pod)),
    ).length
    return others > 0
      ? {
          empty: false,
          line: `${name}: still selects ${plural(others, "other pod")}.`,
        }
      : pods.items === null || pods.gap !== ""
        ? {
            empty: false,
            line: `${name}: can't check whether other pods still match${pods.gap ? ` (${pods.gap})` : ""}.`,
          }
        : {
            empty: true,
            line: `${name}: no other pod matches, so it will have no pods to send traffic to.`,
          }
  })
  const leaving = of(leaves, "Service")
  const joining = of(joins, "Service")
  const budgets = of(leaves, "PodDisruptionBudget")
  const covered = of(joins, "PodDisruptionBudget")
  const loosened = of(leaves, "NetworkPolicy")
  const restricted = of(joins, "NetworkPolicy")
  const remaining = [...of(stays, "NetworkPolicy"), ...restricted]

  // Named ports that the changed Pod lacks. Those already missing are not this change's fault.
  const missing = (entry: Selecting, name: string, protocol: string) => {
    const port = { targetPort: name, protocol }
    return (
      !declares(after, port) &&
      (declares(before, port) || joins.includes(entry))
    )
  }
  const current = [...stays, ...joins]
  const servicePorts = of(current, "Service").flatMap((entry) =>
    servicePortsOf(record(entry.object).spec).flatMap((port) =>
      typeof port.targetPort === "string" &&
      missing(entry, port.targetPort, port.protocol)
        ? [
            `Service ${entry.name}, port ${servicePortLabel(port)}: targetPort ${port.targetPort} (${port.protocol})`,
          ]
        : [],
    ),
  )
  const policyPorts = of(current, "NetworkPolicy").flatMap((entry) =>
    list(record(record(entry.object).spec).ingress).flatMap((rule) =>
      list(record(rule).ports).flatMap((value) => {
        const { port, protocol } = record(value)
        const used = text(protocol) || "TCP"
        return typeof port === "string" && missing(entry, port, used)
          ? [`NetworkPolicy ${entry.name}: ingress port ${port} (${used})`]
          : []
      }),
    ),
  )
  const items = [
    ...(leaving.length > 0
      ? [
          forecast(
            "service-leaves",
            lost.some(({ empty }) => empty) ? "warning" : "effect",
            `${subject("Service", leaving)} ${verb(leaving, "stop")} selecting these pods`,
            [when, ...lost.map(({ line }) => line)],
          ),
        ]
      : []),
    ...(joining.length > 0
      ? [
          forecast(
            "service-joins",
            "effect",
            `${subject("Service", joining)} ${verb(joining, "start")} sending traffic to these pods`,
            [when, ...joining.map(({ name, why }) => `${name}: ${why}.`)],
          ),
        ]
      : []),
    ...([...servicePorts, ...policyPorts].length > 0
      ? [
          forecast(
            "ports",
            "warning",
            "these pods do not declare port names that Services or NetworkPolicies refer to",
            [when, ...servicePorts, ...policyPorts],
          ),
        ]
      : []),
    ...(loosened.length > 0
      ? [
          forecast(
            "policy-leaves",
            // If policies remain, traffic allowed only by the dropped ones stops.
            remaining.length > 0 ? "warning" : "effect",
            `${subject("NetworkPolicy", loosened)} ${verb(loosened, "stop")} applying to these pods`,
            [
              when,
              ...(remaining.length > 0
                ? [
                    `Still selected by ${names(remaining)}. Traffic that only ${names(loosened)} allowed may be blocked.`,
                  ]
                : complete
                  ? ["No NetworkPolicy selects them after that."]
                  : []),
            ],
          ),
        ]
      : []),
    ...(restricted.length > 0
      ? [
          forecast(
            "policy-joins",
            "warning",
            `${subject("NetworkPolicy", restricted)} ${verb(restricted, "start")} applying to these pods`,
            [
              when,
              ...restricted.map(({ name, why }) => `${name}: ${why}.`),
              "Traffic that these policies do not allow may be blocked.",
            ],
          ),
        ]
      : []),
    ...(budgets.length > 0
      ? [
          forecast(
            "budget-leaves",
            "effect",
            `${subject("PodDisruptionBudget", budgets)} ${verb(budgets, "stop")} covering these pods`,
            [when],
          ),
        ]
      : []),
    ...(covered.length > 0
      ? [
          forecast(
            "budget-joins",
            "effect",
            `${subject("PodDisruptionBudget", covered)} ${verb(covered, "start")} covering these pods`,
            [when],
          ),
        ]
      : []),
  ]
  return items.length > 0 || !complete
    ? items
    : [
        forecast(
          "none",
          "note",
          "no Service, NetworkPolicy, or PodDisruptionBudget starts or stops selecting these pods",
        ),
      ]
}

// Service changes. Lists the Pods that become endpoints per owner.
export function serviceSelectorForecasts(
  { before, after }: Extract<SelectorEdit, { type: "service" }>,
  { items, gap }: PodList,
): Forecast[] {
  if (items === null) return []
  const live = items.filter(isLive)
  const selected = (object: unknown) => {
    const { selector, type } = record(record(object).spec)
    const wanted = labelsOf(selector)
    return type === "ExternalName"
      ? []
      : live.filter((pod) => selectsLabels(wanted, podLabels(pod)))
  }
  const was = selected(before)
  const will = selected(after)
  const leaves = was.filter((pod) => !will.includes(pod))
  const joins = will.filter((pod) => !was.includes(pod))
  const when = "Takes effect as soon as you save."
  const groups = (pods: unknown[]) => {
    const counts = new Map<string, number>()
    for (const pod of pods) {
      const owner = controllerOf(pod)
      const key = owner
        ? `${owner.kind} ${owner.name}`
        : `Pod ${text(metadataOf(pod).name)}`
      counts.set(key, (counts.get(key) ?? 0) + 1)
    }
    return [...counts].map(([key, count]) => `${key}: ${plural(count, "pod")}`)
  }
  const noSelector =
    Object.keys(labelsOf(record(record(after).spec).selector)).length === 0
  // If not read completely, some of the rest may match.
  const empty = will.length === 0 && (noSelector || gap === "")
  const unnamed = servicePortsOf(record(after).spec).flatMap((port) => {
    const without = will.filter(
      (pod) => podPortFor(port, podPortsOf(pod)) === null,
    )
    return without.length === 0
      ? []
      : [
          `Port ${servicePortLabel(port)}: targetPort ${port.targetPort} (${port.protocol}) is not declared by ${without.length} of ${plural(will.length, "pod")}`,
        ]
  })
  return [
    ...(empty
      ? [
          forecast("empty", "warning", "this Service will select no pods", [
            when,
            ...(noSelector
              ? [
                  "Without a selector, Kubernetes does not manage its endpoints.",
                ]
              : []),
          ]),
        ]
      : []),
    ...(leaves.length > 0
      ? [
          forecast(
            "leaves",
            empty ? "warning" : "effect",
            `stops selecting ${plural(leaves.length, "pod")}`,
            [when, ...groups(leaves)],
          ),
        ]
      : []),
    ...(joins.length > 0
      ? [
          forecast(
            "joins",
            "effect",
            `starts selecting ${plural(joins.length, "pod")}`,
            [when, ...groups(joins)],
          ),
        ]
      : []),
    ...(unnamed.length > 0
      ? [
          forecast(
            "ports",
            "warning",
            "some selected pods do not declare the port name",
            [when, ...unnamed],
          ),
        ]
      : []),
    ...(!empty && leaves.length + joins.length + unnamed.length === 0 && !gap
      ? [
          forecast(
            "none",
            "note",
            `still selects the same ${plural(will.length, "pod")}`,
          ),
        ]
      : []),
  ]
}
