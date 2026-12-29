import { DISRUPTION_BUDGET_FIELDS, selectingLabels } from "@/domain/applied"
import { isRecord, list, record, text } from "@/domain/json"
import { controllerOf } from "@/domain/owners"
import { plural } from "@/domain/plural"
import type { Listed } from "@/domain/read-note"
import { isFinished } from "@/domain/references"
import { SERVICE_POD_FIELDS } from "@/domain/row-fields"
import { labelsOf, selectsLabels } from "@/domain/service-ports"

// What happens when a Pod is deleted. One Pod and bulk deletion use the same rules.

export const REMOVAL_POD_FIELDS: readonly string[] = [
  "metadata/name",
  "metadata/namespace",
  "spec/volumes/name",
  "spec/volumes/emptyDir",
  ...SERVICE_POD_FIELDS,
]
export const REMOVAL_SERVICE_FIELDS: readonly string[] = [
  "metadata/name",
  "metadata/namespace",
  "spec/selector",
  "spec/type",
  "spec/publishNotReadyAddresses",
]
export const REMOVAL_BUDGET_FIELDS: readonly string[] = [
  "metadata/namespace",
  ...DISRUPTION_BUDGET_FIELDS,
]
// Owner fields needed to decide whether it is recreated.
export const REMOVAL_OWNER_FIELDS: readonly string[] = [
  "metadata/uid",
  "metadata/deletionTimestamp",
  "spec/replicas",
  "spec/ordinals",
  "status/conditions",
]

// The result of reading one owner.
export type OwnerRead =
  | { state: "checking" }
  | { state: "found"; object: unknown }
  | { state: "missing" }
  | { state: "unknown"; reason: string }

export interface RemovalReads {
  services: Listed
  budgets: Listed
  // Pods in the same namespace as the Pod to delete. May include those being deleted.
  pods: Listed
}

// The object of a list row has no kind, so isFinished in references.ts cannot be used.
export const isFinishedPod = (pod: unknown): boolean => {
  const { phase } = record(record(pod).status)
  return phase === "Succeeded" || phase === "Failed"
}

const metadataOf = (object: unknown) => record(record(object).metadata)
const nameOf = (object: unknown) => text(metadataOf(object).name)

// The number at the end of a name. Null if not a StatefulSet Pod name.
export const ordinalOf = (pod: string, set: string): number | null => {
  const rest = pod.startsWith(`${set}-`) ? pod.slice(set.length + 1) : ""
  return /^\d+$/.test(rest) ? Number(rest) : null
}

// Whether the deleted Pod is recreated. The owner kind alone does not decide it, so the owner is
// read. What cannot be stated shows only the owner name.
export function recreationText(pod: unknown, read: OwnerRead): string {
  const owner = controllerOf(pod)
  if (!owner) return "Nothing will recreate this pod."
  const { group, kind, name, uid } = owner
  const who = `${kind} ${name}`
  if (group === "" && kind === "Node")
    return "The kubelet recreates this static pod, and its containers keep running."
  const isReplicas =
    (group === "apps" && kind === "ReplicaSet") ||
    (group === "" && kind === "ReplicationController")
  const isSet = group === "apps" && kind === "StatefulSet"
  const isDaemon = group === "apps" && kind === "DaemonSet"
  const isJob = group === "batch" && kind === "Job"
  // Kinds that tell how a deleted Pod is handled.
  if (!isReplicas && !isSet && !isDaemon && !isJob)
    return `Controlled by ${who}.`
  // ReplicaSet never counts finished Pods.
  if (isReplicas && isFinishedPod(pod))
    return `${who} does not count this finished pod, so deleting it starts nothing new.`
  if (read.state === "checking") return `Controlled by ${who}.`
  if (read.state === "unknown")
    return `Controlled by ${who}. Could not check whether it recreates this pod: ${read.reason}`
  if (read.state === "missing" || metadataOf(read.object).uid !== uid)
    return `${who} no longer exists, so nothing recreates this pod.`
  if (text(metadataOf(read.object).deletionTimestamp))
    return `${who} is being deleted, so nothing recreates this pod.`
  const spec = record(record(read.object).spec)
  const replicas = typeof spec.replicas === "number" ? spec.replicas : 1
  if ((isReplicas || isSet) && replicas === 0)
    return `${who} is scaled to 0, so nothing recreates this pod.`
  if (isSet) {
    const start = Number(record(spec.ordinals).start ?? 0)
    const ordinal = ordinalOf(nameOf(pod), name)
    if (ordinal !== null && (ordinal < start || ordinal >= start + replicas))
      return `${who} no longer needs this pod (it keeps ${plural(replicas, "replica")}), so nothing recreates it.`
  }
  if (isJob)
    return isFinished({ ...record(read.object), kind: "Job" })
      ? `${who} has finished, so nothing recreates this pod.`
      : `${who} may start another pod.`
  return `Recreated by ${who}.`
}

