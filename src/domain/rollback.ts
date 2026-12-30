// Warning text, the reason it cannot be pressed, and progress text for rolling back to a previous
// revision's template.
import type { ResultLine } from "@/domain/change"
import { record } from "@/domain/json"
import { templateChanges } from "@/domain/revision-diff"
import {
  expiredProgress,
  plainTemplate,
  rolloutKindOf,
  rolloutSettings,
  withoutLeftover,
} from "@/domain/rollout"
import {
  impactNotes,
  isPaused,
  partitionNotes,
  rolloutLine,
} from "@/domain/workload-change"

const specOf = (object: unknown) => record(record(object).spec)

export const REFERENCE_SCOPE =
  "Only the ConfigMaps, Secrets, PersistentVolumeClaims, ServiceAccount, PriorityClass and StorageClasses named in this template are checked, and the keys it uses. Images and other kinds are not checked."

// The result of rolling back only the template. References and impact are determined from this.
export const rolledBack = (workload: unknown, template: unknown) => ({
  ...record(workload),
  spec: { ...specOf(workload), template: plainTemplate(template) },
})

// Warnings given before rolling back. template is the target revision's Pod template. If paused, it
// is resumed by the same request.
export function rollbackNotes(workload: unknown, template: unknown): string[] {
  const { onDelete } = rolloutSettings(workload)
  const paused = isPaused(workload)
  const stateful = rolloutKindOf(workload) === "StatefulSet"
  return [
    ...(paused ? ["This also resumes the rollout."] : []),
    // With OnDelete nothing is replaced until deleted. The number of Pods replaced is not repeated.
    ...(onDelete
      ? [
          "The update strategy is OnDelete. Pods keep the current template until you delete them.",
        ]
      : [
          ...impactNotes(workload, {
            template: plainTemplate(template),
            ...(paused && { paused: false }),
          }),
          ...partitionNotes(workload),
        ]),
    ...(stateful && specOf(workload).podManagementPolicy !== "Parallel"
      ? [
          "A StatefulSet can keep waiting for a broken pod after a rollback. If the rollout does not move, delete that pod.",
        ]
      : []),
  ]
}

// The reason not to send, since rolling back changes nothing. null if it changes something.
export const rollbackBlocker = (
  workload: unknown,
  template: unknown,
  label: string,
): string | null =>
  templateChanges(specOf(workload).template, template).length === 0
    ? `The current template is already the same as revision ${label}.`
    : null

// Text for when rejected because the current template or paused state changed after it was shown.
// If both are the same, the rejection has another reason, so null.
export function rollbackChangedText(
  now: unknown,
  before: unknown,
): string | null {
  if (templateChanges(specOf(before).template, specOf(now).template).length > 0)
    return "The pod template changed after this preview. Nothing was rolled back."
  if (isPaused(before) === isPaused(now)) return null
  return isPaused(now)
    ? "This deployment was paused after this preview. Nothing was rolled back."
    : "This deployment is no longer paused. Nothing was rolled back."
}

// Progress after rolling back. before is the object returned in the change response (or what was
// read before sending). A deadline expiry identical to the one before sending is not treated as a
// failure after rollback (withoutLeftover).
export const rollbackLine = (
  now: unknown,
  before: unknown,
  label: string,
): ResultLine =>
  rolloutLine(withoutLeftover(now, expiredProgress(before)), {
    verb: "Rolling back",
    done: `Rolled back to revision ${label}`,
  })
