import { foldCase, type Query } from "@/domain/search-query"

// A highlight range. [start, end) in the body without control sequences.
export type MatchRange = readonly [start: number, end: number]

// Applies a query read with parseQuery(…, "log") to the body of one log line (without control
// sequences). Null if it does not match. If it does, returns the ranges to highlight in order from
// the front, with no overlaps or adjacency (NOT words are not highlighted, so a query of only NOT
// gives an empty result). Matching and ranges are decided from the same check so that counts and
// highlights do not diverge.
export function matchLogLine(
  query: Query,
  body: string,
): readonly MatchRange[] | null {
  const found = collect(query, foldCase(body))
  if (found === null || found.length < 2) return found
  const merged: [number, number][] = []
  for (const [start, end] of [...found].sort((a, b) => a[0] - b[0])) {
    const last = merged[merged.length - 1]
    if (last && start <= last[1]) last[1] = Math.max(last[1], end)
    else merged.push([start, end])
  }
  return merged
}

function collect(query: Query, folded: string): MatchRange[] | null {
  switch (query.type) {
    case "text": {
      const ranges: MatchRange[] = []
      const { length } = query.text
      let at = folded.indexOf(query.text)
      while (at >= 0) {
        ranges.push([at, at + length])
        at = folded.indexOf(query.text, at + length)
      }
      return ranges.length > 0 ? ranges : null
    }
    case "not":
      return collect(query.operand, folded) === null ? [] : null
    case "and": {
      const ranges: MatchRange[] = []
      for (const operand of query.operands) {
        const part = collect(operand, folded)
        if (part === null) return null
        ranges.push(...part)
      }
      return ranges
    }
    case "or": {
      // Highlights only the words of the matching side.
      const parts = query.operands
        .map((operand) => collect(operand, folded))
        .filter((part) => part !== null)
      return parts.length > 0 ? parts.flat() : null
    }
    // all filters nothing. The others are not produced by the log reading mode ("log").
    case "all":
    case "field":
    case "label":
    case "compare":
      return []
  }
}
