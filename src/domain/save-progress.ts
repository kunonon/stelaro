import type { ResultLine } from "@/domain/change"
import { record } from "@/domain/json"
import { uidOf } from "@/domain/overview"
import {
  type ExpiredProgress,
  expiredProgress,
  rolloutStatus,
  withoutLeftover,
} from "@/domain/rollout"
import type { WorkloadTrouble } from "@/domain/workload-trouble"

// The saved change. at is the time the save succeeded (local clock milliseconds).
export interface SavedChange {
  at: number
  // The uid of the saved object and its generation after saving.
  uid: string
  generation: number
  // The deadline expiry in the save response. A save that rolled back to a previous template keeps
  // the previous revision's expiry.
  expired: ExpiredProgress | null
}

export const generationOf = (object: unknown): number => {
  const { generation } = record(record(object).metadata)
  return typeof generation === "number" ? generation : 0
}

export const savedChange = (at: number, after: unknown): SavedChange => ({
  at,
  uid: uidOf(after),
  generation: generationOf(after),
  expired: expiredProgress(after),
})

// Whether to watch this save roll out. Only for the three kinds controllers roll out, when the
// generation advanced. The generation advances on spec changes (for Deployment, also on annotation
// changes). A label-only save has nothing to roll out.
export const isWatchedSave = (before: unknown, after: unknown): boolean =>
  rolloutStatus(after) !== null && generationOf(after) > generationOf(before)

// Turns the object read after saving (null if deleted) into a line about the rollout. Stop watching
// when it is not isOngoing. Progress is judged the same way as the Rollout section of the overview
// (rolloutStatus).
export function saveProgress(
  { uid, generation, expired }: SavedChange,
  object: unknown,
): ResultLine {
  if (object === null)
    return { tone: "failed", text: "This resource no longer exists" }
  const status = rolloutStatus(withoutLeftover(object, expired))
  if (uidOf(object) !== uid || !status)
    return {
      tone: "failed",
      text: "This resource was deleted and created again",
    }
  const notes = [
    ...status.settings,
    // The generation advances even on a replica-only change (by an HPA or someone else).
    ...(generationOf(object) > generation
      ? ["This resource changed again after this save."]
      : []),
  ]
  const tone =
    status.phase === "stalled"
      ? "failed"
      : status.phase === "done" ||
          status.phase === "empty" ||
          status.phase === "paused" ||
          status.phase === "held"
        ? "done"
        : "progress"
  return {
    tone,
    text: status.text,
    // Both deadline expiry and failure to create Pods can progress once fixed.
    ...(tone === "failed" && { recoverable: true }),
    ...(notes.length > 0 ? { detail: notes.join("\n") } : {}),
  }
}

// The gist of why the rollout is not progressing. Empty if none. Right after a fix, only failures
// of previous-revision Pods remain. When the new revision is known, do not show them as if they
// were the save's result.
export function stuckReason(
  trouble: WorkloadTrouble | null,
  known: boolean,
): string {
  if (!trouble) return ""
  const { reasons, groups, summary } = trouble
  const onlyOld =
    known &&
    reasons.length === 0 &&
    groups.length > 0 &&
    groups.every(({ isNew }) => !isNew)
  return onlyOld ? "" : summary
}
