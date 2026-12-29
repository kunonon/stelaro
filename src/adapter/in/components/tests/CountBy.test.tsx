import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react"
import type { ComponentProps } from "react"
import { afterEach, expect, it, vi } from "vitest"
import { ResourceList } from "@/adapter/in/components/ResourceList"
import type { ResourceTable } from "@/domain/resource"
import { parseQuery } from "@/domain/search-query"

afterEach(cleanup)

const TABLE: ResourceTable = {
  columns: ["Name", "Status"],
  wideColumns: ["Node"],
  rows: ["n1", "n1", "n2", "n1", "<none>", 'a"b', 'a"b', ""].map(
    (node, at) => ({
      key: String(at),
      name: `p-${at}`,
      namespace: "shop",
      cells: [`p-${at}`, "Running"],
      wideCells: [node],
    }),
  ),
  truncated: false,
}

const list = (props: Partial<ComponentProps<typeof ResourceList>>) => (
  <ResourceList
    title="Pods"
    table={TABLE}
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

async function choose(menu: string, item: string) {
  fireEvent.click(screen.getByRole("button", { name: menu }))
  fireEvent.click(await screen.findByRole("menuitem", { name: item }))
  await waitFor(() => expect(screen.queryByRole("menu")).toBeNull())
  await act(async () => {})
}

it("opens the bar from Count by… under ⋯, lists counts per value in descending order once a column is chosen, and adds the pressed value to the conditions", async () => {
  const onNarrowBy = vi.fn()
  const { rerender } = render(list({ onNarrowBy }))
  await choose("More", "Count by…")
  const band = screen.getByRole("region", { name: "Count by" })
  const select = within(band).getByRole("combobox", { name: "Count by" })
  // Once opened, move focus to the bar.
  expect(document.activeElement).toBe(select)
  expect(
    within(select)
      .getAllByRole("option")
      .map(({ textContent }) => textContent),
  ).toEqual(["Status"])

  // A column that became unselectable because of the filtered result stays selected.
  rerender(
    list({ onNarrowBy, table: { ...TABLE, rows: TABLE.rows.slice(0, 1) } }),
  )
  fireEvent.click(
    within(band).getByRole("button", { name: "Show Status Running, 1" }),
  )
  expect(onNarrowBy).toHaveBeenCalledWith("status", "Running")

  fireEvent.click(within(band).getByRole("button", { name: "Close Count by" }))
  expect(screen.queryByRole("region", { name: "Count by" })).toBeNull()
  expect(document.activeElement).toBe(
    screen.getByRole("region", { name: "Pods" }),
  )
})

it("can also be opened from the column heading menu, renders values that cannot be written in a search as non-pressable text, and adds the counted range on a cut-off list", async () => {
  // There are 5 kinds of Node values, so double the rows to make it selectable.
  const rows = TABLE.rows.flatMap((row) => [
    row,
    { ...row, key: `${row.key}-2` },
  ])
  const onNarrowBy = vi.fn()
  render(
    list({
      onNarrowBy,
      table: { ...TABLE, rows, truncated: true },
      savedColumns: ["Name", "Node"],
    }),
  )
  // The button name does not mix into the heading name.
  screen.getByRole("columnheader", { name: "Node" })
  await choose("Node column", "Count by Node")
  const band = screen.getByRole("region", { name: "Count by" })
  expect(
    within(band)
      .getAllByRole("listitem")
      .map(({ textContent }) => textContent),
  ).toEqual(["n16", 'a"b 4', "(empty) 2", "<none>2", "n22"])
  // The counted range is placed outside the scrolling list of values.
  within(band).getByText("Counted in the first 5,000 items")
  expect(
    within(band)
      .getAllByRole("button")
      .map((button) => button.getAttribute("aria-label")),
  ).toEqual([
    "Show Node n1, 6",
    "Show Node <none>, 2",
    "Show Node n2, 2",
    "Close Count by",
  ])
})

it("does not reopen the bar when going back and forth between kinds or views, and does not steal focus when redrawn by a re-read", async () => {
  const onNarrowBy = vi.fn()
  const band = () => screen.queryByRole("region", { name: "Count by" })
  const { rerender } = render(list({ onNarrowBy }))
  await choose("More", "Count by…")
  const other = screen.getByRole("button", { name: "Refresh" })
  other.focus()
  // There is no table while re-reading after changing the scope.
  rerender(list({ onNarrowBy, table: null }))
  expect(band()).toBeNull()
  rerender(list({ onNarrowBy }))
  expect(band()).not.toBeNull()
  expect(document.activeElement).toBe(other)

  rerender(list({ onNarrowBy, title: "Services" }))
  rerender(list({ onNarrowBy }))
  expect(band()).toBeNull()
  expect(document.activeElement).toBe(other)

  await choose("More", "Count by…")
  expect(band()).not.toBeNull()
  const view = (value: string) => ({
    value,
    options: [
      { id: "list", label: "List" },
      { id: "cause", label: "By cause" },
    ],
    onChange: () => {},
  })
  rerender(list({ onNarrowBy, view: view("cause") }))
  rerender(list({ onNarrowBy, view: view("list") }))
  expect(band()).toBeNull()
})

it("explains in the notice how to search the rest when the trailing condition is unfinished, and keeps the widen button even with 0 results", () => {
  const props = { totalCount: 8, unfinished: true }
  const { rerender } = render(
    list({ ...props, table: { ...TABLE, truncated: true } }),
  )
  screen.getByText(/^Only the first 5,000 .*Press Enter or add a space/)
  rerender(list({ ...props, table: { ...TABLE, rows: [], truncated: true } }))
  screen.getByText(/^No matches in the first 5,000 items\. Press Enter/)
  screen.getByRole("button", { name: "Search all kinds" })
  screen.getByRole("button", { name: "Show all Pods" })
})

it("shows a named hidden column only during the search, without changing the values in the column picker", () => {
  const onColumnsChange = vi.fn()
  const heads = () =>
    screen.getAllByRole("columnheader").map(({ textContent }) => textContent)
  const { rerender } = render(list({ onColumnsChange }))
  expect(heads()).toEqual(["Name", "Status"])
  const query = parseQuery("node=n1", ["Node"])
  rerender(list({ onColumnsChange, query }))
  expect(heads()).toEqual(["Name", "Node", "Status"])
  fireEvent.click(screen.getByRole("button", { name: "Display" }))
  expect(
    screen.getByRole<HTMLInputElement>("checkbox", { name: "Node" }).checked,
  ).toBe(false)
  rerender(list({ onColumnsChange }))
  expect(heads()).toEqual(["Name", "Status"])
  expect(onColumnsChange).not.toHaveBeenCalled()
})

it("does not write the count as 2 of 2 on a list that read everything by passing the conditions to the API server", () => {
  const table = { ...TABLE, rows: TABLE.rows.slice(0, 2) }
  const { rerender } = render(list({ table, totalCount: 2, served: true }))
  screen.getByText("2 items")
  rerender(list({ table, totalCount: 60, served: true }))
  screen.getByText("2 of 60 items")
  rerender(
    list({ table: { ...table, truncated: true }, totalCount: 2, served: true }),
  )
  screen.getByText("2 of the first 2 items")
})