// Whether it is a StatefulSet Pod. Deleting without waiting can leave two Pods of the same name
// running.
export const isStatefulPod = (pod: unknown): boolean => {
  const owner = controllerOf(pod)
  return owner?.group === "apps" && owner.kind === "StatefulSet"
}

export const isReady = (pod: unknown): boolean =>
  !text(metadataOf(pod).deletionTimestamp) &&
  list(record(record(pod).status).conditions)
    .map(record)
    .some(({ type, status }) => type === "Ready" && status === "True")

const emptyDirsOf = (pod: unknown): string[] =>
  list(record(record(pod).spec).volumes)
    .filter(isRecord)
    .filter(({ emptyDir }) => isRecord(emptyDir))
    .map(({ name }) => text(name))

const labels = (pod: unknown) => labelsOf(metadataOf(pod).labels)

// A list cut off by the limit does not let us say "nothing remains".
const notRead = (what: string, { items, error, truncated }: Listed) =>
  items === null
    ? `Could not check ${what}${error ? `: ${error}` : ""}.`
    : truncated
      ? `Could not check all ${what}: there are too many.`
      : null

// Lists what deletion would hurt, only when it applies. removed are Pods of the same namespace.
// Order: last Ready of a Service, PodDisruptionBudget room, emptyDir, what could not be checked.
export function removalNotes(
  removed: readonly unknown[],
  { services, budgets, pods }: RemovalReads,
  // Whether to use the sentences for bulk deletion.
  many = removed.length > 1,
): string[] {
  const uids = new Set(removed.map((pod) => metadataOf(pod).uid))
  const others = (pods.items ?? []).filter(
    (pod) => !uids.has(metadataOf(pod).uid) && isReady(pod),
  )
  const ready = removed.filter(isReady)
  const one = !many
  // Services that would be left without Ready Pods by the deletion.
  const emptied = (services.items ?? []).filter((service) => {
    const { type, selector, publishNotReadyAddresses } = record(
      record(service).spec,
    )
    const wanted = labelsOf(selector)
    if (type === "ExternalName" || publishNotReadyAddresses === true)
      return false
    return (
      ready.some((pod) => selectsLabels(wanted, labels(pod))) &&
      !others.some((pod) => selectsLabels(wanted, labels(pod)))
    )
  })
  // Unless all Pods have been read, some may remain.
  const podsGap = emptied.length > 0 ? notRead("other pods", pods) : null
  const names = emptied.map(nameOf).join(", ")

  // PodDisruptionBudget does not count finished Pods.
  const live = removed.filter((pod) => !isFinishedPod(pod))
  const budgetNotes = (budgets.items ?? []).flatMap((budget) => {
    const { metadata, status } = record(budget)
    const { disruptionsAllowed, observedGeneration } = record(status)
    const covered = live.filter((pod) =>
      selectingLabels(labels(pod), {
        services: null,
        budgets: [budget],
        policies: null,
      }).some(({ kind }) => kind === "PodDisruptionBudget"),
    ).length
    // Numbers right after a change were counted with the previous settings.
    const current =
      typeof disruptionsAllowed === "number" &&
      Number(observedGeneration ?? 0) >=
        Number(record(metadata).generation ?? 0)
    return current && covered > (disruptionsAllowed as number)
      ? [
          `PodDisruptionBudget ${nameOf(budget)} allows ${
            disruptionsAllowed === 0
              ? "no disruptions"
              : `only ${plural(disruptionsAllowed as number, "disruption")}`
          } now, but a direct delete does not respect it.`,
        ]
      : []
  })

  const holding = removed.filter((pod) => emptyDirsOf(pod).length > 0)
  const unread = [
    notRead("Services", services),
    notRead("PodDisruptionBudgets", budgets),
    // The Pod list is used only to decide which Service it is the last for.
    pods.items === null && ready.length > 0
      ? notRead("other pods", pods)
      : null,
    podsGap !== null && pods.items !== null
      ? `Could not check whether ${names} keeps a ready pod: there are too many pods.`
      : null,
  ].filter((note): note is string => note !== null)
  return [
    ...(emptied.length > 0 && podsGap === null
      ? [
          one
            ? `This is the last ready pod of ${emptied.length === 1 ? "Service" : "Services"} ${names}.`
            : `${emptied.length === 1 ? "Service" : "Services"} ${names} will have no ready pods.`,
        ]
      : []),
    ...budgetNotes,
    ...(holding.length > 0
      ? [
          one
            ? `The contents of its emptyDir ${emptyDirsOf(holding[0]).length === 1 ? "volume" : "volumes"} (${emptyDirsOf(holding[0]).join(", ")}) are lost.`
            : `The contents of emptyDir volumes in ${plural(holding.length, "pod")} are lost.`,
        ]
      : []),
    ...unread,
  ]
}

// So that the bar does not get too long, lines beyond count are folded into the last line.
export const foldNotes = (notes: readonly string[], count: number): string[] =>
  notes.length <= count
    ? [...notes]
    : [...notes.slice(0, count - 1), notes.slice(count - 1).join(" ")]
