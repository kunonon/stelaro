import { useCallback } from "react"
import type { DesktopApi } from "@/port/desktop-api"

// Returns a function that copies text to the clipboard. The caller shows the result notice.
export function useClipboard(
  desktop: Pick<DesktopApi, "writeClipboardText">,
): (text: string) => Promise<void> {
  return useCallback(
    (text: string) => desktop.writeClipboardText(text),
    [desktop],
  )
}
