import { useEffect, useState } from "react"
import { errorMessage } from "@/domain/error-text"
import type { DesktopApi } from "@/port/desktop-api"

// Delay before sending again when it failed to be conveyed
const RETRY_MS = 2000

// Whether this OS can toggle hiding the console window. checking while asking.
export type ConsoleWindowCapability =
  | { status: "checking" }
  | { status: "available" }
  | { status: "unavailable" }
  | { status: "failed"; error: string }

// Tells the port implementation side (Rust) whether to hide the console window of exec auth
// plugins.
// Asks only once after appearing on screen whether it can hide. The value is sent even on OSes that
// cannot hide (the implementation side does nothing).
// Returns in applied whether it was sent, and resends until delivered. If it stayed undelivered,
// windows would keep appearing differently from the user's chosen value.
export function useConsoleWindowSync(
  desktop: Pick<DesktopApi, "canHideConsoleWindows" | "setHideConsoleWindows">,
  hide: boolean,
) {
  const [capability, setCapability] = useState<ConsoleWindowCapability>({
    status: "checking",
  })
  // The value the implementation side last received. null if not yet received.
  const [received, setReceived] = useState<boolean | null>(null)
  // Why it failed to be conveyed, while resending
  const [syncError, setSyncError] = useState("")

  useEffect(() => {
    // Discard answers arriving after stopping (StrictMode remounting and so on)
    let stopped = false
    desktop.canHideConsoleWindows().then(
      (can) => {
        if (!stopped)
          setCapability({ status: can ? "available" : "unavailable" })
      },
      (cause) => {
        if (!stopped)
          setCapability({ status: "failed", error: errorMessage(cause) })
      },
    )
    return () => {
      stopped = true
    }
  }, [desktop])

  useEffect(() => {
    let stale = false
    let retry: ReturnType<typeof setTimeout> | undefined
    const send = () => {
      desktop.setHideConsoleWindows(hide).then(
        () => {
          // Also keep receipts of previous values arriving after the value changed. The
          // implementation side has that value, so applied is not true until the new value is
          // received.
          setReceived(hide)
          if (!stale) setSyncError("")
        },
        (cause) => {
          if (stale) return
          setSyncError(errorMessage(cause))
          retry = setTimeout(send, RETRY_MS)
        },
      )
    }
    send()
    return () => {
      stale = true
      clearTimeout(retry)
    }
  }, [desktop, hide])

  return {
    capability,
    syncError,
    // Whether the implementation side received the current value. Decided by comparing with the
    // received value, so that it is false within the render where the value changed.
    applied: received === hide,
  }
}
