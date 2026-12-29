import type { ListDiff } from "@/domain/list-diff"
import type { ResourceRow } from "@/domain/resource"

// A mark on a list row. gone is a row that disappeared from the list, showing the last read values.
// before is the names and previous values of changed columns.
export interface RowMark {
  state: "new" | "changed" | "gone"
  before?: ReadonlyMap<string, string>
}

// Decides a row's mark from its difference from the baseline
export function diffMark(diff: ListDiff, row: ResourceRow): RowMark | null {
  const before = diff.changed.get(row.key)
  if (before) return { state: "changed", before }
  return diff.added.has(row.key) ? { state: "new" } : null
}
