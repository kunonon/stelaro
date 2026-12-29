import type { ChangeOutcome, QueuedChange, RequestBatch } from "@/domain/change"
import {
  deletionBlocker,
  isDeleting,
  isNode,
  isWorkload,
  needsTypedName,
  nodeLossText,
  terminatingText,
  whenDeletedOf,
} from "@/domain/deletion"
import { record, text, texts } from "@/domain/json"
import { labelDifferenceNotes } from "@/domain/label-differences"
import type { NamespaceGap } from "@/domain/namespace-scope"
import { uidOf } from "@/domain/overview"
import { controllerOf } from "@/domain/owners"
import { plural } from "@/domain/plural"
import { type RemovalReads, removalNotes } from "@/domain/pod-removal"
import type { Listed } from "@/domain/read-note"
import {
  isSameKind,
  kindKey,
  POD_KIND,
  type ResourceKind,
  type ResourceRef,
} from "@/domain/resource"
import { rolloutKindOf } from "@/domain/rollout"
import { restartBlocker } from "@/domain/workload-change"

// Delete or restart several selected resources one after another.

// The uid is that at selection time. A different object recreated afterwards is not changed.
export interface BulkItem extends ResourceRef {
  uid: string
}
export type BulkAction = "delete" | "restart"

const kindsOf = (items: readonly BulkItem[]): ResourceKind[] => [
  ...new Map(items.map(({ kind }) => [kindKey(kind), kind])).values(),
]

// A list read from several namespaces. gaps are the namespaces that could not be read (items is
// what could be read from the rest).
// If none could be read, items is null, error is the reason and gaps is empty.
export interface BulkListed extends Listed {
  gaps: readonly NamespaceGap[]
}

// "12 pods", "1 pod". If several kinds are mixed, "12 resources". Kind names are lowercased like
// other questions.
// CRD display names stay singular, so instead of making a plural, resources is added.
export function countText(items: readonly BulkItem[]): string {
  const [kind, ...others] = kindsOf(items)
  if (!kind || others.length > 0) return plural(items.length, "resource")
  const name = kind.kind.toLowerCase()
  if (items.length === 1) return `1 ${name}`
  return kind.label !== kind.kind && !kind.label.includes("(")
    ? `${items.length} ${kind.label.toLowerCase()}`
    : `${items.length} ${name} resources`
}

const VERBS: Record<BulkAction, string> = {
  delete: "Delete",
  restart: "Restart",
}
// Also used for the Operation Log heading and the progress line.
export const bulkLabel = (action: BulkAction, items: readonly BulkItem[]) =>
  `${VERBS[action]} ${countText(items)}`

export const canRestart = (kind: ResourceKind): boolean =>
  rolloutKindOf({
    apiVersion: `${kind.group}/${kind.version}`,
    kind: kind.kind,
  }) !== null

// The reason, decided by kind, that bulk change is impossible. null if possible.
export const bulkBlocker = (
  action: BulkAction,
  { kind }: BulkItem,
): string | null =>
  action === "restart"
    ? canRestart(kind)
      ? null
      : `${kind.kind} resources can't be restarted.`
    : (deletionBlocker(kind) ??
      (needsTypedName(kind) ? "Delete this one from its own pane." : null))

// The fields read per combination of kind and namespace.
export const BULK_DELETE_FIELDS: readonly string[] = [
  "metadata/uid",
  "metadata/name",
  "metadata/namespace",
  "metadata/ownerReferences",
  "metadata/finalizers",
  "spec/persistentVolumeClaimRetentionPolicy",
  "spec/volumeClaimTemplates/metadata/name",
]
export const BULK_RESTART_FIELDS: readonly string[] = [
  "metadata/uid",
  "metadata/generation",
  "spec/paused",
  "spec/replicas",
  "spec/ordinals",
  "spec/strategy",
  "spec/updateStrategy",
  "status",
]

const namespaceOf = (object: unknown) =>
  text(record(record(object).metadata).namespace)

// The reason, from the current state, for not sending a restart. null if it can be sent, or cannot
// be decided because unreadable.
export function restartProblem(
  { kind, uid, namespace }: BulkItem,
  { items, truncated, gaps }: BulkListed,
): string | null {
  if (items === null) return null
  const object = items.find((object) => uidOf(object) === uid)
  if (object === undefined)
    return truncated || gaps.some((gap) => gap.namespace === namespace)
      ? null
      : "It no longer exists, or it was created again under the same name."
  return restartBlocker({
    ...record(object),
    apiVersion: `${kind.group}/${kind.version}`,
    kind: kind.kind,
  })
}

const NAMES = 3
const shortNames = (names: readonly string[]) =>
  names.length > NAMES
    ? `${names.slice(0, NAMES).join(", ")}, and ${names.length - NAMES} more`
    : names.join(", ")
const named = (items: readonly BulkItem[]) =>
  shortNames(items.map(({ name }) => name))

// Among the namespaces of the selected ones, those that could not be read.
const gapsOf = (items: readonly BulkItem[], { gaps }: BulkListed) =>
  gaps.filter((gap) =>
    items.some(({ namespace }) => namespace === gap.namespace),
  )

const gapNotes = (
  what: string,
  items: readonly BulkItem[],
  list: BulkListed,
): string[] =>
  gapsOf(items, list).map(
    ({ namespace, reason }) =>
      `Could not check ${what} in ${namespace}: ${reason}`,
  )

