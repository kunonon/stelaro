// Stops a StatefulSet update with partition and advances one at a time from the high numbers. The
// controller replaces only Pods whose position in the sequence (starting at 0; the number minus
// ordinals.start) is at or above partition.
import type { ObjectChange, ResultLine } from "@/domain/change"
import { record, text } from "@/domain/json"
import { ordinalRange } from "@/domain/ordinals"
import { controllerOf } from "@/domain/owners"
import { plural } from "@/domain/plural"
import { isReady, ordinalOf } from "@/domain/pod-removal"
import {
  isObserved,
  podCounts,
  rolloutCounts,
  rolloutKindOf,
  rolloutSettings,
} from "@/domain/rollout"
import { NOT_OBSERVED, rolloutLine } from "@/domain/workload-change"
import type { WorkloadPods } from "@/domain/workload-pods"

const specOf = (object: unknown) => record(record(object).spec)
const statusOf = (object: unknown) => record(record(object).status)
const metadataOf = (object: unknown) => record(record(object).metadata)

// Pod fields read before advancing.
export const UPDATE_POD_FIELDS: readonly string[] = [
  "metadata/name",
  "metadata/labels/controller-revision-hash",
  "metadata/ownerReferences",
  "metadata/deletionTimestamp",
  "status/conditions/type",
  "status/conditions/status",
]

interface ReplicaPod {
  revision: string
  ready: boolean
  deleting: boolean
}

// Pods per number. If unreadable, or cut off by the limit and undecidable, the reason.
export type ReplicaPods =
  | { state: "read"; pods: ReadonlyMap<number, ReplicaPod> }
  | { state: "unread"; reason: string }

export function replicaPods(
  object: unknown,
  rows: readonly { name: string; object?: unknown }[],
  truncated: boolean,
): ReplicaPods {
  if (truncated) return { state: "unread", reason: "there are too many pods" }
  const { name, uid } = metadataOf(object)
  const pods = new Map<number, ReplicaPod>()
  for (const row of rows) {
    const ordinal = ordinalOf(row.name, text(name))
    if (ordinal === null || controllerOf(row.object)?.uid !== uid) continue
    const { labels, deletionTimestamp } = metadataOf(row.object)
    pods.set(ordinal, {
      revision: text(record(labels)["controller-revision-hash"]),
      ready: isReady(row.object),
      deleting: text(deletionTimestamp) !== "",
    })
  }
  return { state: "read", pods }
}

const nameAt = (object: unknown, index: number) =>
  `${text(metadataOf(object).name)}-${ordinalRange(object).start + index}`

// The reason not to send, common to the 3 operations. Until the controller has read the latest
// change, the status revisions are the previous ones, so we would mistake which Pods will be
// replaced.
function blockerOf(object: unknown): string | null {
  if (rolloutSettings(object).onDelete)
    return "Update strategy is OnDelete. Pods are updated only when you delete them."
  return isObserved(object) ? null : NOT_OBSERVED
}

export const holdBlocker = (object: unknown): string | null =>
  blockerOf(object) ??
  (rolloutSettings(object).partition >= podCounts(object).desired
    ? "Updates are already held."
    : null)

export const releaseBlocker = (object: unknown): string | null =>
  blockerOf(object) ??
  (rolloutSettings(object).partition === 0 ? "Updates are not held." : null)

const isOrdered = (object: unknown) =>
  specOf(object).podManagementPolicy !== "Parallel"

// With ordered updates, a broken Pod is not replaced until it becomes Ready or is deleted, even if
// the template is fixed.
const stuckText = (name: string) =>
  `${name} is not ready and is not on the new revision. With the OrderedReady policy, the controller does not replace it until it becomes ready or you delete it.`

export type NextUpdate =
  // The partition at which only that Pod is replaced. Always lower than the current value.
  { name: string; partition: number } | { blocked: string }

