import type { ManifestFailure } from "@/adapter/in/hooks/useManifestEditor"
import type { ServerProblem } from "@/domain/manifest"

// Reasons per API server item, listed in the list below.
// A reason whose location cannot be determined is not repeated if it is already in the text shown
// above.
export const listedProblems = (
  failure: ManifestFailure | null,
): ServerProblem[] =>
  failure?.problems.filter(
    ({ text, problem }) => problem || !failure.reason.includes(text),
  ) ?? []

// The text saying the check or save could not be done. "Not saved" is written only when it is known
// not to have been saved.
export function failureText(failure: ManifestFailure): string {
  const { stage, reason, rejected, conflict, replaced, stale } = failure
  if (stale)
    return `Last ${stage === "check" ? "check" : "save"} was rejected: ${reason}`
  // The body is not at fault, so do not write that the body was rejected
  if (replaced) return `Not saved. ${reason}`
  if (rejected && stage !== "create")
    return conflict
      ? `Not saved. The resource changed after you loaded it. ${reason}`
      : `Not saved. The API server rejected this manifest: ${reason}`
  if (stage === "check" && !conflict)
    return `Not saved. The check did not finish: ${reason}`
  return reason
}
