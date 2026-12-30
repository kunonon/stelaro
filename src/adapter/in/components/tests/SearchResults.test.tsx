import {
  cleanup,
  fireEvent,
  render,
  screen,
  within,
} from "@testing-library/react"
import { afterEach, expect, it, vi } from "vitest"
import { SearchResults } from "@/adapter/in/components/SearchResults"
import type { SearchFailure } from "@/domain/namespace-scope"
import {
  POD_KIND,
  type ResourceTable,
  type SearchGroup,
} from "@/domain/resource"

afterEach(cleanup)

const tableOf = (count: number): ResourceTable => ({
  columns: ["Name"],
  rows: Array.from({ length: count }, (_, at) => ({
    key: `u${at}`,
    name: `web-${at}`,
    namespace: null,
    cells: [`web-${at}`],
  })),
  truncated: false,
})

it("counts all found rows in the count, without saying only the first ones are shown", () => {
  const groups: SearchGroup[] = [{ kind: POD_KIND, table: tableOf(600) }]
  render(
    <SearchResults
      groups={groups}
      hitCount={600}
      loading={false}
      failed={[]}
      truncated={[]}
      rowHeight={40}
      savedColumns={{}}
      onSelect={() => {}}
      onShowNamespace={() => {}}
      onRefresh={() => {}}
    />,
  )
  expect(screen.getByText("600 matches")).toBeTruthy()
  expect(screen.queryByText(/first \d+ of \d+ matches/)).toBeNull()
  // The kind table has the total row count, and the heading count is also the full count.
  const pods = screen.getByRole("grid", { name: "Pods" })
  expect(pods.getAttribute("aria-rowcount")).toBe("601")
  const section = pods.closest("section") as HTMLElement
  expect(within(section).getByRole("heading").textContent).toBe("Pods600")
  // The kind name is given only to the table. Giving it to the wrapper too would read a region and
  // a grid of the same name twice.
  expect(screen.queryByRole("region", { name: "Pods" })).toBeNull()
})

it("shows the notice when the searched kinds are not all of the cluster's kinds, and not otherwise", () => {
  const props = {
    groups: [] as SearchGroup[],
    hitCount: 0,
    loading: false,
    failed: [],
    truncated: [],
    rowHeight: 40,
    savedColumns: {},
    onSelect: () => {},
    onShowNamespace: () => {},
    onRefresh: () => {},
  }
  const note =
    "Still checking the cluster for other kinds. Only the built-in kinds were searched so far."
  const { rerender } = render(<SearchResults {...props} kindsNote={note} />)
  expect(screen.getByText(note)).toBeTruthy()

  rerender(<SearchResults {...props} kindsNote={null} />)
  expect(screen.queryByText(note)).toBeNull()
  expect(screen.getByText("No matches")).toBeTruthy()
})

it("shows up to 2 lines of notices in the order unread, missing kinds, limit, and collapses the rest", () => {
  render(
    <SearchResults
      groups={[{ kind: POD_KIND, table: tableOf(1) }]}
      hitCount={1}
      loading={false}
      failed={[{ kind: "Jobs", reason: "forbidden", refused: false }]}
      kindsNote="Only the built-in kinds were searched."
      truncated={[{ kind: "Pods" }]}
      rowHeight={40}
      savedColumns={{}}
      onSelect={() => {}}
      onShowNamespace={() => {}}
      onRefresh={() => {}}
    />,
  )
  expect(screen.getByRole("alert").textContent).toBe(
    "Could not search: Jobs (forbidden)",
  )
  expect(
    screen.getByText("Only the built-in kinds were searched."),
  ).toBeTruthy()
  expect(screen.queryByText(/Only the first items/)).toBeNull()
  fireEvent.click(screen.getByRole("button", { name: "1 more note" }))
  expect(screen.getByText(/Only the first items/).textContent).toBe(
    "Only the first items of these kinds were searched: Pods (first 5,000). Narrow the search with namespace=… or label:key=value to cover the rest.",
  )
})

it("does not open details even if Enter is held down on a row", () => {
  const onSelect = vi.fn()
  render(
    <SearchResults
      groups={[{ kind: POD_KIND, table: tableOf(2) }]}
      hitCount={2}
      loading={false}
      failed={[]}
      truncated={[]}
      rowHeight={40}
      savedColumns={{}}
      onSelect={onSelect}
      onShowNamespace={() => {}}
      onRefresh={() => {}}
    />,
  )
  const row = screen.getByRole("cell", { name: "web-1" }).closest("tr")
  if (!row) throw new Error("no rows")

  fireEvent.keyDown(row, { key: "Enter", repeat: true })
  expect(onSelect).not.toHaveBeenCalled()
  fireEvent.keyDown(row, { key: "Enter" })
  expect(onSelect).toHaveBeenCalledTimes(1)
  expect(onSelect.mock.calls[0][1].name).toBe("web-1")
})

