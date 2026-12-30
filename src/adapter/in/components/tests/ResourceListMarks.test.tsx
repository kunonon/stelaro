import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react"
import { afterEach, expect, it, vi } from "vitest"
import type { ExtraColumn } from "@/adapter/in/components/extra-column"
import { ResourceList } from "@/adapter/in/components/ResourceList"
import type { RowMark } from "@/adapter/in/components/row-mark"
import type { ResourceRow, ResourceTable } from "@/domain/resource"

afterEach(cleanup)

const row = (name: string, status: string): ResourceRow => ({
  key: name,
  name,
  namespace: "app",
  cells: [name, status],
  wideCells: ["v2"],
})
const table: ResourceTable = {
  columns: ["Name", "Status"],
  wideColumns: ["Images"],
  rows: [row("a", "Error"), row("c", "Running")],
  truncated: false,
}
// A column looked up by name, like usage.
const cpu: ExtraColumn = {
  name: "CPU",
  cell: (row) => `cpu of ${row.name}`,
  text: (row) => `cpu of ${row.name}`,
  sortValue: (row) => row.name,
}

function renderList(marks: Record<string, RowMark>, sorted = false) {
  const onSelect = vi.fn()
  render(
    <ResourceList
      title="Pods"
      table={table}
      goneRows={[row("b", "Terminating")]}
      markOf={({ key }) => marks[key] ?? null}
      extraColumns={[cpu]}
      totalCount={null}
      loading={false}
      error=""
      rowDensity="standard"
      onRowDensityChange={() => {}}
      savedColumns={undefined}
      onColumnsChange={() => {}}
      sort={sorted ? { column: "CPU", descending: false } : null}
      onSortChange={() => {}}
      onRefresh={() => {}}
      onSelect={onSelect}
      namespaceOf={(row) => row.namespace}
      toneOf={() => "danger"}
      statusOf={(row) => row.cells[1]}
      onShowNamespace={() => {}}
      onSearchAll={() => {}}
      onClearSearch={() => {}}
      readOnly={false}
    />,
  )
  return { onSelect }
}

const cells = () =>
  screen
    .getAllByRole("row")
    .slice(1)
    .map((row) =>
      within(row)
        .getAllByRole("cell")
        .map((cell) => cell.textContent),
    )

it("shows a disappeared row at its position, does not count it, and gives it neither color nor values looked up by name. The menu only opens it", async () => {
  const { onSelect } = renderList({ b: { state: "gone" } })
  expect(cells()).toEqual([
    ["a", "Error", "cpu of a"],
    ["b gone", "Terminating", ""],
    ["c", "Running", "cpu of c"],
  ])
  expect(screen.getByText("2 items")).toBeTruthy()
  const gone = screen.getByRole("row", { name: /^b gone/ })
  expect(gone.dataset.tone).toBeUndefined()
  fireEvent.click(gone)
  expect(onSelect.mock.calls[0][0].name).toBe("b")

  fireEvent.contextMenu(gone)
  await screen.findByRole("menuitem", { name: /^Open details/ })
  expect(screen.queryByRole("menuitem", { name: /Show resources/ })).toBeNull()
})

it("puts disappeared rows last when sorting by an added column", () => {
  renderList({ b: { state: "gone" } }, true)
  expect(cells().map(([name]) => name)).toEqual(["a", "c", "b gone"])
})

it("adds the previous value to changed cells, and writes the column name on rows where only a column not shown changed", () => {
  renderList({
    a: {
      state: "changed",
      before: new Map([
        ["Status", "Running"],
        ["Images", "v1"],
      ]),
    },
    b: { state: "gone" },
    c: { state: "changed", before: new Map([["Images", "v1"]]) },
  })
  expect(cells()[0].slice(0, 2)).toEqual(["a changed", "Error was Running"])
  expect(cells()[2].slice(0, 2)).toEqual(["c changed: Images", "Running"])
  expect(screen.getByTitle("Images was v1")).toBeTruthy()
})

it("excludes disappeared rows from row tab keys, the copied table, and the previous/next order. The menu only opens and copies the name", async () => {
  const write = vi.fn(async (_text: string) => {})
  const onSelect = vi.fn()
  render(
    <ResourceList
      title="Pods"
      table={table}
      goneRows={[row("b", "Terminating")]}
      markOf={({ key }) =>
        key === "b" ? { state: "gone", time: "2026-12-06T00:00:00Z" } : null
      }
      totalCount={null}
      loading={false}
      error=""
      rowDensity="standard"
      onRowDensityChange={() => {}}
      savedColumns={undefined}
      onColumnsChange={() => {}}
      sort={null}
      onSortChange={() => {}}
      onRefresh={() => {}}
      onSelect={onSelect}
      rowTabs={["yaml"]}
      copy={{
        write,
        referenceOf: () => "reference",
        context: "dev",
        search: "kind=Pod",
        readAt: null,
      }}
      namespaceOf={(row) => row.namespace}
      toneOf={() => null}
      statusOf={(row) => row.cells[1]}
      onShowNamespace={() => {}}
      onSearchAll={() => {}}
      onClearSearch={() => {}}
      readOnly={false}
    />,
  )
  const rowOf = (name: string | RegExp) =>
    screen.getByRole("cell", { name }).closest("tr") as HTMLElement

  fireEvent.keyDown(rowOf(/^b/), { key: "y" })
  expect(onSelect).not.toHaveBeenCalled()
  fireEvent.keyDown(rowOf("c"), { key: "y" })
  expect(onSelect.mock.calls[0][1].tab).toBe("yaml")
  expect(
    onSelect.mock.calls[0][1].order.map(({ name }: ResourceRow) => name),
  ).toEqual(["a", "c"])

  fireEvent.contextMenu(screen.getByRole("cell", { name: /^b/ }))
  expect(
    within(await screen.findByRole("menu"))
      .getAllByRole("menuitem")
      .map((item) => item.textContent),
  ).toEqual(["Open details", "Copy name"])
  fireEvent.keyDown(screen.getByRole("menu"), { key: "Escape" })

  const more = screen.getByRole("button", { name: "More" })
  fireEvent.click(more)
  fireEvent.click(
    await screen.findByRole("menuitem", {
      name: "Copy table as TSV (2 rows)",
    }),
  )
  await waitFor(() =>
    expect(write).toHaveBeenCalledWith("Name\tStatus\na\tError\nc\tRunning"),
  )
})
