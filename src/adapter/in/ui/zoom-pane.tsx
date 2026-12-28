import { cn } from "cn"
import type * as React from "react"
import { useEffect, useLayoutEffect, useRef } from "react"
import { keyTargetOf } from "@/adapter/in/ui/shortcut"
import {
  type Anchor,
  PADDING,
  scrollFor,
  wheelFactor,
} from "@/adapter/in/ui/zoom"
import { matchesKey } from "@/domain/keys"

// The content point visible at the center of a frame drawn at zoom scale.
const centerOf = (element: HTMLElement, scale: number) => ({
  x: (element.scrollLeft + element.clientWidth / 2 - PADDING) / scale,
  y: (element.scrollTop + element.clientHeight / 2 - PADDING) / scale,
})

// Safari (WebKit) reports trackpad pinch with its own gesture events, not wheel.
interface GestureEvent extends UIEvent {
  scale: number
  clientX: number
  clientY: number
}

// A frame that draws the content scaled and shows the overflow by scrolling.
// The content is positioned absolutely in coordinates of width width and height height.
// Ctrl/⌘ + wheel and pinch request a zoom change via onScaleChange while keeping the point under
// the pointer.
// The parent passes the requested zoom to scale as is (if not adopted, the next wheel continues
// from the requested zoom).
// When the zoom changes otherwise (buttons, keys), the point visible at the center of the frame is
// kept.
// Dragging with a wheel click, and left-dragging with Space held, grab and move the content.
// Every time the frame size changes, the usable content size (without padding) is reported to
// onResize.
// While animate is set, zoom changes are animated (not animated when reduced motion is set).
function ZoomPane({
  scale,
  active = true,
  animate = false,
  minScale,
  maxScale,
  onScaleChange,
  width,
  height,
  onResize,
  className,
  style,
  children,
  ...props
}: Omit<React.ComponentProps<"div">, "ref"> & {
  scale: number
  // Whether the frame is visible (false in a hidden tab). While false, Space does not grab.
  active?: boolean
  // Whether to animate zooming in and out when the zoom changes.
  animate?: boolean
  minScale: number
  maxScale: number
  onScaleChange: (scale: number) => void
  width: number
  height: number
  onResize: (size: { width: number; height: number }) => void
}) {
  const frame = useRef<HTMLDivElement>(null)
  const latest = useRef({ onResize, onScaleChange, minScale, maxScale, active })
  latest.current = { onResize, onScaleChange, minScale, maxScale, active }
  // The drawn zoom and the requested zoom. Even if the next wheel arrives before drawing, continue
  // from the requested zoom.
  const drawn = useRef(scale)
  const wanted = useRef(scale)
  // The point to keep at the next zoom change. If null, keep the point visible at the frame center.
  const pending = useRef<Anchor | null>(null)
  // The content point visible at the frame center.
  const center = useRef({ x: 0, y: 0 })

  useEffect(() => {
    const element = frame.current
    if (!element) return
    const keepCenter = () => {
      center.current = centerOf(element, drawn.current)
    }
    keepCenter()
    // Keeps the point visible at the pointer position (clientX, clientY) and sets the zoom to next.
    const zoomAt = (next: number, clientX: number, clientY: number) => {
      const { minScale, maxScale, onScaleChange } = latest.current
      const clamped = Math.min(maxScale, Math.max(minScale, next))
      if (clamped === wanted.current) return
      const rect = element.getBoundingClientRect()
      const left = clientX - rect.left
      const top = clientY - rect.top
      // Returning to the drawn zoom does not re-render, so do not leave a point to keep (it would
      // keep the old point on the next button zoom).
      pending.current =
        clamped === drawn.current
          ? null
          : {
              x: (element.scrollLeft + left - PADDING) / drawn.current,
              y: (element.scrollTop + top - PADDING) / drawn.current,
              left,
              top,
            }
      wanted.current = clamped
      onScaleChange(clamped)
    }
    // The zoom at the start of a pinch. Held only during a Safari pinch.
    let gestureBase: number | null = null
    const onWheel = (event: WheelEvent) => {
      // A wheel without modifier keys just scrolls.
      if (!event.ctrlKey && !event.metaKey) return
      event.preventDefault()
      // Safari pinch is received as gesture events (not changed twice).
      if (gestureBase !== null) return
      zoomAt(
        wanted.current * wheelFactor(event.deltaY, event.deltaMode),
        event.clientX,
        event.clientY,
      )
    }
    const onGestureStart = (event: Event) => {
      event.preventDefault()
      gestureBase = wanted.current
    }
    const onGestureChange = (event: Event) => {
      event.preventDefault()
      const gesture = event as GestureEvent
      if (gestureBase !== null) {
        zoomAt(gestureBase * gesture.scale, gesture.clientX, gesture.clientY)
      }
    }
    const onGestureEnd = (event: Event) => {
      event.preventDefault()
      gestureBase = null
    }

    // Grab and move. Grabbed with a wheel click (middle button) or left button with Space held.
    // While it can be grabbed or is being moved, data-pan is set and the pointer is not passed to
    // the content (not treated as pressing a row).
    let drag: {
      id: number
      x: number
      y: number
      left: number
      top: number
    } | null = null
    let spaceHeld = false
    let hovering = false
    const showPan = () => {
      if (drag) element.dataset.pan = "dragging"
      else if (spaceHeld) element.dataset.pan = "ready"
      else delete element.dataset.pan
    }
    const onPointerDown = (event: PointerEvent) => {
      if (!(event.button === 1 || (event.button === 0 && spaceHeld))) return
      event.preventDefault()
      drag = {
        id: event.pointerId,
        x: event.clientX,
        y: event.clientY,
        left: element.scrollLeft,
        top: element.scrollTop,
      }
      // The test environment (jsdom) has no setPointerCapture.
      element.setPointerCapture?.(event.pointerId)
      showPan()
    }
    const onPointerMove = (event: PointerEvent) => {
      // pointerenter does not fire when the frame appears under a stationary pointer, so also
      // remember on movement.
      hovering = true
      if (!drag || event.pointerId !== drag.id) return
      element.scrollLeft = drag.left - (event.clientX - drag.x)
      element.scrollTop = drag.top - (event.clientY - drag.y)
    }
    const onPointerUp = (event: PointerEvent) => {
      if (!drag || event.pointerId !== drag.id) return
      drag = null
      showPan()
    }
    // Stop the auto scroll on middle button press (Windows, Linux).
    const onMouseDown = (event: MouseEvent) => {
      if (event.button === 1) event.preventDefault()
    }
    // Space arms grabbing only when the pointer is over the frame (elsewhere it stays the key that
    // presses buttons).
    // It has no effect while typing, inside dialogs, or in hidden tabs.
    // When focus is on a button outside the frame (header, right panel), it stays the key that
    // presses that button.
    // When focus is nowhere (body), grab (macOS WebKit does not focus buttons pressed with the
    // mouse).
    // Space with Ctrl, ⌘ or Alt is used by the OS for input switching and such, so it does not
    // grab.
    const onKeyDown = (event: KeyboardEvent) => {
      if (!matchesKey("map.pan", event)) return
      if (!hovering || !latest.current.active) return
      if (keyTargetOf(event) !== null) return
      const target = event.target
      if (
        target instanceof Element &&
        target !== document.body &&
        target !== document.documentElement &&
        !element.contains(target)
      ) {
        return
      }
      // While pressed, do not turn it into scrolling or a button press.
      event.preventDefault()
      if (!spaceHeld) {
        spaceHeld = true
        showPan()
      }
    }
    const onKeyUp = (event: KeyboardEvent) => {
      if (event.code !== "Space" || !spaceHeld) return
      event.preventDefault()
      spaceHeld = false
      showPan()
    }
    // After leaving the window, the key release and end of pinch do not arrive, so stop grabbing
    // and pinching.
    const onBlur = () => {
      spaceHeld = false
      drag = null
      gestureBase = null
      showPan()
    }
    const onLeave = () => {
      hovering = false
    }

    element.addEventListener("pointerdown", onPointerDown)
    element.addEventListener("pointermove", onPointerMove)
    element.addEventListener("pointerup", onPointerUp)
    element.addEventListener("pointercancel", onPointerUp)
    element.addEventListener("mousedown", onMouseDown)
    element.addEventListener("pointerleave", onLeave)
    document.addEventListener("keydown", onKeyDown)
    document.addEventListener("keyup", onKeyUp)
    window.addEventListener("blur", onBlur)
    element.addEventListener("scroll", keepCenter, { passive: true })
    // preventDefault stops zooming the whole page (React's onWheel cannot stop it).
    element.addEventListener("wheel", onWheel, { passive: false })
    element.addEventListener("gesturestart", onGestureStart)
    element.addEventListener("gesturechange", onGestureChange)
    element.addEventListener("gestureend", onGestureEnd)

    // The test environment (jsdom) has no ResizeObserver. In that case the size is not reported.
    const observer =
      typeof ResizeObserver === "undefined"
        ? null
        : new ResizeObserver(() => {
            // Inside a hidden tab it is not drawn and the size becomes 0. Reporting it would drop
            // the fit zoom to the minimum and
            // break the center point too, so keep the value from when it was visible.
            if (element.clientWidth === 0 || element.clientHeight === 0) return
            keepCenter()
            latest.current.onResize({
              width: Math.max(0, element.clientWidth - PADDING * 2),
              height: Math.max(0, element.clientHeight - PADDING * 2),
            })
          })
    observer?.observe(element)
    return () => {
      observer?.disconnect()
      element.removeEventListener("pointerdown", onPointerDown)
      element.removeEventListener("pointermove", onPointerMove)
      element.removeEventListener("pointerup", onPointerUp)
      element.removeEventListener("pointercancel", onPointerUp)
      element.removeEventListener("mousedown", onMouseDown)
      element.removeEventListener("pointerleave", onLeave)
      document.removeEventListener("keydown", onKeyDown)
      document.removeEventListener("keyup", onKeyUp)
      window.removeEventListener("blur", onBlur)
      element.removeEventListener("scroll", keepCenter)
      element.removeEventListener("wheel", onWheel)
      element.removeEventListener("gesturestart", onGestureStart)
      element.removeEventListener("gesturechange", onGestureChange)
      element.removeEventListener("gestureend", onGestureEnd)
    }
  }, [])

  // When the zoom changes, scroll so that the kept point appears at the same position.
  // Fix it before drawing (fixing it in useEffect would show one shifted frame and flicker).
  useLayoutEffect(() => {
    const element = frame.current
    if (!element || drawn.current === scale) return
    const anchor = pending.current ?? {
      ...center.current,
      left: element.clientWidth / 2,
      top: element.clientHeight / 2,
    }
    pending.current = null
    drawn.current = scale
    wanted.current = scale
    const { left, top } = scrollFor(anchor, scale)
    element.scrollLeft = left
    element.scrollTop = top
    // If the scroll position does not change (stopped at an end), no scroll event fires, so
    // re-remember here too.
    center.current = centerOf(element, scale)
  }, [scale])

  return (
    // The alignment calculation assumes frame and PADDING, so do not let the caller's props
    // override them.
    <div
      {...props}
      ref={frame}
      data-slot="zoom-pane"
      className={cn(
        "group/zoom-pane min-h-0 min-w-0 overflow-auto data-[pan=dragging]:cursor-grabbing data-[pan=ready]:cursor-grab",
        className,
      )}
      style={{ ...style, padding: PADDING }}
    >
      {/* Reserve the size after shrinking (transform does not change the scroll range). */}
      <div
        className={cn(
          "group-data-[pan]/zoom-pane:pointer-events-none",
          animate &&
            "motion-safe:transition-[width,height] motion-safe:duration-300 motion-safe:ease-out",
        )}
        style={{ width: width * scale, height: height * scale }}
      >
        <div
          className={cn(
            "relative origin-top-left",
            animate &&
              "motion-safe:transition-transform motion-safe:duration-300 motion-safe:ease-out",
          )}
          style={{ width, height, transform: `scale(${scale})` }}
        >
          {children}
        </div>
      </div>
    </div>
  )
}

export { ZoomPane }