it("shows above the results that it is not re-read because of too many requests, and the field to open a namespace", () => {
  const onOpen = vi.fn()
  render(
    <SearchResults
      groups={[]}
      hitCount={0}
      loading={false}
      failed={[{ kind: "Pods", reason: "forbidden", refused: true }]}
      truncated={[]}
      manual
      namespacePrompt={{ hint: "Pick one.", onOpen }}
      rowHeight={32}
      savedColumns={{}}
      onSelect={() => {}}
      onShowNamespace={() => {}}
      onRefresh={() => {}}
    />,
  )
  screen.getByText("Not refreshed automatically. Use Refresh.")
  screen.getByText("Pick one.")
  const input = screen.getByRole("textbox", { name: "Namespace name" })
  fireEvent.change(input, { target: { value: "team-a" } })
  fireEvent.submit(input)
  expect(onOpen).toHaveBeenCalledWith("team-a")
})

it("shows only the count of kinds not searchable for lack of permission on one line, with names and reasons on opening. Other failures are shown per reason", () => {
  const kinds = ["Secrets", "Jobs", "Leases", "Gateways"]
  const failed: SearchFailure[] = [
    ...kinds.map((kind) => ({
      kind,
      reason: `${kind} is forbidden`,
      refused: true,
    })),
    { kind: "Pods", namespace: "b", reason: "timed out", refused: false },
  ]
  const view = (failures: SearchFailure[]) => (
    <SearchResults
      groups={[]}
      hitCount={0}
      loading={false}
      failed={failures}
      truncated={[]}
      manual={false}
      rowHeight={32}
      savedColumns={{}}
      onSelect={() => {}}
      onShowNamespace={() => {}}
      onRefresh={() => {}}
    />
  )
  const { rerender } = render(view(failed))
  expect(screen.getByRole("alert").textContent).toBe(
    "Could not search: Pods in b (timed out)",
  )
  const toggle = screen.getByRole("button", {
    name: "Not allowed to list 4 kinds.",
  })
  expect(screen.queryByText(/Leases is forbidden/)).toBeNull()
  fireEvent.click(toggle)
  expect(
    within(screen.getByRole("list", { name: "Kinds that could not be listed" }))
      .getAllByRole("listitem")
      .map((item) => item.textContent),
  ).toEqual(kinds.map((kind) => `${kind}: ${kind} is forbidden`))
  expect(screen.queryByText(/No matches|No resources/)).toBeNull()

  // If few, show the names.
  rerender(view([{ ...failed[0], namespace: "b" }]))
  screen.getByRole("button", { name: "Not allowed to list Secrets in b." })
})

it("adds the time it was read to kinds shown with previously read results kept", () => {
  const keptFrom = new Date(2026, 11, 6, 14, 3).getTime()
  render(
    <SearchResults
      groups={[{ kind: POD_KIND, table: tableOf(1) }]}
      hitCount={1}
      loading={false}
      failed={[
        { kind: "Pods", reason: "timed out", refused: false, keptFrom },
        { kind: "Secrets", reason: "no", refused: true, keptFrom },
      ]}
      truncated={[]}
      age="4 min old"
      rowHeight={40}
      savedColumns={{}}
      onSelect={() => {}}
      onShowNamespace={() => {}}
      onRefresh={() => {}}
    />,
  )
  expect(
    screen.getByText(
      "Could not search: Pods (timed out, showing results from 14:03)",
    ),
  ).toBeTruthy()
  expect(screen.getByText("4 min old")).toBeTruthy()
  fireEvent.click(screen.getByRole("button", { name: /Not allowed to list/ }))
  expect(
    within(
      screen.getByRole("list", { name: "Kinds that could not be listed" }),
    ).getByRole("listitem").textContent,
  ).toBe("Secrets: no, showing results from 14:03")
})

it("counts as 1 kind even if the same kind fails in 2 namespaces for different reasons", () => {
  render(
    <SearchResults
      groups={[]}
      hitCount={0}
      loading={false}
      failed={[
        { kind: "Pods", namespace: "a", reason: "timed out", refused: false },
        { kind: "Pods", namespace: "b", reason: "busy", refused: false },
      ]}
      truncated={[]}
      scope={["a", "b"]}
      rowHeight={40}
      savedColumns={{}}
      onSelect={() => {}}
      onShowNamespace={() => {}}
      onRefresh={() => {}}
    />,
  )
  expect(screen.getByRole("alert").textContent).toBe(
    "Could not search 1 kind: Pods in a, Pods in b. Reasons: timed out (Pods in a); busy (Pods in b)",
  )
})