// The next one to advance: the highest-numbered of the Pods not yet on the new revision. Does not
// advance when 2 or more could be replaced (missing numbers are created with the new revision after
// advancing). read is null if the Pods under it have not finished loading.
export function nextUpdate(
  object: unknown,
  read: ReplicaPods | null,
): NextUpdate {
  const blocked = blockerOf(object)
  if (blocked) return { blocked }
  const { partition } = rolloutSettings(object)
  if (partition === 0)
    return { blocked: "Updates are not held. Use Hold updates first." }
  const revision = text(statusOf(object).updateRevision)
  if (!revision)
    return { blocked: "The new revision has not been reported yet." }
  if (read === null) return { blocked: "Reading pods…" }
  if (read.state === "unread")
    return {
      blocked: `Could not check which pods are on the new revision: ${read.reason}`,
    }
  const { start } = ordinalRange(object)
  for (let index = podCounts(object).desired - 1; index >= 0; index -= 1) {
    const pod = read.pods.get(start + index)
    if (pod && !pod.deleting && pod.revision === revision) continue
    const name = nameAt(object, index)
    if (index >= partition)
      return {
        blocked:
          pod && !pod.deleting && !pod.ready && isOrdered(object)
            ? stuckText(name)
            : `${name} is already being replaced. Wait until it is ready.`,
      }
    return !pod || pod.deleting
      ? {
          blocked: `${name} is being created or deleted. Wait until it is running.`,
        }
      : { name, partition: index }
  }
  return { blocked: "Every pod is already on the new revision." }
}

// Changes only partition. Has it rejected if the update strategy, template or replicas changed
// after reading. resourceVersion, which changes on status updates alone, is not used.
export function partitionChange(
  object: unknown,
  partition: number,
): ObjectChange {
  const { updateStrategy, template, replicas } = specOf(object)
  const strategy = record(updateStrategy)
  return {
    patch: {
      type: "json",
      body: [
        {
          // A StatefulSet that writes only the type has no rollingUpdate.
          op: "add",
          path: "/spec/updateStrategy/rollingUpdate",
          value: { ...record(strategy.rollingUpdate), partition },
        },
      ],
    },
    expect: [
      { pointer: "/spec/updateStrategy", value: updateStrategy },
      { pointer: "/spec/template", value: template },
      { pointer: "/spec/replicas", value: replicas },
    ],
  }
}

// After rejection by the test, the sentence saying partition had changed. Null if unchanged.
export function partitionChangedText(
  now: unknown,
  from: number,
): string | null {
  const { partition } = rolloutSettings(now)
  return partition === from
    ? null
    : `The partition changed from ${from} to ${partition} since you opened this. The change was not applied.`
}

export const HOLD_NOTES: readonly string[] = [
  "Template changes reach no existing pod until you update one or release updates.",
  "Pods already on the new revision stay on it, but a deleted pod comes back on the old one.",
  "Pods added later by scaling up start on the new revision.",
]

// A caution for when the manager may put partition back while stopped. Shown after the manager name
// line.
export const PUT_BACK_NOTE =
  "The partition may be put back, and then every pod not on the new revision is updated."

const NAMES = 10
const joined = (names: readonly string[]) =>
  names.length > NAMES
    ? `${names.slice(0, NAMES).join(", ")}, and ${names.length - NAMES} more`
    : names.join(", ")

// A caution that the controller does not proceed because some Pod is not ready.
function waitNotes(
  object: unknown,
  pods: ReadonlyMap<number, ReplicaPod>,
  step: string,
  except = "",
): string[] {
  const { start, end } = ordinalRange(object)
  const waiting = [...pods]
    .filter(([at, { ready }]) => !ready && at >= start && at < end)
    .sort(([a], [b]) => a - b)
    .map(([at]) => nameAt(object, at - start))
    // Without ordered updates, not-ready Pods themselves are replaced first.
    .filter((name) => isOrdered(object) || name !== except)
  if (waiting.length === 0) return []
  const [be, them] =
    waiting.length === 1 ? ["is", "it is"] : ["are", "they are"]
  return [
    isOrdered(object)
      ? `${joined(waiting)} ${be} not ready. With the OrderedReady policy, the controller may not ${step} until ${them} ready or deleted.`
      : `${joined(waiting)} ${be} not ready. The controller may not ${step} until ${them} ready.`,
  ]
}

