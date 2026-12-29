import { useEffect, useState } from "react"
import { errorText } from "@/domain/error-text"

// How long "Copied" stays. The reason for a failure stays a bit longer so that it can be read.
export const COPIED_MS = 2000
const FAILED_MS = 6000

// A short notice of the copy result. copy is the function that writes to the clipboard
// (hooks/useClipboard).
export function useCopyNotice(copy: (text: string) => Promise<void>) {
  // The same text can repeat even for failed, so recreate it every time and restart the display
  // duration
  const [notice, setNotice] = useState<{
    text: string
    failed: boolean
  } | null>(null)
  useEffect(() => {
    if (!notice) return
    const timer = setTimeout(
      () => setNotice(null),
      notice.failed ? FAILED_MS : COPIED_MS,
    )
    return () => clearTimeout(timer)
  }, [notice])
  return {
    notice,
    write: (text: string, done: string) =>
      void copy(text).then(
        () => setNotice({ text: done, failed: false }),
        (cause) =>
          setNotice({
            text: `Could not copy to the clipboard: ${errorText(cause)}`,
            failed: true,
          }),
      ),
  }
}
