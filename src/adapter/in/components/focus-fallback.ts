import { type RefObject, useLayoutEffect } from "react"

// When a focused button (or a field containing focus) leaves the screen because of a reload or the
// like, move focus to fallback instead of letting it fall to body.
export function useFocusFallback(
  button: RefObject<HTMLElement | null>,
  shown: boolean,
  fallback: RefObject<HTMLElement | null>,
) {
  // This cannot be known after removal, so check it in the render before removal
  const lost =
    !shown &&
    button.current !== null &&
    button.current.contains(document.activeElement)
  useLayoutEffect(() => {
    if (lost) fallback.current?.focus()
  }, [lost, fallback])
}
