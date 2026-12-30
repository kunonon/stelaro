import { useState } from "react"
import { useRefreshMode } from "@/adapter/in/hooks/useRefreshMode"

// Marker for holding values read only while shown (usage, Lease) together with which target they
// belong to. While target is empty, it is not shown. Recreated when the target changes and when
// showing stops, so the previous target's values and old values from before showing again are not
// used. While the refresh mode is paused, the marker remains even when showing stops, so that
// returning to the same target shows the previous values without re-reading (while paused, reads
// only when asked and after changes in this tab).
export function useShownTarget(target: string) {
  const paused = useRefreshMode() === "paused"
  const [shown, setShown] = useState(() => ({ target }))
  if (shown.target !== target && !(paused && target === ""))
    setShown({ target })
  return shown
}