it("also writes in the copied table the read time of kept kinds and the kinds cut off at the limit, excluding operation guidance", async () => {
  const written: string[] = []
  render(
    <SearchResults
      groups={[{ kind: POD_KIND, table: tableOf(1) }]}
      hitCount={1}
      loading={false}
      failed={[
        {
          kind: "Pods",
          reason: "timed out",
          refused: false,
          keptFrom: new Date(2026, 11, 6, 14, 3).getTime(),
        },
        { kind: "Secrets", reason: "no", refused: true },
      ]}
      truncated={[{ kind: "Pods" }]}
      rowHeight={40}
      savedColumns={{}}
      onSelect={() => {}}
      copy={{
        write: async (text) => {
          written.push(text)
        },
        referenceOf: () => "",
        context: "dev",
        search: "web",
        readAt: null,
      }}
      onShowNamespace={() => {}}
      onRefresh={() => {}}
    />,
  )
  fireEvent.click(screen.getByRole("button", { name: "More" }))
  fireEvent.click(
    await screen.findByRole("menuitem", { name: /^Copy table as Markdown/ }),
  )
  expect(written[0].split("\n\n")[0].split("\n").slice(3)).toEqual([
    "- Only the first items of these kinds were searched: Pods (first 5,000).",
    "- Could not search: Pods, showing results from 14:03; Secrets.",
  ])
})

it("shows the kind count and Stop while searching, and after stopping reports that the results cover only the searched range", () => {
  const onStop = vi.fn()
  const props = {
    groups: [] as SearchGroup[],
    hitCount: 0,
    failed: [],
    truncated: [],
    rowHeight: 40,
    savedColumns: {},
    onSelect: () => {},
    onShowNamespace: () => {},
    onRefresh: vi.fn(),
  }
  const { rerender } = render(
    <SearchResults
      {...props}
      loading
      steps={{ done: 34, total: 80 }}
      onStop={onStop}
    />,
  )
  screen.getByText("34 of 80")
  expect(screen.queryByText(/^No matches/)).toBeNull()
  const refresh = screen.getByRole("button", { name: "Refresh" })
  expect(refresh.getAttribute("aria-disabled")).toBe("true")
  fireEvent.click(refresh)
  expect(props.onRefresh).not.toHaveBeenCalled()
  const stop = screen.getByRole("button", { name: "Stop" })
  stop.focus()
  fireEvent.click(stop)
  expect(onStop).toHaveBeenCalledTimes(1)

  rerender(
    <SearchResults
      {...props}
      loading={false}
      stopped={{ done: 34, total: 80 }}
    />,
  )
  screen.getByText("Stopped after 34 of 80 kinds. Only those were searched.")
  screen.getByText("No matches in the items searched")
  expect(document.activeElement).toBe(
    screen.getByRole("heading", { name: "Search results" }),
  )
})

it("for partial results, does not assert a count and shows the remaining kind count after the tables. Notices go below the table", () => {
  const props = {
    groups: [
      {
        kind: POD_KIND,
        table: {
          columns: ["Name"],
          rows: [{ key: "a", name: "web", namespace: "x", cells: ["web"] }],
          truncated: false,
        },
      },
    ],
    hitCount: 1,
    failed: [],
    truncated: [],
    rowHeight: 40,
    savedColumns: {},
    onSelect: () => {},
    onShowNamespace: () => {},
    onRefresh: () => {},
  }
  const { rerender } = render(
    <SearchResults {...props} loading partial steps={{ done: 6, total: 69 }} />,
  )
  screen.getByText("1 so far")
  screen.getByText("6 of 69")
  const grid = screen.getByRole("grid", { name: "Pods" })
  const after = (element: Element) =>
    Boolean(
      grid.compareDocumentPosition(element) & Node.DOCUMENT_POSITION_FOLLOWING,
    )
  expect(after(screen.getByText("Searching 63 more kinds…"))).toBe(true)
  rerender(
    <SearchResults
      {...props}
      loading={false}
      failed={[
        { kind: "Secrets", reason: "forbidden", refused: true },
        { kind: "Leases", reason: "timed out", refused: false },
      ]}
    />,
  )
  screen.getByText("1 match")
  expect(screen.queryByText(/more kinds…$/)).toBeNull()
  expect(after(screen.getByText(/Leases/))).toBe(true)
  expect(after(screen.getByText(/^Not allowed to list/))).toBe(true)
})
