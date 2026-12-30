// Judges workload revisions. Following kubectl rollout status, looks at the updated count,
// remaining old Pods, then available count. Things that do not progress by design, such as
// OnDelete, partition and pause, are not failures. The reason text is built by workload-trouble.ts.
import type { Health } from "@/domain/cluster-map"
import { isRecord, list, record, text } from "@/domain/json"
import { controllerOf, isControlledBy } from "@/domain/owners"
import { apiGroupOf, type ResourceTable } from "@/domain/resource"

export type RolloutKind = "Deployment" | "StatefulSet" | "DaemonSet"

export interface RolloutStatus {
  phase:
    | "unobserved" // The controller has not read the latest change. The counts are for the previous revision.
    | "stalled"
    | "empty"
    | "paused"
    | "held" // Old Pods remain as set by OnDelete or partition.
    | "updating"
    | "waiting" // No old Pods; waiting for Pods to be created.
    | "unavailable"
    | "done"
  tone: Health
  // Does not include the reason.
  text: string
  // Settings that stop the update and are not in text.
  settings: string[]
}

const metadataOf = (object: unknown) => record(record(object).metadata)
const specOf = (object: unknown) => record(record(object).spec)
const statusOf = (object: unknown) => record(record(object).status)
const count = (value: unknown): number =>
  typeof value === "number" ? value : 0

export const conditionOf = (object: unknown, type: string) =>
  list(statusOf(object).conditions)
    .filter(isRecord)
    .find((condition) => condition.type === type)

// Only the three kinds of the apps group. Same-named CRDs have different rules, so null.
export function rolloutKindOf(object: unknown): RolloutKind | null {
  const { apiVersion, kind } = record(object)
  return apiGroupOf(text(apiVersion)) === "apps" &&
    (kind === "Deployment" || kind === "StatefulSet" || kind === "DaemonSet")
    ? kind
    : null
}

// Whether the controller has read the latest change. Until then, status is for the previous
// revision.
export const isObserved = (object: unknown): boolean =>
  count(metadataOf(object).generation) <=
  count(statusOf(object).observedGeneration)

// The Conditions by which a Deployment reports it cannot progress. StatefulSet Progressing is not
// checked because it is False even after a normal Recreate finish. Pausing after the deadline
// expired leaves Progressing=False, but the user stopped it, so it is not included.
export function stalledConditions(object: unknown): Record<string, unknown>[] {
  if (rolloutKindOf(object) !== "Deployment") return []
  const progressing = conditionOf(object, "Progressing")
  const blocked = progressing?.status === "False" ? [progressing] : []
  // While unread, the Conditions are for the previous revision. However, observedGeneration does
  // not advance while a new ReplicaSet cannot be created.
  if (!isObserved(object))
    return blocked.filter(({ reason }) => reason === "ReplicaSetCreateError")
  const refused = conditionOf(object, "ReplicaFailure")
  return [
    ...(refused?.status === "True" ? [refused] : []),
    ...(specOf(object).paused === true ? [] : blocked),
  ]
}

// The desired count and the created count. replicas is 1 if omitted.
export function podCounts(object: unknown): {
  desired: number
  created: number
} {
  const { replicas } = specOf(object)
  const status = statusOf(object)
  return record(object).kind === "DaemonSet"
    ? {
        desired: count(status.desiredNumberScheduled),
        created: count(status.currentNumberScheduled),
      }
    : {
        desired: typeof replicas === "number" ? replicas : 1,
        created: count(status.replicas),
      }
}

// Settings that stop the update. None of them are failures; it just does not progress as set.
export function rolloutSettings(object: unknown) {
  const spec = specOf(object)
  const strategy = record(spec.updateStrategy)
  const rolling =
    strategy.type === undefined || strategy.type === "RollingUpdate"
  // The API server adds partition: 0 even to a StatefulSet that does not set it. 0 is not a
  // stopping setting. It is not the ordinal itself but the number of Pods kept old, counting from
  // the low ordinals. Even when ordinals start at ordinals.start, the controller compares each
  // ordinal against start plus partition.
  const partition =
    rolloutKindOf(object) === "StatefulSet" && rolling
      ? count(record(strategy.rollingUpdate).partition)
      : 0
  return {
    paused: rolloutKindOf(object) === "Deployment" && spec.paused === true,
    onDelete: strategy.type === "OnDelete",
    partition,
  }
}

