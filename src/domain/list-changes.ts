import type { ResourceRow, ResourceTable } from "@/domain/resource"

// The order in which the API server returns lists (the character order of namespace and name
// joined).
const orderOf = (row: ResourceRow) =>
  row.namespace === null ? row.name : `${row.namespace}/${row.name}`

// Adds rows while keeping the list order. Current rows are not moved.
export function insertRows(
  rows: readonly ResourceRow[],
  added: readonly ResourceRow[],
): ResourceRow[] {
  if (added.length === 0) return [...rows]
  const waiting = added
    .map((row) => ({ row, order: orderOf(row) }))
    .sort((a, b) => (a.order < b.order ? -1 : a.order > b.order ? 1 : 0))
  const merged: ResourceRow[] = []
  let next = 0
  for (const row of rows) {
    const order = orderOf(row)
    while (next < waiting.length && waiting[next].order < order) {
      merged.push(waiting[next].row)
      next += 1
    }
    merged.push(row)
  }
  return [...merged, ...waiting.slice(next).map(({ row }) => row)]
}

// Applies the changes received by watch to the list that was read. Rows are identified by key
// (uid). at is when they arrived (milliseconds).
export function applyListChanges(
  table: ResourceTable,
  {
    rows,
    removed,
  }: { rows: readonly ResourceRow[]; removed: readonly ResourceRow[] },
  at: number,
): ResourceTable {
  const changed = new Map(rows.map((row) => [row.key, { ...row, readAt: at }]))
  const gone = new Set(removed.map(({ key }) => key))
  const kept = table.rows.flatMap((row) => {
    if (gone.has(row.key)) return []
    const next = changed.get(row.key)
    changed.delete(row.key)
    return [next ?? row]
  })
  return { ...table, rows: insertRows(kept, [...changed.values()]) }
}
