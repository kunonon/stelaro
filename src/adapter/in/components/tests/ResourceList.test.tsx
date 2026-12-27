import { cleanup, fireEvent, render, screen } from "@testing-library/react"
import { afterEach, expect, it, vi } from "vitest"
import type { ExtraColumn } from "@/adapter/in/components/extra-column"
import { ResourceList } from "@/adapter/in/components/ResourceList"
import type { ResourceTable } from "@/domain/resource"

afterEach(cleanup)

// List with 0 rows. The Namespace column is inferred from rows, so it is not in the table.
const EMPTY: ResourceTable = {
  columns: ["Name", "Status"],
  rows: [],
  truncated: false,
}

function renderList(savedColumns: string[], onColumnsChange: () => void) {
  render(
    <ResourceList
      title="Jobs"
      table={EMPTY}
      totalCount={null}
      loading={false}
      error=""
      rowDensity="standard"
      onRowDensityChange={() => {}}
      savedColumns={savedColumns}
      onColumnsChange={onColumnsChange}
      sort={null}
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
    />,
  )
}

it("keeps saved columns missing from the current table at their original positions when changing and saving columns", async () => {
  const onColumnsChange = vi.fn()
  renderList(["Namespace", "Name"], onColumnsChange)

  fireEvent.click(screen.getByRole("button", { name: "Display" }))
  fireEvent.click(await screen.findByRole("checkbox", { name: "Status" }))

  expect(onColumnsChange).toHaveBeenLastCalledWith([
    "Namespace",
    "Name",
    "Status",
  ])
})

it("removes the saved entry when returning to the default columns", async () => {
  const onColumnsChange = vi.fn()
  renderList(["Namespace", "Name"], onColumnsChange)

  fireEvent.click(screen.getByRole("button", { name: "Display" }))
  fireEvent.click(
    await screen.findByRole("button", { name: "Reset to default" }),
  )

  expect(onColumnsChange).toHaveBeenLastCalledWith(null)
})

const podsOf = (count: number): ResourceTable => ({
  columns: ["Name"],
  rows: Array.from({ length: count }, (_, at) => ({
    key: `u${at}`,
    name: `pod-${at}`,
    namespace: "default",
    cells: [`pod-${at}`],
  })),
  truncated: false,
})

function renderPods(
  table: ResourceTable,
  totalCount: number | null,
  {
    onSearchAll = () => {},
    onSelect = () => {},
  }: {
    onSearchAll?: () => void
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
      sort={null}
      onSortChange={() => {}}
      onRefresh={() => {}}
      onSelect={onSelect}
      namespaceOf={() => null}
      toneOf={() => null}
      statusOf={() => null}
      onShowNamespace={() => {}}
      onSearchAll={onSearchAll}
      onClearSearch={() => {}}
      readOnly={false}
    />,
  )
}

it("shows Search all kinds in the body only when filtering yields 0. While there are matches it is shown next to the search box, so not in the list", () => {
  const onSearchAll = vi.fn()
  renderPods(podsOf(2), 5, { onSearchAll })
  expect(screen.getByText("2 of 5 items")).toBeTruthy()
  expect(screen.queryByRole("button", { name: "Search all kinds" })).toBeNull()
  cleanup()

  renderPods(podsOf(0), 5, { onSearchAll })
  fireEvent.click(screen.getByRole("button", { name: "Search all kinds" }))
  expect(onSearchAll).toHaveBeenCalledTimes(1)
})

it("does not open details even if Enter is held down on a row", () => {
  const onSelect = vi.fn()
  renderPods(podsOf(2), null, { onSelect })
  const row = screen.getByRole("cell", { name: "pod-1" }).closest("tr")
  if (!row) throw new Error("no rows")

  fireEvent.keyDown(row, { key: "Enter", repeat: true })
  expect(onSelect).not.toHaveBeenCalled()
  fireEvent.keyDown(row, { key: "Enter" })
  expect(onSelect).toHaveBeenCalledTimes(1)
  expect(onSelect.mock.calls[0][0].name).toBe("pod-1")
})

// Column whose value is the name length. Can produce a row without a value (pod-0) and the
// unreadable period.
const extraColumn = (options: Partial<ExtraColumn> = {}): ExtraColumn => ({
  name: "Score",
  cell: (row) => `score of ${row.name}`,
  text: (row) => `score of ${row.name}`,
  sortValue: (row) => (row.name === "pod-0" ? null : -Number(row.name[4])),
  ...options,
})

