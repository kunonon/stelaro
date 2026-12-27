import { availableColumns, cellText } from "@/domain/columns"
import { fieldKey } from "@/domain/field-key"
import { isElapsedColumn } from "@/domain/live-cells"
import type { ResourceTable } from "@/domain/resource"

// Counts per value.
export interface ValueCount {
  value: string
  count: number
}

// Columns with the same name as fixed search fields, and columns that cannot be field names (CRD
// columns without alphanumerics), cannot have values written in a search condition.
const UNCOUNTED = ["", "name", "kind", "label"]
const AGO = /\(\w+ ago\)/

// Columns with repeated values. Returns only those whose number of distinct values is at most half
// the row count. Elapsed-time columns, and.
// columns with attached elapsed time such as Restarts "3 (5m ago)", change just with time, so they
// are not counted.
export function countableColumns(table: ResourceTable): string[] {
  return availableColumns(table).filter((column) => {
    if (UNCOUNTED.includes(fieldKey(column)) || isElapsedColumn(table, column))
      return false
    const values = new Set<string>()
    for (const row of table.rows) {
      const value = cellText(table, row, column)
      if (AGO.test(value)) return false
      values.add(value)
      if (values.size * 2 > table.rows.length) return false
    }
    // A column with no value in any row tells nothing when counted.
    return [...values].some((value) => value !== "" && value !== "<none>")
  })
}

// Counts per column value. Most first; ties in value order.
export function countBy(table: ResourceTable, column: string): ValueCount[] {
  const counts = new Map<string, number>()
  for (const row of table.rows) {
    const value = cellText(table, row, column)
    counts.set(value, (counts.get(value) ?? 0) + 1)
  }
  return [...counts]
    .map(([value, count]) => ({ value, count }))
    .sort(
      (a, b) =>
        b.count - a.count ||
        a.value.localeCompare(b.value, undefined, { numeric: true }),
    )
}

// Whether the value can be written in a search condition. Empty values and values containing "
// cannot be written so that the field matches.
export const isSearchable = (value: string) =>
  value !== "" && !value.includes('"')
