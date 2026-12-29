import type { ReactNode, RefObject } from "react"
import { ResizeHandle } from "@/adapter/in/ui/resize-handle"
import { Sheet, SheetContent } from "@/adapter/in/ui/sheet"

// Width of the panes that slide in from the right (details, tools). Shared across tabs and
// reopening.
export interface PaneSize {
  // Width set by dragging. null until set (default width).
  width: number | null
  onWidthChange: (width: number) => void
}

// Area where the pane appears, and its width.
export interface PaneArea extends PaneSize {
  container: RefObject<HTMLElement | null>
}

// Frame of a pane that slides in from the right. When the content is replaced with something else,
// the frame stays and only the content is recreated (the backdrop and pane entry animation do not
// replay, and the focus return target after closing is kept).
export function PaneSheet({
  open,
  active,
  covered = false,
  area,
  onClose,
  onClosed,
  returnTo,
  children,
}: {
  open: boolean
  // Whether this tab is selected.
  active: boolean
  // Whether another pane is stacked on top. While it is, it cannot be entered with Tab and does not
  // close with Escape.
  covered?: boolean
  area: PaneArea
  // Request to close (Escape, a press on the backdrop).
  onClose: () => void
  onClosed: () => void
  // Where focus moves when closed (same as SheetContent).
  returnTo?: () => HTMLElement | null | false
  children: ReactNode
}) {
  return (
    <Sheet
      open={open}
      active={active && !covered}
      onClose={onClose}
      onClosed={onClosed}
    >
      <SheetContent
        container={area.container}
        inert={covered}
        returnTo={returnTo}
        className="w-[min(60rem,85vw)] max-w-[calc(100%-4rem)]"
        style={area.width === null ? undefined : { width: area.width }}
      >
        {children}
        {/* Divider at the left edge. Placed after the content so that focus right after opening
            does not go to the divider. */}
        <ResizeHandle
          edge="left"
          aria-label="Resize pane"
          size={area.width}
          min={384}
          // Leave backdrop on the left so that it can be pressed to close (matches max-w).
          max={() => window.innerWidth - 64}
          onResize={area.onWidthChange}
        />
      </SheetContent>
    </Sheet>
  )
}
