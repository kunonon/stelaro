import { useCallback, useEffect, useRef, useState } from "react"
import { isOngoing, type ResultLine } from "@/domain/change"
import { errorText } from "@/domain/error-text"

// Interval for reading progress. Every 2 seconds for the first 30 seconds, then every 5 seconds;
// stops reading if the row does not change for 10 minutes.
export const PROGRESS_FAST_MS = 2_000
export const PROGRESS_SLOW_MS = 5_000
export const PROGRESS_FAST_FOR_MS = 30_000
export const PROGRESS_LIMIT_MS = 10 * 60_000

interface Progress {
  key: unknown
  line: ResultLine | null
  // Whether it stopped reading because nothing changed.
  stopped: boolean
}

const NONE: Progress = { key: undefined, line: null, stopped: false }

// Until the change finishes, keeps turning the values read by read into a row with judge. Stops
// when judge returns a row that is not isOngoing. Does not read while read is null. Restarts when
// key changes or read returns from null (read and judge may be recreated on every render). While
// the row is changing, keeps reading however many minutes it takes. When it stops changing and
// reading stops, stopped in the return value becomes true. Calling refresh in the return value
// discards the row, restarts the 10-minute count and reads right away. When it cannot be read, puts
// the reason in detail and keeps reading (so that being unreadable is not mistaken for being
// unfinished).
//
// The interval does not follow the refresh mode the user selects (Auto, 60s, Paused). This is a
// read to watch through a change the user just started, and it has a defined end. So it schedules
// here without going through useAutoRefresh, which decides by mode. As with useAutoRefresh, it does
// not read while the window is hidden and reads as soon as it becomes visible.
export function useProgress<T>(
  read: (() => Promise<T>) | null,
  judge: (value: T) => ResultLine,
  key: unknown = null,
): { line: ResultLine | null; stopped: boolean; refresh: () => void } {
  const [progress, setProgress] = useState(NONE)
  const [round, setRound] = useState(0)
  const refresh = useCallback(() => {
    setProgress(NONE)
    setRound((current) => current + 1)
  }, [])
  const latest = useRef({ read, judge })
  useEffect(() => {
    latest.current = { read, judge }
  })
  const waits = read !== null

  // biome-ignore lint/correctness/useExhaustiveDependencies: restarts when refresh is called (when round changes)
  useEffect(() => {
    if (!waits) {
      setProgress(NONE)
      return
    }
    const started = Date.now()
    // The last read status and the time it changed to that.
    let seen: string | null = null
    let changedAt = started
    let stale = false
    // Whether a read was skipped because the window was hidden.
    let skipped = false
    let timer: ReturnType<typeof setTimeout> | undefined
    const tick = async () => {
      skipped = document.hidden
      if (skipped) return
      let line: ResultLine
      let last: string
      try {
        const { read, judge } = latest.current
        if (!read) return
        line = judge(await read())
        last = line.detail ? `${line.text}\n${line.detail}` : line.text
      } catch (cause) {
        last = errorText(cause)
        line = { tone: "progress", text: "Still waiting", detail: last }
      }
      if (stale) return
      const now = Date.now()
      if (last !== seen) {
        seen = last
        changedAt = now
      }
      const ongoing = isOngoing(line)
      const over = ongoing && now - changedAt >= PROGRESS_LIMIT_MS
      setProgress({
        key,
        stopped: over,
        // The last read status is kept even when stopping. It is not assumed to be a failure.
        line: over
          ? {
              tone: "note",
              text: "No change for 10 minutes. Stopped checking.",
              detail: last,
            }
          : line,
      })
      if (!ongoing || over) return
      timer = setTimeout(
        tick,
        now - started < PROGRESS_FAST_FOR_MS
          ? PROGRESS_FAST_MS
          : PROGRESS_SLOW_MS,
      )
    }
    const onVisibilityChange = () => {
      if (!document.hidden && skipped) void tick()
    }
    document.addEventListener("visibilitychange", onVisibilityChange)
    void tick()
    return () => {
      stale = true
      clearTimeout(timer)
      document.removeEventListener("visibilitychange", onVisibilityChange)
    }
  }, [waits, key, round])

  // Right after key changes, the previous target's row is not shown.
  const current = waits && progress.key === key ? progress : NONE
  return { line: current.line, stopped: current.stopped, refresh }
}
