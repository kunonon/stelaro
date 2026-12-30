// Why the newest Pod was created. A reason is written only when evidence remains in the cluster;
// otherwise it says it cannot be determined. A revision difference only shows "how it differs".
// Scaling and pausing and resuming also make Pod and Condition times newer, so calling it a rollout
// requires separate evidence that the Pod was created when the revision changed. A Node drain
// leaves no event giving the reason, so it is not guessed.
import { isRecord, record, text } from "@/domain/json"
import { changedFields, templateChanges } from "@/domain/revision-diff"
import {
  conditionOf,
  plainTemplate,
  type Revision,
  type Revisions,
  rolloutKindOf,
  rolloutStatus,
} from "@/domain/rollout"
import { RESTARTED_AT } from "@/domain/workload-change"
import type { WorkloadPod, WorkloadPods } from "@/domain/workload-pods"

const SECOND = 1000
const MINUTE = 60 * SECOND
const HOUR = 60 * MINUTE
// A Pod created within this time after the revision was created is considered created for that
// revision. StatefulSet creates one at a time, so a longer time would include ones from scaling
// down and back.
const WITH_REVISION_MS = 10 * SECOND
// From a scale-up event until the Pod is created. It is created right away.
const AFTER_SCALE_MS = 30 * SECOND
// From when the previous Pod started being deleted until its replacement. For kinds that wait for
// termination, the grace period is added.
const AFTER_LOSS_MS = MINUTE
// Times are only to the second, so the order can appear reversed.
const ROUNDING_MS = 2 * SECOND
// Events remain only for 1 hour by default. If the revision is older than this, the counted number
// cannot be said to be all since the revision was created.
const EVENTS_KEPT_MS = HOUR
// For Pods older than this, events are not read (none remain, so only requests would increase every
// time it is opened).
const READ_EVENTS_MS = 24 * HOUR
// The range for checking whether a Deployment that was paused and resumed was mid-update.
const ROLLOUT_AROUND_MS = 10 * MINUTE

// Events attached to Pods that are gone. Read from the whole namespace, per reason.
export const LOSS_REASONS = [
  "Preempted",
  "Evicted",
  "TaintManagerEviction",
] as const

export const LOSS_EVENT_FIELDS: readonly string[] = [
  "metadata/creationTimestamp",
  "involvedObject/name",
  "reason",
  "message",
  "count",
  "firstTimestamp",
  "lastTimestamp",
  "eventTime",
  "series",
]

// The events read. No reason is decided while loading or error.
export type EventsRead =
  | { state: "loading" }
  | { state: "error"; error: string }
  // own is the object's, losses are Pod events. partial is whether it is cut off by the limit.
  | {
      state: "read"
      own: readonly unknown[]
      losses: readonly unknown[]
      partial: boolean
    }

export interface NewestPod {
  // Null if the list is cut off and which one is newest cannot be said.
  pod: {
    name: string
    uid: string
    namespace: string | null
    created: string
  } | null
  reason: string
  // Evidence and known facts.
  basis: string[]
  // Whether reading events might decide it.
  wantsEvents: boolean
}

const time = (value: unknown): number => Date.parse(text(value))
const seconds = (ms: number) => `${Math.max(0, Math.round(ms / SECOND))}s`
const createdOf = (pod: WorkloadPod) =>
  text(record(record(pod.row.object).metadata).creationTimestamp)

const UNDETERMINED = "The reason can't be determined"

