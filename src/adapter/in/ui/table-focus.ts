// Moves focus to the current row of the table inside root. true if moved.
// The current row is the row with tabIndex 0 in a focusable VirtualTableBody table. There is only
// one per table (per group inside TableScrollArea).
export function focusCurrentRow(root: HTMLElement): boolean {
  const row = root.querySelector<HTMLElement>('tr[tabindex="0"]')
  row?.focus()
  return row !== null && document.activeElement === row
}
