import { expect, it } from "vitest"
import { PADDING, scrollFor, wheelFactor } from "@/adapter/in/ui/zoom"

it("returns the scroll amount that keeps the point at the same place in the frame after zooming", () => {
  // (500, 300) of the content is visible at (200, 100) of the frame.
  const anchor = { x: 500, y: 300, left: 200, top: 100 }
  for (const scale of [0.3, 1, 1.5]) {
    const { left, top } = scrollFor(anchor, scale)
    // The point visible at (200, 100) of the frame with that scroll is the original point.
    expect((left + anchor.left - PADDING) / scale).toBeCloseTo(anchor.x)
    expect((top + anchor.top - PADDING) / scale).toBeCloseTo(anchor.y)
  }
})

it("wheel up zooms in and wheel down zooms out, without changing too much per notch", () => {
  expect(wheelFactor(-4, 0)).toBeGreaterThan(1)
  expect(wheelFactor(4, 0)).toBeLessThan(1)
  // A large mouse deltaY is limited to about 10% per event.
  expect(wheelFactor(-120, 0)).toBeCloseTo(Math.exp(0.1))
  expect(wheelFactor(120, 0)).toBeCloseTo(Math.exp(-0.1))
  // When it arrives in units of lines or pages, one unit is treated as 16px (over 10, so it is
  // limited).
  expect(wheelFactor(1, 1)).toBeCloseTo(Math.exp(-0.1))
  expect(wheelFactor(-1, 2)).toBeCloseTo(Math.exp(0.1))
})

it("deltaY events of up to 10px each in succession change the zoom in proportion to the distance", () => {
  // Moving 4px 25 times (100px in total) multiplies by e. The same whether it arrives finely or
  // coarsely.
  const fine = Array.from({ length: 25 }, () => wheelFactor(-4, 0)).reduce(
    (scale, factor) => scale * factor,
    1,
  )
  const coarse = Array.from({ length: 10 }, () => wheelFactor(-10, 0)).reduce(
    (scale, factor) => scale * factor,
    1,
  )
  expect(fine).toBeCloseTo(Math.E)
  expect(coarse).toBeCloseTo(Math.E)
})

it("a deltaY over 10px per event is cut off at 10px", () => {
  // Delivering 30px at once is the same as delivering 10px once.
  expect(wheelFactor(-30, 0)).toBeCloseTo(wheelFactor(-10, 0))
  expect(wheelFactor(30, 0)).toBeCloseTo(wheelFactor(10, 0))
})
