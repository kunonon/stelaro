import { useEffect, useState } from "react"
import type { DesktopApi, DesktopOs } from "@/port/desktop-api"

// Reads, once after appearing on screen, the OS the app runs on. null until read and when
// unreadable.
// While null, OS-specific keys (tab keys on Linux and Windows, terminal copy and paste) do not
// work.
export function useDesktopOs(desktop: Pick<DesktopApi, "os">) {
  const [os, setOs] = useState<DesktopOs | null>(null)
  useEffect(() => {
    // Discard values arriving after stopping (StrictMode remounting and so on)
    let stopped = false
    desktop.os().then(
      (found) => {
        if (!stopped) setOs(found)
      },
      (cause) => console.error("Failed to read the OS", cause),
    )
    return () => {
      stopped = true
    }
  }, [desktop])
  return os
}
