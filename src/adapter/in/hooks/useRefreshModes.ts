import { useEffect, useRef, useState } from "react"
import type {
  ChosenRefreshMode,
  RefreshMode,
} from "@/adapter/in/hooks/useRefreshMode"
import type { ClusterApi } from "@/port/cluster-api"

// Rejected twice or more in 30 seconds is taken as continuing congestion. Restored 60 seconds after
// the last rejection. A single one passes with Rust's retry, so the interval is not changed.
const THROTTLED_WINDOW_MS = 30_000
const THROTTLED_COUNT = 2
const RECOVERED_MS = 60_000

// IDs of connections where the API server is congested and keeps rejecting (429).
function useThrottled(api: Pick<ClusterApi, "watchThrottled">) {
  const [throttled, setThrottled] = useState<ReadonlySet<string>>(new Set())
  useEffect(() => {
    let stopped = false
    let stop: (() => void) | undefined
    const refused = new Map<string, number[]>()
    const timers = new Map<string, ReturnType<typeof setTimeout>>()
    const mark = (id: string, on: boolean) =>
      setThrottled((current) => {
        if (current.has(id) === on) return current
        const next = new Set(current)
        if (on) next.add(id)
        else next.delete(id)
        return next
      })
    api
      .watchThrottled((id) => {
        if (stopped) return
        const now = Date.now()
        const recent = [
          ...(refused.get(id) ?? []).filter(
            (at) => now - at < THROTTLED_WINDOW_MS,
          ),
          now,
        ].slice(-THROTTLED_COUNT)
        refused.set(id, recent)
        // Once considered congested, each rejection pushes back the restore time.
        if (recent.length < THROTTLED_COUNT && !timers.has(id)) return
        clearTimeout(timers.get(id))
        timers.set(
          id,
          setTimeout(() => {
            timers.delete(id)
            mark(id, false)
          }, RECOVERED_MS),
        )
        mark(id, true)
      })
      .then(
        (unwatch) => {
          if (stopped) unwatch()
          else stop = unwatch
        },
        // Only the notice does not arrive; re-reading can continue. Rust's retry also honors the
        // wait time.
        () => {},
      )
    return () => {
      stopped = true
      stop?.()
      for (const timer of timers.values()) clearTimeout(timer)
    }
  }, [api])
  return throttled
}

// Refresh mode per connection and the last time the selected screen could be read. Remembered until
// the tab is closed.
export function useRefreshModes(api: Pick<ClusterApi, "watchThrottled">) {
  const [chosen, setChosen] = useState<Record<string, ChosenRefreshMode>>({})
  const throttled = useThrottled(api)
  const [reads, setReads] = useState<Record<string, number | null>>({})
  // Keeps passing the same function (so that the receiver's effect is not rerun).
  const reportRead = useRef((connectionId: string, readAt: number | null) =>
    setReads((current) =>
      (current[connectionId] ?? null) === readAt
        ? current
        : { ...current, [connectionId]: readAt },
    ),
  ).current
  const chosenOf = (connectionId: string) => chosen[connectionId] ?? "auto"
  return {
    chosenOf,
    modeOf: (connectionId: string): RefreshMode =>
      chosenOf(connectionId) === "auto" && throttled.has(connectionId)
        ? "slowed"
        : chosenOf(connectionId),
    // Whether congestion is continuing. Independent of the selected mode.
    isBusy: (connectionId: string) => throttled.has(connectionId),
    choose: (connectionId: string, mode: ChosenRefreshMode) =>
      setChosen((current) => ({ ...current, [connectionId]: mode })),
    lastReadOf: (connectionId: string) => reads[connectionId] ?? null,
    reportRead,
  }
}
