import {
  act,
  cleanup,
  fireEvent,
  screen,
  waitFor,
  within,
} from "@testing-library/react"
import { afterEach, beforeEach, expect, it, vi } from "vitest"
import { SEARCH_REFRESH_MS } from "@/adapter/in/hooks/useAutoRefresh"
import {
  chooseAction,
  fakeApi,
  openCluster,
} from "@/adapter/in/tests/fake-cluster-api"
import { pickCluster } from "@/adapter/in/tests/pick-cluster"
import type { ClusterApi } from "@/port/cluster-api"

// The terminal (xterm.js) and Monaco do not work in jsdom, so they are replaced with the parts in
// fake-ui.tsx.
vi.mock("@/adapter/in/ui/terminal", () => import("@/adapter/in/tests/fake-ui"))
vi.mock(
  "@/adapter/in/ui/code-editor",
  () => import("@/adapter/in/tests/fake-ui"),
)
vi.mock(
  "@/adapter/in/ui/diff-viewer",
  () => import("@/adapter/in/tests/fake-ui"),
)

beforeEach(() => {
  vi.useFakeTimers({ shouldAdvanceTime: true })
})
afterEach(async () => {
  cleanup()
  await vi.runOnlyPendingTimersAsync()
  vi.useRealTimers()
})

const press = (name: string) =>
  fireEvent.click(screen.getByRole("button", { name }))
const tabNamed = (name: string) => screen.getByRole("tab", { name })
// The search box of the selected tab. Read even while a pane is shown.
const box = () => {
  const found = screen
    .getAllByRole<HTMLInputElement>("combobox", {
      name: "Search resources",
      hidden: true,
    })
    .find((input) => !input.closest("[hidden]"))
  if (!found) throw new Error("no search box")
  return found
}
const search = (value: string) => fireEvent.change(box(), { target: { value } })
const openedTitle = () =>
  screen.getByRole("dialog").querySelector("h2")?.textContent
const chooseFrom = async (trigger: HTMLElement, name: string | RegExp) => {
  trigger.focus()
  fireEvent.click(trigger)
  fireEvent.click(await screen.findByRole("menuitem", { name }))
  await waitFor(() => expect(screen.queryByRole("menu")).toBeNull())
  await act(async () => {})
}
const more = (name: string) =>
  chooseFrom(screen.getByRole("button", { name: "More" }), name)

// Opens both dev and prod and returns to dev.
async function openTwo(api: ClusterApi) {
  await openCluster(api)
  press("New Tab")
  await pickCluster("prod")
  press("Connect")
  await screen.findByRole("cell", { name: "pods-1" })
  fireEvent.click(tabNamed("dev"))
}
// Objects read by name exist except the names in missing.
function withObjects(...missing: string[]) {
  const fake = fakeApi()
  const { readObject } = fake.api
  fake.api.readObject = async (...args) =>
    missing.includes(args[1].name)
      ? readObject(...args)
      : { kind: "read", readAt: 1, object: { metadata: { uid: "u" } } }
  return fake
}

it("the list ⋯ opens another tab with the same kind and search, reporting a missing namespace over the empty list", async () => {
  await openTwo(withObjects("shop").api)
  search("kind=Service namespace=shop web ")
  await waitFor(() =>
    expect(screen.getByRole("heading", { name: "Services" })).toBeTruthy(),
  )
  await more("Open in another tab…")
  const pane = within(screen.getByRole("dialog"))
  // The destination is chosen with a mark showing whether it can be changed.
  expect(
    pane.getByLabelText<HTMLSelectElement>("Cluster tab").selectedOptions[0]
      .text,
  ).toBe("prod (Read-only)")
  await act(async () => {
    fireEvent.click(pane.getByRole("button", { name: "Open" }))
  })
  expect(tabNamed("prod").getAttribute("aria-selected")).toBe("true")
  expect(box().value).toBe("kind=Service namespace=shop web ")
  expect(screen.getByText("There is no namespace shop in prod.")).toBeTruthy()
  await screen.findByRole("heading", { name: "Services" })

  // Only the namespace restriction is removed. The notice disappears too.
  press("Search all namespaces")
  expect(box().value).toBe("kind=Service web ")
  expect(screen.queryByText("There is no namespace shop in prod.")).toBeNull()
  // The original tab's tool pane is closed.
  fireEvent.click(tabNamed("dev"))
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull())
})

