import { availableColumns, cellText, durationSeconds } from "@/domain/columns"
import { isElapsedColumn } from "@/domain/live-cells"
import type { ResourceRow, ResourceTable } from "@/domain/resource"

// A list at a point in time. One side when comparing the previous and current lists.
export interface ListSnapshot {
  table: ResourceTable
  // When it was last known to be up to date (milliseconds).
  at: number
  // Namespaces never read, and namespaces cut off by the count limit. Whether rows here were added
  // or removed cannot be decided.
  unsure: readonly string[]
}

// A row that disappeared from the list.
export interface GoneRow {
  // The last contents read.
  row: ResourceRow
  // When those contents were read (milliseconds). Elapsed times within the row are as of this
  // point.
  readAt: number
  // When it was last known to exist and when it was found not to (milliseconds). It disappeared in
  // between.
  after: number
  by: number
}

export interface ListDiff {
  // Rows with changed values. The key is the row key, the value the changed column names and
  // previous values.
  changed: ReadonlyMap<string, ReadonlyMap<string, string>>
  added: ReadonlySet<string>
  gone: readonly ResourceRow[]
  // The range where additions or removals cannot be decided. all is everything, an array is those
  // namespaces, null means everything can be decided.
  unsure: "all" | readonly string[] | null
}

// The cell value used for comparison. Durations in elapsed-time columns are all considered the
// same, and "3 (10s ago)" in Restarts becomes just the count. "25m" in other columns may be a CPU
// amount, so it is compared as text.
const withoutAgo = (text: string) => text.replace(/ \(\w+ ago\)$/, "")
const comparable = (table: ResourceTable, name: string, text: string) =>
  (name === "Duration" || isElapsedColumn(table, name)) &&
  durationSeconds(text) !== null
    ? "(duration)"
    : withoutAgo(text)

// Whether the list can be compared. Rows of kinds without a uid have the position in the table as
// key, so they cannot be matched with previous rows.
export const isComparable = (table: ResourceTable) =>
  table.rows.every(({ key }) => !/^(.+\/)?\d+$/.test(key))

// Rows added, removed or with changed values between before and after. Rows are identified by key
// (uid), so one recreated with the same name is split into a removed row and an added row. For
// lists cut off by the limit and unreadable namespaces, additions and removals are not counted, so
// that rows merely no longer visible are not counted as gone.
export function diffLists(before: ListSnapshot, after: ListSnapshot): ListDiff {
  const capped = before.table.truncated || after.table.truncated
  const unsure = [...new Set([...before.unsure, ...after.unsure])].sort()
  // If which namespaces were cut off is known, additions and removals in other namespaces are
  // counted.
  const all =
    capped &&
    [before, after].some(
      (list) => list.table.truncated && list.unsure.length === 0,
    )
  const countable = (row: ResourceRow) =>
    !all && (row.namespace === null || !unsure.includes(row.namespace))
  const old = new Map(before.table.rows.map((row) => [row.key, row]))
  const names = availableColumns(before.table).filter((name) =>
    availableColumns(after.table).includes(name),
  )
  const changed = new Map<string, Map<string, string>>()
  const added = new Set<string>()
  for (const row of after.table.rows) {
    const previous = old.get(row.key)
    old.delete(row.key)
    if (!previous) {
      if (countable(row)) added.add(row.key)
      continue
    }
    // Rows not re-read (unchanged rows while the rest arrives by watch).
    if (previous === row) continue
    const cells = names.flatMap((name): [string, string][] => {
      const was = cellText(before.table, previous, name)
      return comparable(before.table, name, was) ===
        comparable(after.table, name, cellText(after.table, row, name))
        ? []
        : [[name, withoutAgo(was)]]
    })
    if (cells.length > 0) changed.set(row.key, new Map(cells))
  }
  return {
    changed,
    added,
    gone: [...old.values()].filter(countable),
    unsure: all ? "all" : unsure.length > 0 ? unsure : null,
  }
}

const count = (value: number) => value.toLocaleString("en-US")

// "Since 14:05: 3 changed, 2 new, 1 gone.". Additions and removals that cannot be decided are not
// counted; the undecidable range is written.
export function diffText(
  clock: string,
  { changed, added, gone }: { changed: number; added: number; gone: number },
  unsure: ListDiff["unsure"],
): string {
  const parts = [
    changed > 0 && `${count(changed)} changed`,
    added > 0 && `${count(added)} new`,
    gone > 0 && `${count(gone)} gone`,
  ].filter(Boolean)
  const found = parts.length > 0 ? parts.join(", ") : "no changes found"
  const note =
    unsure === null
      ? ""
      : unsure === "all"
        ? " Can't tell which rows are new or gone, because the list was cut at its limit."
        : ` Can't tell which rows are new or gone in ${unsure.join(", ")}.`
  return `Since ${clock}: ${found}.${note}`
}
