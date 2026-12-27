// Why a workload is not ready. Collects why Pods cannot be created and why Pods are not ready.
// Writes only facts Kubernetes reported, without guessing causes.
import { isRecord, record, text } from "@/domain/json"
import {
  apiGroupOf,
  type PodHealth,
  type RelatedRef,
  type ResourceTable,
} from "@/domain/resource"
import {
  conditionOf,
  isObserved,
  podCounts,
  type Revisions,
  rolloutStatus,
  stalledConditions,
} from "@/domain/rollout"
import { eventTimeOf } from "@/domain/workload-events"
import type { WorkloadPods } from "@/domain/workload-pods"

// A group of Pods with the same reason.
export interface PodGroup {
  key: string
  summary: string
  health: PodHealth
  // Detailed text held only when the same for all Pods.
  detail: string
  // Revision name. Empty if unknown.
  revision: string
  isNew: boolean
  // Names and per-Pod detail text.
  pods: { target: RelatedRef; detail: string }[]
  // A note that the update may not progress without deleting Pods.
  note: string
}

export interface TroubleReason {
  text: string
  // The text as returned by the API server.
  message: string
  source: string
  // When it happened. Empty if unknown.
  at: string
}

// Fewer created than desired.
export interface Shortage {
  desired: number
  created: number
  // How created is counted. For a Job with finished Pods it is the number running, not created, so
  // active.
  unit: "created" | "active"
}

export interface WorkloadTrouble {
  kind: string
  // One-line gist shown even while collapsed.
  summary: string
  shortage: Shortage | null
  // The Job has not been able to create any Pod since starting.
  noPods: boolean
  reasons: TroubleReason[]
  groups: PodGroup[]
  // Replicas are short in a StatefulSet that does not create the next until the previous Pod is
  // ready.
  ordered: boolean
  // Replicas are short but there is no reason anywhere. false while events are unread or
  // unreadable.
  noReason: boolean
}

// Reading creation-rejected events. read is false for kinds that do not need it and while unread.
export interface CreateEvents {
  read: boolean
  error: string
  latest: { message: string; at: string } | null
}

// Until the not-ready state lasts this long (ms), treat it as starting.
const STARTING_MS = 60_000

// Only events last seen within this time (ms) count as current failures. Even for continuing
// failures, events on the same object are throttled to once per 5 minutes (client-go
// EventSourceObjectSpamFilter), so make it longer.
const RECENT_EVENT_MS = 10 * 60_000

const APPS_KINDS = ["Deployment", "StatefulSet", "DaemonSet", "ReplicaSet"]

const isKind = (object: unknown, group: string, kinds: string[]) =>
  apiGroupOf(text(record(object).apiVersion)) === group &&
  kinds.includes(text(record(object).kind))

// Replica shortage. Not reported while the controller has not read the latest change, since the
// numbers are old. For a Job, compare the number that should be running now with active. It also
// falls short during the wait before retrying failed Pods, so for a Job that has created Pods this
// alone is not abnormal. Finished and stopped Jobs are not counted.
export function shortageOf(object: unknown): Shortage | null {
  if (isKind(object, "batch", ["Job"])) {
    const spec = record(record(object).spec)
    const status = record(record(object).status)
    const count = (value: unknown) => (typeof value === "number" ? value : 0)
    const ended = ["Complete", "Failed", "SuccessCriteriaMet", "FailureTarget"]
    const succeeded = count(status.succeeded)
    const desired = Math.min(
      typeof spec.parallelism === "number" ? spec.parallelism : 1,
      typeof spec.completions === "number"
        ? spec.completions - succeeded
        : // A Job without completions creates no new Pods once any succeeds.
          succeeded > 0
          ? 0
          : Number.POSITIVE_INFINITY,
    )
    // A Job with podReplacementPolicy Failed creates no replacement until terminating Pods finish.
    const created =
      count(status.active) +
      (spec.podReplacementPolicy === "Failed" ? count(status.terminating) : 0)
    return spec.suspend !== true &&
      text(status.startTime) !== "" &&
      created < desired &&
      !ended.some((type) => conditionOf(object, type)?.status === "True")
      ? {
          desired,
          created,
          unit: succeeded + count(status.failed) > 0 ? "active" : "created",
        }
      : null
  }
  if (!isKind(object, "apps", APPS_KINDS) || !isObserved(object)) return null
  const { desired, created } = podCounts(object)
  return created < desired ? { desired, created, unit: "created" } : null
}

// Whether to read the creation rejection reason from events. Deployment and ReplicaSet have it in
// Conditions.
export const readsCreateEvents = (object: unknown): boolean =>
  !isKind(object, "apps", ["Deployment", "ReplicaSet"]) &&
  shortageOf(object) !== null

// Fields read from creation-rejected events.
export const CREATE_EVENT_FIELDS: readonly string[] = [
  "message",
  "firstTimestamp",
  "lastTimestamp",
  "eventTime",
  "series/lastObservedTime",
]

// The latest one. Events remain for a while even after the cause is fixed.
export function latestCreateEvent(
  table: ResourceTable,
): CreateEvents["latest"] {
  return (
    table.rows
      .map(({ object }) => {
        const event = record(object)
        return {
          message: text(event.message).trim(),
          at: eventTimeOf(event),
        }
      })
      // Times with fractional seconds (eventTime) are mixed in, so compare as times, not strings.
      .sort((a, b) => (Date.parse(b.at) || 0) - (Date.parse(a.at) || 0))[0] ??
    null
  )
}