export function updateNotes(
  object: unknown,
  { name, partition }: { name: string; partition: number },
  read: ReplicaPods,
): string[] {
  return [
    `${name} is deleted and created again on the new revision. No other pod is replaced.`,
    ...(partition === 0
      ? ["This also releases updates: later template changes reach every pod."]
      : []),
    ...(read.state === "read"
      ? waitNotes(object, read.pods, `update ${name}`, name)
      : []),
    // Without ordered updates, the controller replaces Pods not on the reverted revision even if
    // not ready.
    isOrdered(object)
      ? `If ${name} does not become ready, roll back in Revisions, then delete ${name}.`
      : `If ${name} does not become ready, roll back in Revisions. The controller then replaces ${name}.`,
  ]
}

// Progress after advancing one. before is the object at the time of asking. After reverting the
// template, low-numbered Pods are already new, so counts alone would look done before replacement.
export function updateLine(
  now: unknown,
  before: unknown,
  name: string,
): ResultLine {
  // With the last one, the stop setting is removed too.
  const released = rolloutSettings(now).partition === 0
  const line = rolloutLine(now, {
    verb: "Updating",
    done: `${name} updated${released ? ". Updates are no longer held" : ""}`,
  })
  return line.tone === "done" &&
    rolloutCounts(now).updated <= rolloutCounts(before).updated
    ? { tone: "progress", text: `Waiting for ${name} to be replaced` }
    : line
}

export function releaseNotes(object: unknown, read: ReplicaPods): string[] {
  if (read.state === "unread")
    return [`Could not check which pods will be replaced: ${read.reason}.`]
  const { start } = ordinalRange(object)
  const revision = text(statusOf(object).updateRevision)
  const { partition } = rolloutSettings(object)
  const old = [...read.pods]
    .filter(([at, pod]) => at - start < partition && pod.revision !== revision)
    .sort(([a], [b]) => b - a)
    .map(([at]) => nameAt(object, at - start))
  return old.length === 0
    ? ["No pods are replaced now. Later template changes reach every pod."]
    : [
        `Replaces ${plural(old.length, "pod")}${old.length > 1 ? ", from the highest ordinal down" : ""}: ${joined(old)}.`,
        ...waitNotes(object, read.pods, "go on"),
      ]
}

// The next step when an ordered update is stopped by a failed Pod. If it fails on the new revision,
// writes how to revert; if it remains on the previous failed revision even after reverting the
// template, writes to delete it.
export function brokenUpdateNote(
  object: unknown,
  pods: WorkloadPods | null,
): string | null {
  const { currentRevision, updateRevision } = statusOf(object)
  const { onDelete, partition } = rolloutSettings(object)
  if (
    rolloutKindOf(object) !== "StatefulSet" ||
    !isOrdered(object) ||
    onDelete ||
    !isObserved(object)
  )
    return null
  const { start } = ordinalRange(object)
  const set = text(metadataOf(object).name)
  const failing = (pods?.pods ?? []).filter(
    ({ health, terminating }) => health === "failing" && !terminating,
  )
  // Numbers recreated with the previous revision (below partition) do not become new even if
  // deleted.
  const stuck = failing.find(({ isNew, row }) => {
    const ordinal = ordinalOf(row.name, set)
    return isNew === false && ordinal !== null && ordinal - start >= partition
  })
  if (stuck) return stuckText(stuck.row.name)
  const broken = failing.find(({ isNew }) => isNew === true)
  // If the update has finished, there is no revision to revert to.
  if (!broken || currentRevision === updateRevision) return null
  const { name } = broken.row
  return `${name} fails on the new revision, and the controller does not go on until it is ready. To go back, roll back in Revisions, then delete ${name}.`
}
