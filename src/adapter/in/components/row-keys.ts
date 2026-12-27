import type { KeyboardEvent, MouseEvent } from "react"
import type { DetailTab } from "@/adapter/in/hooks/useDetailSections"
import type { RowPicking } from "@/adapter/in/hooks/useRowSelection"
import type { BulkItem } from "@/domain/bulk-change"
import { type KeyId, matchesKey } from "@/domain/keys"

// The key that opens a row when a table row is focused (row.open in domain/keys.ts)
export function openRowOnKey(event: KeyboardEvent, open: () => void) {
  if (!matchesKey("row.open", event)) return
  if (event.key === " ") {
    // Space does not take keys from components inside the row. Stops the default scrolling (also
    // while held).
    if (event.target !== event.currentTarget) return
    event.preventDefault()
  }
  // Held keys do not open, because repeated keys arrive after Enter in the search box moves to the
  // row
  if (!event.repeat) open()
}

// Keys on a row that open the detail pane on that tab
export const ROW_TAB_KEYS: Partial<Record<DetailTab, KeyId>> = {
  logs: "row.logs",
  events: "row.events",
  yaml: "row.yaml",
  terminal: "row.terminal",
  ports: "row.ports",
}

// Handled only when the row is focused, without taking keys from components inside it. tabs is the
// tabs openable for the kind.
export function openTabOnKey(
  event: KeyboardEvent,
  tabs: readonly DetailTab[],
  open: (tab: DetailTab) => void,
) {
  if (event.repeat || event.target !== event.currentTarget) return
  const tab = tabs.find((tab) => {
    const key = ROW_TAB_KEYS[tab]
    return key !== undefined && matchesKey(key, event)
  })
  if (!tab) return
  // Keeps this character out of the input of what is opened
  event.preventDefault()
  open(tab)
}

// Keys that select a row (toggle, and stop selecting). Handled only when the row is focused. item
// is null for unselectable rows.
export function pickOnKey(
  event: KeyboardEvent,
  picking: RowPicking | undefined,
  item: BulkItem | null,
) {
  if (!picking || event.target !== event.currentTarget) return
  if (matchesKey("row.select", event)) {
    event.preventDefault()
    if (item && !event.repeat) picking.toggle(item)
  } else if (
    picking.items.length > 0 &&
    matchesKey("row.clearSelection", event)
  ) {
    event.preventDefault()
    picking.clear()
  }
}

// A click with a modifier key selects without opening the row. true if it was a selection. order is
// the displayed order used for range selection.
export function pickOnClick(
  event: MouseEvent,
  picking: RowPicking | undefined,
  item: BulkItem | null,
  order: () => (BulkItem | null)[],
): boolean {
  if (!picking || !(event.shiftKey || event.ctrlKey || event.metaKey))
    return false
  if (!item) return true
  if (event.shiftKey) picking.extend(order(), item.uid)
  else picking.toggle(item)
  return true
}

// A Shift-click does not select a range of table text. Preventing the default also prevents focus
// moving, so it is moved here.
export function holdTextSelection(
  event: MouseEvent<HTMLElement>,
  picking: RowPicking | undefined,
) {
  if (!picking || !event.shiftKey || event.button !== 0) return
  event.preventDefault()
  event.currentTarget.focus()
}
