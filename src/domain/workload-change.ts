// Workload restart, scaling, and pausing and resuming updates. Builds the change sent, reasons not
// to send, notes on the prompt and progress text. Impact warnings come from pod-impact.ts, update
// progress judgment from rollout.ts, and HPA judgment from autoscaler.ts.
import {
  type Autoscaler,
  autoscalerForecasts,
  autoscalersOf,
} from "@/domain/autoscaler"
import type { ObjectChange, ResultLine } from "@/domain/change"
import { record, text } from "@/domain/json"
import { plural } from "@/domain/plural"
import { ALL_UNAVAILABLE, podImpact } from "@/domain/pod-impact"
import {
  conditionOf,
  isObserved,
  podCounts,
  rolloutCounts,
  rolloutKindOf,
  rolloutSettings,
  rolloutStatus,
  stalledConditions,
} from "@/domain/rollout"

const specOf = (object: unknown) => record(record(object).spec)
const statusOf = (object: unknown) => record(record(object).status)
const count = (value: unknown) => (typeof value === "number" ? value : 0)

// The same annotation as kubectl rollout restart.
export const RESTARTED_AT = "kubectl.kubernetes.io/restartedAt"

const restartPatch = (at: string) => ({
  spec: { template: { metadata: { annotations: { [RESTARTED_AT]: at } } } },
})

// at is an RFC 3339 time. The template may have no annotations at all, so send by merge.
export const restartChange = (at: string): ObjectChange => ({
  patch: { type: "merge", body: restartPatch(at) },
})

// Resume verifies in the same request that it is paused. Pause does not verify, since the field may
// be absent (if already paused, sending changes nothing).
export const pauseChange = (paused: boolean): ObjectChange => ({
  patch: {
    type: "json",
    body: [{ op: "add", path: "/spec/paused", value: paused }],
  },
  ...(!paused && { expect: [{ pointer: "/spec/paused", value: true }] }),
})

// Why sending a restart would replace no Pods. null if it would.
export function restartBlocker(object: unknown): string | null {
  const kind = rolloutKindOf(object)?.toLowerCase() ?? "resource"
  const { paused, onDelete, partition } = rolloutSettings(object)
  if (paused) return `This ${kind} is paused. Resume it before restarting.`
  if (onDelete)
    return "Update strategy is OnDelete. Pods are replaced only when you delete them."
  if (podCounts(object).desired === 0) return "There are no pods to restart."
  return rolloutCounts(object).target === 0
    ? `Partition ${partition}: a restart replaces no pods.`
    : null
}

// Writes the impact on Pods line by line, using the state after changing part of spec.
export function impactNotes(
  object: unknown,
  spec: Record<string, unknown>,
): string[] {
  const after = { ...record(object), spec: { ...specOf(object), ...spec } }
  // Only fixed fields are sent, so treat it like a state the API server verified.
  const change = { before: object, edited: after, after, checked: true }
  return (podImpact(change) ?? []).flatMap(({ text, details }) => [
    text,
    ...(details.includes(ALL_UNAVAILABLE) ? [ALL_UNAVAILABLE] : []),
  ])
}

export function restartNotes(object: unknown): string[] {
  const template = record(specOf(object).template)
  const metadata = record(template.metadata)
  const notes = impactNotes(object, {
    template: {
      ...template,
      metadata: {
        ...metadata,
        // The value is not used to judge impact. Make it surely differ from the current one.
        annotations: { ...record(metadata.annotations), [RESTARTED_AT]: "now" },
      },
    },
  })
  return [...notes, ...partitionNotes(object)]
}

// With a partition, the range of replaced Pod ordinals.
export function partitionNotes(object: unknown): string[] {
  const { partition } = rolloutSettings(object)
  const start = count(record(specOf(object).ordinals).start)
  return partition > 0
    ? [`Only pods with ordinal ${start + partition} and above are replaced.`]
    : []
}

// An update can be paused only while Pods are being replaced. If new Pods are all created, there is
// nothing to stop.
const PAUSABLE = ["updating", "waiting", "stalled"]

export const isPausable = (object: unknown): boolean =>
  PAUSABLE.includes(rolloutStatus(object)?.phase ?? "")

export const NOT_OBSERVED =
  "The controller has not picked up the latest change yet. Try again."

export const isPaused = (object: unknown) => specOf(object).paused === true

// Why not to send pause (pause true) or resume. null if it is sent.
export function pauseBlocker(object: unknown, pause: boolean): string | null {
  if (!pause)
    return isPaused(object) ? null : "This deployment is no longer paused."
  if (isPaused(object)) return "This deployment is already paused."
  if (!isObserved(object)) return NOT_OBSERVED
  return isPausable(object) ? null : "The rollout is no longer in progress."
}

export const resumeNotes = (object: unknown): string[] =>
  impactNotes(object, { paused: false })

export const PAUSE_NOTES: readonly string[] = [
  "New pods that are already running keep receiving traffic.",
  "To go back while paused, use Resume and roll back in Revisions.",
]

