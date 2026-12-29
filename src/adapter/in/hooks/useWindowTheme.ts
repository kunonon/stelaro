import { useEffect, useRef } from "react"
import type { Theme } from "@/domain/settings"
import type { DesktopApi } from "@/port/desktop-api"

// Also tells the window frame (title bar and so on) the configured color scheme,
// so that the content does not change while the frame stays in the OS color scheme.
// For system, passes null to leave it to the OS color scheme (and its changes).
// The frame color scheme is only cosmetic, so a failure to tell it is not reported to the user and
// is not resent.
//
// The window is created hidden. It is shown only once, after settings loading is decided (settled)
// and the color scheme has been told to the frame.
// This prevents the OS color scheme from flashing on each startup. If showing fails, the Rust side
// shows it after a fixed time.
export function useWindowTheme(
  desktop: Pick<DesktopApi, "setWindowTheme" | "showWindow">,
  theme: Theme,
  settled: boolean,
) {
  // The last frame color scheme requested. Resolves when it finishes, whether or not it succeeds.
  const applied = useRef<Promise<void>>(Promise.resolve())
  const shown = useRef(false)

  useEffect(() => {
    applied.current = desktop
      .setWindowTheme(theme === "system" ? null : theme)
      .catch(() => {})
  }, [desktop, theme])

  // Written after the effect above. Even when the color scheme and settled change in the same
  // render, wait until the new scheme has been told.
  useEffect(() => {
    if (!settled || shown.current) return
    void applied.current.then(() => {
      // Even if the effect runs twice under StrictMode, show only once.
      if (shown.current) return
      shown.current = true
      return desktop.showWindow().catch(() => {})
    })
  }, [desktop, settled])
}
