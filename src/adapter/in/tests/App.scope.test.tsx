import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react"
import { createElement } from "react"
import { afterEach, expect, it, vi } from "vitest"
import { App } from "@/adapter/in/App"
import { NAMESPACE_CHECK_DELAY_MS } from "@/adapter/in/hooks/useResourceSearch"
import {
  fakeApi,
  fakeSettings,
  openCluster,
} from "@/adapter/in/tests/fake-cluster-api"
import { fakeDesktopApi } from "@/adapter/in/tests/fake-desktop-api"
import type { ClusterMapData } from "@/domain/cluster-map"
import { RefusedError } from "@/domain/refused"
import type { ResourceTable } from "@/domain/resource"
import { data, mapPod } from "@/domain/tests/cluster-map-data"
import type { ClusterApi } from "@/port/cluster-api"

vi.mock("@/adapter/in/ui/terminal", () => import("@/adapter/in/tests/fake-ui"))
vi.mock(
  "@/adapter/in/ui/code-editor",
  () => import("@/adapter/in/tests/fake-ui"),
)

afterEach(() => {
  cleanup()
  vi.useRealTimers()
})

// Write a namespace into the connected context.
function withContextNamespace(api: ClusterApi, namespace: string) {
  const connect = api.connect
  api.connect = async (...args) => {
    const result = await connect(...args)
    return result.kind === "connected"
      ? { ...result, connection: { ...result.connection, namespace } }
      : result
  }
}

async function connect(api: ClusterApi) {
  render(
    createElement(App, {
      api,
      desktop: fakeDesktopApi().desktop,
      settingsStore: fakeSettings().store,
    }),
  )
  await screen.findByDisplayValue("dev")
  fireEvent.click(screen.getByRole("button", { name: "Connect" }))
}

const podsOf = (
  names: string[],
  namespace: string,
  truncated = false,
): ResourceTable => ({
  columns: ["Namespace", "Name"],
  rows: names.map((name) => ({
    key: `${namespace}/${name}`,
    name,
    namespace,
    cells: [namespace, name],
  })),
  truncated,
})

const searchBox = () =>
  screen.getByRole<HTMLInputElement>("combobox", { name: "Search resources" })

// While the list is re-reading, the button cannot be pressed even if present. Press once it can.
const searchAllItems = async () => {
  const button = () => screen.getByRole("button", { name: "Search all items" })
  await waitFor(() =>
    expect(button().getAttribute("aria-disabled")).not.toBe("true"),
  )
  fireEvent.click(button())
}

it("a user with permission for only one namespace can type a name under the rejected list and open its list", async () => {
  const { api } = fakeApi()
  const asked: (string | undefined)[] = []
  api.listResources = async (_id, kind, _field, _label, namespace) => {
    if (kind.kind === "Pod") asked.push(namespace)
    if (namespace !== "team-a")
      throw new RefusedError(403, `${kind.plural} is forbidden`)
    return podsOf(["web"], namespace)
  }
  api.listNamespaces = async () => ({
    kind: "rejected",
    error: "namespaces is forbidden",
    retryable: false,
  })
  await connect(api)
  expect((await screen.findByRole("alert")).textContent).toBe(
    "Pods is forbidden",
  )
  screen.getByText("You may still have access to a single namespace.")
  const input = screen.getByRole("textbox", { name: "Namespace name" })

  // For a disallowed name, name it and keep the field.
  fireEvent.change(input, { target: { value: "team-x" } })
  fireEvent.submit(input)
  await screen.findByText("Not allowed to list Pods in team-x.")
  expect(searchBox().value).toBe("kind=Pod namespace=team-x ")
  expect(screen.getByRole("textbox", { name: "Namespace name" })).toBe(input)

  fireEvent.change(input, { target: { value: "team-a" } })
  fireEvent.submit(input)
  await screen.findByRole("cell", { name: "web" })
  expect(searchBox().value).toBe("kind=Pod namespace=team-a ")
  expect(asked).toEqual([undefined, "team-x", "team-a"])
  expect(screen.queryByRole("textbox", { name: "Namespace name" })).toBeNull()
})

it("when a kind without namespaces is rejected, shows no name field", async () => {
  const { api } = fakeApi()
  const listResources = api.listResources
  api.listResources = async (...args) => {
    if (args[1].kind === "Node")
      throw new RefusedError(403, "nodes is forbidden")
    return listResources(...args)
  }
  await openCluster(api)
  fireEvent.click(screen.getByRole("button", { name: "Nodes" }))
  await screen.findByText("Nodes is forbidden")
  expect(screen.queryByRole("textbox", { name: "Namespace name" })).toBeNull()
})

