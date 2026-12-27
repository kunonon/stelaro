import type { DetailResult } from "@/adapter/in/hooks/useDetailActions"

export interface PaneResultEntry {
  // The operation id, or a save (save) or a create (created)
  id: string
  result?: DetailResult | null
}

// The id of a save result. Kept from colliding with operation (DetailAction) ids.
export const SAVE = "save"

// Rows reporting the current cluster state. null if none.
export interface FollowResults {
  // Gone or recreated
  lost?: DetailResult | null
  // Confirmation of a save that got no response
  confirm?: DetailResult | null
  // The content changed after editing started. status means only status changed.
  drift?: DetailResult | null
  status?: DetailResult | null
}

// There is one result row, so choose what to show. last is the id of what the user started last.
// The order is: operation in progress, gone, confirmation of a save with no response, failed
// operation, change made elsewhere, save in progress or failed, status-only change, completion.
// Among completions, the last started, then list order.
export function paneResult(
  entries: PaneResultEntry[],
  last: string,
  { lost, confirm, drift, status }: FollowResults = {},
): DetailResult | null {
  const shown = entries.filter(({ result }) => result)
  const latest = shown.find(({ id }) => id === last)
  const running = shown.find(
    ({ result }) => result?.tone === "progress" && !result.background,
  )
  // If what was started last is in progress or failed, show it. Otherwise prefer what is in
  // progress.
  const open =
    latest?.result && latest.result.tone !== "done" && !latest.result.background
      ? latest
      : running
  const acting = open && open.id !== SAVE ? open.result : null
  if (acting?.tone === "progress") return acting
  // If it vanished due to the last operation, report completion first and add that it is gone
  if (lost && latest?.result?.removed)
    return {
      ...lost,
      tone: "done",
      text: latest.result.text,
      detail: [lost.text, lost.detail].filter(Boolean).join(". "),
    }
  // If a completion has a follow-up operation (open destination and so on), include it too.
  // That a confirmed operation was not sent is added to the gone row, because otherwise it is
  // unclear whether the operation took effect.
  const told =
    acting ??
    (latest && latest.id !== SAVE && latest.result?.actions
      ? latest.result
      : null)
  if (lost && told)
    return {
      ...lost,
      detail: [told.text, told.detail, lost.detail].filter(Boolean).join("\n"),
      actions: [...(told.actions ?? []), ...(lost.actions ?? [])],
      onDismiss: told.onDismiss,
    }
  return (
    lost ??
    confirm ??
    acting ??
    drift ??
    open?.result ??
    status ??
    (latest ?? shown[0])?.result ??
    null
  )
}
