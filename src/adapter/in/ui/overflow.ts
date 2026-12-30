import { useLayoutEffect, useState } from "react"

// The directions in which a scrolling element has content not yet visible.
interface Overflow {
  left: boolean
  right: boolean
  top: boolean
  bottom: boolean
}

const NONE: Overflow = { left: false, right: false, top: false, bottom: false }

function measure(element: HTMLElement): Overflow {
  // Differences up to 1px are ignored so that fractions do not make it look like there is more.
  return {
    left: element.scrollLeft > 0,
    right: element.scrollLeft + element.clientWidth < element.scrollWidth - 1,
    top: element.scrollTop > 0,
    bottom: element.scrollTop + element.clientHeight < element.scrollHeight - 1,
  }
}

// Returns whether the content overflows, following scroll and size changes.
// Changes in content size are watched on the first child element (pass the content wrapped in one
// element).
export function useOverflow(element: HTMLElement | null): Overflow {
  const [overflow, setOverflow] = useState(NONE)
  useLayoutEffect(() => {
    if (!element) return
    const update = () => {
      const next = measure(element)
      setOverflow((current) =>
        current.left === next.left &&
        current.right === next.right &&
        current.top === next.top &&
        current.bottom === next.bottom
          ? current
          : next,
      )
    }
    update()
    element.addEventListener("scroll", update, { passive: true })
    // The test environment (jsdom) has no ResizeObserver. In that case size changes are not
    // received.
    const observer =
      typeof ResizeObserver === "undefined" ? null : new ResizeObserver(update)
    observer?.observe(element)
    if (element.firstElementChild) observer?.observe(element.firstElementChild)
    return () => {
      element.removeEventListener("scroll", update)
      observer?.disconnect()
    }
  }, [element])
  return overflow
}
