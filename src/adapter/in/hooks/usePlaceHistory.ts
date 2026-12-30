import { useCallback, useLayoutEffect, useRef, useState } from "react"
import type { Place } from "@/adapter/in/hooks/place"
import {
  forgetPane,
  type PlaceHistory,
  recordVisit,
  sameVisit,
  type Visit,
} from "@/adapter/in/hooks/place-history"
import type { ScrollPlace } from "@/adapter/in/hooks/scroll-place"
import type { DetailTab } from "@/adapter/in/hooks/useDetailSections"

// Time to wait without typing before a typed search is added to history. Does not keep half-typed
// text.
export const TYPED_DELAY_MS = 1000

// A single history of the places seen in a tab. There are many ways to move, so instead of adding
// per action, the place after the screen changes is observed and added. now is the current place.
// settled is whether the search results have caught up with the search text.
export function usePlaceHistory(now: Visit, settled: boolean) {
  const [history, setHistory] = useState<PlaceHistory>({
    visits: [now],
    at: 0,
  })
  // The last typed search text. If the current search differs from it, it changed by selecting or
  // clicking, so it is added without waiting.
  const typed = useRef<string | null>(null)
  // Place that was typed to and produced results but has not been added yet.
  const passed = useRef<Place | null>(null)
  // Where the reader was when leaving. Looked up by content number.
  const scrolls = useRef(
    new Map<number, { tab: DetailTab; place: ScrollPlace | null }>(),
  )
  const here = history.visits[history.at]
  const { view, search, detail } = now.place
  // biome-ignore lint/correctness/useExhaustiveDependencies: now is recreated on every render, so it is compared by contents
  useLayoutEffect(() => {
    if (sameVisit(here, now)) {
      passed.current = null
      return
    }
    const byTyping = search !== null && search === typed.current
    if (byTyping && now.pane === here.pane && view === here.place.view) {
      passed.current = settled ? now.place : null
      if (!settled) return
      const timer = setTimeout(() => {
        passed.current = null
        setHistory((history) => recordVisit(history, now, null))
      }, TYPED_DELAY_MS)
      return () => clearTimeout(timer)
    }
    // If a row is opened right after typing, adds that search too, without waiting for the results
    // to settle.
    const before = byTyping && now.pane !== 0 ? now.place : passed.current
    passed.current = null
    setHistory((history) => recordVisit(history, now, before))
  }, [view, search, now.pane, detail?.target, detail?.tab, settled, here])

  return {
    history,
    // Whether the current place has not been added yet (waiting for the typed search to settle).
    pending: !sameVisit(here, now),
    // Typed in the search box.
    onTyped: useCallback((text: string) => {
      typed.current = text
    }, []),
    // Makes the current place a different position in the history. The caller moves the UI within
    // the same render.
    moveTo: useCallback(
      (at: number, currentSearch: string | null) =>
        setHistory((history) => ({
          at,
          visits: history.visits.map((visit, index) =>
            index === at && visit.place.search === null
              ? { ...visit, place: { ...visit.place, search: currentSearch } }
              : visit,
          ),
        })),
      [],
    ),
    forget: useCallback(
      (pane: number) => setHistory((history) => forgetPane(history, pane)),
      [],
    ),
    keepScroll: useCallback(
      (pane: number, tab: DetailTab, place: ScrollPlace | null) => {
        scrolls.current.set(pane, { tab, place })
      },
      [],
    ),
    scrollOf: useCallback(({ pane, place: { detail } }: Visit) => {
      const kept = scrolls.current.get(pane)
      return kept && kept.tab === (detail?.tab ?? "overview")
        ? kept.place
        : null
    }, []),
  }
}
