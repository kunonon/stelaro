import { useEffect, useState } from "react"
import { Spinner } from "@/adapter/in/ui/spinner"

// Show the elapsed seconds after this many seconds.
const SHOW_ELAPSED_AFTER = 3

// Seconds since waiting started. Nothing is shown for a short wait.
export function WaitedSeconds({
  since,
  className = "",
}: {
  // Start time (milliseconds). Passed to keep counting across leaving and returning to the screen.
  // If absent, the time rendering started.
  since?: number
  className?: string
}) {
  const [seconds, setSeconds] = useState(() =>
    since === undefined ? 0 : Math.floor((Date.now() - since) / 1000),
  )
  useEffect(() => {
    // Count by the difference from the start time, not by the number of ticks, so that it stays
    // right even if the WebView throttles timers.
    const startedAt = since ?? Date.now()
    const timer = setInterval(
      () => setSeconds(Math.floor((Date.now() - startedAt) / 1000)),
      1000,
    )
    return () => clearInterval(timer)
  }, [since])
  return seconds < SHOW_ELAPSED_AFTER ? null : (
    // Do not have text that changes every second announced throughout the wait.
    <span className={`tabular-nums ${className}`} aria-hidden="true">
      {seconds}s
    </span>
  )
}

// Loading indicator. For long waits, it also shows the elapsed seconds (on large clusters, loading
// a list can take tens of seconds, and this shows that it has not stalled).
export function Loading({
  label = "Loading…",
  progress = null,
  className = "",
}: {
  label?: string
  // Done count and total of a countable repetition.
  progress?: { done: number; total: number } | null
  className?: string
}) {
  return (
    <span
      role="status"
      className={`inline-flex items-center gap-2 text-muted-foreground ${className}`}
    >
      <Spinner className="size-3.5" />
      {label}
      {progress && (
        // Do not announce each time one finishes.
        <span className="tabular-nums" aria-hidden="true">
          {`${progress.done} of ${progress.total}`}
        </span>
      )}
      <WaitedSeconds />
    </span>
  )
}
