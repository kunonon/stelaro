import { act, fireEvent, render } from "@testing-library/react"
import { useState } from "react"
import { afterEach, beforeEach, expect, it, vi } from "vitest"
import { PADDING, scrollFor, wheelFactor } from "@/adapter/in/ui/zoom"
import { ZoomPane } from "@/adapter/in/ui/zoom-pane"

// jsdom does not compute layout, so give the frame size and position.
const WIDTH = 400
const HEIGHT = 300
const RECT = { left: 30, top: 20 }

let resized: (() => void) | null = null

beforeEach(() => {
  vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockReturnValue(WIDTH)
  vi.spyOn(HTMLElement.prototype, "clientHeight", "get").mockReturnValue(HEIGHT)
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockReturnValue({
    ...RECT,
    x: RECT.left,
    y: RECT.top,
    right: RECT.left + WIDTH,
    bottom: RECT.top + HEIGHT,
    width: WIDTH,
    height: HEIGHT,
    toJSON: () => ({}),
  })
  resized = null
  vi.stubGlobal(
    "ResizeObserver",
    class {
      constructor(callback: () => void) {
        resized = callback
      }
      observe() {}
      disconnect() {}
    },
  )
})

afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

const noop = () => {}

// The same wiring as ClusterMap, where the parent adopts the requested zoom as is. The function to
// change the zoom is passed outward for changes made by buttons.
function Harness({
  initial,
  expose,
  onResize,
}: {
  initial: number
  expose: (set: (scale: number) => void) => void
  onResize: (size: { width: number; height: number }) => void
}) {
  const [scale, set] = useState(initial)
  expose(set)
  return (
    <ZoomPane
      scale={scale}
      minScale={0.2}
      maxScale={3}
      onScaleChange={set}
      width={1000}
      height={800}
      onResize={onResize}
    />
  )
}

function renderPane(initial = 1, onResize = noop) {
  let setScale: (scale: number) => void = noop
  const { container } = render(
    <Harness
      initial={initial}
      onResize={onResize}
      expose={(set) => {
        setScale = set
      }}
    />,
  )
  const pane = container.querySelector<HTMLElement>('[data-slot="zoom-pane"]')
  if (!pane) throw new Error("zoom pane is missing")
  // Scroll a little so that the result differs between center and edge.
  pane.scrollLeft = 100
  pane.scrollTop = 50
  fireEvent.scroll(pane)
  return { pane, setScale: (scale: number) => act(() => setScale(scale)) }
}

const ctrlWheel = (pane: HTMLElement, deltaY: number) =>
  fireEvent.wheel(pane, {
    ctrlKey: true,
    deltaY,
    deltaMode: 0,
    clientX: RECT.left + 50,
    clientY: RECT.top + 40,
  })

it("changing zoom with Ctrl + wheel scrolls to keep the point under the pointer", () => {
  const { pane } = renderPane()
  ctrlWheel(pane, -10)
  const scale = wheelFactor(-10, 0)
  // The pointer is at (50, 40) of the frame, where (100 + 50 - PADDING, 50 + 40 - PADDING) of the
  // content was visible.
  const { left, top } = scrollFor(
    { x: 100 + 50 - PADDING, y: 50 + 40 - PADDING, left: 50, top: 40 },
    scale,
  )
  expect(pane.scrollLeft).toBeCloseTo(left)
  expect(pane.scrollTop).toBeCloseTo(top)
})

it("keeps the point at the frame center when the zoom changes without going through the pointer", () => {
  const { pane, setScale } = renderPane()
  setScale(2)
  const { left, top } = scrollFor(
    {
      x: 100 + WIDTH / 2 - PADDING,
      y: 50 + HEIGHT / 2 - PADDING,
      left: WIDTH / 2,
      top: HEIGHT / 2,
    },
    2,
  )
  expect(pane.scrollLeft).toBeCloseTo(left)
  expect(pane.scrollTop).toBeCloseTo(top)
})

it("keeps the center point on the next button zoom after the wheel returns to the drawn zoom", () => {
  // Zoom in from the minimum and return to the minimum before drawing. The zoom does not change, so
  // it is not re-rendered.
  const { pane, setScale } = renderPane(0.2)
  act(() => {
    ctrlWheel(pane, -10)
    ctrlWheel(pane, 1000)
  })
  setScale(1)
  const { left, top } = scrollFor(
    {
      x: (100 + WIDTH / 2 - PADDING) / 0.2,
      y: (50 + HEIGHT / 2 - PADDING) / 0.2,
      left: WIDTH / 2,
      top: HEIGHT / 2,
    },
    1,
  )
  expect(pane.scrollLeft).toBeCloseTo(left)
  expect(pane.scrollTop).toBeCloseTo(top)
})

