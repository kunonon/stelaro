import type { BulkItem } from "@/domain/bulk-change"

// Rows selected in the list. Remembered by uid rather than position, so re-reading or sorting does
// not move the selection to another row.
export interface RowSelection {
  items: ReadonlyMap<string, BulkItem>
  // The anchor of the range: the last row selected or unselected on its own.
  anchor: string | null
  // Rows selected by extending from the anchor. Extending again reselects them.
  range: readonly string[]
}

export const NO_SELECTION: RowSelection = {
  items: new Map(),
  anchor: null,
  range: [],
}

// Selects one row or unselects it.
export function toggleRow(
  { items }: RowSelection,
  item: BulkItem,
): RowSelection {
  const next = new Map(items)
  if (!next.delete(item.uid)) next.set(item.uid, item)
  return { items: next, anchor: item.uid, range: [] }
}

// Selects from the anchor to to. order is the displayed order, with unselectable rows (vanished
// rows, rows without uid) as null. If there is no anchor or it left the order, from becomes the
// anchor. When extending one row at a time by key and the current row (from) is not selected, start
// selecting there (do not select unseen rows back to a distant anchor). Rows extended earlier are
// removed if outside the new range.
export function extendRows(
  selection: RowSelection,
  order: readonly (BulkItem | null)[],
  to: number,
  from = to,
): RowSelection {
  const current = order[from]
  const anchorAt =
    from !== to && !(current && selection.items.has(current.uid))
      ? -1
      : order.findIndex(
          (item) => item !== null && item.uid === selection.anchor,
        )
  const start = anchorAt >= 0 ? anchorAt : from
  const items = new Map(selection.items)
  if (anchorAt >= 0) for (const uid of selection.range) items.delete(uid)
  const range: string[] = []
  for (let at = Math.min(start, to); at <= Math.max(start, to); at++) {
    const item = order[at]
    if (!item || items.has(item.uid)) continue
    items.set(item.uid, item)
    range.push(item.uid)
  }
  const anchor = anchorAt >= 0 ? selection.anchor : (order[start]?.uid ?? null)
  // The anchor itself is kept even when shrinking.
  return { items, anchor, range: range.filter((uid) => uid !== anchor) }
}
