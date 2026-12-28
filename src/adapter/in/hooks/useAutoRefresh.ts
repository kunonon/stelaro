import { useCallback, useEffect, useRef, useState } from "react"
import { refreshWait, useRefreshMode } from "@/adapter/in/hooks/useRefreshMode"

// Interval for background re-reading while on screen.
// Lists receive the continuation via watch when possible and are not re-read at this interval
// (useListWatch).
export const AUTO_REFRESH_MS = 10_000
// Interval while searching across all kinds. Each round reads as many lists as there are kinds, so
// it is longer.
export const SEARCH_REFRESH_MS = 30_000

// Returns a function that books a background re-read. Call it after each read and it calls refresh
// after interval (milliseconds).
// It is booked after reading finishes, so re-reads do not overlap even on slow clusters. The
// returned function cancels the booking.
// The booking function accepts the time (milliseconds) from which to count the interval. If
// omitted, counts from now.
// While active is false (hidden tabs, or when the list is not shown) and while the window is
// hidden, it waits without calling. On returning to the tab, it calls at once.
// If the interval came while the window was hidden and nothing was read, it calls as soon as the
// window becomes visible.
// If it becomes visible before the interval, it calls after the interval as before, so as not to
// add re-reads.
//
// The wait length is decided from the refresh mode (RefreshModeContext) only here. While paused, it
// does not call even on returning to the tab or window.
// When the mode or interval changes, pending bookings are rebooked from the time counting began
// (called at once if already past).
// The booking function stays the same function when the mode changes. Callers have it in effect
// dependencies and re-read when the function changes.
export function useAutoRefresh(
  active: boolean,
  refresh: () => void,
  interval = AUTO_REFRESH_MS,
) {
  const wait = refreshWait(useRefreshMode(), interval)
  const latest = useRef({ active, refresh, wait })
  // Pending bookings are held as functions that rebook them with the current wait length
  const booked = useRef(new Set<() => void>())
  // Bookings whose interval came while the window was hidden and are waiting unread are held as
  // functions that read at once
  const skipped = useRef(new Set<() => void>())
  useEffect(() => {
    const before = latest.current
    latest.current = { active, refresh, wait }
    if (active && !before.active && Number.isFinite(wait)) refresh()
    if (wait !== before.wait) for (const arm of [...booked.current]) arm()
  })
  useEffect(() => {
    const onVisibilityChange = () => {
      // A hidden tab's booking is left to the re-read on returning to the tab
      if (document.hidden || !latest.current.active) return
      if (!Number.isFinite(latest.current.wait)) return
      for (const wake of [...skipped.current]) wake()
    }
    document.addEventListener("visibilitychange", onVisibilityChange)
    return () =>
      document.removeEventListener("visibilitychange", onVisibilityChange)
  }, [])
  return useCallback((from = Date.now()) => {
    let timer: ReturnType<typeof setTimeout>
    const cancel = () => {
      clearTimeout(timer)
      booked.current.delete(arm)
      skipped.current.delete(wake)
    }
    // Cancel the pending booking before reading. Otherwise, with the one made at end of read there
    // would be two, and re-reads would increase.
    const wake = () => {
      cancel()
      latest.current.refresh()
    }
    const tick = () => {
      if (latest.current.active && !document.hidden) return wake()
      if (latest.current.active) skipped.current.add(wake)
      timer = setTimeout(tick, latest.current.wait)
    }
    const arm = () => {
      clearTimeout(timer)
      skipped.current.delete(wake)
      const { wait } = latest.current
      // While paused, wait holding the booking (a setTimeout given Infinity fires immediately)
      if (!Number.isFinite(wait)) return
      // Even if the machine clock went back, do not wait longer than the wait length
      const rest = Math.min(wait, Math.max(0, from + wait - Date.now()))
      timer = setTimeout(tick, rest)
    }
    booked.current.add(arm)
    arm()
    return cancel
  }, [])
}

// Calls read and calls it again interval after each read finishes. While read is null, does not
// read or book.
// When deps change or read becomes null, the previous loading is cleaned up. read receives a
// function that returns true once cleaned up, and discards results arriving after that. read's
// Promise must resolve even when reading fails.
// When read's Promise resolves false, it is a failure that will not heal and the next read is not
// booked (for any other value it is).
// Calling the returned function, a change of deps or read returning from null reads again.
//
// held is whether the caller can still show a previously read value for the current deps. While the
// refresh mode is paused, if held, it does not read even when read returns from null, and reads
// when the mode is restored. If there is no value to show, it reads once on return even while
// paused (nothing could be shown otherwise).
export function useRefreshLoop(
  read: ((isStale: () => boolean) => Promise<unknown>) | null,
  deps: readonly unknown[],
  interval = AUTO_REFRESH_MS,
  held = false,
) {
  const paused = useRefreshMode() === "paused"
  // The deps, generation and time of the last read start
  const last = useRef<{ asked: readonly unknown[]; at: number } | null>(null)
  const [generation, setGeneration] = useState(0)
  const refresh = useCallback(() => setGeneration((current) => current + 1), [])
  // active is always true. While not reading, the effect below does not book, so booking stops
  // there too.
  // The effect reads when starting, so reading on an active change too would read twice.
  const scheduleRefresh = useAutoRefresh(true, refresh, interval)
  const reads = read !== null

  // biome-ignore lint/correctness/useExhaustiveDependencies: read is recreated on every render, so re-read only when deps and generation change
  useEffect(() => {
    if (!read) return
    const asked = [generation, ...deps]
    const before = last.current
    // If what was requested is the same as before, read merely returned from null
    if (
      paused &&
      held &&
      before?.asked.every((value, index) => Object.is(value, asked[index]))
    )
      return scheduleRefresh(before.at)
    last.current = { asked, at: Date.now() }
    let stale = false
    let cancelRefresh: (() => void) | undefined
    read(() => stale).then((result) => {
      if (!stale && result !== false) cancelRefresh = scheduleRefresh()
    })
    return () => {
      stale = true
      cancelRefresh?.()
    }
  }, [reads, generation, scheduleRefresh, ...deps])

  return refresh
}