it("Safari pinch requests the starting zoom multiplied by the gesture scale", () => {
  const onScaleChange = vi.fn()
  const { container } = render(
    <ZoomPane
      scale={1}
      minScale={0.2}
      maxScale={3}
      onScaleChange={onScaleChange}
      width={1000}
      height={800}
      onResize={noop}
    />,
  )
  const pane = container.firstElementChild as HTMLElement
  const gesture = (type: string, scale: number) =>
    fireEvent(
      pane,
      Object.assign(new Event(type, { cancelable: true }), {
        scale,
        clientX: RECT.left + 50,
        clientY: RECT.top + 40,
      }),
    )
  gesture("gesturestart", 1)
  gesture("gesturechange", 1.5)
  expect(onScaleChange).toHaveBeenLastCalledWith(1.5)
  // Ctrl + wheel during a pinch does not change it twice.
  ctrlWheel(pane, -10)
  expect(onScaleChange).toHaveBeenCalledTimes(1)
  gesture("gestureend", 1.5)
})

it("leaving the window mid-pinch lets later Ctrl + wheel change the zoom", () => {
  const onScaleChange = vi.fn()
  const { container } = render(
    <ZoomPane
      scale={1}
      minScale={0.2}
      maxScale={3}
      onScaleChange={onScaleChange}
      width={1000}
      height={800}
      onResize={noop}
    />,
  )
  const pane = container.firstElementChild as HTMLElement
  fireEvent(pane, new Event("gesturestart", { cancelable: true }))
  // gestureend does not arrive.
  fireEvent.blur(window)
  ctrlWheel(pane, -10)
  expect(onScaleChange).toHaveBeenCalledWith(wheelFactor(-10, 0))
})

it("grabbing with a wheel click and moving scrolls the opposite way by the amount moved", () => {
  const { pane } = renderPane()
  fireEvent.pointerDown(pane, {
    button: 1,
    pointerId: 1,
    clientX: 200,
    clientY: 150,
  })
  fireEvent.pointerMove(pane, { pointerId: 1, clientX: 170, clientY: 130 })
  expect(pane.scrollLeft).toBe(130)
  expect(pane.scrollTop).toBe(70)
  fireEvent.pointerUp(pane, { pointerId: 1 })
  // Does not move after release.
  fireEvent.pointerMove(pane, { pointerId: 1, clientX: 0, clientY: 0 })
  expect(pane.scrollLeft).toBe(130)
})

it("leaving the window while grabbing stops the grab", () => {
  const { pane } = renderPane()
  fireEvent.pointerDown(pane, { button: 1, pointerId: 1 })
  expect(pane.getAttribute("data-pan")).toBe("dragging")
  fireEvent.blur(window)
  expect(pane.getAttribute("data-pan")).toBeNull()
})

it("reports the size without padding when the frame size changes", () => {
  const onResize = vi.fn()
  render(
    <ZoomPane
      scale={1}
      minScale={0.2}
      maxScale={3}
      onScaleChange={noop}
      width={1000}
      height={800}
      onResize={onResize}
    />,
  )
  resized?.()
  expect(onResize).toHaveBeenCalledWith({
    width: WIDTH - PADDING * 2,
    height: HEIGHT - PADDING * 2,
  })
})

it("while hidden with size 0, does not report the size or re-remember the center point", () => {
  const onResize = vi.fn()
  const { pane, setScale } = renderPane(1, onResize)
  const width = vi.spyOn(HTMLElement.prototype, "clientWidth", "get")
  const height = vi.spyOn(HTMLElement.prototype, "clientHeight", "get")
  width.mockReturnValue(0)
  height.mockReturnValue(0)
  resized?.()
  expect(onResize).not.toHaveBeenCalled()

  // Even if the zoom changes before it becomes visible, the center point from before hiding is
  // kept.
  width.mockReturnValue(WIDTH)
  height.mockReturnValue(HEIGHT)
  setScale(2)
  const { left, top } = scrollFor(
    {
      x: 100 + WIDTH / 2 - PADDING,
      y: 50 + HEIGHT / 2 - PADDING,
      left: WIDTH / 2,
      top: HEIGHT / 2,
    },
    2,
  )
  expect(pane.scrollLeft).toBeCloseTo(left)
  expect(pane.scrollTop).toBeCloseTo(top)
})

