import { useState } from "react"
import { useOpenLink } from "@/adapter/in/hooks/useOpenLink"
import type { DesktopApi } from "@/port/desktop-api"

// Opens the URL in the authentication command's message through the bar that confirms the URL.
// AuthOutput shows the bar right below the message.
export function useLinkQuestion(desktop: Pick<DesktopApi, "openUrl">) {
  const [notice, setNotice] = useState("")
  const link = useOpenLink(desktop, setNotice)
  const [asking, setAsking] = useState(false)
  return {
    question: asking ? link.question : null,
    // Reason it could not be opened. Empty if none.
    notice,
    request: (url: string) => setAsking(link.request(url)),
    // Dismisses the question and also clears the earlier reason it could not be opened.
    cancel: () => {
      setAsking(false)
      setNotice("")
    },
    confirm: () => {
      setAsking(false)
      void link.open()
    },
  }
}

export type LinkQuestion = ReturnType<typeof useLinkQuestion>
