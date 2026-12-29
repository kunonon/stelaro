import { createContext, useContext } from "react"

// The background re-read mode the user selects. auto is the interval per screen (the list uses
// watch if possible), 60s stretches intervals shorter than 60 seconds to 60 seconds, paused reads
// only when asked. It is not saved in the settings file, so it is not put in domain.
export type ChosenRefreshMode = "auto" | "60s" | "paused"

// The mode actually in effect. slowed is while auto is selected and the API server is congested
// (429 keeps coming). The wait is the same as 60s, but open watches are not closed (closing and
// re-reading would add requests).
export type RefreshMode = ChosenRefreshMode | "slowed"

// Channel for passing the refresh mode to useAutoRefresh. Without a Provider, it is auto and
// intervals do not change. The Provider is always placed outside the components that call list and
// search hooks (ClusterTab in App.tsx), regardless of mode. Placed inside, it would not reach that
// component's hooks, and adding and removing it by mode would remount that component.
export const RefreshModeContext = createContext<RefreshMode>("auto")

export const useRefreshMode = () => useContext(RefreshModeContext)

const SLOW_REFRESH_MS = 60_000

// The actual wait with the mode applied. paused is Infinity because it does not read on an
// interval.
export function refreshWait(mode: RefreshMode, interval: number) {
  if (mode === "paused") return Number.POSITIVE_INFINITY
  return mode === "auto" ? interval : Math.max(interval, SLOW_REFRESH_MS)
}
