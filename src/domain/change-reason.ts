// Includes the reason for a change (the kubernetes.io/change-cause annotation) in the save of a
// workload.
import { isSameValue } from "@/domain/field-changes"
import { record, text } from "@/domain/json"
import { CHANGE_CAUSE, rolloutKindOf } from "@/domain/rollout"

export const changeCauseOf = (object: unknown): string =>
  text(record(record(record(object).metadata).annotations)[CHANGE_CAUSE])

// Whether the save creates a new revision. If no revision is created there is nowhere to keep the
// reason, so it is not asked.
export function makesRevision(before: unknown, after: unknown): boolean {
  const templateOf = (object: unknown) => record(record(object).spec).template
  return (
    rolloutKindOf(before) !== null &&
    !isSameValue(templateOf(before), templateOf(after))
  )
}

// Where the reason remains. Deployment copies the annotation even when it reuses the previous
// ReplicaSet, but.
// StatefulSet and DaemonSet, if the template is the same as before, only raise the
// ControllerRevision number and do not copy the annotation.
export const reasonNote = (object: unknown): string =>
  `The reason is saved as the annotation ${CHANGE_CAUSE} and shown in Revisions.${
    rolloutKindOf(object) === "Deployment"
      ? ""
      : " If the pod template matches an earlier revision, that revision is reused and keeps its own reason in Revisions."
  }`

// A copy with the reason added (removed if empty).
export function withChangeCause(object: unknown, cause: string): unknown {
  const metadata = record(record(object).metadata)
  const { [CHANGE_CAUSE]: _, ...annotations } = record(metadata.annotations)
  return {
    ...record(object),
    metadata: {
      ...metadata,
      annotations: cause
        ? { ...annotations, [CHANGE_CAUSE]: cause }
        : annotations,
    },
  }
}
