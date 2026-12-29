import { act, cleanup, fireEvent, render, screen } from "@testing-library/react"
import { afterEach, expect, it, vi } from "vitest"
import { ResourceList } from "@/adapter/in/components/ResourceList"
import type { Sort } from "@/domain/columns"
import type { ResourceTable } from "@/domain/resource"

afterEach(cleanup)

const NOTICE =
  "Only the first 5,000 items were read. Sorting and filtering cover those items only. Narrow with namespace=… or label:key=value to read the rest."

const tableOf = (count: number, truncated = false): ResourceTable => ({
  columns: ["Name"],
  rows: Array.from({ length: count }, (_, at) => ({
    key: `u${at}`,
    name: `pod-${String(at).padStart(4, "0")}`,
    namespace: "default",
    cells: [`pod-${String(at).padStart(4, "0")}`],
  })),
  truncated,
})

function renderList(
  table: ResourceTable,
  {
    sort = null,
    totalCount = null,
    onSelect = () => {},
  }: {
    sort?: Sort | null
    totalCount?: number | null
    onSelect?: (row: ResourceTable["rows"][number]) => void
  } = {},
) {
  render(
    <ResourceList
      title="Pods"
      table={table}
      totalCount={totalCount}
      loading={false}
      error=""
      rowDensity="standard"
      onRowDensityChange={() => {}}
      savedColumns={undefined}
      onColumnsChange={() => {}}
      sort={sort}
      onSortChange={() => {}}
      onRefresh={() => {}}
      onSelect={onSelect}
      namespaceOf={() => null}
      toneOf={() => null}
      statusOf={() => null}
      onShowNamespace={() => {}}
      onSearchAll={() => {}}
      onClearSearch={() => {}}
      readOnly={false}
    />,
  )
}

const dataRows = () => [
  ...document.querySelectorAll("tbody tr[data-row-index]"),
]

it("renders fewer than 100 rows even for a 5,000-row list, and the table conveys the total row count to screen readers", () => {
  renderList(tableOf(5000))
  expect(document.querySelectorAll("tr").length).toBeLessThan(100)
  expect(screen.getByRole("grid").getAttribute("aria-rowcount")).toBe("5001")
  expect(screen.getByText("5,000 items")).toBeTruthy()
})

it("draws the original last row first when sorted in descending order", () => {
  renderList(tableOf(5000), { sort: { column: "Name", descending: true } })
  expect(dataRows()[0].textContent).toBe("pod-4999")
})

it("warns that it covers only what was read, only while sorting or filtering a list cut off at the limit", () => {
  renderList(tableOf(3, true))
  // Not shown if neither sorting nor filtering.
  expect(screen.queryByText(NOTICE)).toBeNull()
  cleanup()

  renderList(tableOf(3, true), { sort: { column: "Name", descending: false } })
  expect(screen.getByText(NOTICE)).toBeTruthy()
  cleanup()

  // Also shown when filtering finds nothing.
  renderList(tableOf(0, true), { totalCount: 5000 })
  expect(screen.getByText(NOTICE)).toBeTruthy()
  cleanup()

  // Not shown on a list that is not cut off, even when sorting.
  renderList(tableOf(3), { sort: { column: "Name", descending: false } })
  expect(screen.queryByText(NOTICE)).toBeNull()
})

it("does not open the row menu when right-clicking on the space left for unrendered rows", async () => {
  renderList(tableOf(5000))
  const spacer = document.querySelector(
    '[data-slot="table-spacer"] td',
  ) as HTMLElement
  expect(spacer).toBeTruthy()

  fireEvent.contextMenu(spacer)
  await act(() => new Promise((resolve) => setTimeout(resolve, 50)))
  expect(screen.queryByRole("menuitem")).toBeNull()

  // Opens on a row.
  fireEvent.contextMenu(screen.getByRole("cell", { name: "pod-0000" }))
  expect(
    await screen.findByRole("menuitem", { name: "Open details" }),
  ).toBeTruthy()
})

it("opens the row and prevents default scrolling when Space is pressed on a row. Does not open with modifier keys", () => {
  const onSelect = vi.fn()
  renderList(tableOf(3), { onSelect })
  const row = screen.getByRole("cell", { name: "pod-0001" }).closest("tr")
  if (!row) throw new Error("no rows")

  expect(fireEvent.keyDown(row, { key: " ", ctrlKey: true })).toBe(true)
  expect(onSelect).not.toHaveBeenCalled()

  // fireEvent returns false when preventDefault was called.
  expect(fireEvent.keyDown(row, { key: " " })).toBe(false)
  expect(onSelect).toHaveBeenCalledTimes(1)
  expect(onSelect.mock.calls[0][0].name).toBe("pod-0001")
  // The table is exposed as a grid.
  expect(screen.getByRole("grid")).toBeTruthy()
})
