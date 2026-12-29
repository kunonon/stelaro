import { cleanup, fireEvent, render, screen } from "@testing-library/react"
import { afterEach, expect, it, vi } from "vitest"
import { ResizeHandle } from "@/adapter/in/ui/resize-handle"

afterEach(() => {
  cleanup()
})

// Pretends the parent's height is 190 and draws the divider at the top edge.
function renderHandle(max: number | (() => number), onResize = vi.fn()) {
  render(
    <div data-testid="parent">
      <ResizeHandle
        edge="top"
        aria-label="Resize"
        size={null}
        min={100}
        max={max}
        onResize={onResize}
      />
    </div>,
  )
  const parent = screen.getByTestId("parent")
  parent.getBoundingClientRect = () => ({ height: 190 }) as DOMRect
  return screen.getByRole("separator", { name: "Resize" })
}

it("with max as a function, evaluates it on each key press and stops at the limit after the window widens", () => {
  let limit = 200
  const onResize = vi.fn()
  const handle = renderHandle(() => limit, onResize)

  fireEvent.keyDown(handle, { key: "ArrowUp" })
  expect(onResize).toHaveBeenLastCalledWith(200)

  limit = 400
  fireEvent.keyDown(handle, { key: "ArrowUp" })
  expect(onResize).toHaveBeenLastCalledWith(206)
  expect(handle.getAttribute("aria-valuemax")).toBe("400")
})

it("remeasures the announced maximum when focused", () => {
  let limit = 200
  const handle = renderHandle(() => limit)
  expect(handle.getAttribute("aria-valuemax")).toBe("200")

  limit = 500
  fireEvent.focus(handle)
  expect(handle.getAttribute("aria-valuemax")).toBe("500")
})

it("uses min as the limit when max is below min", () => {
  const onResize = vi.fn()
  const handle = renderHandle(() => 50, onResize)
  fireEvent.keyDown(handle, { key: "ArrowUp" })
  expect(onResize).toHaveBeenLastCalledWith(100)
  expect(handle.getAttribute("aria-valuemax")).toBe("100")
})

// Parent height 190, start clientY=300. Moving up makes it larger.
function startDrag(handle: HTMLElement) {
  fireEvent.pointerDown(handle, { button: 0, pointerId: 1, clientY: 300 })
}

it("rewrites the parent style while dragging, and calls onResize only once on release", () => {
  const onResize = vi.fn()
  const handle = renderHandle(1000, onResize)
  const parent = screen.getByTestId("parent")

  startDrag(handle)
  expect(handle.dataset.dragging).toBe("")
  fireEvent.pointerMove(handle, { pointerId: 1, clientY: 280 })
  expect(parent.style.height).toBe("210px")
  fireEvent.pointerMove(handle, { pointerId: 1, clientY: 250 })
  expect(parent.style.height).toBe("240px")
  expect(onResize).not.toHaveBeenCalled()

  fireEvent.pointerUp(handle, { pointerId: 1, clientY: 250 })
  expect(onResize).toHaveBeenCalledTimes(1)
  expect(onResize).toHaveBeenCalledWith(240)
  expect(handle.dataset.dragging).toBeUndefined()

  // Moving after release is no longer followed.
  fireEvent.pointerMove(handle, { pointerId: 1, clientY: 100 })
  expect(parent.style.height).toBe("240px")
  expect(onResize).toHaveBeenCalledTimes(1)
})

it("does not call onResize or change the parent style when released without moving", () => {
  const onResize = vi.fn()
  const handle = renderHandle(1000, onResize)
  startDrag(handle)
  fireEvent.pointerUp(handle, { pointerId: 1, clientY: 300 })
  expect(onResize).not.toHaveBeenCalled()
  expect(screen.getByTestId("parent").style.height).toBe("")
  expect(handle.dataset.dragging).toBeUndefined()
})

it("keeps to max when moved beyond max, and to min when moved below min", () => {
  const onResize = vi.fn()
  const handle = renderHandle(250, onResize)
  const parent = screen.getByTestId("parent")

  startDrag(handle)
  fireEvent.pointerMove(handle, { pointerId: 1, clientY: 0 })
  expect(parent.style.height).toBe("250px")
  fireEvent.pointerMove(handle, { pointerId: 1, clientY: 900 })
  expect(parent.style.height).toBe("100px")
  fireEvent.pointerUp(handle, { pointerId: 1 })
  expect(onResize).toHaveBeenCalledWith(100)
})

it("ends the drag and calls onResize on pointercancel too", () => {
  const onResize = vi.fn()
  const handle = renderHandle(1000, onResize)
  startDrag(handle)
  fireEvent.pointerMove(handle, { pointerId: 1, clientY: 270 })
  fireEvent.pointerCancel(handle, { pointerId: 1 })
  expect(onResize).toHaveBeenCalledWith(220)
  expect(handle.dataset.dragging).toBeUndefined()
})

it("does not start a drag with anything but the primary button", () => {
  const onResize = vi.fn()
  const handle = renderHandle(1000, onResize)
  fireEvent.pointerDown(handle, { button: 2, pointerId: 1, clientY: 300 })
  fireEvent.pointerMove(handle, { pointerId: 1, clientY: 250 })
  fireEvent.pointerUp(handle, { pointerId: 1 })
  expect(onResize).not.toHaveBeenCalled()
  expect(handle.dataset.dragging).toBeUndefined()
})
