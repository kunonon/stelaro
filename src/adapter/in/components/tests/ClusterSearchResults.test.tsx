import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react"
import { afterEach, expect, it, vi } from "vitest"
import { ClusterSearchResults } from "@/adapter/in/components/ClusterSearchResults"
import type {
  ClusterResult,
  ClusterSearch,
} from "@/adapter/in/hooks/useClusterSearch"
import { NODE_KIND, POD_KIND, type SearchGroup } from "@/domain/resource"

afterEach(cleanup)

const result = (
  name: string,
  change: Partial<ClusterResult>,
): ClusterResult => ({
  id: name,
  name,
  state: "done",
  reason: "",
  total: 1,
  done: 1,
  query: null,
  groups: [],
  scope: [],
  truncated: [],
  failed: [],
  kindsNote: null,
  namespaceNotes: [],
  ...change,
})
function show(change: Partial<ClusterSearch>) {
  const search: ClusterSearch = {
    text: "kind=Pod web ",
    results: [],
    estimate: { requests: 0, clusters: 0 },
    reading: false,
    readAt: null,
    widen: null,
    start: vi.fn(),
    stop: vi.fn(),
    ...change,
  }
  const onOpen = vi.fn()
  const onCopy = vi.fn(async () => {})
  render(
    <ClusterSearchResults
      search={search}
      rowHeight={32}
      savedColumns={{}}
      onOpen={onOpen}
      onCopy={onCopy}
      onClose={vi.fn()}
    />,
  )
  return { search, onOpen, onCopy }
}
const PODS: SearchGroup = {
  kind: POD_KIND,
  table: {
    columns: ["Name"],
    truncated: false,
    rows: [{ key: "u", name: "web", namespace: "shop", cells: ["web"] }],
  },
}
const sectionOf = (name: string) => {
  const section = screen.getByRole("heading", {
    name: new RegExp(`^${name}`),
  }).parentElement
  if (!section) throw new Error(`no section for ${name}`)
  return section
}

it("writes No matches only when everything was searched, and shows only the reason for tabs that could not be searched", () => {
  show({
    results: [
      result("dev", {}),
      result("limited", {
        failed: [{ kind: "Pods", reason: "forbidden", refused: true }],
      }),
      result("idle", { state: "blocked", reason: "Not connected." }),
      result("slow", { state: "stopped", done: 2, total: 9 }),
    ],
  })
  expect(within(sectionOf("dev")).getByRole("status").textContent).toBe(
    "No matches",
  )
  expect(within(sectionOf("limited")).getByRole("status").textContent).toBe(
    "No matches in what could be searched",
  )
  expect(sectionOf("limited").textContent).toContain(
    "Not allowed to list Pods.",
  )
  expect(sectionOf("idle").textContent).toBe("idleNot connected.")
  expect(within(sectionOf("slow")).getByRole("status").textContent).toBe(
    "Stopped after 2 of 9 kinds. Only those were searched.",
  )
})

it("adds the numbers of clusters not searched and only partly searched to the heading count", () => {
  show({
    results: [
      result("idle", { state: "blocked", reason: "Not connected." }),
      result("gone", { state: "blocked", reason: "Not connected." }),
      result("slow", { state: "stopped", done: 2, total: 9 }),
    ],
  })
  screen.getByText(
    "0 matches, 2 clusters not searched, 1 cluster partly searched",
  )
})

it("does not announce progress counts, and announces the total when reading finishes", () => {
  show({
    reading: true,
    results: [
      result("slow", { state: "reading", done: 2, total: 9 }),
      result("dev", { groups: [PODS] }),
    ],
  })
  const progress = screen.getByText("2 of 9 kinds")
  expect(progress.getAttribute("aria-hidden")).toBe("true")
  expect(within(sectionOf("dev")).getByRole("status").textContent).toBe(
    "1 match",
  )
})

it("shows open actions and copy name on right-click of a row", async () => {
  const { onOpen, onCopy } = show({
    results: [result("prod", { groups: [PODS] })],
  })
  const choose = async (name: string) => {
    fireEvent.contextMenu(screen.getByRole("cell", { name: "web" }))
    fireEvent.click(await screen.findByRole("menuitem", { name }))
    await waitFor(() => expect(screen.queryByRole("menu")).toBeNull())
  }
  await choose("Copy name")
  expect(onCopy).toHaveBeenCalledWith("web")
  await choose("Open details")
  expect(onOpen.mock.calls[0][0]).toBe("prod")
})

it("passes the tab ID along when a row is pressed", () => {
  const { onOpen } = show({
    results: [
      result("prod", {
        groups: [PODS],
      }),
    ],
  })
  fireEvent.click(
    within(screen.getByRole("grid", { name: "Pods in prod" })).getByRole(
      "cell",
      { name: "web" },
    ),
  )
  expect(onOpen).toHaveBeenCalledWith(
    "prod",
    { kind: POD_KIND, namespace: "shop", name: "web" },
    undefined,
    [{ kind: POD_KIND, namespace: "shop", name: "web" }],
  )
})

it("opens the tab's Drain check from the menu of a Node row", async () => {
  const { onOpen } = show({
    results: [
      result("prod", {
        groups: [
          {
            ...PODS,
            kind: NODE_KIND,
            table: {
              ...PODS.table,
              rows: PODS.table.rows.map((row) => ({ ...row, namespace: null })),
            },
          },
        ],
      }),
    ],
  })
  fireEvent.contextMenu(screen.getByRole("cell", { name: "web" }))
  fireEvent.click(await screen.findByRole("menuitem", { name: "Drain check" }))
  const target = { kind: NODE_KIND, namespace: null, name: "web" }
  expect(onOpen).toHaveBeenCalledWith(
    "prod",
    target,
    undefined,
    [target],
    "drain",
  )
})
