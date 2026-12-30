// Log scroll calculations. Does not use React.

// Within this distance from the end (about 3 lines of text-xs), the user is considered to be
// viewing the end
export const NEAR_END_PX = 48

// Where the user was reading: the key of the line visible at the top, and that line's on-screen
// position (from the top of the log frame)
export interface LogPlace {
  key: number
  offset: number
}

// A row with only vertical position and height (same names as HTMLElement)
type RowBox = Pick<HTMLElement, "offsetTop" | "offsetHeight">

// Index of the first row whose bottom edge exceeds y. Rows are ordered from the top. If none, the
// last row (-1 if there are no rows).
export function rowAt(rows: ArrayLike<RowBox>, y: number): number {
  let low = 0
  let high = rows.length - 1
  while (low < high) {
    const middle = (low + high) >> 1
    if (rows[middle].offsetTop + rows[middle].offsetHeight > y) high = middle
    else low = middle + 1
  }
  return high
}

// Index of the row to move to next. matches is the indices of matching rows (ascending), current is
// the index of the current row (-1 if none).
// With a current row (even a non-matching one reached via a bar or divider), the next match in the
// step direction, wrapping to the other end at an end.
// Without one, regardless of the step direction, the nearest match at or above the row at the
// visible bottom edge (bottom). If there is none above, the nearest match below.
// null if there are no matches.
export function nextMatch(
  matches: readonly number[],
  current: number,
  step: 1 | -1,
  bottom: number,
): number | null {
  if (matches.length === 0) return null
  if (current >= 0)
    return step > 0
      ? (matches.find((match) => match > current) ?? matches[0])
      : (matches.filter((match) => match < current).pop() ??
          matches[matches.length - 1])
  const above = matches.filter((match) => match <= bottom)
  return above.length > 0 ? above[above.length - 1] : matches[0]
}

// The key of the line to use as the anchor instead when the line (key) used as the position anchor
// disappears from the order.
// The first remaining line that came after it in the original order; if none, the nearest one
// before it. null if none remain.
export function survivor(
  before: readonly { key: number }[],
  after: readonly { key: number }[],
  key: number,
): number | null {
  const kept = new Set(after.map((row) => row.key))
  if (kept.has(key)) return key
  const at = before.findIndex((row) => row.key === key)
  if (at < 0) return null
  const next =
    before.slice(at).find((row) => kept.has(row.key)) ??
    before
      .slice(0, at)
      .reverse()
      .find((row) => kept.has(row.key))
  return next?.key ?? null
}
