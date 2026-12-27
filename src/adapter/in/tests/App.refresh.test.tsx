import {
  act,
  cleanup,
  fireEvent,
  screen,
  waitFor,
  within,
} from "@testing-library/react"
import { afterEach, beforeEach, expect, it, vi } from "vitest"
import {
  fakeApi,
  openCluster,
  openPod,
} from "@/adapter/in/tests/fake-cluster-api"
import type { ResourceTable } from "@/domain/resource"
import type { ClusterApi, ListChange } from "@/port/cluster-api"

vi.mock("@/adapter/in/ui/terminal", () => import("@/adapter/in/tests/fake-ui"))
vi.mock(
  "@/adapter/in/ui/code-editor",
  () => import("@/adapter/in/tests/fake-ui"),
)

beforeEach(() => {
  vi.useFakeTimers({ shouldAdvanceTime: true })
  // Checks time-only text. If the date changes while advancing, the date is added to the text.
  vi.setSystemTime(new Date(2026, 11, 1, 12))
})
afterEach(() => {
  cleanup()
  vi.useRealTimers()
})

const advance = async (ms: number) => {
  for (let passed = 0; passed < ms; passed += 5_000)
    await act(() => vi.advanceTimersByTimeAsync(5_000))
}

type Pods = Record<string, string>

// Lets the Pod list be specified by name and Status.
function withPods(api: ClusterApi, first: Pods) {
  const state = { pods: first, fails: false, lists: 0 }
  const watch = { send: (_change: ListChange) => {} }
  const base = api.listResources
  const rowOf = (name: string, status: string) => ({
    key: `uid-${name}`,
    name,
    namespace: "app",
    cells: ["app", name, status, "5m"],
    wideCells: ["node-1"],
  })
  api.listResources = async (id, kind, field, label, namespace, fields) => {
    if (kind.plural !== "pods" || field || label)
      return base(id, kind, field, label, namespace, fields)
    state.lists += 1
    if (state.fails) throw "connection refused"
    const table: ResourceTable = {
      columns: ["Namespace", "Name", "Status", "Age"],
      wideColumns: ["Node"],
      rows: Object.entries(state.pods).map(([name, status]) =>
        rowOf(name, status),
      ),
      truncated: false,
    }
    return table
  }
  return { state, watch, rowOf }
}

const rowNames = () =>
  screen
    .getAllByRole("row")
    .slice(1)
    .map((row) => within(row).getAllByRole("cell")[1].textContent)

async function choose(menu: string, item: string | RegExp, role = "menuitem") {
  fireEvent.click(screen.getByRole("button", { name: menu }))
  fireEvent.click(await screen.findByRole(role, { name: item }))
}

it("choosing Paused on the connection row stops background reads, shows last read time, keeps tab contents", async () => {
  const { api } = fakeApi()
  const { state } = withPods(api, { "pods-1": "Running" })
  await openCluster(api)
  const search = screen.getByRole<HTMLInputElement>("combobox", {
    name: "Search resources",
  })
  fireEvent.change(search, { target: { value: "kind=Pod po" } })
  expect(screen.queryByText(/Auto-refresh paused/)).toBeNull()

  fireEvent.click(screen.getByRole("button", { name: "Auto-refresh: Auto" }))
  await screen.findByText(
    "Logs, terminals, and Watch This Cluster are not affected.",
  )
  fireEvent.click(screen.getByRole("menuitemradio", { name: /^Paused/ }))
  await screen.findByText(/^Auto-refresh paused · last read \d\d:\d\d$/)
  // The same element stays, and typed characters remain.
  expect(search.isConnected).toBe(true)
  expect(search.value).toBe("kind=Pod po")

  const { lists } = state
  await advance(120_000)
  expect(state.lists).toBe(lists)
  fireEvent.click(screen.getByRole("button", { name: "Refresh" }))
  await waitFor(() => expect(state.lists).toBe(lists + 1))
})

it("while the API server is busy, shows that the interval is extended", async () => {
  const { api } = fakeApi()
  let send = (_id: string) => {}
  api.watchThrottled = async (onThrottled) => {
    send = onThrottled
    return () => {}
  }
  await openCluster(api)
  act(() => {
    send("c1")
    send("c1")
  })
  expect(
    screen.getAllByText("API server is busy. Refreshing less often."),
  ).toHaveLength(2)

  // Shows that it is busy even when a mode is selected.
  await choose("Auto-refresh: Auto", /^Paused/, "menuitemradio")
  await waitFor(() =>
    expect(screen.getAllByText("API server is busy.")).toHaveLength(2),
  )
  expect(screen.getByText(/^Auto-refresh paused/)).toBeTruthy()
})

