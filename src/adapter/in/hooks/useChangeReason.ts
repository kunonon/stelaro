import { useEffect, useState } from "react"
import {
  changeCauseOf,
  makesRevision,
  reasonNote,
  withChangeCause,
} from "@/domain/change-reason"

// The change reason field on the review screen
export interface ChangeReasonView {
  value: string
  onChange: (value: string) => void
  // Where the reason is kept
  note: string
  // The reason in the checked body that goes onto the new revision if the field is empty (the
  // previous one or one rewritten in the body). Empty if none.
  existing: string
  removeExisting: boolean
  onRemoveExisting: (remove: boolean) => void
}

const NOTHING = { typed: null as string | null, removed: false }

// An optional reason (kubernetes.io/change-cause) attached to saves that change a workload's Pod
// template.
// The typed text is attached to the draft, not the review screen, and survives a conflict rejection
// and returning to edit. Cleared when the save completes or the changes are discarded (dirty is
// false).
// before is the current revision, manifest is the checked body to send. null if the review screen
// is not shown.
export function useChangeReason(
  review: { current: unknown; manifest: unknown } | null,
  dirty: boolean,
): {
  view: ChangeReasonView | null
  // Applied to both the body to send and the post-save state the API server returned. The latter is
  // used to compare whether an unanswered save completed.
  apply: (object: unknown) => unknown
} {
  const [{ typed, removed }, setReason] = useState(NOTHING)
  useEffect(() => {
    if (!dirty) setReason(NOTHING)
  }, [dirty])
  const asks = review !== null && makesRevision(review.current, review.manifest)
  if (!asks) return { view: null, apply: (object) => object }
  const before = changeCauseOf(review.current)
  const written = changeCauseOf(review.manifest)
  // If the annotation was rewritten in the body, that is the field's initial value
  const value = typed ?? (written === before ? "" : written)
  const cause = value.trim()
  return {
    view: {
      value,
      onChange: (typed) => setReason({ typed, removed }),
      note: reasonNote(review.current),
      existing: cause === "" ? written : "",
      removeExisting: removed,
      onRemoveExisting: (removed) => setReason({ typed, removed }),
    },
    apply: (object) => {
      const next = cause || (removed ? "" : written)
      // If untouched, send the checked body as is
      return next === written ? object : withChangeCause(object, next)
    },
  }
}