it("even when all-kinds search is entirely rejected, the same field opens one namespace", async () => {
  const { api } = fakeApi()
  api.listResources = async (_id, _kind, _field, _label, namespace) => {
    if (namespace !== "team-a") throw new RefusedError(403, "forbidden")
    return podsOf(["web"], namespace)
  }
  api.listNamespaces = async () => ({
    kind: "rejected",
    error: "namespaces is forbidden",
    retryable: false,
  })
  await connect(api)
  await screen.findByRole("textbox", { name: "Namespace name" })
  fireEvent.change(searchBox(), { target: { value: "web" } })
  const results = await screen.findByRole("region", { name: "Search results" })
  const input = await within(results).findByRole("textbox", {
    name: "Namespace name",
  })
  fireEvent.change(input, { target: { value: "team-a" } })
  fireEvent.submit(input)
  await waitFor(() => expect(searchBox().value).toBe("web namespace=team-a "))
  expect(
    (await within(results).findAllByRole("cell", { name: "web" })).length,
  ).toBeGreaterThan(1)
})

it("a list of several namespaces shows unreadable namespace names and reasons above the table, keeping read rows", async () => {
  const { api } = fakeApi()
  const listResources = api.listResources
  api.listResources = async (...args) => {
    const [, kind, , , namespace] = args
    if (kind.kind !== "Pod" || !namespace) return listResources(...args)
    if (namespace === "team-b") throw new RefusedError(403, "pods is forbidden")
    return podsOf(["web"], namespace)
  }
  api.listNamespaces = async () => ({
    kind: "listed",
    names: ["team-a", "team-b"],
    truncated: false,
  })
  await openCluster(api)
  fireEvent.focus(searchBox())
  await waitFor(() => screen.getByRole("listbox"))
  fireEvent.change(searchBox(), {
    target: { value: "kind=Pod (namespace=team-a OR namespace=team-b)" },
  })
  await screen.findByRole("cell", { name: "web" })
  screen.getByText(
    "Could not read Pods in team-b (pods is forbidden). Rows from the other namespaces are shown.",
  )
})

it("while filtering a list cut off at the limit, reads to the end to search, and Refresh returns to normal", async () => {
  const { api } = fakeApi()
  api.listResources = async () => podsOf(["pods-1"], "a", true)
  const pages = [
    { table: podsOf(["pods-1", "web-1"], "a"), next: "n1" },
    { table: podsOf(["web-2"], "b"), next: null },
  ]
  const asked: unknown[] = []
  api.listPage = async (_id, _kind, page) => {
    asked.push(page)
    return pages[asked.length - 1]
  }
  await openCluster(api)
  // Not shown while not narrowed.
  expect(screen.queryByRole("button", { name: "Search all items" })).toBeNull()
  fireEvent.change(searchBox(), { target: { value: "kind=Pod web" } })
  await screen.findByText("No matches in Pods")
  await searchAllItems()
  await screen.findByRole("cell", { name: "web-2" })
  screen.getByRole("cell", { name: "web-1" })
  screen.getByText(/^Searched all 3 Pods at \d\d:\d\d, 2 found\./)
  within(screen.getByRole("region", { name: "Pods" })).getByText("2 of 3 items")
  expect(asked).toEqual([
    { namespace: undefined, next: null, offset: 0 },
    { namespace: undefined, next: "n1", offset: 2 },
  ])

  fireEvent.click(screen.getByRole("button", { name: "Refresh" }))
  await screen.findByRole("button", { name: "Search all items" })
  expect(screen.queryByRole("cell", { name: "web-2" })).toBeNull()

  // Changing the conditions also returns to the normal list.
  asked.length = 0
  await searchAllItems()
  await screen.findByRole("cell", { name: "web-2" })
  fireEvent.change(searchBox(), { target: { value: "kind=Pod pods" } })
  await screen.findByRole("cell", { name: "pods-1" })
  expect(screen.queryByText(/^Searched all/)).toBeNull()
})

it("the map opens in the context namespace, can switch to all from the heading, and keeps scope on the list", async () => {
  const { api } = fakeApi()
  withContextNamespace(api, "team-a")
  api.listNamespaces = async () => ({
    kind: "listed",
    names: ["team-a", "team-b"],
    truncated: false,
  })
  const scopes: (string | undefined)[] = []
  api.clusterMap = async (
    _id,
    _progress,
    _part,
    namespace,
  ): Promise<ClusterMapData> => {
    scopes.push(namespace)
    return namespace
      ? data({ scope: namespace, pods: [mapPod(namespace, "web")] })
      : data({ pods: [mapPod("team-a", "web"), mapPod("team-b", "db")] })
  }
  await openCluster(api)
  fireEvent.click(screen.getByRole("button", { name: "Cluster Map" }))
  await screen.findByText("Namespace team-a · 1 workload")
  expect(scopes).toEqual(["team-a"])

  fireEvent.click(screen.getByRole("button", { name: "Map scope: team-a" }))
  const popup = await screen.findByRole("dialog", { name: "Map scope" })
  fireEvent.click(within(popup).getByRole("button", { name: "All namespaces" }))
  await screen.findByText("2 namespaces · 2 workloads")
  expect(scopes).toEqual(["team-a", undefined])

  fireEvent.click(screen.getByRole("button", { name: "Services" }))
  await screen.findByRole("cell", { name: "services-1" })
  fireEvent.click(screen.getByRole("button", { name: "Cluster Map" }))
  await screen.findByRole("button", { name: "Map scope: All namespaces" })
})