const clusterKind = (group: string) => ({
  group,
  version: "v1",
  plural: "clusters",
  kind: "Cluster",
  namespaced: true,
  shortNames: [],
})
// dev has the cluster.x-k8s.io Cluster, and prod only has a Cluster of another group.
function withClusters(failed: { groupVersion: string; reason: string }[] = []) {
  const fake = withObjects()
  const { listKinds } = fake.api
  fake.api.listKinds = async (connectionId) => {
    const list = await listKinds(connectionId)
    return connectionId === "c1"
      ? { ...list, kinds: [...list.kinds, clusterKind("cluster.x-k8s.io")] }
      : {
          kinds: [...list.kinds, clusterKind("postgresql.cnpg.io")],
          failed,
        }
  }
  return fake
}

it("if the other side only has a same-named kind of another group, its list is not opened and the lack is reported", async () => {
  const { api, listed } = withClusters()
  await openTwo(api)
  search("kind=Cluster web ")
  await screen.findByRole("heading", { name: "Cluster", level: 2 })
  await more("Open in another tab…")
  await act(async () => press("Open"))
  screen.getByText("prod does not serve Cluster (cluster.x-k8s.io).")
  expect(box().value).toBe("kind=clusters.cluster.x-k8s.io web ")
  await screen.findByText(/^No kind named "clusters\.cluster\.x-k8s\.io"/)
  expect(
    screen.queryByRole("heading", { name: "Cluster", level: 2 }),
  ).toBeNull()
  expect(listed.filter((entry) => /^c2:.*cluster/i.test(entry))).toEqual([])
  // There are no rows or headings, so move to the search box.
  press("Dismiss")
  expect(document.activeElement).toBe(box())
})

it("does not open the previous kind's list even right after rewriting the kind", async () => {
  await openTwo(withObjects().api)
  search("kind=Service ")
  await more("Open in another tab…")
  await act(async () => press("Open"))
  expect(tabNamed("prod").getAttribute("aria-selected")).toBe("true")
  expect(box().value).toBe("kind=Service ")
})

it("if the other side's group could not be read, gives the reason rather than deciding it is missing", async () => {
  const { api } = withClusters([
    { groupVersion: "cluster.x-k8s.io/v1", reason: "503" },
  ])
  await openTwo(api)
  search("kind=Cluster ")
  await screen.findByRole("heading", { name: "Cluster", level: 2 })
  await more("Open in another tab…")
  await act(async () => press("Open"))
  await screen.findByText(
    /^Could not check the cluster for the kind "clusters\.cluster\.x-k8s\.io"/,
  )
  expect(screen.queryByText(/does not serve/)).toBeNull()
})

it("dismissing the notice above a list with no rows moves focus to the list heading", async () => {
  await openTwo(withObjects("shop").api)
  search("kind=Service namespace=shop nothing-matches ")
  await screen.findByRole("heading", { name: "Services" })
  await more("Open in another tab…")
  await act(async () => press("Open"))
  const heading = await screen.findByRole("heading", { name: "Services" })
  press("Dismiss")
  expect(document.activeElement).toBe(heading)
})