// The numbers that determine update progress. The detail view, the map and the save warning all
// decide whether an update is done from them. target is the number updated as set. old is the
// number of old Pods still remaining.
export function rolloutCounts(object: unknown): {
  desired: number
  created: number
  updated: number
  target: number
  old: number
} {
  const status = statusOf(object)
  const { desired, created } = podCounts(object)
  const updated = count(
    record(object).kind === "DaemonSet"
      ? status.updatedNumberScheduled
      : status.updatedReplicas,
  )
  return {
    desired,
    created,
    updated,
    target: Math.max(0, desired - rolloutSettings(object).partition),
    old: Math.max(0, created - updated),
  }
}

// Update progress. Determined by the object alone; null for kinds not covered. updatedReady is the
// number of updated Pods that are running (the object's status only has old and new combined).
// Omitted if unknown.
export function rolloutStatus(
  object: unknown,
  updatedReady: number | null = null,
): RolloutStatus | null {
  const kind = rolloutKindOf(object)
  if (!kind) return null
  const status = statusOf(object)
  const { desired, created, updated, target, old } = rolloutCounts(object)
  const daemon = kind === "DaemonSet"
  const available = count(
    daemon
      ? status.numberAvailable
      : // StatefulSets on old API servers have no availableReplicas.
        kind === "StatefulSet"
        ? (status.availableReplicas ?? status.readyReplicas)
        : status.availableReplicas,
  )
  const { paused, onDelete, partition } = rolloutSettings(object)
  const progress = `${updated} of ${desired} updated`
  const short =
    available < desired ? `, ${available} of ${desired} available` : ""
  const pausedNote = "Paused: template changes are not rolled out."
  const onDeleteNote =
    "Update strategy is OnDelete: pods are updated only when they are deleted."
  const partitionNote = `Partition ${partition}: an update leaves the first ${partition === 1 ? "pod" : `${partition} pods`} on the old revision.`
  const result = (
    phase: RolloutStatus["phase"],
    tone: Health,
    text: string,
    // Settings already written in text.
    written = "",
  ): RolloutStatus => ({
    phase,
    tone,
    text,
    settings: [
      ...(paused ? [pausedNote] : []),
      ...(onDelete ? [onDeleteNote] : []),
      ...(partition > 0 ? [partitionNote] : []),
    ].filter((note) => note !== written),
  })

  const waitingForController =
    "Waiting for the controller to observe the latest change"
  const stalled = stalledConditions(object).length > 0
  if (!isObserved(object))
    return stalled
      ? result("stalled", "failing", waitingForController)
      : result("unobserved", "progressing", waitingForController)
  if (stalled) return result("stalled", "failing", `${progress}${short}`)
  if (desired === 0) {
    const empty = daemon ? "No pods desired" : "Scaled to zero"
    return result(
      "empty",
      "idle",
      created > 0
        ? `${empty}, ${created} ${created === 1 ? "pod" : "pods"} remaining`
        : empty,
    )
  }
  if (paused)
    return result("paused", "idle", `Paused: ${progress}${short}`, pausedNote)
  // With no old Pods, do not show delete guidance (during initial creation, or right after adding a
  // Node).
  if (onDelete && old > 0)
    return result(
      "held",
      "idle",
      `Update strategy is OnDelete: ${progress}${short}. Delete an old pod to update it.`,
      onDeleteNote,
    )
  if (target < desired && old > 0 && updated >= target)
    return result(
      "held",
      "idle",
      target === 0
        ? // Pods on the new revision may already exist, so write only about future updates.
          `Partition ${partition}: an update replaces no pods${short}`
        : `Partition ${partition}: ${target} of ${target} pods updated as configured${short}`,
      partitionNote,
    )
  if (updated < target)
    return old > 0
      ? result(
          "updating",
          "progressing",
          `Updating: ${updated} of ${target} updated${
            updatedReady === null
              ? ""
              : `, ${updatedReady} updated ${updatedReady === 1 ? "pod" : "pods"} ${kind === "Deployment" ? "available" : "ready"}`
          }`,
        )
      : result(
          "waiting",
          "progressing",
          `Waiting for pods: ${created} of ${desired} created`,
        )
  if (old > 0)
    return result(
      "updating",
      "progressing",
      `Updating: ${updated} of ${desired} updated, ${old} old ${old === 1 ? "pod" : "pods"} remaining`,
    )
  if (short)
    return result("unavailable", "progressing", `All pods are updated${short}`)
  // While scaling down, more are available than desired.
  return result("done", "ok", `Up to date: ${desired} of ${desired} available`)
}

// A stamp telling whether the revision list has gone stale relative to the current object. Re-read
// it when it changes. Progress alone is not enough: a Deployment that cannot create Pods, and
// OnDelete or short DaemonSet updates, move to the next state without showing intermediate ones.
export const revisionStamp = (object: unknown): string =>
  JSON.stringify([
    metadataOf(object).generation,
    statusOf(object).observedGeneration,
    statusOf(object).updateRevision,
    rolloutStatus(object)?.phase,
  ])

