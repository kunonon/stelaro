// Calculations and dimensions for the movement and reordering of the tab bar (TabBar). Uses neither
// React nor the DOM.

// Duration (ms) of non-held tabs making way. Same value as CSS duration-150.
export const SHIFT_MS = 150
// Duration (ms) of open, close and reorder landing animations
export const MOVE_MS = 180
// Animation easing. The same curve as Tailwind's ease-out.
export const EASE_OUT = "cubic-bezier(0, 0, 0.2, 1)"
// Gap between tabs (px). Normally wide enough that the fading end of the selected tab's line does
// not overlap the neighboring tab (OVERHANG of tab-outline.ts plus the neighbor's base curve). When
// tabs increase beyond the strip, the gaps shrink to their minimum before the tabs do.
export const TAB_GAP = 28
export const TAB_GAP_MIN = 4
// Moving this far horizontally from the press point counts as grabbing (px). Less is a click.
export const DRAG_THRESHOLD = 4
// While dragging, if the pointer is within this width from the edge of the strip, scroll the strip
// that way (px)
export const EDGE_ZONE = 32
// Maximum scroll speed at the edge (px/s)
export const EDGE_SPEED = 720
// Margin left at both ends of the strip when showing the selected tab (px), so it is not hidden by
// the edge fade
export const REVEAL_PAD = 24
// Time to wait before announcing a reorder (ms). On repeated moves, only the last position is read.
export const ANNOUNCE_MS = 300

// How the order of tab IDs changed from the previous render to this one
export type TabChange =
  // One added and none removed
  | { kind: "opened"; id: string }
  // One removed and none added. index is the removed position, rightIds the IDs that were to the
  // right at removal.
  | { kind: "closed"; id: string; index: number; rightIds: string[] }
  // Same members, different order
  | { kind: "reordered" }

// Identifies how the order changed. null for the first render, the same order, restore at startup
// (one disappears and several appear), and a new tab opening after the last one is closed (one
// disappears and one appears).
export function tabChange(
  prev: readonly string[],
  next: readonly string[],
): TabChange | null {
  if (prev.length === 0) return null
  const added = next.filter((id) => !prev.includes(id))
  const removed = prev.filter((id) => !next.includes(id))
  if (added.length === 1 && removed.length === 0)
    return { kind: "opened", id: added[0] }
  if (removed.length === 1 && added.length === 0) {
    const index = prev.indexOf(removed[0])
    return {
      kind: "closed",
      id: removed[0],
      index,
      rightIds: prev.slice(index + 1),
    }
  }
  if (
    added.length === 0 &&
    removed.length === 0 &&
    prev.some((id, index) => next[index] !== id)
  )
    return { kind: "reordered" }
  return null
}

// Layout of one tab. left is the left edge in the strip's content coordinates, width is the width
// (neither includes transform).
export interface Slot {
  left: number
  width: number
}

// The current gap between tabs. All are the same width, so measured with the first two.
export function gapOf(slots: readonly Slot[]): number {
  return slots.length < 2 ? 0 : slots[1].left - slots[0].left - slots[0].width
}

// The position to drop the held tab (the from-th): the number of the other tabs that come left of
// the held tab's center.
// A tab originally on the right counts as left once the centers line up. With equal widths, the
// centers coincide exactly when pushed to the end, so otherwise it would not move to the end even
// when carried there.
// The comparison uses layout without transform, so the boundaries do not move when other tabs make
// way.
export function dropIndex(
  slots: readonly Slot[],
  from: number,
  center: number,
): number {
  return slots.filter((slot, index) => {
    const middle = slot.left + slot.width / 2
    return index < from ? middle < center : index > from && middle <= center
  }).length
}

// Amount (px) to shift the index-th tab when moving the held tab from from to to. distance is the
// held tab's width plus gap.
export function shiftFor(
  index: number,
  from: number,
  to: number,
  distance: number,
): number {
  if (from < to && index > from && index <= to) return -distance
  if (to < from && index >= to && index < from) return distance
  return 0
}

// Keeps the held tab's left edge within the strip (from the first tab's left edge to where its
// right edge meets the last tab's right edge)
export function clampLeft(left: number, min: number, max: number): number {
  return Math.min(Math.max(left, min), max)
}

// Scroll speed of the strip while dragging (px/s, negative is left). x is the pointer's horizontal
// position, start and end are the ends of the strip.
// Within EDGE_ZONE from an end, faster the nearer the end. Maximum outside the end.
export function edgeScrollSpeed(x: number, start: number, end: number): number {
  const depth = (distance: number) => Math.min(1, distance / EDGE_ZONE)
  if (x < start + EDGE_ZONE) return -EDGE_SPEED * depth(start + EDGE_ZONE - x)
  if (x > end - EDGE_ZONE) return EDGE_SPEED * depth(x - (end - EDGE_ZONE))
  return 0
}

// The scrollLeft at which the selected tab fits in the visible range of the strip (inside,
// excluding REVEAL_PAD at both ends).
// null if it already fits. If the tab is wider than the visible range, show its left edge.
export function revealScrollLeft(
  slot: Slot,
  scrollLeft: number,
  viewWidth: number,
): number | null {
  const start = slot.left - REVEAL_PAD
  const end = slot.left + slot.width + REVEAL_PAD
  if (start < scrollLeft) return Math.max(0, start)
  if (end > scrollLeft + viewWidth)
    return Math.max(0, Math.min(start, end - viewWidth))
  return null
}

// Where to insert a new ghost in the sequence of ghosts (DOM order). closedId is the tab just
// closed.
// Ghosts with the same order are laid out in DOM order, so arrange them in the left-right order of
// the closed positions.
// Ghosts that had the now-closed tab to the right of the previously closed one stay to its left;
// insert before the first ghost that did not (the now-closed tab was on its left).
// Closing right to left in succession does not swap the ghost order.
export function ghostInsertIndex(
  ghosts: readonly { rightIds: readonly string[] }[],
  closedId: string,
): number {
  const index = ghosts.findIndex((ghost) => !ghost.rightIds.includes(closedId))
  return index === -1 ? ghosts.length : index
}

// The CSS order for placing the ghost of a closed tab. A tab's trigger is at 3i and its close
// button at 3i + 1.
// It is placed just before the first still-remaining tab of those to its right at close time, or at
// the end if none remain.
// Closing in succession does not make an earlier ghost jump behind the pair one to the right.
export function ghostOrder(
  rightIds: readonly string[],
  ids: readonly string[],
): number {
  const index = ids.findIndex((id) => rightIds.includes(id))
  return index === -1 ? 3 * ids.length - 1 : 3 * index - 1
}
