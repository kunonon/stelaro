// Overall zoom (percent) options.
export const ZOOM_LEVELS: readonly number[] = [80, 90, 100, 110, 125, 150]

// The zoom applied to the screen. The settings file can hold a wide range, but keep it where
// controls fit in the window.
export const appliedZoom = (zoom: number): number =>
  Math.min(ZOOM_LEVELS[ZOOM_LEVELS.length - 1], Math.max(ZOOM_LEVELS[0], zoom))

// The neighboring option. Unchanged at the ends.
export function nextZoom(zoom: number, by: 1 | -1): number {
  const current = appliedZoom(zoom)
  const next =
    by > 0
      ? ZOOM_LEVELS.find((level) => level > current)
      : [...ZOOM_LEVELS].reverse().find((level) => level < current)
  return next ?? current
}
