import { expect, it } from "vitest"
import {
  ROW_DENSITY_LABELS,
  rowHeight,
} from "@/adapter/in/components/row-density"
import { ROW_DENSITIES } from "@/domain/resource"

// A value that affects the look of the UI, so change it only on purpose
it("rowHeight returns the height (px) per density", () => {
  expect(rowHeight("comfortable")).toBe(40)
  expect(rowHeight("standard")).toBe(32)
  expect(rowHeight("compact")).toBe(22)
})

it("every storable value has a UI name and a height", () => {
  for (const density of ROW_DENSITIES) {
    expect(ROW_DENSITY_LABELS[density]).toMatch(/\S/)
    expect(rowHeight(density)).toBeGreaterThan(0)
  }
  expect(Object.keys(ROW_DENSITY_LABELS)).toEqual([...ROW_DENSITIES])
})
