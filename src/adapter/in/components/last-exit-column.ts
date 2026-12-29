import { createElement } from "react"
import { localTime } from "@/adapter/in/components/date-time"
import type { ExtraColumn } from "@/adapter/in/components/extra-column"
import { formatElapsed } from "@/domain/format"
import { LAST_EXIT_COLUMN, lastExitOf, lastExitText } from "@/domain/last-exit"
import type { ResourceRow } from "@/domain/resource"

// The column of how the previous run ended, added to the Pod list (OOMKilled (app) 12m ago). Sorted
// by termination time.
export function lastExitColumn(
  rows: readonly ResourceRow[],
  // The time (milliseconds) up to which the row's elapsed times are counted. Aligned with the other
  // elapsed times on the same row.
  nowOf: (row: ResourceRow) => number,
): ExtraColumn {
  const endedAt = (row: ResourceRow) => {
    const at = Date.parse(lastExitOf(row.object)?.finishedAt ?? "")
    return Number.isNaN(at) ? null : at
  }
  const written = (row: ResourceRow) => {
    const found = lastExitOf(row.object)
    if (!found) return ""
    const at = endedAt(row)
    const ago = at === null ? "" : formatElapsed(nowOf(row) - at)
    return ago ? `${lastExitText(found)} ${ago} ago` : lastExitText(found)
  }
  return {
    name: LAST_EXIT_COLUMN,
    kept: true,
    text: written,
    cell: (row) => {
      const found = lastExitOf(row.object)
      if (!found) return null
      const at = endedAt(row)
      return createElement(
        "span",
        {
          className: "whitespace-nowrap tabular-nums",
          title: at === null ? undefined : localTime(found.finishedAt),
        },
        written(row),
      )
    },
    sortValue: endedAt,
    // So that the column width does not shift as the drawn rows change, add the elapsed time part
    // (9m59s ago, the longest under 10 minutes) to the longest text across all rows
    width: rows.reduce((widest, row) => {
      const found = lastExitOf(row.object)
      return found
        ? Math.max(widest, lastExitText(found).length + " 9m59s ago".length)
        : widest
    }, 0),
  }
}