// The sentence for what could not be checked from the list of selected ones. What is missing from a
// fully read list has already disappeared, so it is not counted.
export function uncheckedNotes(
  what: string,
  items: readonly BulkItem[],
  list: BulkListed,
): string[] {
  if (list.items === null) return [`Could not check ${what}: ${list.error}`]
  const known = new Set(list.items.map(uidOf))
  const skipped = new Set(gapsOf(items, list).map((gap) => gap.namespace))
  const missing = list.truncated
    ? items.filter(
        ({ uid, namespace }) =>
          !known.has(uid) && !skipped.has(namespace ?? ""),
      ).length
    : 0
  return [
    ...gapNotes(what, items, list),
    ...(missing > 0
      ? [
          `Could not check ${what} (${missing} of ${items.length}): there are too many to read.`,
        ]
      : []),
  ]
}

// What happens when Pods are deleted together. reads covers every namespace of the Pods being
// deleted.
export function podDeletionNotes(
  items: readonly BulkItem[],
  { pods, services, budgets }: Record<keyof RemovalReads, BulkListed>,
): string[] {
  const found = new Map((pods.items ?? []).map((pod) => [uidOf(pod), pod]))
  const removed = items.flatMap((item) => {
    const pod = found.get(item.uid)
    return pod === undefined ? [] : [{ item, pod }]
  })
  const alone = removed.filter(({ pod }) => controllerOf(pod) === null)
  const owned = removed.length - alone.length
  const namespaces = [
    ...new Set(removed.map(({ item }) => item.namespace ?? "")),
  ]
  // The unreadable namespaces count as 0, and the reason is given separately in gapNotes.
  const inside = (list: BulkListed, namespace: string): Listed => ({
    ...list,
    items:
      list.items?.filter((object) => namespaceOf(object) === namespace) ?? null,
  })
  const effects = namespaces.flatMap((namespace) =>
    removalNotes(
      removed
        .filter(({ item }) => item.namespace === namespace)
        .map(({ pod }) => pod),
      {
        pods: inside(pods, namespace),
        services: inside(services, namespace),
        budgets: inside(budgets, namespace),
      },
      true,
    ).map((note) =>
      namespaces.length > 1 && !note.startsWith("Could not")
        ? `${namespace}: ${note}`
        : note,
    ),
  )
  return [
    ...uncheckedNotes("what this affects", items, pods),
    // It is a clue to tell which Pods are being deleted, so it is shown before the impact.
    ...labelDifferenceNotes(
      removed.map(({ pod }) => pod),
      pods,
    ),
    ...(alone.length > 0
      ? [`Nothing will recreate ${named(alone.map(({ item }) => item))}.`]
      : []),
    ...(owned > 0
      ? [
          `Controllers may start new pods in place of ${alone.length > 0 ? `the other ${owned}` : "these"}.`,
        ]
      : []),
    ...new Set(effects),
    ...gapNotes("Services", items, services),
    ...gapNotes("PodDisruptionBudgets", items, budgets),
  ]
}

const hasFinalizers = (object: unknown): boolean =>
  texts(record(record(object).metadata).finalizers).length > 0

// What happens when kinds other than Pod are deleted together. lists is the list read per kind.
export function deletionEffects(
  items: readonly BulkItem[],
  lists: ReadonlyMap<string, BulkListed>,
): string[] {
  const read = items
    .filter(({ kind }) => !isSameKind(kind, POD_KIND))
    .map((item) => ({
      item,
      object: lists
        .get(kindKey(item.kind))
        ?.items?.find((object) => uidOf(object) === item.uid),
    }))
  const those = (wanted: (object: unknown) => boolean) =>
    read
      .filter(({ object }) => object !== undefined && wanted(object))
      .map(({ item }) => item)
  const owned = those((object) => controllerOf(object) !== null)
  const held = those(hasFinalizers)
  const claims = those((object) => whenDeletedOf(object) === "Delete")
  const unchecked = kindsOf(items).flatMap((kind) => {
    const list = lists.get(kindKey(kind))
    return isSameKind(kind, POD_KIND) || !list
      ? []
      : uncheckedNotes(
          `the owners and finalizers of ${kind.label}`,
          items.filter((item) => isSameKind(item.kind, kind)),
          list,
        )
  })
  const nodes = items.filter(({ kind }) => isNode(kind)).length
  return [
    ...(nodes > 0 ? [nodeLossText(nodes)] : []),
    ...(items.some(({ kind }) => isWorkload(kind))
      ? [
          `The ${items.some(({ kind }) => kind.kind === "CronJob") ? "jobs and pods" : "pods"} of the workloads are deleted too.`,
        ]
      : []),
    ...(claims.length > 0
      ? [`The PersistentVolumeClaims of ${named(claims)} are deleted too.`]
      : []),
    ...(owned.length > 0
      ? [
          `Another resource controls ${named(owned)} and may create ${owned.length === 1 ? "it" : "them"} again.`,
        ]
      : []),
    ...(held.length > 0
      ? [
          `${named(held)} ${held.length === 1 ? "stays until its" : "stay until their"} finalizers finish.`,
        ]
      : []),
    ...unchecked,
  ]
}

// The sequence of changes sent one after another. What cannot be sent gets a reason first, and the
// rest is not stopped.
// The same batch is passed to every request so the Operation Log groups them into one line.
export const bulkQueue = (
  items: readonly BulkItem[],
  {
    batch,
    done,
    problemOf,
    send,
  }: {
    batch: RequestBatch
    done: string
    problemOf: (item: BulkItem) => string | null
    send: (item: BulkItem, batch: RequestBatch) => Promise<ChangeOutcome>
  },
): QueuedChange[] =>
  items.map((item) => {
    const problem = problemOf(item)
    return {
      target: item,
      // Even if accepted, what remains until finalizers finish is not said to be deleted.
      done: (object) =>
        isDeleting(object) && hasFinalizers(object)
          ? terminatingText(item.kind, object)
          : `${done} ${item.name}`,
      ...(problem !== null && { skip: problem }),
      send: () => send(item, batch),
    }
  })
