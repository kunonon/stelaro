import { cleanup, fireEvent, render, screen } from "@testing-library/react"
import type { ComponentProps } from "react"
import { afterEach, expect, it, vi } from "vitest"
import { ResourceList } from "@/adapter/in/components/ResourceList"
import type { ResourceTable } from "@/domain/resource"

afterEach(cleanup)

const TABLE: ResourceTable = {
  columns: ["Name"],
  rows: [{ key: "1", name: "web", namespace: "a", cells: ["web"] }],
  truncated: false,
}

const list = (props: Partial<ComponentProps<typeof ResourceList>>) => (
  <ResourceList
    title="Pods"
    table={null}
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

it("shows the API server's reason and a name field on a rejected list, keeps the field while opening and reading, and does not lose focus when it arrives", () => {
  const onOpen = vi.fn()
  const hint = "You may still have access to a single namespace."
  const { rerender } = render(
    list({
      error: "pods is forbidden",
      refused: true,
      namespacePrompt: { hint, onOpen },
    }),
  )
  expect(screen.getByRole("alert").textContent).toBe("Pods is forbidden")
  screen.getByText("Not retried automatically. Use Refresh to try again.")
  screen.getByText(hint)
  const input = screen.getByRole("textbox", { name: "Namespace name" })
  input.focus()
  fireEvent.submit(input)
  expect(onOpen).not.toHaveBeenCalled()
  fireEvent.change(input, { target: { value: " team-a " } })
  fireEvent.submit(input)
  expect(onOpen).toHaveBeenCalledWith("team-a")

  // While reading.
  rerender(
    list({
      loading: true,
      refused: true,
      namespacePrompt: { hint, onOpen },
    }),
  )
  expect(document.activeElement).toBe(input)
  // If rejected again, name it and keep the field.
  const refused = "Not allowed to list Pods in team-a."
  rerender(
    list({
      error: "pods is forbidden",
      refused: true,
      namespacePrompt: { hint: refused, onOpen },
    }),
  )
  screen.getByText(refused)
  expect(document.activeElement).toBe(input)
  // Once it arrives, the field disappears and the list receives focus.
  rerender(list({ table: TABLE }))
  expect(document.activeElement).toBe(
    screen.getByRole("region", { name: "Pods" }),
  )
})

it("shows Search all items on a list cut off at the limit only while filtering, not when only sorting", () => {
  const onSearchAllItems = vi.fn()
  const table = { ...TABLE, truncated: true }
  const { rerender } = render(
    list({
      table,
      onSearchAllItems,
      sort: { column: "Name", descending: false },
    }),
  )
  screen.getByText(/Only the first 5,000 items were read\..*Narrow with/)
  expect(screen.queryByRole("button", { name: "Search all items" })).toBeNull()

  rerender(list({ table, onSearchAllItems, totalCount: 5000 }))
  fireEvent.click(screen.getByRole("button", { name: "Search all items" }))
  expect(onSearchAllItems).toHaveBeenCalledTimes(1)

  // In a list that read several namespaces, show the names of the cut namespaces even when not
  // filtering.
  rerender(list({ table, limit: { cappedIn: ["b"], narrowed: true } }))
  const note = screen.getByText(/Only the first 5,000 items were read in b\./)
  expect(note.textContent).not.toContain("Narrow with")
})

it("adds that it is not re-read automatically when it was rejected and cannot be updated", () => {
  render(list({ table: TABLE, error: "pods is forbidden", refused: true }))
  screen.getByText(
    "Could not refresh Pods: pods is forbidden. Not retried automatically. Use Refresh to try again.",
  )
})
