import { expect, it } from "vitest"
import { ceilQuantity, isSameQuantity, parseQuantity } from "@/domain/quantity"

it.each([
  ["1", "1000m"],
  ["0.7", "700m"],
  [1, "1"],
  ["1Gi", "1024Mi"],
  ["1e3", "1k"],
  ["1E", "1000P"],
  ["100n", "0.1u"],
  ["0", "0m"],
])("%s and %s are the same quantity", (a, b) => {
  expect(isSameQuantity(a, b)).toBe(true)
})

it.each([
  ["1", "1001m"],
  ["1G", "1Gi"],
  ["1", "1.27.1"],
  ["", ""],
  [".", "."],
  [undefined, undefined],
  ["1e999", "1e999"],
])("%s and %s differ or cannot be read as quantities", (a, b) => {
  expect(isSameQuantity(a, b)).toBe(false)
})

it.each([
  ["250m", 0.25],
  ["404196n", 0.000404196],
  ["2", 2],
  ["0.5", 0.5],
  ["904Ki", 904 * 1024],
  ["1.5Gi", 1.5 * 1024 ** 3],
  ["1e3", 1000],
  ["12E-1", 1.2],
  ["1E", 1e18],
  ["5k", 5000],
  [3, 3],
])("turns %s into a number", (text, value) => {
  expect(parseQuantity(text)).toBeCloseTo(value, 9)
})

it.each(["", "abc", "1Xi", "1constructor", "Mi", null, {}])(
  "turns non-quantity %s into null",
  (text) => {
    expect(parseQuantity(text)).toBeNull()
  },
)

it("multiplies a quantity by a factor and rounds up to an integer without adding 1 from floating-point error", () => {
  expect(ceilQuantity("0.29", 1000)).toBe(290)
  expect(ceilQuantity("250m", 1000)).toBe(250)
  expect(ceilQuantity("1500n", 1000)).toBe(1)
  expect(ceilQuantity("1Gi")).toBe(1024 ** 3)
  expect(ceilQuantity("1500m")).toBe(2)
  expect(ceilQuantity("0")).toBe(0)
  expect(ceilQuantity("many")).toBeNull()
  expect(ceilQuantity(undefined)).toBeNull()
})
