import {
  createContext,
  type RefObject,
  useContext,
  useLayoutEffect,
  useRef,
} from "react"

// Something canceled with Escape. element is the element drawing it (whether it is hidden is
// checked when pressed).
export interface SheetEscape {
  element: RefObject<Element | null>
  cancel: () => void
}

// The container Sheet passes to its content. Those shown later go further back.
export const SheetEscapeContext = createContext<RefObject<
  SheetEscape[]
> | null>(null)

// While drawing, Escape is not made a request to close the pane but passed to cancel (confirmation
// bands and so on). Does nothing outside a Sheet.
// If several exist at once, they are canceled from the most recently shown, one at a time (a band
// receives focus when shown, so it is the one being answered).
export function useSheetEscape(
  element: RefObject<Element | null>,
  cancel: () => void,
) {
  const escapes = useContext(SheetEscapeContext)
  const latest = useRef(cancel)
  useLayoutEffect(() => {
    latest.current = cancel
  })
  // To keep the order shown, do not reinsert on re-render.
  useLayoutEffect(() => {
    if (!escapes) return
    const entry = { element, cancel: () => latest.current() }
    escapes.current.push(entry)
    return () => {
      escapes.current = escapes.current.filter((other) => other !== entry)
    }
  }, [escapes, element])
}
