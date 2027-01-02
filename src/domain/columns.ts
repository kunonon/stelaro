import type { ResourceRow, ResourceTable } from "@/domain/resource"

// How to decide the columns shown in a list, and row sorting.
// Columns consist of 3 sets: the standard columns the API server returns, -o wide columns (not
// shown by default), and columns the screen adds (CPU, Memory).

// Where to insert columns that would not be visible before Age (before this column). If the columns
// after are long, they go off screen.
// ResourceQuota's Request is a long sentence listing every item in one cell, and
// PersistentVolumeClaim's Volume is the 40 characters of pvc-<uid>.
const BEFORE = new Map([
  ["Used", "Request"],
  ["Used by", "Volume"],
])

// Returns the columns selectable in that table in the default order. extra are columns the screen
// adds, inserted before Age.
export function availableColumns(
  table: ResourceTable,
  extra: readonly string[] = [],
): string[] {
  const standard = [...table.columns]
  for (const name of extra) {
    const at = [BEFORE.get(name) ?? "Age", "Age"]
      .map((column) => standard.indexOf(column))
      .find((found) => found >= 0)
    standard.splice(at ?? standard.length, 0, name)
  }
  return [...standard, ...(table.wideColumns ?? [])]
}

// Returns the columns to show, in order. saved are the columns saved in settings (ordered).
// With nothing saved, the default columns excluding -o wide columns and hidden (screen-added
// columns not shown by default).
// Saved names absent from the table (different cluster version, unreadable usage) are skipped, and
// if none remain, return to the default.
// If names are duplicated, keep only the first (so that render keys do not collide).
export function shownColumns(
  table: ResourceTable,
  extra: readonly string[] = [],
  saved?: readonly string[],
  hidden: readonly string[] = [],
): string[] {
  const available = availableColumns(table, extra)
  const kept = [...new Set(saved ?? [])].filter((name) =>
    available.includes(name),
  )
  if (kept.length > 0) return kept
  const wide = table.wideColumns ?? []
  return available.filter(
    (name) => !wide.includes(name) && !hidden.includes(name),
  )
}

// Restores, at their original positions, those of the saved columns saved absent from the current
// table (such as columns of another cluster) into next, the columns changed on screen.
// The position is after the last column remaining in next among those before it in saved. With no
// such column, the start.
// Hidden columns (present in the table) are not restored.
export function withUnavailableColumns(
  saved: readonly string[],
  available: readonly string[],
  next: readonly string[],
): string[] {
  const merged = [...next]
  let after = -1
  for (const name of saved) {
    const at = merged.indexOf(name)
    if (at >= 0) {
      after = at
    } else if (!available.includes(name)) {
      after += 1
      merged.splice(after, 0, name)
    }
  }
  return merged
}

// Shows or hides a column. Showing appends it at the end. The last one cannot be hidden.
export function toggleColumn(
  shown: readonly string[],
  column: string,
): string[] {
  if (!shown.includes(column)) return [...shown, column]
  return shown.length > 1 ? shown.filter((name) => name !== column) : [...shown]
}

// Moves a column one left (by is -1) or right (1). It does not move past the ends.
export function moveColumn(
  shown: readonly string[],
  column: string,
  by: -1 | 1,
): string[] {
  const from = shown.indexOf(column)
  const to = from + by
  if (from < 0 || to < 0 || to >= shown.length) return [...shown]
  const next = [...shown]
  next[from] = shown[to]
  next[to] = column
  return next
}

// The cell text of that column. An empty string for screen-added columns and columns absent from
// the table.
export function cellText(
  table: ResourceTable,
  row: ResourceRow,
  column: string,
): string {
  const at = table.columns.indexOf(column)
  if (at >= 0) return row.cells[at] ?? ""
  const wide = (table.wideColumns ?? []).indexOf(column)
  return wide < 0 ? "" : (row.wideCells?.[wide] ?? "")
}

// The maximum number of characters of header and all row cells per column. Used as the minimum
// width, so that in tables that draw only visible rows, column widths do not waver with the drawn
// rows and are the same as when all rows are drawn. For screen-added columns and columns absent
// from the table, the header length.
export function columnWidths(
  table: ResourceTable,
  columns: readonly string[],
): number[] {
  return columns.map((column) =>
    table.rows.reduce(
      (widest, row) => Math.max(widest, cellText(table, row, column).length),
      column.length,
    ),
  )
}

const DURATION = /^(?:(\d+)y)?(?:(\d+)d)?(?:(\d+)h)?(?:(\d+)m)?(?:(\d+)s)?$/
const DURATION_SECONDS = [365 * 86400, 86400, 3600, 60, 1]

// The seconds of a duration string (5d3h, 19m). null if not a duration.
export function durationSeconds(text: string): number | null {
  const duration = text === "" ? null : DURATION.exec(text)
  return (
    duration
      ?.slice(1)
      .reduce(
        (sum, part, at) => sum + Number(part ?? 0) * DURATION_SECONDS[at],
        0,
      ) ?? null
  )
}

// The value for sorting. Durations (5d3h, 19m) become seconds. Others are returned as lowercase
// text.
// Numbers within the text are compared as numbers by sortRows.
export function sortValue(text: string): number | string {
  // The <none> the API server writes in a cell without a value goes last, like empty.
  if (text === "<none>") return ""
  // The text the API server writes when elapsed time is negative. The time of the event or resource
  // is ahead of the API server's clock, so it is the newest.
  if (text === "<invalid>") return -1
  return durationSeconds(text) ?? text.toLowerCase()
}

// The sort specification.
export interface Sort {
  column: string
  descending: boolean
}

// Each press of a header cycles through ascending, descending, unsorted.
export function nextSort(current: Sort | null, column: string): Sort | null {
  if (current?.column !== column) return { column, descending: false }
  return current.descending ? null : { column, descending: true }
}

// Reused because localeCompare with options builds a collator on every comparison.
const collator = new Intl.Collator(undefined, { numeric: true })

// Returns a sorted copy of the rows. In text, embedded numbers are compared as numbers (web-2 comes
// before web-10, and 2 before 13).
// Numbers come before text (reversed in descending order, where text comes first).
// Rows without a value (null and empty string) go last regardless of direction. Rows with equal
// values keep their original order.
export function sortRows<T>(
  rows: readonly T[],
  keyOf: (row: T) => number | string | null,
  descending: boolean,
): T[] {
  const isEmpty = (value: number | string | null): value is null | "" =>
    value === null || value === ""
  const compare = (a: number | string, b: number | string) =>
    typeof a === "number" && typeof b === "number"
      ? a - b
      : typeof a === "number"
        ? -1
        : typeof b === "number"
          ? 1
          : collator.compare(a, b)
  return rows
    .map((row) => ({ row, value: keyOf(row) }))
    .sort((a, b) => {
      if (isEmpty(a.value) || isEmpty(b.value)) {
        return isEmpty(a.value) === isEmpty(b.value)
          ? 0
          : isEmpty(a.value)
            ? 1
            : -1
      }
      return descending ? compare(b.value, a.value) : compare(a.value, b.value)
    })
    .map(({ row }) => row)
}
