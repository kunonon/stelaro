import { cleanup, render, screen } from "@testing-library/react"
import { afterEach, expect, it, vi } from "vitest"
import type { ExtraColumn } from "@/adapter/in/components/extra-column"
import { ResourceList } from "@/adapter/in/components/ResourceList"
import type { ResourceRow, ResourceTable } from "@/domain/resource"

afterEach(cleanup)

type Props = React.ComponentProps<typeof ResourceList>

const list = (props: Partial<Props> & Pick<Props, "table" | "sort">) => (
  <ResourceList
    title="Pods"
    totalCount={null}
    loading={false}
    error=""
    rowDensity="standard"
    onRowDensityChange={() => {}}
    savedColumns={undefined}
    onColumnsChange={() => {}}
    onSortChange={() => {}}
    onRefresh={() => {}}
    onSelect={() => {}}
    namespaceOf={() => null}
    toneOf={() => null}
    statusOf={() => null}
    onShowNamespace={() => {}}
    onSearchAll={() => {}}
    onClearSearch={() => {}}
    readOnly={false}
    {...props}
  />
)

const row = (name: string, age = "1m"): ResourceRow => ({
  key: `uid-${name}`,
  name,
  namespace: "default",
  cells: [name, age],
})

const tableOf = (rows: ResourceRow[]): ResourceTable => ({
  columns: ["Name", "Age"],
  rows,
  truncated: false,
})

const names = () =>
  screen
    .getAllByRole("row")
    .slice(1)
    .map((found) => found.querySelector("td")?.textContent)

const scoreColumn = (sortValue: ExtraColumn["sortValue"]): ExtraColumn => ({
  name: "Score",
  cell: () => null,
  text: () => "",
  sortValue,
})

it("does not read the cells again to sort on a render unrelated to the order", () => {
  let reads = 0
  const rows = Array.from({ length: 200 }, (_, at) => {
    const made = row(`pod-${String(at).padStart(3, "0")}`)
    // Rows far below the drawn ones, so only sorting would read them.
    if (at < 100) return made
    const { cells } = made
    return Object.defineProperty(made, "cells", {
      get: () => {
        reads += 1
        return cells
      },
    })
  })
  const table = tableOf(rows)
  const sort = { column: "Name", descending: false }
  const { rerender } = render(list({ table, sort }))
  expect(reads).toBeGreaterThan(0)
  reads = 0

  rerender(list({ table, sort: { ...sort }, loading: true }))
  expect(reads).toBe(0)
})

it("does not read the values of an added column again while the same function is passed", () => {
  const sortValue = vi.fn((found: ResourceRow) => found.name)
  const extraColumns = [scoreColumn(sortValue)]
  const table = tableOf([row("b"), row("a")])
  const sort = { column: "Score", descending: false }
  const goneRows = [row("c")]
  const markOf = (found: ResourceRow) =>
    found.name === "c" ? ({ state: "gone" } as const) : null
  const props = { table, sort, extraColumns, goneRows }
  const { rerender } = render(list({ ...props, markOf }))
  expect(sortValue).toHaveBeenCalled()
  sortValue.mockClear()

  // The app passes a new markOf on every render.
  rerender(list({ ...props, markOf: (found) => markOf(found), loading: true }))
  expect(sortValue).not.toHaveBeenCalled()
})

it("updates the order when the ages in the table advance or the direction changes", () => {
  const sort = { column: "Age", descending: false }
  const { rerender } = render(
    list({ table: tableOf([row("a", "50s"), row("b", "55s")]), sort }),
  )
  expect(names()).toEqual(["a", "b"])

  const advanced = tableOf([row("a", "2m"), row("b", "59s")])
  rerender(list({ table: advanced, sort }))
  expect(names()).toEqual(["b", "a"])

  rerender(list({ table: advanced, sort: { ...sort, descending: true } }))
  expect(names()).toEqual(["a", "b"])
})

it("updates the order when an added column passes another function", () => {
  const table = tableOf([row("a"), row("b")])
  const sort = { column: "Score", descending: false }
  const { rerender } = render(
    list({
      table,
      sort,
      extraColumns: [scoreColumn((found) => found.name)],
    }),
  )
  expect(names()).toEqual(["a", "b"])

  rerender(
    list({
      table,
      sort,
      extraColumns: [scoreColumn((found) => (found.name === "a" ? 2 : 1))],
    }),
  )
  expect(names()).toEqual(["b", "a"])
})

it("moves a row last in an added column when it becomes disappeared in the same table", () => {
  const table = tableOf([row("a"), row("b")])
  const sort = { column: "Score", descending: false }
  const extraColumns = [scoreColumn((found) => found.name)]
  const { rerender } = render(list({ table, sort, extraColumns }))
  expect(names()).toEqual(["a", "b"])

  rerender(
    list({
      table,
      sort,
      extraColumns,
      markOf: (found) => (found.name === "a" ? { state: "gone" } : null),
    }),
  )
  expect(names()[0]).toBe("b")
  expect(names()[1]).toMatch(/^a/)
})

it("updates the order when sorting by another column", () => {
  const table = tableOf([row("a", "9m"), row("b", "1m")])
  const { rerender } = render(
    list({ table, sort: { column: "Name", descending: false } }),
  )
  expect(names()).toEqual(["a", "b"])

  rerender(list({ table, sort: { column: "Age", descending: false } }))
  expect(names()).toEqual(["b", "a"])
})

it("inserts a disappeared row into the sorted order when only the disappeared rows change", () => {
  const table = tableOf([row("a"), row("c")])
  const sort = { column: "Name", descending: false }
  const { rerender } = render(list({ table, sort }))
  expect(names()).toEqual(["a", "c"])

  rerender(list({ table, sort, goneRows: [row("b")] }))
  expect(names()).toEqual(["a", "b", "c"])
})