it("opens from detail Actions in the same pane's tab, asking about unsaved edits there and keeping on cancel", async () => {
  await openTwo(withObjects().api)
  // Make it half-written in prod.
  fireEvent.click(tabNamed("prod"))
  search("kind=Service ")
  fireEvent.click(await screen.findByRole("cell", { name: "services-1" }))
  fireEvent.click(await screen.findByRole("tab", { name: "YAML" }))
  fireEvent.change(await screen.findByRole("textbox", { name: "Manifest" }), {
    target: { value: "kind: Service # draft" },
  })
  fireEvent.click(tabNamed("dev"))
  fireEvent.click(screen.getByRole("cell", { name: "pods-1" }))
  fireEvent.click(await screen.findByRole("tab", { name: "YAML" }))

  const open = async () => {
    await chooseAction("Open in another tab…")
    await act(async () => press("Open"))
  }
  await open()
  const question = screen.getByRole("alert")
  expect(question.textContent).toContain("Discard unsaved changes?")
  fireEvent.click(
    within(question).getByRole("button", { name: "Keep editing" }),
  )
  expect(openedTitle()).toBe("services-1")
  expect(
    screen.getByRole<HTMLTextAreaElement>("textbox", { name: "Manifest" })
      .value,
  ).toBe("kind: Service # draft")
  expect(box().value).toBe("kind=Service ")

  // Ask once more, and discard this time.
  fireEvent.click(tabNamed("dev"))
  await waitFor(() => expect(openedTitle()).toBe("pods-1"))
  await open()
  fireEvent.click(
    within(screen.getByRole("alert")).getByRole("button", { name: /Discard/ }),
  )
  await waitFor(() => expect(openedTitle()).toBe("pods-1"))
  expect(box().value).toBe("kind=Pod ")
  expect(
    within(screen.getByRole("dialog"))
      .getByRole("tab", { name: "YAML" })
      .getAttribute("aria-selected"),
  ).toBe("true")
})

it("pointing to another pane tab on a tab showing the same resource switches to that tab", async () => {
  await openTwo(withObjects().api)
  fireEvent.click(tabNamed("prod"))
  fireEvent.click(screen.getByRole("cell", { name: "pods-1" }))
  await screen.findByRole("dialog")
  fireEvent.click(tabNamed("dev"))
  fireEvent.click(screen.getByRole("cell", { name: "pods-1" }))
  fireEvent.click(await screen.findByRole("tab", { name: "Events" }))
  await chooseAction("Open in another tab…")
  await act(async () => press("Open"))
  await waitFor(() =>
    expect(
      within(screen.getByRole("dialog"))
        .getByRole("tab", { name: "Events" })
        .getAttribute("aria-selected"),
    ).toBe("true"),
  )
})

it("with no other connected tab, both items are disabled with a reason", async () => {
  await openCluster(fakeApi().api)
  const trigger = screen.getByRole("button", { name: "More" })
  trigger.focus()
  fireEvent.click(trigger)
  for (const name of ["Open in another tab…", "Search all open clusters"]) {
    const item = await screen.findByRole("menuitem", {
      name: new RegExp(`^${name}`),
    })
    expect(item.textContent).toContain("No other connected tabs")
  }
})

it("while showing all-cluster search results, the list behind is not refreshed and a row opens in its tab", async () => {
  const { api, listed } = withObjects()
  await openTwo(api)
  await more("Search all open clusters")
  const results = await screen.findByRole("region", {
    name: "Search results in all open clusters",
  })
  await within(results).findByRole("grid", { name: "Pods in prod" })
  await within(results).findByText("2 matches")
  const before = listed.length
  await act(() => vi.advanceTimersByTimeAsync(SEARCH_REFRESH_MS * 3))
  expect(listed.length).toBe(before)

  const grid = within(results).getByRole("grid", { name: "Pods in prod" })
  fireEvent.click(within(grid).getByRole("cell", { name: "pods-1" }))
  await waitFor(() => expect(openedTitle()).toBe("pods-1"))
  expect(
    screen
      .getByRole("tab", { name: "prod", hidden: true })
      .getAttribute("aria-selected"),
  ).toBe("true")
  // The results remain on returning. Closing returns to the list.
  fireEvent.click(tabNamed("dev"))
  press("Back to this cluster")
  await screen.findByRole("heading", { name: "Pods" })
})