export function newestPodOf(
  object: unknown,
  pods: WorkloadPods,
  // error is why the revision list could not be read. Empty if none.
  revisions: Pick<Revisions, "owned"> & { error: string },
  events: EventsRead,
  now: number,
): NewestPod | null {
  const kind = rolloutKindOf(object)
  // If there is a Pod whose owner cannot be confirmed, which ones belong to this workload cannot be
  // said.
  if (kind === null || pods.unknown > 0) return null
  if (pods.truncated)
    return {
      pod: null,
      reason: "Can't tell: only some of the pods were loaded",
      basis: [],
      wantsEvents: false,
    }
  const unread =
    revisions.error && `Could not read revisions: ${revisions.error}`
  // The owner of a Deployment's Pods is confirmed through ReplicaSets. If they cannot be read, the
  // Pod may belong to something else with matching labels.
  if (unread && kind === "Deployment" && revisions.owned.length === 0)
    return {
      pod: null,
      reason: "Can't tell which pods belong to this Deployment",
      basis: [unread],
      wantsEvents: false,
    }
  const newest = [...pods.pods]
    .filter((pod) => createdOf(pod) !== "")
    .sort(
      (a, b) =>
        createdOf(b).localeCompare(createdOf(a)) ||
        a.row.name.localeCompare(b.row.name),
    )[0]
  if (!newest) return null
  const created = createdOf(newest)
  const at = time(created)
  const revision =
    revisions.owned.find(({ key }) => key === newest.revision) ?? null
  const previous = revision && previousOf(revisions.owned, revision)
  const answer = (
    reason: string,
    basis: (string | null)[],
    wantsEvents = false,
  ): NewestPod => ({
    pod: {
      name: newest.row.name,
      uid: newest.row.key,
      namespace: newest.row.namespace,
      created,
    },
    reason,
    basis: basis.filter((line) => line !== null),
    wantsEvents,
  })
  // If the revision is unknown, reading events cannot match anything.
  if (unread && !revision) return answer(UNDETERMINED, [unread])
  const input: Input = { object, pod: newest, at, revision, previous, now }

  const own = revision && rolloutBasis(input, revision)
  if (revision && own) return answer(rolloutReason(revision, previous), [own])
  const left = latestLoss(
    pods.pods
      .filter((pod) => pod !== newest)
      .flatMap((pod) => lossOfPod(pod) ?? []),
    input,
    revisions.owned,
  )
  if (left) return answer(left.reason, [left.basis])

  const difference =
    revision && previous ? differenceNote(revision, previous) : null
  if (now - at > READ_EVENTS_MS)
    return answer(UNDETERMINED, [
      "The pod is older than a day, so events were not checked.",
      difference,
    ])
  if (events.state === "loading") return answer("Checking events…", [], true)
  if (events.state === "error")
    return answer(
      UNDETERMINED,
      [`Could not read events: ${events.error}`, difference],
      true,
    )
  const lost = latestLoss(
    events.losses.flatMap((event) => lossOfEvent(event) ?? []),
    input,
    revisions.owned,
  )
  if (lost) return answer(lost.reason, [lost.basis], true)
  const replaced =
    revision && previous && !events.partial
      ? replacementBasis(input, revision, events.own)
      : null
  if (revision && replaced)
    return answer(rolloutReason(revision, previous), [replaced], true)
  const scaled = revision && scaleReason(input, revision, events.own)
  if (scaled) return answer(scaled.reason, [scaled.basis], true)
  return answer(
    UNDETERMINED,
    [
      events.partial
        ? "Only some of the events were loaded."
        : "No remaining event explains it.",
      difference,
    ],
    true,
  )
}

interface Input {
  object: unknown
  pod: WorkloadPod
  // Pod creation time.
  at: number
  revision: Revision | null
  previous: Revision | null
  now: number
}

// The revision numbered one before. Rolling back to a previous revision raises its number to the
// highest, so number order is order of use.
export const previousOf = (
  owned: readonly Revision[],
  { number }: Revision,
): Revision | null =>
  owned
    .filter((revision) => revision.number < number)
    .sort((a, b) => b.number - a.number)[0] ?? null

const withoutRestart = (template: unknown) => {
  const plain = plainTemplate(template)
  const metadata = record(plain.metadata)
  const { [RESTARTED_AT]: at, ...annotations } = record(metadata.annotations)
  return {
    at,
    template: {
      ...plain,
      metadata: {
        ...metadata,
        annotations:
          Object.keys(annotations).length > 0 ? annotations : undefined,
      },
    },
  }
}

// Whether the only template difference is the rollout restart annotation. The annotation stays in
// later rollouts too, so its presence alone does not decide it.
function isRestart(before: Revision, after: Revision): boolean {
  const from = withoutRestart(before.template)
  const to = withoutRestart(after.template)
  return (
    to.at !== undefined &&
    to.at !== from.at &&
    templateChanges(from.template, to.template).length === 0
  )
}

function rolloutReason(revision: Revision, previous: Revision | null): string {
  if (!previous)
    return revision.number === 1
      ? "Created with the first revision"
      : `Rollout to revision ${revision.label}. The previous revision is no longer kept, so its changes can't be listed`
  if (isRestart(previous, revision)) return "Rollout restart"
  const changes = templateChanges(previous.template, revision.template)
  return changes.length === 0
    ? `Rollout to revision ${revision.label}`
    : `Rollout to revision ${revision.label}: changed ${changedFields(changes)}`
}

function differenceNote(revision: Revision, previous: Revision): string | null {
  const changes = templateChanges(previous.template, revision.template)
  return changes.length === 0
    ? null
    : `It runs revision ${revision.label}, which differs from revision ${previous.label} in ${changedFields(changes)}.`
}

