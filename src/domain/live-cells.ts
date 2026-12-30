import { cellText, durationSeconds } from "@/domain/columns"
import { fieldKey } from "@/domain/field-key"
import { formatElapsed } from "@/domain/format"
import type { ResourceRow, ResourceTable } from "@/domain/resource"

// Elapsed-time columns. The text is as of when the API server returned it, so unchanged rows are
// not resent by watch and appear frozen.
const ELAPSED_COLUMNS = ["Age", "Last Seen", "First Seen", "Last Schedule"]
const ELAPSED_FIELDS = [...ELAPSED_COLUMNS, "Duration"].map(fieldKey)
// Whether a search field name is that of an elapsed-time or duration column of a built-in kind.
export const isElapsedName = (field: string) => ELAPSED_FIELDS.includes(field)
// Whether it is an elapsed-time column of that table. Not decided by the shape of the value (a CPU
// amount "25m" also reads as a duration).
export const isElapsedColumn = (table: ResourceTable, name: string) =>
  ELAPSED_COLUMNS.includes(name) ||
  (table.elapsedColumns?.includes(name) ?? false)
// An elapsed time inside a cell, like "3 (5m ago)" in Restarts.
const AGO = /\((\w+) ago\)/
// The largest difference tolerated between the Age calculated from the creation time and the text
// as read.
const SKEW_SECONDS = 10

// Seconds of the smallest unit in the text. 1 hour for 3d8h.
function unitSeconds(text: string): number {
  const units: Record<string, number> = { s: 1, m: 60, h: 3600, d: 86400 }
  return units[text.slice(-1)] ?? 365 * 86400
}

// Adds the time elapsed since reading to the read text. Returned as is if not a duration.
function advanced(text: string, passed: number): string {
  const seconds = durationSeconds(text)
  return seconds === null ? text : formatElapsed(seconds * 1000 + passed)
}

// Whether the Duration of a Job row is still growing. The API server returns the length so far
// until completionTime is set (until Status becomes Complete). Failed Jobs never get
// completionTime, so it grows on every re-read. In versions without a Status column, it is decided
// by Completions (0/1, 1/3, 0/1 of 3) not being complete.
function isJobTiming(table: ResourceTable, row: ResourceRow): boolean {
  const done = /^(\d+)\/(\d+)/.exec(cellText(table, row, "Completions"))
  if (!done) return false
  return table.columns.includes("Status")
    ? cellText(table, row, "Status") !== "Complete"
    : Number(done[1]) < Number(done[2])
}

// Calculates Age from the creation time. Null if it does not agree with the text as read (the local
// clock is off).
function ageOf(
  row: ResourceRow,
  text: string,
  readAt: number,
  now: number,
): string | null {
  const object = row.object as
    | { metadata?: { creationTimestamp?: unknown } }
    | undefined
  const written = object?.metadata?.creationTimestamp
  const seconds = durationSeconds(text)
  const created = typeof written === "string" ? Date.parse(written) : Number.NaN
  if (seconds === null || Number.isNaN(created)) return null
  const ahead = (readAt - created) / 1000 - seconds
  return ahead >= -SKEW_SECONDS && ahead <= unitSeconds(text) + SKEW_SECONDS
    ? formatElapsed(now - created)
    : null
}

// The time up to which elapsed times are counted. The clock (now) advances only every 10 seconds,
// so if some row was read after it, advance to that read time.
export const listNow = (
  table: ResourceTable,
  readAt: number | null,
  now: number,
): number =>
  table.rows.reduce(
    (latest, row) => Math.max(latest, row.readAt ?? 0),
    Math.max(now, readAt ?? 0),
  )

// Advances the elapsed times of rows to the same time (listNow) for all rows. readAt is when the
// whole list was read. If no row changes, the passed table is returned as is.
export function liveTable(
  table: ResourceTable,
  readAt: number | null,
  now: number,
): ResourceTable {
  if (readAt === null) return table
  let moved = false
  // The cells in the order of the headers names, with elapsed times advanced. If nothing changes,
  // the passed array is returned as is.
  const advance = (
    row: ResourceRow,
    names: readonly string[],
    cells: string[],
    read: number,
  ): string[] => {
    const next = cells.map((text, at) => {
      if (names[at] === "Restarts")
        return text.replace(
          AGO,
          (_, ago: string) => `(${advanced(ago, now - read)} ago)`,
        )
      if (
        !isElapsedColumn(table, names[at]) &&
        !(names[at] === "Duration" && isJobTiming(table, row))
      )
        return text
      return (
        (names[at] === "Age" ? ageOf(row, text, read, now) : null) ??
        advanced(text, now - read)
      )
    })
    if (next.every((text, at) => text === cells[at])) return cells
    moved = true
    return next
  }
  const rows = table.rows.map((row) => {
    const read = row.readAt ?? readAt
    const cells = advance(row, table.columns, row.cells, read)
    const wideCells =
      row.wideCells &&
      advance(row, table.wideColumns ?? [], row.wideCells, read)
    return cells === row.cells && wideCells === row.wideCells
      ? row
      : { ...row, cells, wideCells }
  })
  return moved ? { ...table, rows } : table
}
