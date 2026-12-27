import { useEffect, useRef } from "react"
import type { LaunchRequest } from "@/domain/launch"
import type { DesktopApi } from "@/port/desktop-api"

// Opens, in a tab, the connection passed by a launch from the terminal. Opening it before the tabs
// of the previous launch are restored would make restoring defer to the user's action and stop, so
// it is not received until ready (whether settings loaded is decided). atStart is whether it was
// passed at startup.
export function useLaunches(
  desktop: Pick<DesktopApi, "watchLaunches">,
  ready: boolean,
  open: (launch: LaunchRequest, atStart: boolean) => void,
) {
  const latest = useRef(open)
  useEffect(() => {
    latest.current = open
  })
  useEffect(() => {
    if (!ready) return
    let watching = false
    const stop = desktop.watchLaunches((launches) => {
      // What has been received does not remain on the port side, so also opens what arrives after
      // stopping (StrictMode remounting).
      for (const launch of launches) latest.current(launch, !watching)
    })
    stop.then(
      () => {
        watching = true
      },
      (cause) =>
        console.error("Failed to watch launches from a terminal", cause),
    )
    return () => {
      stop.then((unwatch) => unwatch()).catch(() => {})
    }
  }, [desktop, ready])
}
