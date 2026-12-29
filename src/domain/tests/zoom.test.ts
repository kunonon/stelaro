import { expect, it } from "vitest"
import { appliedZoom, nextZoom, ZOOM_LEVELS } from "@/domain/zoom"

it("moves to the neighboring level, stops at the ends, and from in-between values goes to the nearer option", () => {
  expect(nextZoom(100, 1)).toBe(110)
  expect(nextZoom(100, -1)).toBe(90)
  expect(nextZoom(150, 1)).toBe(150)
  expect(nextZoom(80, -1)).toBe(80)
  expect(nextZoom(137, 1)).toBe(150)
  expect(nextZoom(137, -1)).toBe(125)
  // From a value that cannot be applied, move based on the applied value.
  expect(nextZoom(500, -1)).toBe(125)
  expect(nextZoom(25, 1)).toBe(90)
})

it("keeps the applied zoom within the options' range", () => {
  expect(appliedZoom(25)).toBe(ZOOM_LEVELS[0])
  expect(appliedZoom(137)).toBe(137)
  expect(appliedZoom(500)).toBe(ZOOM_LEVELS[ZOOM_LEVELS.length - 1])
})