it("a search without a kind waits showing the request count and does not re-read all-kinds search meanwhile", async () => {
  const { api, listed } = fakeApi()
  await openTwo(api)
  search("pods-")
  await screen.findByRole("heading", { name: "Search results" })
  await screen.findByRole("grid", { name: "Pods" })
  await more("Search all open clusters")
  await screen.findByText(/It sends at least \d+ list requests to 2 clusters/)
  const before = listed.length
  await act(() => vi.advanceTimersByTimeAsync(SEARCH_REFRESH_MS * 3))
  expect(listed.length).toBe(before)
  // Changing the search returns to the list or the all-kinds results.
  search("kind=Pod ")
  await screen.findByRole("heading", { name: "Pods" })
  expect(screen.queryByText(/It sends at least/)).toBeNull()
})

it("from the guidance for a kind missing on this cluster, other clusters can be searched", async () => {
  await openTwo(fakeApi().api)
  search("kind=Certificate ")
  await screen.findByText(/No kind named "Certificate"/)
  press("Search all open clusters")
  await screen.findByText('dev has no kind named "Certificate".')
  screen.getByText('prod has no kind named "Certificate".')
})

it("Compare with… in the YAML ⋯ shows the diff with the same resource in another tab", async () => {
  const { api } = withObjects()
  const { getResource } = api
  api.getResource = async (connectionId, target) => ({
    ...((await getResource(connectionId, target)) as object),
    spec: { from: connectionId },
  })
  await openTwo(api)
  search("kind=Service ")
  fireEvent.click(await screen.findByRole("cell", { name: "services-1" }))
  fireEvent.click(await screen.findByRole("tab", { name: "YAML" }))
  await screen.findByRole("textbox", { name: "Manifest" })
  const pane = within(screen.getByRole("dialog"))
  await chooseFrom(pane.getByRole("button", { name: "More" }), "Compare with…")
  await act(async () => press("Compare"))
  const diff = await screen.findByRole("region", { name: "Diff" })
  expect(diff.textContent).toContain("from: c1")
  expect(diff.textContent).toContain("from: c2")
  expect(diff.textContent).not.toContain("uid-of-body")
  expect(pane.getByText(/metadata\.uid/)).toBeTruthy()
  press("Back to editing")
  expect(screen.queryByRole("region", { name: "Diff" })).toBeNull()
})

it("Compare Workloads… in the cluster name menu opens the comparison table tool", async () => {
  const { api } = withObjects()
  api.readObjects = async (connectionId, kind) => ({
    kind: "read",
    readAt: 1,
    table: {
      columns: [],
      truncated: false,
      rows:
        kind.kind === "Deployment"
          ? [
              {
                key: "web",
                name: "web",
                namespace: "default",
                cells: [],
                object: {
                  spec: {
                    replicas: 1,
                    template: {
                      spec: {
                        containers: [
                          { name: "app", image: `web:${connectionId}` },
                        ],
                      },
                    },
                  },
                },
              },
            ]
          : [],
    },
  })
  await openTwo(api)
  await chooseFrom(
    within(screen.getByRole("group", { name: "Connection" })).getByRole(
      "button",
      { name: "dev" },
    ),
    "Compare Workloads…",
  )
  const pane = within(screen.getByRole("dialog"))
  expect(
    pane.getByLabelText<HTMLInputElement>("Namespace on the left").value,
  ).toBe("default")
  await act(async () => press("Compare"))
  await pane.findByText(/1 of 1 workload differs/)
  const row = pane.getByText("Deployment/web").closest("tr")
  expect(row?.textContent).toContain("web:c1")
  expect(row?.textContent).toContain("web:c2")
  expect(row?.textContent).toContain("Images")
})
