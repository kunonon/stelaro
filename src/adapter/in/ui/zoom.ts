// The calculations ZoomPane uses. A component file exports only components (otherwise Fast Refresh
// does not swap it during development).

// Padding. Left around the content of the frame.
export const PADDING = 16

// The correspondence that the content point (x, y) is visible at position (left, top) in the frame.
// Kept even when the zoom changes.
export interface Anchor {
  x: number
  y: number
  left: number
  top: number
}

// The scroll amount that keeps anchor when the zoom is set to scale.
export function scrollFor(anchor: Anchor, scale: number) {
  return {
    left: anchor.x * scale + PADDING - anchor.left,
    top: anchor.y * scale + PADDING - anchor.top,
  }
}

// The factor applied to the zoom per Ctrl/⌘ + wheel event. A mouse wheel delivers a large deltaY
// per notch, so.
// each event is cut off at ±10px (about 10%). A trackpad (including Chromium pinch) delivers small
// deltaY in succession, and.
// if each is within 10px the zoom changes in proportion to the distance. Moving fast so that one
// exceeds 10px, the excess is dropped.
export function wheelFactor(deltaY: number, deltaMode: number): number {
  // If deltaMode is not 0, it arrives in units of lines or pages.
  const pixels = deltaMode === 0 ? deltaY : deltaY * 16
  return Math.exp(-Math.max(-10, Math.min(10, pixels)) / 100)
}