it("after Set baseline, narrows to changed rows with previous values, and removed rows open to read events", async () => {
  const { api } = fakeApi()
  const { state } = withPods(api, {
    crash: "Running",
    old: "Running",
    "pods-1": "Running",
  })
  const read = vi.fn<ClusterApi["readObjects"]>(async () => ({
    kind: "read",
    readAt: Date.now(),
    table: {
      columns: ["Namespace", "Last Seen", "Object", "Message"],
      rows: [
        {
          key: "e",
          name: "e",
          namespace: "app",
          cells: ["app", "1m", "pod/old", "Stopping container"],
        },
      ],
      truncated: false,
    },
  }))
  api.readObjects = read
  await openCluster(api)
  await screen.findByRole("cell", { name: "pods-1" })
  await choose("More", "Set baseline")
  await screen.findByText(/^Since \d\d:\d\d: no changes found\.$/)

  state.pods = { ...state.pods, old: "Terminating" }
  await advance(10_000)
  state.pods = { crash: "Error", fresh: "Pending", "pods-1": "Running" }
  await advance(10_000)
  await screen.findByText(/^Since \d\d:\d\d: 1 changed, 1 new, 1 gone\.$/)
  // Disappeared Pods are left in their position in the order. They are not counted.
  expect(rowNames()).toEqual(["crash", "fresh", "old gone", "pods-1"])
  expect(screen.getByText("3 items")).toBeTruthy()
  expect(
    screen.getByText(/^1 pod no longer in the list is kept here/),
  ).toBeTruthy()

  fireEvent.click(screen.getByRole("button", { name: "Show only these" }))
  expect(rowNames()).toEqual(["crash changed", "fresh new", "old gone"])
  expect(screen.getByText("2 of 3 items")).toBeTruthy()
  // Shows the value read just before disappearing, not the value at baseline (Running).
  expect(screen.getByRole("cell", { name: "Terminating" })).toBeTruthy()
  expect(screen.getByText("was Running")).toBeTruthy()

  fireEvent.click(screen.getByRole("cell", { name: "old gone" }))
  const pane = await screen.findByRole("dialog")
  expect(within(pane).getByText("Pod in app, gone")).toBeTruthy()
  expect(within(pane).getByText("node-1")).toBeTruthy()
  expect(within(pane).getByText(/^between .* and .*/)).toBeTruthy()
  await within(pane).findByText("Stopping container")
  // As in the detail Events tab, columns that are the same in every row are not shown.
  expect(within(pane).queryByText("pod/old")).toBeNull()
  expect(read.mock.calls[0][2]).toMatchObject({
    namespace: "app",
    fieldSelector: "involvedObject.uid=uid-old",
  })
  fireEvent.click(within(pane).getByRole("button", { name: "Close" }))

  fireEvent.click(screen.getByRole("button", { name: "Show all rows" }))
  await choose("More", /^Clear baseline from/)
  await waitFor(() => expect(screen.queryByText(/^Since/)).toBeNull())
  fireEvent.click(screen.getByRole("button", { name: "Clear gone pods" }))
  expect(rowNames()).toEqual(["crash", "fresh", "pods-1"])
})

it("returning to a tab hidden 5 minutes or more shows differences since leaving", async () => {
  const { api } = fakeApi()
  const { state } = withPods(api, { "pods-1": "Running", b: "Running" })
  await openCluster(api)
  await screen.findByRole("cell", { name: "pods-1" })
  fireEvent.click(screen.getByRole("button", { name: "New Tab" }))
  await advance(360_000)
  state.pods = { "pods-1": "Error" }
  fireEvent.click(screen.getByRole("tab", { name: /dev/ }))
  await screen.findByText(/^Since \d\d:\d\d: 1 changed, 1 gone\.$/)
  expect(rowNames()).toEqual(["pods-1"])
})

it("ending or retaking a baseline while narrowed shows the next one unnarrowed; no differences is stated", async () => {
  const { api } = fakeApi()
  const { state } = withPods(api, { b: "Running", "pods-1": "Running" })
  await openCluster(api)
  await screen.findByRole("cell", { name: "pods-1" })
  const narrow = async (status: string) => {
    state.pods = { b: "Running", "pods-1": status }
    await advance(10_000)
    fireEvent.click(screen.getByRole("button", { name: "Show only these" }))
    expect(rowNames()).toEqual(["pods-1 changed"])
  }
  await choose("More", "Set baseline")
  await narrow("Error")
  state.pods = { b: "Running", "pods-1": "Running" }
  await advance(10_000)
  expect(
    screen.getByText(/^No changed, new, or gone rows since \d\d:\d\d\.$/),
  ).toBeTruthy()
  expect(screen.queryByText("No matches in Pods")).toBeNull()
  state.pods = { b: "Running", "pods-1": "Error" }
  await advance(10_000)
  expect(rowNames()).toEqual(["pods-1 changed"])

  await choose("More", "Set baseline")
  await waitFor(() => expect(rowNames()).toEqual(["b", "pods-1"]))
  await narrow("Pending")
  await choose("More", /^Clear baseline from/)
  await waitFor(() => expect(rowNames()).toEqual(["b", "pods-1"]))
  await choose("More", "Set baseline")
  await screen.findByText(/no changes found\.$/)
  expect(rowNames()).toEqual(["b", "pods-1"])

  // Not carried over to differences while away (automatic baseline) either.
  await narrow("Error")
  await choose("More", /^Clear baseline from/)
  await waitFor(() => expect(rowNames()).toEqual(["b", "pods-1"]))
  fireEvent.click(screen.getByRole("button", { name: "New Tab" }))
  await advance(360_000)
  state.pods = { b: "Running", "pods-1": "Running" }
  fireEvent.click(screen.getByRole("tab", { name: /dev/ }))
  await screen.findByText(/^Since \d\d:\d\d: 1 changed\.$/)
  expect(rowNames()).toEqual(["b", "pods-1"])
})