// Notes when changing replicas to to. Irreversible ones first. If to is null (half-typed) or the
// current value, only the HPA range.
export function scaleNotes(
  object: unknown,
  to: number | null,
  autoscalers: readonly Autoscaler[],
): string[] {
  const from = podCounts(object).desired
  const changes = to !== null && to !== from
  const after = {
    ...record(object),
    spec: { ...specOf(object), replicas: to },
  }
  const reverts = changes
    ? autoscalerForecasts(autoscalers, {
        before: object,
        edited: after,
        after,
        checked: true,
      })
    : []
  const retention = record(specOf(object).persistentVolumeClaimRetentionPolicy)
  return [
    ...(changes ? impactNotes(object, { replicas: to }) : []),
    ...(changes &&
    to < from &&
    rolloutKindOf(object) === "StatefulSet" &&
    retention.whenScaled === "Delete"
      ? [
          "Also deletes the volume claims of the removed pods (whenScaled: Delete).",
        ]
      : []),
    ...autoscalersOf(autoscalers, object).map(({ name, min, max }) => {
      const range = `between ${min} and ${max ?? "an unknown number of"} replicas`
      const effect = reverts.find(({ id }) => id === `autoscaler:${name}`)
      return effect
        ? `${effect.text} Its range is ${range}.${
            // At 0 replicas the HPA does not restore the count.
            to === 0 ? "" : " To keep a different count, edit its min and max."
          }`
        : `HorizontalPodAutoscaler ${name} keeps ${range}.`
    }),
  ]
}

// The replica count typed. null if not an integer of 0 or more.
export const replicasOf = (typed: string): number | null =>
  /^\d{1,9}$/.test(typed.trim()) ? Number(typed) : null

const WAITING_FOR_CONTROLLER =
  "Waiting for the controller to pick up the change"

// Text of the Condition reporting it cannot progress.
const problemsOf = (object: unknown) => {
  const messages = stalledConditions(object).map(
    ({ message, reason }) => text(message) || text(reason),
  )
  return messages.length > 0 ? { detail: messages.join("\n") } : {}
}

// Progress after restart or resume. verb starts the text while updating (Restarting).
export function rolloutLine(
  object: unknown,
  { verb, done }: { verb: string; done: string },
): ResultLine {
  const status = rolloutStatus(object)
  if (status === null) return { tone: "done", text: done }
  const text = status.text.replace(/^Updating: /, `${verb}: `)
  switch (status.phase) {
    case "unobserved":
      return { tone: "progress", text: WAITING_FOR_CONTROLLER }
    case "stalled":
      // Both progress once Pods can be created or become Ready, so keep reading. An expired
      // deadline is shown as failure.
      return conditionOf(object, "Progressing")?.status === "False"
        ? {
            tone: "failed",
            text: "The rollout stopped",
            ...problemsOf(object),
            recoverable: true,
          }
        : { tone: "progress", text, ...problemsOf(object) }
    case "paused":
      return { tone: "note", text }
    case "held":
      // Like kubectl rollout status, even with a partition, wait for the Ready count first.
      return rolloutKindOf(object) === "StatefulSet" &&
        count(statusOf(object).readyReplicas) < podCounts(object).desired
        ? { tone: "progress", text }
        : { tone: "done", text: `${done}. ${text}` }
    case "done":
    case "empty":
      return { tone: "done", text: `${done}. ${text}` }
    default:
      return { tone: "progress", text, ...problemsOf(object) }
  }
}

// After stopping the update. Wait until the controller reads it and keep the count at that time.
const stoppedLine = (object: unknown, done: string): ResultLine =>
  isObserved(object)
    ? { tone: "done", text: done, detail: rolloutStatus(object)?.text }
    : { tone: "progress", text: WAITING_FOR_CONTROLLER }

export const pauseLine = (object: unknown): ResultLine =>
  stoppedLine(object, "Rollout paused")

export const holdLine = (object: unknown): ResultLine =>
  stoppedLine(object, "Updates held")

// Text telling the current replica count after rejection by replica verification. If the count is
// the same, the rejection has another reason, so null.
export function replicasChangedText(
  object: unknown,
  from: number,
): string | null {
  const { desired } = podCounts(object)
  return desired === from
    ? null
    : `Replicas changed from ${from} to ${desired} since you opened this. The change was not applied.`
}

// Progress after changing replicas from from to to. The updated count is not used (right after
// scaling down it looks matched even with old Pods left). Like kubectl scale --timeout, wait until
// status.replicas matches, and when scaling up wait for Ready too.
export function scaleLine(
  object: unknown,
  from: number,
  to: number,
): ResultLine {
  const { desired, created } = podCounts(object)
  // Do not assume who changed it.
  if (desired !== to)
    return {
      tone: "note",
      text: `Replicas are now ${desired}, not ${to}. Something else changed them.`,
    }
  if (!isObserved(object))
    return { tone: "progress", text: WAITING_FOR_CONTROLLER }
  const ready = count(statusOf(object).readyReplicas)
  if (created === to && (to < from || ready >= to))
    return {
      tone: "done",
      text:
        to < from
          ? `Scaled to ${to}. Pods that are still shutting down may not be counted.`
          : `Scaled to ${to}. ${ready} of ${to} ready`,
    }
  // A previous update's deadline expiry (Progressing) is not updated by a replica change alone, so
  // not shown.
  const refused = conditionOf(object, "ReplicaFailure")
  return {
    tone: "progress",
    text:
      to < from
        ? `Scaling to ${to}: ${plural(created, "pod")} remaining`
        : `Scaling to ${to}: ${plural(created, "pod")}, ${ready} ready`,
    ...(refused?.status === "True" && { detail: text(refused.message) }),
  }
}
