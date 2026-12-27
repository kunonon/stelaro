import { createElement } from "react"
import { localTime } from "@/adapter/in/components/date-time"
import type { ExtraColumn } from "@/adapter/in/components/extra-column"
import type { NamespaceColumns } from "@/adapter/in/hooks/useNamespaceColumns"
import { formatElapsed } from "@/domain/format"
import { TOTAL_COLUMNS } from "@/domain/namespace-totals"
import type { ResourceRow } from "@/domain/resource"

// The total columns added to the Namespace list. None are shown by default.
export function namespaceColumns({
  totals,
  reading,
  usageError,
}: NamespaceColumns): ExtraColumn[] {
  return TOTAL_COLUMNS.map((column) => {
    const cellOf = (row: ResourceRow) => totals(column, row.name)
    const isTime = column === "Last change"
    // The time text depends on the local time zone, so it is built here
    const text = (row: ResourceRow) => {
      const { text, value } = cellOf(row)
      return isTime && value !== null
        ? localTime(new Date(value).toISOString())
        : text
    }
    return {
      name: column,
      cell: (row) => {
        if (reading.has(column)) return "…"
        const { value } = cellOf(row)
        if (!isTime || value === null) return text(row)
        // The row height is fixed, so keep it to one line. The local time appears on hover.
        // When elapsed time cannot be shown because of clock skew, show the time.
        const elapsed = formatElapsed(Date.now() - value)
        return createElement(
          "span",
          { title: text(row) },
          elapsed ? `${elapsed} ago` : text(row),
        )
      },
      text: (row) => (reading.has(column) ? "—" : text(row)),
      sortValue: (row) => (reading.has(column) ? null : cellOf(row).value),
      reading: reading.has(column) ? "Reading namespace totals…" : undefined,
      unavailable: column.endsWith("usage") && usageError !== "",
      hidden: true,
      width: 14,
    }
  })
}
