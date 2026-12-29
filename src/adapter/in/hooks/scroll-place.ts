// When returning to a resource shown in the detail pane, restores where the user was reading

// Where the user was reading. Held as a distance from the first visible section, so that the same
// place is restored even if section loading changes the height above.
// In tabs without sections, section is null and offset is the distance from the top of the tab
// content.
export interface ScrollPlace {
  section: string | null
  offset: number
}

// Time (milliseconds) to wait for section values to arrive and heights to settle
const SETTLE_MS = 3_000
const STEP_MS = 50

const panelIn = (pane: Element) =>
  pane.querySelector<HTMLElement>('[role="tabpanel"]:not([hidden])')

const topIn = (panel: HTMLElement, element: Element) =>
  element.getBoundingClientRect().top -
  panel.getBoundingClientRect().top +
  panel.scrollTop

// The current position. null when at the top.
export function placeIn(pane: Element | null | undefined): ScrollPlace | null {
  const panel = pane && panelIn(pane)
  if (!panel || panel.scrollTop <= 0) return null
  const above = [
    ...panel.querySelectorAll<HTMLElement>("[data-section]"),
  ].filter((section) => topIn(panel, section) <= panel.scrollTop)
  const section = above[above.length - 1]
  return section
    ? {
        section: section.dataset.section ?? null,
        offset: panel.scrollTop - topIn(panel, section),
      }
    : { section: null, offset: panel.scrollTop }
}

// Keeps adjusting the position until the content arrives. Stops immediately if the user moves.
// Returns the function that stops it.
export function restorePlace(pane: Element, place: ScrollPlace): () => void {
  const until = Date.now() + SETTLE_MS
  const restore = () => {
    const panel = panelIn(pane)
    const section =
      place.section === null
        ? null
        : panel?.querySelector(`[data-section="${place.section}"]`)
    if (panel && section !== undefined) {
      const top = (section ? topIn(panel, section) : 0) + place.offset
      if (Math.abs(panel.scrollTop - top) >= 1) panel.scrollTop = top
    }
    if (Date.now() >= until) stop()
  }
  const timer = setInterval(restore, STEP_MS)
  const inputs = ["wheel", "pointerdown", "keydown"] as const
  const stop = () => {
    clearInterval(timer)
    for (const input of inputs) pane.removeEventListener(input, stop, true)
  }
  for (const input of inputs) pane.addEventListener(input, stop, true)
  return stop
}
