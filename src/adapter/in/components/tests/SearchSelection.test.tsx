import {
  cleanup,
  fireEvent,
  render,
  screen,
  within,
} from "@testing-library/react"
import { afterEach, expect, it, vi } from "vitest"
import { ResourceList } from "@/adapter/in/components/ResourceList"
import { SearchResults } from "@/adapter/in/components/SearchResults"
import { useRowSelection } from "@/adapter/in/hooks/useRowSelection"
import { POD_KIND, RESOURCE_KINDS, type ResourceKind } from "@/domain/resource"

afterEach(cleanup)

const DEPLOYMENT = RESOURCE_KINDS.find(
  ({ kind }) => kind === "Deployment",
) as ResourceKind
const table = (...names: string[]) => ({
  columns: ["Name"],
  rows: names.map((name) => ({
    key: `uid-${name}`,
    name,
    namespace: "shop",
    cells: [name],
  })),
  truncated: false,
})

function Results({
  onSelect,
  steps = null,
}: {
  onSelect: () => void
  steps?: { done: number; total: number } | null
}) {
  const selection = useRowSelection("all")
  return (
    <SearchResults
      groups={[
        { kind: POD_KIND, table: table("pod-0", "pod-1") },
        { kind: DEPLOYMENT, table: table("web", "api") },
      ]}
      hitCount={4}
      loading={steps !== null}
      steps={steps}
      failed={[]}
      truncated={[]}
      rowHeight={40}
      savedColumns={{}}
      onSelect={onSelect}
      onShowNamespace={() => {}}
      onRefresh={() => {}}
      picking={{
        ...selection,
        readOnly: false,
        actions: [],
        itemOf: (kind, row) => ({
          kind,
          namespace: row.namespace,
          name: row.name,
          uid: row.key,
        }),
      }}
    />
  )
}
const rowOf = (name: string) =>
  screen.getByRole("cell", { name }).closest("tr") as HTMLElement
const selected = () =>
  screen
    .getAllByRole("row")
    .filter((row) => row.getAttribute("aria-selected") === "true")
    .map((row) => row.textContent)

it("in results of a search of all kinds, can select across kind tables. A plain click opens details", () => {
  const onSelect = vi.fn()
  render(<Results onSelect={onSelect} />)
  fireEvent.click(rowOf("pod-1"), { ctrlKey: true })
  fireEvent.click(rowOf("web"), { shiftKey: true })
  expect(selected()).toEqual(["Selected pod-1", "Selected web"])
  screen.getByText("2 selected")
  expect(onSelect).not.toHaveBeenCalled()
  fireEvent.click(screen.getByRole("button", { name: "Clear selection" }))
  // Without selected rows, the selection line also disappears (aria-selected goes back to meaning
  // the current focused row).
  expect(screen.queryByText(/selected$/)).toBeNull()
  fireEvent.click(rowOf("api"))
  expect(onSelect).toHaveBeenCalledTimes(1)
})

it("selecting a row does not add a line before the results (rows pressed in succession do not shift)", () => {
  const { rerender } = render(<Results onSelect={() => {}} />)
  const section = screen.getByRole("region", { name: "Search results" })
  const before = [...section.children]
  fireEvent.click(rowOf("pod-1"), { ctrlKey: true })
  expect([...section.children]).toEqual(before)
  // Shown in the heading instead of the count.
  const header = section.querySelector("header") as HTMLElement
  within(header).getByText("1 selected")
  expect(within(header).queryByText("4 matches")).toBeNull()
  within(header).getByRole("heading", { name: "Search results" })
  within(header).getByRole("button", { name: "Refresh" })
  rerender(<Results onSelect={() => {}} steps={{ done: 6, total: 69 }} />)
  within(header).getByText("1 selected")
  within(header).getByText("6 of 69")
})

function List() {
  const selection = useRowSelection("pods")
  return (
    <ResourceList
      title="Pods"
      table={table("pod-0", "pod-1")}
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
      picking={{
        ...selection,
        readOnly: false,
        actions: [],
        itemOf: (row) => ({
          kind: POD_KIND,
          namespace: row.namespace,
          name: row.name,
          uid: row.key,
        }),
      }}
    />
  )
}

it("in a list too, selecting a row does not add a line before the table. Ending selection returns to the count", () => {
  render(<List />)
  const section = screen.getByRole("region", { name: "Pods" })
  const before = [...section.children]
  fireEvent.click(rowOf("pod-1"), { ctrlKey: true })
  expect([...section.children]).toEqual(before)
  const header = section.querySelector("header") as HTMLElement
  within(header).getByText("1 selected")
  // Shift+Tab back from the table reaches the selection actions first.
  const buttons = within(header).getAllByRole("button")
  const clear = within(header).getByRole("button", { name: "Clear selection" })
  expect(buttons[buttons.length - 1]).toBe(clear)
  fireEvent.click(clear)
  within(header).getByText("2 items")
})
