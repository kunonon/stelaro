import { useCallback, useMemo, useState } from "react"
import type { BulkItem } from "@/domain/bulk-change"
import {
  extendRows,
  NO_SELECTION,
  type RowSelection,
  toggleRow,
} from "@/domain/row-selection"

// Bulk operation on the selected rows.
export interface PickedAction {
  id: string
  label: string
  // Reason it cannot be pressed, unrelated to whether it can be changed. null if it can.
  blocked: string | null
  onSelect: () => void
}

// Row selection passed to the list and the all-kinds search results.
export interface RowPicking {
  items: readonly BulkItem[]
  has: (uid: string) => boolean
  toggle: (item: BulkItem) => void
  // Selects from the anchor to to in the order of order. from is the row before moving by keyboard.
  extend: (
    order: readonly (BulkItem | null)[],
    to: string,
    from?: string,
  ) => void
  clear: () => void
  readOnly: boolean
  actions: readonly PickedAction[]
}

// Selection of rows for bulk operations. When scope (kind and namespace scope) changes, discards
// the selection.
export function useRowSelection(
  scope: string,
): Omit<RowPicking, "actions" | "readOnly"> {
  const [held, setHeld] = useState<{ scope: string; selection: RowSelection }>({
    scope,
    selection: NO_SELECTION,
  })
  const selection = held.scope === scope ? held.selection : NO_SELECTION
  if (held.scope !== scope) setHeld({ scope, selection: NO_SELECTION })
  const change = useCallback(
    (next: (selection: RowSelection) => RowSelection) =>
      setHeld((current) => ({
        ...current,
        selection: next(current.selection),
      })),
    [],
  )
  const items = useMemo(() => [...selection.items.values()], [selection])
  return {
    items,
    has: (uid) => selection.items.has(uid),
    toggle: (item) => change((current) => toggleRow(current, item)),
    extend: (order, to, from) => {
      const at = (uid: string) => order.findIndex((item) => item?.uid === uid)
      const end = at(to)
      // Does not extend on unselectable rows (disappeared rows, rows without uid).
      if (end < 0) return
      const start = from === undefined ? end : at(from)
      change((current) =>
        extendRows(current, order, end, start < 0 ? end : start),
      )
    },
    clear: () => change(() => NO_SELECTION),
  }
}
