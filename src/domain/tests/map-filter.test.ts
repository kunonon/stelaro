import { expect, it } from "vitest"
import {
  type MapFilter,
  menuFilters,
  NO_MAP_FILTER,
  narrowedBy,
  withoutFilter,
  withoutMenuFilters,
} from "@/domain/map-filter"

it("lists only the active menu filters, and one can be removed", () => {
  const filter: MapFilter = { text: "web", problemsOnly: true }
  // Text and Problems only have dedicated controls that show their state, so they are not listed.
  expect(menuFilters(filter)).toEqual([])
  const known = [
    {
      id: "text" as const,
      label: ({ text }: MapFilter) => (text ? `Name: ${text}` : null),
    },
  ]
  expect(menuFilters(filter, known)).toEqual([
    { id: "text", label: "Name: web" },
  ])
  expect(menuFilters(NO_MAP_FILTER, known)).toEqual([])
  expect(withoutFilter(filter, "text")).toEqual({
    text: "",
    problemsOnly: true,
  })
})

it("keeps the text and Problems only even when all menu filters are removed", () => {
  const filter: MapFilter = { text: "web", problemsOnly: true }
  expect(withoutMenuFilters(filter)).toEqual(filter)
})

it("filtering by a shared cause also turns on Problems only, restoring the previous state when removed or the scope changes", () => {
  for (const problemsOnly of [true, false]) {
    const first = narrowedBy({ text: "web", problemsOnly }, "node", "node-1")
    // Even when filtering by another row afterwards, the state before the first filtering is
    // remembered.
    const second = narrowedBy(first, "cause", "Cannot pull image")
    expect(second).toMatchObject({ text: "", problemsOnly: true })
    expect(second.node).toBeUndefined()
    const before = { text: "", problemsOnly }
    expect(withoutFilter(second, "cause")).toEqual(before)
    expect(withoutMenuFilters(second)).toEqual(before)
  }
})