// The evidence, from the object and revisions alone, that the Pod was created when the revision
// changed. Null if it cannot be said.
function rolloutBasis(
  { object, pod, at, previous }: Input,
  revision: Revision,
): string | null {
  const settled =
    rolloutKindOf(object) === "Deployment" ? settledAt(object) : null
  // A Pod created after it finished came from scaling up or recreation, even right after the
  // revision was created.
  if (settled && !settled.returned && at > settled.at) return null
  const since = at - time(revision.created)
  if (since >= -ROUNDING_MS && since <= WITH_REVISION_MS)
    return `Created ${seconds(since)} after revision ${revision.label}.`
  if (rolloutKindOf(object) !== "Deployment" || pod.isNew !== true) return null
  if (previous && rolloutStatus(object)?.phase === "updating")
    return `Created for revision ${revision.label} while the rollout is in progress.`
  return settled && !settled.returned
    ? `Created before the rollout of revision ${revision.label} completed.`
    : null
}

// When the last rollout finished. Changing replicas alone does not advance it. returned is whether
// the Condition went back to True then. Pausing and resuming alone also advance the time, so it
// cannot be called the end of a rollout.
function settledAt(object: unknown): { at: number; returned: boolean } | null {
  const condition = conditionOf(object, "Progressing")
  if (
    condition?.status !== "True" ||
    condition.reason !== "NewReplicaSetAvailable"
  )
    return null
  const at = time(condition.lastUpdateTime)
  return Number.isNaN(at)
    ? null
    : {
        at,
        returned: condition.lastTransitionTime === condition.lastUpdateTime,
      }
}

interface Loss {
  name: string
  at: number
  reason: string
  // The head of the evidence sentence ("Event Preempted").
  source: string
}

// The reason for deletion known from the Conditions of a remaining Pod. The Eviction API (including
// drain) does not tell who called it or why, so it is not used.
const DISRUPTIONS: Record<string, (name: string) => string> = {
  PreemptionByScheduler: (name) => `Pod ${name} was preempted`,
  DeletionByTaintManager: (name) =>
    `Pod ${name} was evicted because of a node taint`,
  TerminationByKubelet: (name) => `Pod ${name} was evicted by the kubelet`,
}

function lossOfPod({ row }: WorkloadPod): Loss | null {
  const condition = conditionOf(row.object, "DisruptionTarget")
  const describe =
    condition?.status === "True" && DISRUPTIONS[text(condition.reason)]
  return describe
    ? {
        name: row.name,
        at: time(condition.lastTransitionTime),
        reason: describe(row.name),
        source: `Condition ${text(condition.reason)} of that pod`,
      }
    : null
}

const lastSeen = (event: Record<string, unknown>) =>
  [
    event.lastTimestamp,
    record(event.series).lastObservedTime,
    event.eventTime,
    record(event.metadata).creationTimestamp,
  ]
    .map(time)
    .find((at) => !Number.isNaN(at)) ?? Number.NaN

function lossOfEvent(value: unknown): Loss | null {
  const event = record(value)
  const reason = text(event.reason)
  const message = text(event.message)
  const name = text(record(event.involvedObject).name)
  const loss = (words: string): Loss => ({
    name,
    at: lastSeen(event),
    reason: words,
    source: `Event ${reason}`,
  })
  switch (reason) {
    case "Preempted":
      return loss(`Pod ${name} was preempted`)
    case "Evicted":
      return loss(`Pod ${name} was evicted by the kubelet: ${message}`)
    case "TaintManagerEviction":
      // The same reason also announces that deletion was canceled.
      return /^Cancel/i.test(message)
        ? null
        : loss(`Pod ${name} was evicted because of a node taint`)
    default:
      return null
  }
}

// A Pod of this workload lost just before the new Pod.
function latestLoss(
  losses: readonly Loss[],
  { object, pod, at }: Input,
  owned: readonly Revision[],
): { reason: string; basis: string } | null {
  const window = lossWindow(object)
  const found = losses
    .filter(
      (loss) =>
        isMember(object, loss.name, pod.row.name, owned) &&
        loss.at >= at - window &&
        loss.at <= at + ROUNDING_MS,
    )
    .sort((a, b) => b.at - a.at)[0]
  return found
    ? {
        reason: found.reason,
        basis: `${found.source}, ${seconds(at - found.at)} before this pod was created.`,
      }
    : null
}

// A Deployment creates a replacement as soon as deletion starts. Others wait for the previous Pod
// to terminate.
function lossWindow(object: unknown): number {
  if (rolloutKindOf(object) === "Deployment") return AFTER_LOSS_MS
  const template = record(record(record(object).spec).template)
  const grace = record(template.spec).terminationGracePeriodSeconds
  return AFTER_LOSS_MS + (typeof grace === "number" ? grace : 30) * SECOND
}

const isGenerated = (name: string, prefix: string) =>
  name.startsWith(`${prefix}-`) &&
  /^[a-z0-9]{5}$/.test(name.slice(prefix.length + 1))

// Whether the name of a Pod that no longer exists has the form of one belonging to this workload.
function isMember(
  object: unknown,
  name: string,
  newest: string,
  owned: readonly Revision[],
): boolean {
  switch (rolloutKindOf(object)) {
    case "Deployment":
      return owned.some((revision) => isGenerated(name, revision.name))
    case "DaemonSet":
      return isGenerated(name, text(record(record(object).metadata).name))
    default:
      // StatefulSet recreates with the same name.
      return name === newest
  }
}

