import { useEffect, useRef, useState } from "react"
import { errorMessage } from "@/domain/error-text"
import { appliedZoom, nextZoom } from "@/domain/zoom"
import type { DesktopApi } from "@/port/desktop-api"

// How long the changed zoom is shown.
export const ZOOM_NOTICE_MS = 1500

// Applies the overall zoom to the screen. change receives a function that makes the next zoom from
// the latest one, and saves it.
export function useZoom(
  desktop: Pick<DesktopApi, "setZoom">,
  saved: number,
  change: (make: (latest: number) => number) => void,
) {
  const zoom = appliedZoom(saved)
  const [error, setError] = useState("")
  // Whether the changed zoom is being shown briefly.
  const [noticed, setNoticed] = useState(false)
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)

  useEffect(() => {
    let stale = false
    desktop.setZoom(zoom).then(
      () => {
        if (!stale) setError("")
      },
      (cause) => {
        if (!stale) setError(errorMessage(cause))
      },
    )
    return () => {
      stale = true
    }
  }, [desktop, zoom])
  useEffect(() => () => clearTimeout(timer.current), [])

  return {
    zoom,
    error,
    noticed,
    set: (next: number) => change(() => next),
    // Changes to the adjacent zoom from keys and the menu. 0 returns to 100%.
    step: (by: 1 | -1 | 0) => {
      change((latest) => (by === 0 ? 100 : nextZoom(latest, by)))
      setNoticed(true)
      clearTimeout(timer.current)
      timer.current = setTimeout(() => setNoticed(false), ZOOM_NOTICE_MS)
    },
  }
}