it("Space arms grabbing only with the pointer over a visible frame and pressed outside inputs and dialogs", () => {
  const view = (active: boolean) => (
    <>
      <ZoomPane
        scale={1}
        minScale={0.2}
        maxScale={3}
        onScaleChange={noop}
        width={1000}
        height={800}
        onResize={noop}
        active={active}
      />
      <input aria-label="Field" />
      <div role="dialog">
        <button type="button">Inside</button>
      </div>
    </>
  )
  const { container, rerender, getByRole } = render(view(true))
  const pane = container.querySelector<HTMLElement>('[data-slot="zoom-pane"]')
  if (!pane) throw new Error("zoom pane is missing")
  // Returns data-pan when Space is pressed. Releases before returning.
  const panOnSpace = (target: Element) => {
    fireEvent.keyDown(target, { key: " ", code: "Space" })
    const pan = pane.getAttribute("data-pan")
    fireEvent.keyUp(target, { key: " ", code: "Space" })
    return pan
  }

  expect(panOnSpace(document.body)).toBeNull()
  fireEvent.pointerMove(pane)
  expect(panOnSpace(document.body)).toBe("ready")
  expect(panOnSpace(getByRole("textbox", { name: "Field" }))).toBeNull()
  expect(panOnSpace(getByRole("button", { name: "Inside" }))).toBeNull()
  // Does not grab in a frame in a hidden tab.
  rerender(view(false))
  expect(panOnSpace(document.body)).toBeNull()
  rerender(view(true))
  expect(panOnSpace(document.body)).toBe("ready")
  fireEvent.pointerLeave(pane)
  expect(panOnSpace(document.body)).toBeNull()
})

it("Space does not grab when focus is on a button outside the frame or a modifier is held", () => {
  const { container, getByRole } = render(
    <>
      <ZoomPane
        scale={1}
        minScale={0.2}
        maxScale={3}
        onScaleChange={noop}
        width={1000}
        height={800}
        onResize={noop}
      >
        <button type="button">Row</button>
      </ZoomPane>
      <button type="button">Outside</button>
    </>,
  )
  const pane = container.querySelector<HTMLElement>('[data-slot="zoom-pane"]')
  if (!pane) throw new Error("zoom pane is missing")
  const panOnSpace = (target: Element, modifiers = {}) => {
    const keyDown = fireEvent.keyDown(target, {
      key: " ",
      code: "Space",
      ...modifiers,
    })
    const pan = pane.getAttribute("data-pan")
    fireEvent.keyUp(target, { key: " ", code: "Space" })
    // fireEvent returns false when the default action was stopped.
    return { pan, prevented: !keyDown }
  }
  fireEvent.pointerMove(pane)

  // Buttons outside the frame can be pressed with Space (the default action is not stopped).
  expect(panOnSpace(getByRole("button", { name: "Outside" }))).toEqual({
    pan: null,
    prevented: false,
  })
  // Row buttons inside the frame, and when nothing is focused (body), grab as before.
  expect(panOnSpace(getByRole("button", { name: "Row" })).pan).toBe("ready")
  expect(panOnSpace(document.body).pan).toBe("ready")
  for (const modifiers of [
    { ctrlKey: true },
    { metaKey: true },
    { altKey: true },
  ]) {
    expect(panOnSpace(document.body, modifiers)).toEqual({
      pan: null,
      prevented: false,
    })
  }
})

it("leaving the window while Space can grab drops the armed state, since key release never arrives", () => {
  const { pane } = renderPane()
  fireEvent.pointerMove(pane)
  fireEvent.keyDown(document.body, { key: " ", code: "Space" })
  expect(pane.getAttribute("data-pan")).toBe("ready")
  fireEvent.blur(window)
  expect(pane.getAttribute("data-pan")).toBeNull()
})

it("stops grabbing when the pointer is cancelled mid-grab", () => {
  const { pane } = renderPane()
  fireEvent.pointerDown(pane, { button: 1, pointerId: 1 })
  expect(pane.getAttribute("data-pan")).toBe("dragging")
  fireEvent.pointerCancel(pane, { pointerId: 1 })
  expect(pane.getAttribute("data-pan")).toBeNull()
})

it("does not change the padding even with the caller's style", () => {
  const { container } = render(
    <ZoomPane
      scale={1}
      minScale={0.2}
      maxScale={3}
      onScaleChange={noop}
      width={1000}
      height={800}
      onResize={noop}
      style={{ padding: 0, color: "red" }}
    />,
  )
  const pane = container.firstElementChild as HTMLElement
  expect(pane.style.padding).toBe(`${PADDING}px`)
  expect(pane.style.color).toBe("red")
})
