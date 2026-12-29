import { type RefObject, useLayoutEffect } from "react"

export const detailPanel = (element: HTMLElement) =>
  element.closest<HTMLElement>('[role="tabpanel"]')

// The heading of the map's right panel
export const mapPanelHeading = (element: HTMLElement) =>
  element.closest("aside")?.querySelector<HTMLElement>("h3")

// When removed by a background re-read, moves the focus inside to the overview panel (or what
// target returns).
// This cleanup runs before the element is removed, so focus still inside can be detected.
export function useFocusPanelOnRemoval(
  ref: RefObject<HTMLElement | null>,
  target: (
    element: HTMLElement,
  ) => HTMLElement | null | undefined = detailPanel,
) {
  useLayoutEffect(() => {
    const element = ref.current
    return () => {
      if (element?.contains(document.activeElement)) target(element)?.focus()
    }
  }, [ref, target])
}
