import type { Place } from "@/adapter/in/hooks/place"
import { isSameResource } from "@/adapter/in/hooks/useDetailPane"

// One entry of a viewed place
export interface Visit {
  place: Place
  // The content number of the detail pane (useDetailPane). 0 if not shown.
  pane: number
}

// The sequence of viewed places. at is the current place, and those after it can be moved forward
// to after going back. Never empty.
export interface PlaceHistory {
  visits: readonly Visit[]
  at: number
}

// Number kept. A place opened from a list holds a sequence for stepping back and forth (up to
// 5,000), so not many are kept.
export const HISTORY_LIMIT = 50

// null search means "unstorable characters". If the current place is null, the list is treated as
// not having moved.
const sameList = (before: Place, now: Place) =>
  before.view === now.view &&
  (now.search === null || before.search?.trim() === now.search.trim())

const sameTarget = ({ place: a }: Visit, { place: b }: Visit) =>
  a.detail === null || b.detail === null
    ? a.detail === b.detail
    : isSameResource(a.detail.target, b.detail.target)

export const sameVisit = (before: Visit, now: Visit) =>
  sameList(before.place, now.place) &&
  before.pane === now.pane &&
  sameTarget(before, now) &&
  (before.place.detail?.tab ?? "overview") ===
    (now.place.detail?.tab ?? "overview")

// Adds the current place. The forward side is discarded.
// passed is the list viewed before moving to the current place and not yet added (when a row is
// opened right after typing a search).
export function recordVisit(
  history: PlaceHistory,
  now: Visit,
  passed: Place | null,
): PlaceHistory {
  const here = history.visits[history.at]
  if (sameVisit(here, now)) return history
  // Stepped to an adjacent row. Consecutive steps merge into the one opened entry.
  const stepped =
    here.pane !== 0 && here.pane === now.pane && !sameTarget(here, now)
  const visits = [
    ...history.visits.slice(0, stepped ? history.at : history.at + 1),
    ...(passed && !sameList(here.place, passed)
      ? [{ place: { ...passed, detail: null }, pane: 0 }]
      : []),
    now,
  ].slice(-HISTORY_LIMIT)
  return { visits, at: visits.length - 1 }
}

// The position of the previous resource followed within the detail pane. Looks only while followed
// without closing. null if none.
export function previousPane({ visits, at }: PlaceHistory): number | null {
  for (let index = at; index >= 0; index -= 1) {
    if (visits[index].pane === 0) return null
    if (visits[index].pane !== visits[at].pane) return index
  }
  return null
}

// The position of the first resource while followed without closing
export function firstPane({ visits, at }: PlaceHistory): number {
  let first = at
  while (first > 0 && visits[first - 1].pane !== 0) first -= 1
  return first
}

// Replaces places of resources that no longer exist with the list behind them. Consecutive
// identical places become one.
export function forgetPane(
  { visits, at }: PlaceHistory,
  pane: number,
): PlaceHistory {
  const kept: Visit[] = []
  let next = 0
  visits.forEach((visit, index) => {
    const now =
      visit.pane === pane
        ? { place: { ...visit.place, detail: null }, pane: 0 }
        : visit
    if (kept.length === 0 || !sameVisit(kept[kept.length - 1], now))
      kept.push(now)
    if (index <= at) next = kept.length - 1
  })
  return { visits: kept, at: next }
}
