import { cn } from "cn"
import type * as React from "react"
import { useState } from "react"

// The amount moved per key press (px).
const STEP = 16

// A divider overlaid on the top or left edge of the parent element. Dragging and arrow keys change
// the parent's height or width.
// The parent needs position set. The size is measured from the parent's current size, so it can be
// moved even at the default size (CSS).
// While dragging, the parent's style is rewritten directly, and onResize is called only on release
// (so the screen is not re-rendered on every move).
function ResizeHandle({
  edge,
  size,
  min,
  max,
  onResize,
  className,
  ...props
}: Omit<React.ComponentProps<"div">, "onResize"> & {
  // Which edge of the parent. Top changes the height, left changes the width (moving up or left
  // makes it larger).
  edge: "top" | "left"
  // The current size. null while at the default size.
  size: number | null
  min: number
  // Make it a function when decided from the window size. It is called at the start of drag and key
  // operations, so no old value remains after the window widens.
  max: number | (() => number)
  onResize: (size: number) => void
}) {
  const property = edge === "top" ? "height" : "width"
  // When the window is narrow and max is below min, min takes precedence.
  const limit = () => Math.max(min, typeof max === "function" ? max() : max)
  const clamp = (value: number) =>
    Math.round(Math.min(limit(), Math.max(min, value)))
  // The limit used for announcement. The value at render time would stay old after the window
  // widens, so remeasure on focus and on each operation.
  const [measuredLimit, setMeasuredLimit] = useState<number | null>(null)
  // The current size measured on focus while at the default size (size is null). Used for
  // announcement.
  const [measured, setMeasured] = useState<number | null>(null)
  const measure = (handle: HTMLElement) =>
    handle.parentElement?.getBoundingClientRect()[property] ?? null

  return (
    // biome-ignore lint/a11y/useSemanticElements: a movable divider cannot be expressed with hr
    <div
      role="separator"
      aria-orientation={edge === "top" ? "horizontal" : "vertical"}
      aria-valuenow={size ?? measured ?? undefined}
      aria-valuemin={min}
      aria-valuemax={measuredLimit ?? limit()}
      tabIndex={0}
      className={cn(
        "absolute z-10 touch-none transition-colors select-none hover:bg-ring/40 focus-visible:bg-ring focus-visible:outline-none data-dragging:bg-ring/60",
        edge === "top"
          ? "inset-x-0 -top-1 h-2 cursor-row-resize"
          : "inset-y-0 -left-1 w-2 cursor-col-resize",
        className,
      )}
      onPointerDown={(event) => {
        const handle = event.currentTarget
        const target = handle.parentElement
        const from = measure(handle)
        if (event.button !== 0 || !target || from === null) return
        // Do not start a text selection.
        event.preventDefault()
        // The test environment (jsdom) has no setPointerCapture.
        handle.setPointerCapture?.(event.pointerId)
        handle.dataset.dragging = ""
        const start = edge === "top" ? event.clientY : event.clientX
        // When released without moving, keep the default size (CSS).
        let next: number | null = null
        const move = (moved: PointerEvent) => {
          const at = edge === "top" ? moved.clientY : moved.clientX
          next = clamp(from + start - at)
          target.style[property] = `${next}px`
        }
        const end = () => {
          handle.removeEventListener("pointermove", move)
          handle.removeEventListener("pointerup", end)
          handle.removeEventListener("pointercancel", end)
          delete handle.dataset.dragging
          if (next !== null) onResize(next)
        }
        handle.addEventListener("pointermove", move)
        handle.addEventListener("pointerup", end)
        handle.addEventListener("pointercancel", end)
      }}
      onFocus={(event) => {
        const now = measure(event.currentTarget)
        if (now !== null) setMeasured(Math.round(now))
        setMeasuredLimit(limit())
      }}
      onKeyDown={(event) => {
        const grow: Record<string, number | undefined> =
          edge === "top"
            ? { ArrowUp: 1, ArrowDown: -1 }
            : { ArrowLeft: 1, ArrowRight: -1 }
        const direction = grow[event.key]
        const from = measure(event.currentTarget)
        if (direction === undefined || from === null) return
        event.preventDefault()
        setMeasuredLimit(limit())
        onResize(clamp(from + direction * STEP))
      }}
      {...props}
    />
  )
}

export { ResizeHandle }