// Number of occurrences after since. Events with the same message are combined into one, keeping
// only the first and last times, so null if undecidable.
function timesSince(events: readonly Event[], since: number): number | null {
  let total = 0
  for (const { count, first, last } of events) {
    if (last < since) continue
    if (first >= since) total += count
    else if (count <= 2) total += 1
    else return null
  }
  return total
}

// When events with similar messages exceed 10 in 10 minutes, the API writer combines them into one
// and keeps only the last message. The other messages are hidden, so it cannot be evidence that
// "nothing else happened".
const COMBINED = "(combined from similar events): "

interface Event {
  reason: string
  message: string
  combined: boolean
  count: number
  first: number
  last: number
}

const eventsOf = (values: readonly unknown[]): Event[] =>
  values.filter(isRecord).map((event) => {
    const last = lastSeen(event)
    const first = time(event.firstTimestamp)
    const message = text(event.message)
    const combined = message.startsWith(COMBINED)
    return {
      reason: text(event.reason),
      message: combined ? message.slice(COMBINED.length) : message,
      combined,
      count: typeof event.count === "number" ? event.count : 1,
      first: Number.isNaN(first) ? last : first,
      last,
    }
  })

// The evidence that in a StatefulSet or DaemonSet the controller deleted a previous-revision Pod
// and replaced it with this one. Scaling down and recreating a failed Pod leave the same
// SuccessfulDelete, so it confirms that it was recreated only once since the revision was created.
function replacementBasis(
  { object, pod, at, now }: Input,
  revision: Revision,
  own: readonly unknown[],
): string | null {
  const since = time(revision.created)
  if (pod.isNew !== true || !(now - since <= EVENTS_KEPT_MS)) return null
  const events = eventsOf(own)
  const { name } = pod.row
  const basis = `The controller deleted the pod of the previous revision after revision ${revision.label} was created.`
  if (rolloutKindOf(object) === "StatefulSet") {
    const of = (reason: string) =>
      events.filter(
        (event) =>
          event.reason === reason && event.message.includes(`Pod ${name} in `),
      )
    if (events.some(({ combined, last }) => combined && last >= since))
      return null
    return timesSince(of("SuccessfulDelete"), since) === 1 &&
      timesSince(of("SuccessfulCreate"), since) === 1
      ? basis
      : null
  }
  if (rolloutKindOf(object) !== "DaemonSet") return null
  const window = lossWindow(object)
  const from = Math.max(since, at - window)
  return events.some(
    ({ reason, last }) =>
      reason === "SuccessfulDelete" && last >= from && last <= at + ROUNDING_MS,
  ) &&
    !events.some(
      ({ reason, first, last }) =>
        reason === "FailedDaemonPod" &&
        last >= from &&
        first <= at + ROUNDING_MS,
    )
    ? basis
    : null
}

const SCALED =
  /^Scaled (up|down) replica set (\S+)(?: from (\d+))? to (\d+)(?: from (\d+))?/

// When it can be said to have been created by scaling up. Events with the same message appear
// during a rollout too, so only those after it finished are used.
function scaleReason(
  { object, at }: Input,
  revision: Revision,
  own: readonly unknown[],
): { reason: string; basis: string } | null {
  const settled = settledAt(object)
  if (!settled) return null
  const scaled = eventsOf(own)
    .filter(({ reason }) => reason === "ScalingReplicaSet")
    .flatMap((event) => {
      const [, way, name, before, to, after] = SCALED.exec(event.message) ?? []
      return name ? [{ ...event, way, name, from: before ?? after, to }] : []
    })
  // If pausing and resuming advanced the time, when it finished is unknown. If another revision's
  // replicas also moved, it may be a rollout.
  const rolling = settled.returned
    ? scaled.some(
        ({ name, last, combined }) =>
          (combined || name !== revision.name) &&
          Math.abs(at - last) <= ROLLOUT_AROUND_MS,
      )
    : at <= settled.at
  if (rolling) return null
  const found = scaled
    .filter(
      ({ way, name, last }) =>
        way === "up" &&
        name === revision.name &&
        // Scale-ups up to the end of a rollout are the rollout's own.
        (settled.returned || last > settled.at) &&
        last >= at - AFTER_SCALE_MS &&
        last <= at + ROUNDING_MS,
    )
    .sort((a, b) => b.last - a.last)[0]
  return found
    ? {
        reason: found.from
          ? `Replicas were increased from ${found.from} to ${found.to}`
          : `Replicas were increased to ${found.to}`,
        basis: `Event ScalingReplicaSet, ${seconds(at - found.last)} before this pod was created.`,
      }
    : null
}