it("if the whole map is rejected, choose a name to open one namespace's map", async () => {
  const { api } = fakeApi()
  api.clusterMap = async (_id, _progress, _part, namespace) =>
    namespace
      ? data({ scope: namespace, pods: [mapPod(namespace, "web")] })
      : data({
          unreadable: true,
          failed: [
            {
              kind: "Namespace",
              reason: "namespaces is forbidden",
              partial: false,
              refused: true,
            },
          ],
        })
  await openCluster(api)
  fireEvent.click(screen.getByRole("button", { name: "Cluster Map" }))
  await screen.findByText("Failed to read Namespace: namespaces is forbidden")
  fireEvent.click(screen.getByRole("button", { name: "Choose a namespace" }))
  const input = await screen.findByRole("textbox", { name: "Namespace name" })
  fireEvent.change(input, { target: { value: "team-a" } })
  fireEvent.submit(input)
  await screen.findByText("Namespace team-a · 1 workload")
  expect(screen.queryByText(/namespaces is forbidden/)).toBeNull()
})

it("a user who cannot list Namespaces, adding one with OR, reads no all-namespace URL and keeps shown rows", async () => {
  const { api } = fakeApi()
  withContextNamespace(api, "team-a")
  const asked: (string | undefined)[] = []
  api.listResources = async (_id, kind, _field, _label, namespace) => {
    if (kind.kind === "Pod") asked.push(namespace)
    if (!namespace) throw new RefusedError(403, `${kind.plural} is forbidden`)
    return podsOf([`web-${namespace}`], namespace)
  }
  api.listNamespaces = async () => ({
    kind: "rejected",
    error: "namespaces is forbidden",
    retryable: false,
  })
  await connect(api)
  await screen.findByRole("cell", { name: "web-team-a" })
  await act(async () => fireEvent.focus(searchBox()))
  // Waiting in real time for typing to stop can, under high load, judge a stop mid-typing
  // or time out the wait after stopping. Stop the clock so the test decides when typing counts as
  // stopped.
  vi.useFakeTimers()
  const settle = () =>
    act(() => vi.advanceTimersByTimeAsync(NAMESPACE_CHECK_DELAY_MS))
  const before = "kind=Pod namespace=team-a"
  const typed = " OR namespace=team-b"
  for (let end = 1; end <= typed.length; end += 1) {
    await act(async () =>
      fireEvent.change(searchBox(), {
        target: { value: before + typed.slice(0, end) },
      }),
    )
    expect(screen.queryByText("Pods is forbidden")).toBeNull()
  }
  await settle()
  screen.getByRole("cell", { name: "web-team-b" })
  screen.getByRole("cell", { name: "web-team-a" })
  expect(asked).toEqual(["team-a", "team-a", "team-b"])

  // After typing stops, read all namespaces as written.
  fireEvent.change(searchBox(), { target: { value: `${before} OR n` } })
  await settle()
  screen.getByText("Pods is forbidden")
})

it("a search-to-end result is discarded by reselecting the same kind or changing a resource from the map, restoring the normal list", async () => {
  const { api, deleted } = fakeApi()
  api.listResources = async () => podsOf(["pods-1"], "a", true)
  api.listPage = async () => ({
    table: podsOf(["pods-1", "pods-2"], "a"),
    next: null,
  })
  api.clusterMap = async () => data({ pods: [mapPod("a", "pods-2")] })
  await openCluster(api)
  fireEvent.change(searchBox(), { target: { value: "kind=Pod pods" } })
  const searchAll = async () => {
    await searchAllItems()
    await screen.findByRole("cell", { name: "pods-2" })
  }
  await searchAll()
  fireEvent.click(screen.getByRole("button", { name: "Pods" }))
  await screen.findByRole("button", { name: "Search all items" })
  expect(screen.queryByRole("cell", { name: "pods-2" })).toBeNull()

  await searchAll()
  fireEvent.click(screen.getByRole("button", { name: "Cluster Map" }))
  fireEvent.click((await screen.findAllByTitle(/^Pod pods-2: /))[0])
  fireEvent.click(await screen.findByRole("button", { name: "Open details" }))
  fireEvent.click(await screen.findByRole("button", { name: "Delete" }))
  fireEvent.click(screen.getByRole("button", { name: "Delete pod" }))
  await waitFor(() => expect(deleted).toHaveLength(1))
  fireEvent.click(screen.getByRole("button", { name: "Pods", hidden: true }))
  await screen.findByRole("button", { name: "Search all items" })
  expect(screen.queryByRole("cell", { name: "pods-2" })).toBeNull()
})

it("even if a kind without namespaces is cut off at the limit, does not suggest narrowing by namespace", async () => {
  const { api } = fakeApi()
  api.listResources = async () => podsOf(["pods-1"], "a", true)
  await openCluster(api)
  fireEvent.change(searchBox(), { target: { value: "kind=Pod pods" } })
  await screen.findByText(/Narrow with namespace=/)
  fireEvent.change(searchBox(), { target: { value: "kind=Node pods" } })
  await screen.findByRole("heading", { name: /^Nodes/ })
  await screen.findByText(/^Only the first 5,000 items were read\./)
  expect(screen.queryByText(/Narrow with namespace=/)).toBeNull()
})
