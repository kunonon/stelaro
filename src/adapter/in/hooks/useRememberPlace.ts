import { useEffect, useRef } from "react"
import { isRememberable } from "@/domain/saved-search"
import type { TabView } from "@/domain/tabs"

// Time from typing stopping until remembering. So that all tabs are not re-rendered on every
// keystroke.
export const REMEMBER_DELAY_MS = 500

// Remembers the search text and screen viewed in the tab, for the next launch.
export function useRememberPlace(
  text: string,
  view: TabView,
  remember: (search: string | null, view: TabView) => void,
) {
  const latest = useRef(remember)
  useEffect(() => {
    latest.current = remember
  })
  useEffect(() => {
    const timer = setTimeout(
      () => latest.current(isRememberable(text) ? text : null, view),
      REMEMBER_DELAY_MS,
    )
    return () => clearTimeout(timer)
  }, [text, view])
}