it("Paused, returning to the list after deleting a Pod from all-kinds search re-reads it", async () => {
  const { api } = fakeApi()
  const { state } = withPods(api, { b: "Running", "pods-1": "Running" })
  await openCluster(api)
  await screen.findByRole("cell", { name: "pods-1" })
  await choose("Auto-refresh: Auto", /^Paused/, "menuitemradio")
  const search = screen.getByRole("combobox", { name: "Search resources" })
  fireEvent.change(search, { target: { value: "pods-1" } })
  fireEvent.click(await screen.findByRole("cell", { name: "pods-1" }))
  const pane = await screen.findByRole("dialog")
  fireEvent.click(await within(pane).findByRole("button", { name: "Delete" }))
  state.pods = { b: "Running" }
  fireEvent.click(
    within(await within(pane).findByRole("alert")).getByRole("button", {
      name: "Delete pod",
    }),
  )
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull())
  fireEvent.change(search, { target: { value: "kind=Pod " } })
  await screen.findByRole("cell", { name: "b" })
  await waitFor(() => expect(rowNames()).toEqual(["b", "pods-1 gone"]))
})

it("if re-reads keep failing, shows time since the last successful read next to Refresh", async () => {
  const { api } = fakeApi()
  const { state } = withPods(api, { "pods-1": "Running" })
  await openCluster(api)
  await screen.findByRole("cell", { name: "pods-1" })
  expect(screen.queryByText(/ old$/)).toBeNull()
  state.fails = true
  await advance(250_000)
  expect(screen.getByText("4 min old")).toBeTruthy()
  state.fails = false
  await advance(20_000)
  expect(screen.queryByText(/ old$/)).toBeNull()
})

it("shows watch changes without waiting 10s, and if rejected falls back to interval reads with the reason", async () => {
  const { api } = fakeApi()
  const { state, rowOf } = withPods(api, { "pods-1": "Running" })
  const base = api.listResources
  api.listResources = async (...args) => {
    const table = await base(...args)
    return args[1].plural === "pods"
      ? { ...table, cursor: { resourceVersion: "1", columns: [] } }
      : table
  }
  let send = (_change: ListChange) => {}
  api.watchResources = async (_id, _kind, _list, onChange) => {
    send = onChange
    return () => {}
  }
  await openCluster(api)
  await screen.findByRole("cell", { name: "pods-1" })
  await act(() => vi.advanceTimersByTimeAsync(100))
  act(() =>
    send({ kind: "changes", rows: [rowOf("z", "Pending")], removed: [] }),
  )
  expect(rowNames()).toEqual(["pods-1", "z"])
  // Even if the focused row's Pod disappears, keep focus on the gone row (moving to the next row
  // would open another Pod on Enter).
  act(() =>
    send({ kind: "changes", rows: [rowOf("b", "Running")], removed: [] }),
  )
  const row = screen.getByRole("row", { name: /^app b / })
  act(() => row.focus())
  act(() =>
    send({ kind: "changes", rows: [], removed: [rowOf("b", "Running")] }),
  )
  expect(rowNames()).toEqual(["b gone", "pods-1", "z"])
  expect(document.activeElement?.textContent).toContain("b gone")
  fireEvent.click(screen.getByRole("button", { name: "Clear gone pods" }))
  const { lists } = state
  // Age on unchanged rows advances on screen.
  await advance(120_000)
  expect(state.lists).toBe(lists)
  expect(screen.getAllByRole("cell", { name: "7m" }).length).toBeGreaterThan(0)

  act(() =>
    send({ kind: "end", reason: "refused", error: "cannot watch pods" }),
  )
  await screen.findByText(
    "Live updates are not available for Pods: cannot watch pods. The list is read every 10 seconds instead.",
  )
  await advance(20_000)
  expect(state.lists).toBeGreaterThan(lists)
})

it("details show no time while the auto-read overview is fresh; other tabs do; Delete states time since read", async () => {
  const { api } = fakeApi()
  await openCluster(api)
  await openPod()
  const pane = screen.getByRole("dialog")
  expect(within(pane).queryByText(/^As of/)).toBeNull()
  fireEvent.click(within(pane).getByRole("tab", { name: "Events" }))
  await within(pane).findByText(/As of \d\d:\d\d$/)

  await advance(130_000)
  fireEvent.click(within(pane).getByRole("button", { name: "Delete" }))
  await within(pane).findByText(/Its state was read 2 min ago\.$/)
})