function conditionReason(
  condition: Record<string, unknown>,
  kind: string,
): TroubleReason {
  const reason = text(condition.reason)
  return {
    text:
      condition.type === "ReplicaFailure"
        ? "Pods could not be created"
        : `${text(condition.type)} is ${text(condition.status)}${reason ? ` (${reason})` : ""}`,
    message: text(condition.message).trim(),
    source: `${kind} condition`,
    at: text(condition.lastTransitionTime),
  }
}

// Whether the not-ready state persists. Failing ones are reported at once.
function isStuck(pod: unknown, health: PodHealth, now: number): boolean {
  if (health === "failing") return true
  const since =
    text(conditionOf(pod, "Ready")?.lastTransitionTime) ||
    text(record(record(pod).metadata).creationTimestamp)
  return now - Date.parse(since) >= STARTING_MS
}

function groupsOf(
  object: unknown,
  { pods }: WorkloadPods,
  { owned }: Pick<Revisions, "owned">,
): PodGroup[] {
  const spec = record(record(object).spec)
  const strategy = text(record(spec.updateStrategy).type)
  const phase = rolloutStatus(object)?.phase
  // An OrderedReady StatefulSet waits until a broken old-revision Pod is ready, so fixing the
  // template does not replace it (kubernetes/kubernetes#67250).
  const waits =
    isKind(object, "apps", ["StatefulSet"]) &&
    spec.podManagementPolicy !== "Parallel" &&
    (strategy === "" || strategy === "RollingUpdate") &&
    (phase === "updating" || phase === "waiting")
  const groups = new Map<string, PodGroup>()
  for (const { row, reason, finished, revision, isNew } of pods) {
    if (!reason || finished) continue
    const key = JSON.stringify([reason.summary, reason.health, revision])
    const group = groups.get(key) ?? {
      key,
      summary: reason.summary,
      health: reason.health,
      detail: reason.detail,
      revision: owned.find((entry) => entry.key === revision)?.label ?? "",
      isNew: isNew === true,
      pods: [],
      note:
        waits && isNew === false
          ? "The StatefulSet may keep waiting for this pod. If it never becomes ready, delete it."
          : "",
    }
    if (group.detail !== reason.detail) group.detail = ""
    group.pods.push({
      target: {
        group: "",
        kind: "Pod",
        namespace: row.namespace,
        name: row.name,
      },
      detail: reason.detail,
    })
    groups.set(key, group)
  }
  return [...groups.values()].sort(
    (a, b) =>
      Number(b.health === "failing") - Number(a.health === "failing") ||
      b.pods.length - a.pods.length,
  )
}

// What the reason section shows. Returned only in one of these cases:
// - a Deployment or ReplicaSet reports it cannot progress or create Pods
// - a Pod is failing, or not ready too long to be starting (except Jobs, whose pre-retry Pods
//   remain)
// - replicas are short, and there are recent rejection events or it has lasted a while (lasting). A
//   Job that has created Pods is also short while waiting to retry, so only with recent events.
// Not returned during normal updates and startup.
export function workloadTrouble(
  object: unknown,
  pods: WorkloadPods | null,
  revisions: Pick<Revisions, "owned">,
  events: CreateEvents,
  { now, lasting }: { now: number; lasting: boolean },
): WorkloadTrouble | null {
  if (!isRecord(object)) return null
  const kind = text(object.kind)
  const isJob = isKind(object, "batch", ["Job"])
  if (!isJob && !isKind(object, "apps", APPS_KINDS)) return null
  const shortage = shortageOf(object)
  const refusal = conditionOf(object, "ReplicaFailure")
  const conditions =
    kind === "ReplicaSet"
      ? refusal?.status === "True" && isObserved(object)
        ? [refusal]
        : []
      : stalledConditions(object)
  const fromEvents = readsCreateEvents(object)
  const event = fromEvents ? events.latest : null
  const recent = event !== null && now - Date.parse(event.at) < RECENT_EVENT_MS
  const reasons = [
    ...conditions.map((condition) => conditionReason(condition, kind)),
    ...(event
      ? [
          {
            text: "Pods could not be created",
            message: event.message,
            // Remains after a fix, so do not say it is still ongoing.
            source: "an event",
            at: event.at,
          },
        ]
      : []),
  ]
  const groups = isJob || !pods ? [] : groupsOf(object, pods, revisions)
  const stuck =
    !isJob &&
    (pods?.pods ?? []).some(
      ({ row, reason, finished }) =>
        reason !== null && !finished && isStuck(row.object, reason.health, now),
    )
  const noPods = isJob && shortage?.unit === "created" && shortage.created === 0
  const short = shortage !== null && lasting && (!isJob || noPods)
  if (conditions.length === 0 && !recent && !stuck && !short) return null
  return {
    kind,
    summary:
      // An old event is not necessarily the current failure, so not the gist.
      (conditions.length > 0 || recent ? reasons[0].text : undefined) ??
      groups[0]?.summary ??
      `${shortage?.desired} desired, ${shortage?.created} ${shortage?.unit}`,
    shortage,
    noPods,
    reasons,
    groups,
    ordered:
      shortage !== null &&
      isKind(object, "apps", ["StatefulSet"]) &&
      record(object.spec).podManagementPolicy !== "Parallel",
    noReason:
      shortage !== null &&
      reasons.length === 0 &&
      groups.length === 0 &&
      (!fromEvents || (events.read && events.error === "")),
  }
}
