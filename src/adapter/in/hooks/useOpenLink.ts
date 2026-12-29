import { useState } from "react"
import { errorMessage } from "@/domain/error-text"
import { webUrl } from "@/domain/link"
import type { DesktopApi } from "@/port/desktop-api"

// Opens a URL from outside (terminal output, annotation values and so on) in the default browser
// after confirming. The question is returned in a form shown in a bar (ConfirmationBar,
// PaneHeader), and the caller decides when to show it (there is one bar, shared with other
// questions). The reason it could not be opened is passed to report. On the next attempt, passes an
// empty string to clear the previous reason.
export function useOpenLink(
  desktop: Pick<DesktopApi, "openUrl">,
  report: (notice: string) => void,
) {
  const [url, setUrl] = useState<string | null>(null)
  return {
    question:
      url === null
        ? null
        : {
            question: `Open this link in your browser? ${url}`,
            cancel: "Cancel",
            confirm: "Open link",
          },
    // Receives a URL to open. true if it is a URL that may be asked about. Anything but http and
    // https is refused without asking.
    request: (text: string): boolean => {
      report("")
      const next = webUrl(text)
      if (next === null) {
        report("Could not open the link: only http and https links open")
        return false
      }
      setUrl(next)
      return true
    },
    // Confirmed in the question. Opens exactly the shown URL.
    open: async () => {
      if (url === null) return
      report("")
      try {
        await desktop.openUrl(url)
      } catch (cause) {
        report(`Could not open the link: ${errorMessage(cause)}`)
      }
    },
  }
}
