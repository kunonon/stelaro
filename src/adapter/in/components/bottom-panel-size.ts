// Height of the bottom panel (px).
// KEPT_ABOVE is the height kept above it. So that the list heading and 5 rows stay visible even in
// the smallest window (960×600) with taller rows, it reserves room for the tab bar, connection row,
// search box, list heading and column headers, 5 rows (40px each) and the status bar.
// The value was measured on the real screen, and both the CSS limit and the grip limit are derived
// from it.
export const KEPT_ABOVE = 440

// The height at which the column headers, one row and the fields of the selected row are visible
export const MIN_PANEL_HEIGHT = 144

// The maximum the grip can expand to. After the window shrinks, the CSS limit (KEPT_ABOVE) also
// applies.
export const maxPanelHeight = (windowHeight: number) =>
  Math.max(MIN_PANEL_HEIGHT, windowHeight - KEPT_ABOVE)
