// Sentences saying when a value is from, and how to decide whether it may be called stale.

const MINUTE = 60_000

// Turns elapsed time into the form "40 sec", "4 min", "3 hr" or "2 days".
export function agoText(ms: number): string {
  const seconds = Math.max(0, Math.floor(ms / 1000))
  if (seconds < 60) return `${seconds} sec`
  const minutes = Math.floor(seconds / 60)
  if (minutes < 60) return `${minutes} min`
  const hours = Math.floor(minutes / 60)
  if (hours < 24) return `${hours} hr`
  const days = Math.floor(hours / 24)
  return `${days} ${days === 1 ? "day" : "days"}`
}

// "4 min old" when a value that should be refreshing automatically gets nothing newer past 3 times
// the wait. Otherwise undefined. It is not shown while there is no automatic refresh (wait is
// Infinity). since is when it was put on screen. No refresh happens while hidden, so it is not
// shown during the refresh started right after returning; it is shown once that fails (failed) or 3
// times the wait has passed since returning.
export function staleAge(
  readAt: number | null,
  now: number,
  wait: number,
  { since, failed }: { since: number; failed: boolean },
): string | undefined {
  if (readAt === null || !Number.isFinite(wait)) return undefined
  const from = failed ? readAt : Math.max(readAt, since)
  return now - from > wait * 3 ? `${agoText(now - readAt)} old` : undefined
}

// A sentence added to the delete confirmation question. If the content was read 1 minute or more
// ago, states that elapsed time.
export const readAgoNote = (readAt: number | null, now: number): string =>
  readAt === null || now - readAt < MINUTE
    ? ""
    : ` Its state was read ${agoText(now - readAt)} ago.`
