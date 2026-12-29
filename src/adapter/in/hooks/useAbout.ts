import { useCallback, useEffect, useState } from "react"
import type { AppReport } from "@/domain/app-report"
import { errorMessage } from "@/domain/error-text"
import { RELEASE_PAGE } from "@/domain/update"
import type { DesktopApi } from "@/port/desktop-api"

export type ReportRead =
  | { state: "reading" }
  | { state: "read"; report: AppReport }
  | { state: "failed"; reason: string }

// The environment for About in Global Settings. Read once on open.
export function useAbout(
  desktop: Pick<DesktopApi, "appReport" | "openUrl" | "revealPath">,
) {
  const [read, setRead] = useState<ReportRead>({ state: "reading" })
  // Why the download page or folder could not be opened
  const [openError, setOpenError] = useState("")

  const load = useCallback(() => {
    setRead({ state: "reading" })
    desktop.appReport().then(
      (report) => setRead({ state: "read", report }),
      (cause) => setRead({ state: "failed", reason: errorMessage(cause) }),
    )
  }, [desktop])
  useEffect(load, [load])

  const open = (opening: Promise<void>) => {
    setOpenError("")
    opening.catch((cause) => setOpenError(errorMessage(cause)))
  }

  return {
    read,
    reload: load,
    openError,
    openReleases: () => open(desktop.openUrl(RELEASE_PAGE)),
    showCrash: (path: string) => open(desktop.revealPath(path)),
  }
}
