import type { RefObject } from "react"
import { useSheetEscape } from "@/adapter/in/ui/sheet-escape"

// While rendered, Escape in the detail pane is passed to onCancel instead of being a close request.
// A hook cannot be toggled on and off with rendering, so make it a component rendered only while
// there is something to cancel.
export function SheetCancel({
  element,
  onCancel,
}: {
  element: RefObject<Element | null>
  onCancel: () => void
}) {
  useSheetEscape(element, onCancel)
  return null
}
