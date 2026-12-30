import { expect, it } from "vitest"
import { nextMatch, rowAt, survivor } from "@/adapter/in/components/log-scroll"

const rows = [10, 20, 5].map((offsetHeight, at) => ({
  offsetTop: [0, 10, 30][at],
  offsetHeight,
}))
const keyed = (...keys: number[]) => keys.map((key) => ({ key }))

it("rowAt returns the first row whose bottom edge exceeds y, or the last row if none does", () => {
  expect(rowAt(rows, 0)).toBe(0)
  expect(rowAt(rows, 9)).toBe(0)
  expect(rowAt(rows, 10)).toBe(1)
  expect(rowAt(rows, 34)).toBe(2)
  expect(rowAt(rows, 100)).toBe(2)
  expect(rowAt([], 0)).toBe(-1)
})

it("the first move goes to the nearest match at or above the visible bottom edge, regardless of direction", () => {
  for (const step of [1, -1] as const) {
    expect(nextMatch([2, 5, 9], -1, step, 7)).toBe(5)
    expect(nextMatch([2, 5, 9], -1, step, 5)).toBe(5)
    // If there is none above, the nearest match below
    expect(nextMatch([5, 9], -1, step, 3)).toBe(5)
    expect(nextMatch([], -1, step, 3)).toBeNull()
  }
})

it("moves to the adjacent match from the current line and wraps to the other end at an end", () => {
  expect(nextMatch([2, 5, 9], 5, 1, 0)).toBe(9)
  expect(nextMatch([2, 5, 9], 5, -1, 0)).toBe(2)
  expect(nextMatch([2, 5, 9], 9, 1, 0)).toBe(2)
  expect(nextMatch([2, 5, 9], 2, -1, 0)).toBe(9)
  expect(nextMatch([2], 2, 1, 0)).toBe(2)
  // Also moves from a non-matching line reached via a bar or divider to the next and previous of
  // that line
  expect(nextMatch([2, 5, 9], 6, 1, 6)).toBe(9)
  expect(nextMatch([2, 5, 9], 6, -1, 6)).toBe(5)
  expect(nextMatch([2, 5, 9], 10, 1, 10)).toBe(2)
  expect(nextMatch([2, 5, 9], 0, -1, 0)).toBe(9)
})

it("when the anchor line disappears, uses the first remaining line after it, or else the nearest one before it", () => {
  expect(survivor(keyed(1, 2, 3), keyed(2, 3, 4), 2)).toBe(2)
  expect(survivor(keyed(1, 2, 3, 4), keyed(4, 5), 2)).toBe(4)
  expect(survivor(keyed(1, 2, 3, 4), keyed(1, 2), 4)).toBe(2)
  expect(survivor(keyed(1, 2), keyed(8, 9), 1)).toBeNull()
  // A line not in the original order has no determinable neighbor
  expect(survivor(keyed(1, 2), keyed(2), 7)).toBeNull()
})
