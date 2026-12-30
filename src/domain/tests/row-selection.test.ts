import { expect, it } from "vitest"
import type { BulkItem } from "@/domain/bulk-change"
import { POD_KIND } from "@/domain/resource"
import {
  extendRows,
  NO_SELECTION,
  type RowSelection,
  toggleRow,
} from "@/domain/row-selection"

const row = (name: string): BulkItem => ({
  kind: POD_KIND,
  namespace: "shop",
  name,
  uid: name,
})
const ROWS = ["a", "b", "c", "d", "e"].map(row)
const names = ({ items }: RowSelection) => [...items.keys()].sort().join("")

it("selects rows one at a time, and unselects on a second time", () => {
  const one = toggleRow(NO_SELECTION, ROWS[1])
  const two = toggleRow(one, ROWS[3])
  expect(names(two)).toBe("bd")
  expect(names(toggleRow(two, ROWS[1]))).toBe("d")
})

it("selects a range from the anchor, unselecting rows left out on shrinking, and extends to the other side", () => {
  const start = toggleRow(NO_SELECTION, ROWS[2])
  const wide = extendRows(start, ROWS, 4)
  expect(names(wide)).toBe("cde")
  expect(names(extendRows(wide, ROWS, 3))).toBe("cd")
  expect(names(extendRows(wide, ROWS, 1))).toBe("bc")
})

it("keeps separately selected rows when the range is reselected", () => {
  const apart = toggleRow(toggleRow(NO_SELECTION, ROWS[0]), ROWS[2])
  const wide = extendRows(apart, ROWS, 4)
  expect(names(extendRows(wide, ROWS, 2))).toBe("ac")
})

it("without an anchor selects only the pressed row, and keys extend from the current row", () => {
  expect(names(extendRows(NO_SELECTION, ROWS, 2))).toBe("c")
  const keyed = extendRows(NO_SELECTION, ROWS, 3, 2)
  expect(names(keyed)).toBe("cd")
  expect(names(extendRows(keyed, ROWS, 4, 3))).toBe("cde")
  // Going back shrinks it, and the anchor row stays.
  expect(names(extendRows(keyed, ROWS, 2, 3))).toBe("c")
})

it("extending by key from an unselected row does not select rows back to a distant anchor", () => {
  const far = toggleRow(NO_SELECTION, ROWS[0])
  expect(names(extendRows(far, ROWS, 4, 3))).toBe("ade")
})

it("after sorting, selects the range in the current order", () => {
  const start = toggleRow(NO_SELECTION, ROWS[0])
  const sorted = [ROWS[4], ROWS[0], ROWS[3], ROWS[2], ROWS[1]]
  expect(names(extendRows(start, sorted, 2))).toBe("ad")
})

it("skips rows that cannot be selected", () => {
  const start = toggleRow(NO_SELECTION, ROWS[0])
  expect(names(extendRows(start, [ROWS[0], null, ROWS[2]], 2))).toBe("ac")
  expect(names(extendRows(NO_SELECTION, [null], 0))).toBe("")
})
