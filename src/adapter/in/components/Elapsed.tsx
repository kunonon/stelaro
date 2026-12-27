import { useEffect, useState } from "react"
import { localTime } from "@/adapter/in/components/date-time"
import { formatElapsed } from "@/domain/format"

// Interval for recomputing the elapsed time text. Nothing is requested from the cluster.
const TICK_MS = 10_000

// Shows an API time as elapsed time (first line) and local time zone time (second line). Nothing if
// there is no time. verb says what the time is of (started, finished), and ran is how long it was
// running, added to the first line. asOf is the time (milliseconds) up to which elapsed time is
// counted; if omitted, counting continues to now. When the elapsed time cannot be shown because of
// clock skew, and for a value unreadable as a date, show a single line with only the time.
export function Elapsed({
  at,
  verb = "",
  ran = "",
  asOf,
}: {
  at: string
  verb?: string
  ran?: string
  asOf?: number
}) {
  // Used only to trigger a re-render. The current time is read on every render. Reusing the value
  // from when the timer fired would make the elapsed time negative right after a re-read brings a
  // new time.
  const [, setTick] = useState(0)
  useEffect(() => {
    const timer = setInterval(() => setTick((tick) => tick + 1), TICK_MS)
    return () => clearInterval(timer)
  }, [])
  if (!at) return null
  const elapsed = formatElapsed((asOf ?? Date.now()) - Date.parse(at))
  const exact = localTime(at)
  const first = `${verb} ${elapsed ? `${elapsed} ago` : exact}`.trim()
  return (
    <div className="whitespace-nowrap tabular-nums">
      <div>{ran ? `${first}, ran for ${ran}` : first}</div>
      {elapsed && <div className="text-muted-foreground">{exact}</div>}
    </div>
  )
}
