import { useEffect, useState } from "react"
import { errorMessage } from "@/domain/error-text"
import type { DesktopApi } from "@/port/desktop-api"

// The source for WSL. available is whether it can be used on this OS (null while asking).
export interface WslState {
  available: boolean | null
  // null while reading.
  distributions: string[] | null
  error: string
  // Re-reads the list.
  retry: () => void
}

// The list of WSL distributions. Read only while WSL is selected as the source (active).
export function useWslDistributions(
  desktop: Pick<DesktopApi, "canReadWsl" | "listWslDistributions">,
  active: boolean,
): WslState {
  const [available, setAvailable] = useState<boolean | null>(null)
  const [listed, setListed] = useState<{
    distributions: string[] | null
    error: string
  }>({ distributions: null, error: "" })
  const [reads, setReads] = useState(0)

  useEffect(() => {
    let stale = false
    desktop.canReadWsl().then(
      (can) => {
        if (!stale) setAvailable(can)
      },
      () => {
        if (!stale) setAvailable(false)
      },
    )
    return () => {
      stale = true
    }
  }, [desktop])

  // biome-ignore lint/correctness/useExhaustiveDependencies: reads is the signal to re-read
  useEffect(() => {
    if (!active) return
    let stale = false
    setListed({ distributions: null, error: "" })
    desktop.listWslDistributions().then(
      (distributions) => {
        if (!stale) setListed({ distributions, error: "" })
      },
      (cause) => {
        if (!stale) setListed({ distributions: [], error: errorMessage(cause) })
      },
    )
    return () => {
      stale = true
    }
  }, [desktop, active, reads])

  return { available, ...listed, retry: () => setReads((count) => count + 1) }
}