function renderExtra(
  table: ResourceTable,
  extraColumns: ExtraColumn[],
  props: Partial<React.ComponentProps<typeof ResourceList>> = {},
) {
  render(
    <ResourceList
      title="Pods"
      table={table}
      totalCount={null}
      loading={false}
      error=""
      rowDensity="standard"
      onRowDensityChange={() => {}}
      savedColumns={undefined}
      onColumnsChange={() => {}}
      extraColumns={extraColumns}
      sort={{ column: "Score", descending: false }}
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
    />,
  )
}
const headers = () =>
  screen.getAllByRole("columnheader").map((header) => header.textContent)
const names = () =>
  screen
    .getAllByRole("row")
    .slice(1)
    .map((row) => row.querySelector("td")?.textContent)

it("sorts an added column by the passed values, putting rows without a value last", () => {
  renderExtra(podsOf(3), [extraColumn()])
  expect(headers()).toEqual(["Name", "Score"])
  expect(names()).toEqual(["pod-2", "pod-1", "pod-0"])
  expect(screen.getByRole("cell", { name: "score of pod-2" })).toBeTruthy()
})

it("does not show an unreadable column, sorts in the original order, and keeps it in the column selection", async () => {
  const onColumnsChange = vi.fn()
  renderExtra(podsOf(3), [extraColumn({ unavailable: true })], {
    onColumnsChange,
  })
  expect(headers()).toEqual(["Name"])
  expect(names()).toEqual(["pod-0", "pod-1", "pod-2"])

  fireEvent.click(screen.getByRole("button", { name: "Display" }))
  const box = await screen.findByRole<HTMLInputElement>("checkbox", {
    name: "Score",
  })
  expect(box.checked).toBe(true)
  fireEvent.click(screen.getByRole("button", { name: "Move Score up" }))
  expect(onColumnsChange).toHaveBeenLastCalledWith(["Score", "Name"])
})

it("shows only the table's column when the table has a column of the same name", () => {
  const table = podsOf(2)
  renderExtra(
    {
      ...table,
      columns: ["Name", "Score"],
      rows: table.rows.map((row, at) => ({
        ...row,
        cells: [row.name, `${9 - at}`],
      })),
    },
    [extraColumn()],
  )
  expect(headers()).toEqual(["Name", "Score"])
  expect(screen.getByRole("cell", { name: "9" })).toBeTruthy()
  expect(names()).toEqual(["pod-1", "pod-0"])
})

it("has only one row as a Tab stop. Notices and added columns do not change this", () => {
  renderExtra(podsOf(3), [extraColumn()], {
    error: "timed out",
    notes: [{ id: "usage", tone: "muted", text: "Usage is unavailable" }],
  })
  const rows = screen.getAllByRole("row").slice(1)
  expect(rows.filter((row) => row.tabIndex === 0)).toHaveLength(1)
  // Notices put the update failure first.
  expect(
    screen.getByText("Usage is unavailable").closest("div")
      ?.previousElementSibling?.textContent,
  ).toBe("Could not refresh Pods: timed out")
})

it("shows that content instead of the table while another view of List is selected", () => {
  renderExtra(podsOf(3), [], {
    view: {
      options: [
        { id: "list", label: "List" },
        { id: "cause", label: "By cause" },
      ],
      value: "cause",
      onChange: () => {},
    },
    children: <p>Grouped by cause</p>,
  })
  expect(screen.getByText("Grouped by cause")).toBeTruthy()
  expect(screen.queryByRole("grid")).toBeNull()
  expect(screen.getByRole("button", { name: "Refresh" })).toBeTruthy()
})

it("shows the button to widen the search in the body in other views of List too when filtering yields 0", () => {
  renderExtra(podsOf(0), [], {
    totalCount: 5,
    view: {
      options: [
        { id: "list", label: "List" },
        { id: "cause", label: "By cause" },
      ],
      value: "cause",
      onChange: () => {},
    },
    children: <p>Grouped by cause</p>,
  })
  expect(screen.getByText("No matches in Pods")).toBeTruthy()
  expect(screen.getByRole("button", { name: "Search all kinds" })).toBeTruthy()
  expect(screen.getByRole("button", { name: "Show all Pods" })).toBeTruthy()
  expect(screen.queryByText("Grouped by cause")).toBeNull()
})

it("returns opened notices to 2 lines when the kind is switched", () => {
  const list = (title: string) => (
    <ResourceList
      title={title}
      table={podsOf(1)}
      totalCount={null}
      loading={false}
      error=""
      rowDensity="standard"
      onRowDensityChange={() => {}}
      savedColumns={undefined}
      onColumnsChange={() => {}}
      notes={["first", "second", "third"].map((text) => ({
        id: text,
        tone: "muted",
        text,
      }))}
      sort={null}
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
    />
  )
  const { rerender } = render(list("Pods"))
  fireEvent.click(screen.getByRole("button", { name: "1 more note" }))
  expect(screen.getByText("third")).toBeTruthy()
  rerender(list("Jobs"))
  expect(screen.queryByText("third")).toBeNull()
})
