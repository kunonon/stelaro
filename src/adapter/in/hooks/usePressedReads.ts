import { useCallback, useRef, useState } from "react"
import { collectReads } from "@/adapter/in/hooks/useRead"

// Holds that several sections are being re-read by a Refresh the user clicked. pending is true
// until everything re-read within run has finished. It does not become true for automatic re-reads.
export function usePressedReads() {
  const [pending, setPending] = useState(false)
  const latest = useRef(0)
  const run = useCallback((refresh: () => void) => {
    const mine = ++latest.current
    setPending(true)
    void collectReads(refresh).then(() => {
      if (latest.current === mine) setPending(false)
    })
  }, [])
  return { pending, run }
}