export interface Revision {
  // The value matched against Pods (revisionKeyOf).
  key: string
  // The name shown in the UI. If the number is unknown, the ReplicaSet or ControllerRevision name.
  label: string
  // Larger is newer. 0 if unknown.
  number: number
  images: { container: string; image: string }[]
  // The number of available Pods of this revision. Only ReplicaSets have it.
  available: number | null
  // The name and uid of the ReplicaSet or ControllerRevision.
  name: string
  uid: string
  // When it was created (API string). Rolling back to a previous revision reuses the same object,
  // so this is not when it was last deployed.
  created: string
  // The reason for the change (kubernetes.io/change-cause annotation). Empty if none.
  changeCause: string
  // The Pod template, as returned by the API server (fields added by controllers remain).
  template: unknown
}

export interface Revisions {
  owned: Revision[]
  // The key of the newest side. null while undecided, and no revision is shown as new.
  newest: string | null
  // Why the newest side cannot be decided. If empty, it is decided or still loading.
  note: string
  // Whether the list needed to decide the newest side is still loading.
  pending: boolean
}

// The annotation that records the reason for a change. kubectl rollout history shows it in the
// CHANGE-CAUSE column.
export const CHANGE_CAUSE = "kubernetes.io/change-cause"

// Fields read in the revision list. Both compare whole templates. Request only the needed
// annotation keys: others include a copy of last-applied-configuration, which can contain
// environment variable values.
export const REPLICA_SET_FIELDS: readonly string[] = [
  "metadata/uid",
  "metadata/creationTimestamp",
  "metadata/ownerReferences",
  "metadata/annotations/deployment.kubernetes.io~1revision",
  "metadata/annotations/kubernetes.io~1change-cause",
  "spec/template",
  "status/availableReplicas",
]
export const CONTROLLER_REVISION_FIELDS: readonly string[] = [
  "metadata/uid",
  "metadata/creationTimestamp",
  "metadata/labels",
  "metadata/ownerReferences",
  "metadata/annotations/kubernetes.io~1change-cause",
  "revision",
  "data/spec/template",
]

// Compares ignoring differences in field order and between null and absent fields.
function sameJson(a: unknown, b: unknown): boolean {
  if (Array.isArray(a) && Array.isArray(b))
    return (
      a.length === b.length && a.every((entry, at) => sameJson(entry, b[at]))
    )
  if (isRecord(a) && isRecord(b))
    return [...new Set([...Object.keys(a), ...Object.keys(b)])].every((key) =>
      sameJson(a[key], b[key]),
    )
  return (a ?? null) === (b ?? null)
}

// The revision's template with controller-added fields removed (ReplicaSet pod-template-hash,
// ControllerRevision $patch). Same shape as the template written on rollback; used for comparing
// and rendering.
export function plainTemplate(value: unknown): Record<string, unknown> {
  const { $patch: _, ...template } = record(value)
  const metadata = record(template.metadata)
  const { "pod-template-hash": __, ...labels } = record(metadata.labels)
  return { ...template, metadata: { ...metadata, labels } }
}

const imagesOf = (podSpec: unknown): Revision["images"] =>
  [...list(record(podSpec).containers), ...list(record(podSpec).initContainers)]
    .map(record)
    .map(({ name, image }) => ({ container: text(name), image: text(image) }))

// The value determined from the name and annotations of the revision's source object.
function sourceOf({ name, object }: ResourceTable["rows"][number]) {
  const { uid, creationTimestamp, annotations } = metadataOf(object)
  return {
    name,
    uid: text(uid),
    created: text(creationTimestamp),
    changeCause: text(record(annotations)[CHANGE_CAUSE]),
  }
}

// Which revision a Pod belongs to. For a Deployment, the owner ReplicaSet; otherwise labels.
export function revisionKeyOf(kind: RolloutKind, pod: unknown): string | null {
  const key =
    kind === "Deployment"
      ? controllerOf(pod)?.uid
      : text(record(metadataOf(pod).labels)["controller-revision-hash"])
  return key || null
}

