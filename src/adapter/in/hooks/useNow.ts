import { useEffect, useState } from "react"

const TICK_MS = 10_000

// Current time for drawing ages (the list's Age, "4 min old"). Advances every 10 seconds only while
// active. Requests nothing. since is the time it came on screen (when the tab or window became
// visible). Nothing is re-read while hidden, so since is used to tell whether data is old because
// the screen has just come back or because re-reads are running late.
export function useNow(active: boolean) {
  const [clock, setClock] = useState(() => {
    const now = Date.now()
    return { now, since: now }
  })
  useEffect(() => {
    if (!active) return
    const show = () => {
      if (document.hidden) return
      const now = Date.now()
      setClock({ now, since: now })
    }
    show()
    const timer = setInterval(() => {
      if (!document.hidden)
        setClock((current) => ({ ...current, now: Date.now() }))
    }, TICK_MS)
    document.addEventListener("visibilitychange", show)
    return () => {
      clearInterval(timer)
      document.removeEventListener("visibilitychange", show)
    }
  }, [active])
  return clock
}