// The revisions the object manages and the newest of them. table is the list of ReplicaSets
// (Deployment) or ControllerRevisions, null if unreadable. fresh says whether the list was read
// after the object's current version. A stale list alone does not decide the newest side or say
// "not created yet". The newest side is not decided by the revision annotation number, because
// changing the template while paused leaves the old revision's number.
export function revisionsOf(
  object: unknown,
  table: ResourceTable | null,
  fresh: boolean,
): Revisions {
  const kind = rolloutKindOf(object)
  const uid = text(metadataOf(object).uid)
  const rows = (table?.rows ?? []).filter((row) =>
    isControlledBy(row.object, uid),
  )
  const undetermined = "The new revision could not be determined"
  const decided = (
    owned: Revision[],
    newest: string | null,
    note = undetermined,
  ): Revisions => ({
    owned: owned.sort((a, b) => b.number - a.number),
    newest,
    note: newest === null && fresh ? note : "",
    pending: newest === null && !fresh,
  })

  if (kind === "Deployment") {
    const template = plainTemplate(specOf(object).template)
    const owned = rows.map((row) => {
      const { annotations } = metadataOf(row.object)
      const own = specOf(row.object).template
      const number = text(
        record(annotations)["deployment.kubernetes.io/revision"],
      )
      return {
        key: text(metadataOf(row.object).uid),
        label: number || row.name,
        number: Number(number) || 0,
        images: imagesOf(record(own).spec),
        available: count(statusOf(row.object).availableReplicas),
        ...sourceOf(row),
        template: own,
        matches: sameJson(plainTemplate(own), template),
      }
    })
    // Like the controller, pick the oldest when several match.
    const newest = owned
      .filter(({ matches }) => matches)
      .sort((a, b) => a.created.localeCompare(b.created))[0]
    // If there is a ReplicaSet with a number higher than the match, the object is older (right
    // after re-reading only Pods and lists). While paused, rolling back to the previous template
    // can happen without the number increasing.
    if (
      newest &&
      specOf(object).paused !== true &&
      owned.some(({ number }) => number > newest.number)
    )
      return decided(
        owned.map(({ matches: _, ...revision }) => revision),
        null,
        "",
      )
    return decided(
      owned.map(({ matches: _, ...revision }) => revision),
      newest?.key ?? null,
      !isObserved(object)
        ? ""
        : count(statusOf(object).updatedReplicas) > 0 || table?.truncated
          ? undetermined
          : "The current template has no revision yet.",
    )
  }

  const owned = rows.map((row): Revision => {
    const { data, revision } = record(row.object)
    return {
      // StatefulSet Pod labels hold the ControllerRevision name; DaemonSet Pod labels hold only the
      // hash.
      key:
        kind === "StatefulSet"
          ? row.name
          : text(
              record(metadataOf(row.object).labels)["controller-revision-hash"],
            ),
      label: typeof revision === "number" ? String(revision) : row.name,
      number: count(revision),
      images: imagesOf(record(specOf(data).template).spec),
      available: null,
      ...sourceOf(row),
      template: specOf(data).template,
    }
  })
  // The new revision for an unread change is not yet in status or the list.
  if (!isObserved(object)) return decided(owned, null, "")
  if (kind === "StatefulSet") {
    const updated = text(statusOf(object).updateRevision)
    const listed = owned.find(({ key }) => key === updated)
    // As with Deployment, if there is a newer revision, the object is older.
    return listed && owned.some(({ number }) => number > listed.number)
      ? decided(owned, null, "")
      : decided(owned, updated || null)
  }
  // Even when rolling back to a previous revision, the controller raises its number to the highest
  // again.
  const newest = [...owned].sort((a, b) => b.number - a.number)[0]
  return decided(owned, (fresh && !table?.truncated && newest?.key) || null)
}

// The part of an expired (Progressing=False) Condition used to identify it. It can be compared
// without holding a copy of the object.
export interface ExpiredProgress {
  reason: unknown
  lastUpdateTime: unknown
}

// The deadline expiry in the object's status. null if none.
export function expiredProgress(object: unknown): ExpiredProgress | null {
  const condition = conditionOf(object, "Progressing")
  return condition?.status === "False"
    ? { reason: condition.reason, lastUpdateTime: condition.lastUpdateTime }
    : null
}

// The object with expiries that existed before the change removed. When a Deployment stalled by an
// expired deadline is rolled back to the previous template, the controller reuses the previous
// ReplicaSet, so the previous revision's expiry stays in status until Pods progress. before is the
// expiry in the change response; an identical one is not treated as a failure after the change.
export function withoutLeftover(
  now: unknown,
  before: ExpiredProgress | null,
): unknown {
  const current = expiredProgress(now)
  if (
    !current ||
    !before ||
    current.reason !== before.reason ||
    current.lastUpdateTime !== before.lastUpdateTime
  )
    return now
  const status = record(record(now).status)
  return {
    ...record(now),
    status: {
      ...status,
      conditions: list(status.conditions).filter(
        (condition) => record(condition).type !== "Progressing",
      ),
    },
  }
}
