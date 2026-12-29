import {
  cleanup,
  fireEvent,
  screen,
  waitFor,
  within,
} from "@testing-library/react"
import { afterEach, expect, it, vi } from "vitest"
import {
  chooseAction,
  fakeApi,
  MAP,
  openCluster,
} from "@/adapter/in/tests/fake-cluster-api"
import type { ClusterMapData } from "@/domain/cluster-map"
import type { ResourceTable } from "@/domain/resource"
import { mapPod } from "@/domain/tests/cluster-map-data"

vi.mock("@/adapter/in/ui/terminal", () => import("@/adapter/in/tests/fake-ui"))
vi.mock(
  "@/adapter/in/ui/code-editor",
  () => import("@/adapter/in/tests/fake-ui"),
)
afterEach(cleanup)

const table = (rows: { name: string; object: object }[]): ResourceTable => ({
  columns: ["Name", "Ready", "Status", "Restarts"],
  truncated: false,
  rows: rows.map(({ name, object }) => ({
    key: `${name}-uid`,
    name,
    namespace: "kube-system",
    cells: [name, "1/1", "Running", "0"],
    object,
  })),
})
const zoneNodes = table(
  ["zone-a", "zone-b"].map((zone, at) => ({
    name: `n${at}`,
    object: { metadata: { labels: { "topology.kubernetes.io/zone": zone } } },
  })),
)

// There is one Pod under the StatefulSet. Nodes are rejected if denied.
function setup({ denied = false } = {}) {
  const fake = fakeApi()
  const { listResources, getResource, readObjects } = fake.api
  fake.api.listResources = async (id, kind, field, label, ...rest) =>
    kind.kind === "Pod" && label
      ? table([
          {
            name: "db-0",
            object: {
              metadata: {
                ownerReferences: [
                  { kind: "StatefulSet", uid: "uid-of-body", controller: true },
                ],
              },
              spec: { nodeName: "n0", containers: [{ name: "app" }] },
              status: { phase: "Running" },
            },
          },
        ])
      : listResources(id, kind, field, label, ...rest)
  fake.api.getResource = async (id, target) => ({
    ...((await getResource(id, target)) as object),
    ...(target.kind.kind === "StatefulSet"
      ? {
          spec: {
            selector: { matchLabels: { app: "db" } },
            template: {
              metadata: { labels: { app: "db" } },
              spec: { containers: [{ name: "app" }] },
            },
          },
        }
      : {}),
  })
  const nodeReads = vi.fn()
  fake.api.readObjects = async (id, kind, options) => {
    if (kind.kind !== "Node") return readObjects(id, kind, options)
    nodeReads()
    return denied
      ? {
          kind: "refused",
          code: 403,
          error: "nodes is forbidden",
          retryable: false,
        }
      : { kind: "read", readAt: 1, table: zoneNodes }
  }
  return { ...fake, nodeReads }
}
const openStatefulSet = async () => {
  fireEvent.click(screen.getByRole("button", { name: "StatefulSets" }))
  fireEvent.click(await screen.findByRole("cell", { name: "statefulsets-1" }))
  await screen.findByRole("dialog")
}
const openMap = async () => {
  fireEvent.click(screen.getByRole("button", { name: "Cluster Map" }))
  await screen.findByRole("button", { name: /^deploy ?web$/ })
}
const choose = async (menu: string, item: string | RegExp) => {
  const header = within(screen.getByRole("region", { name: "Cluster Map" }))
  fireEvent.click(header.getByRole("button", { name: menu }))
  fireEvent.click(await screen.findByRole("menuitem", { name: item }))
}

it("shows Ready counts per zone above the workload's Pod table, and Actions shows it on the map", async () => {
  const { api, nodeReads } = setup()
  api.clusterMap = async () => ({
    ...MAP,
    workloads: [
      ...MAP.workloads,
      {
        kind: "StatefulSet",
        metadata: {
          name: "statefulsets-1",
          namespace: "kube-system",
          uid: "uid-of-body",
        },
        spec: { replicas: 1 },
        status: {},
      },
    ],
  })
  await openCluster(api)
  await openStatefulSet()
  await screen.findByText("Ready by zone: zone-a 1, zone-b 0.")
  expect(nodeReads).toHaveBeenCalledTimes(1)

  await chooseAction("Show on map")
  const panel = within(
    await screen.findByRole("complementary", { name: "Selection" }),
  )
  const heading = panel.getByRole("heading", { name: "statefulsets-1" })
  await waitFor(() => expect(document.activeElement).toBe(heading))
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull())
  // The map does not read Nodes until filtered by zone.
  expect(nodeReads).toHaveBeenCalledTimes(1)
})

it("if Nodes are unreadable, the overview says why, and the map zone filter shows it without re-reading", async () => {
  const { api, nodeReads } = setup({ denied: true })
  await openCluster(api)
  await openStatefulSet()
  await screen.findByText("Zones can't be determined: nodes is forbidden")
  fireEvent.click(screen.getByRole("button", { name: "Close" }))
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull())

  await openMap()
  await choose("Filter", "Only in one zone")
  await screen.findByText(/^Turned off "Only in one zone"\. Zones can't be/)
  expect(nodeReads).toHaveBeenCalledTimes(1)
  fireEvent.click(screen.getByRole("button", { name: "Filter" }))
  const item = await screen.findByRole("menuitem", {
    name: /^Only in one zone/,
  })
  expect(item.getAttribute("aria-disabled")).toBe("true")
  expect(item.textContent).toContain("nodes is forbidden")
})

it("Node impact… in Filter shows impact and Set baseline in ⋯ shows changes in the right panel", async () => {
  const { api, nodeReads } = setup()
  let map: ClusterMapData = {
    ...MAP,
    pods: [...MAP.pods, mapPod("shop", "extra", { node: "node-2" })],
  }
  api.clusterMap = async () => map
  await openCluster(api)
  await openMap()
  expect(nodeReads).not.toHaveBeenCalled()
  await choose("Filter", "Node impact…")
  const impact = within(
    await screen.findByRole("complementary", { name: "Node impact" }),
  )
  fireEvent.change(impact.getByRole("combobox", { name: "Node" }), {
    target: { value: "node-2" },
  })
  impact.getByRole("button", { name: "Pod extra in shop" })
  screen.getByRole("button", { name: "Remove filter Node impact: node-2" })
  // The select is built from the Pods on the map. Nodes are read only while open, for the count
  // that decides whether skew can be stated.
  expect(impact.queryByRole("option", { name: "n0" })).toBeNull()
  expect(nodeReads).toHaveBeenCalledTimes(1)

  await choose("More", "Set baseline")
  const changes = within(
    await screen.findByRole("complementary", { name: "Changes" }),
  )
  changes.getByText("No changes since then")
  map = { ...map, pods: MAP.pods }
  fireEvent.click(screen.getByRole("button", { name: "Refresh" }))
  await changes.findByText("Removed (1)")
  fireEvent.click(changes.getByRole("button", { name: "Close Changes" }))
  await choose("More", /^Show changes since /)
  await screen.findByRole("complementary", { name: "Changes" })
  await choose("More", /^Clear baseline from /)
  await screen.findByRole("complementary", { name: "Legend" })
})

it("choosing Show on map after using a scope button moves focus to the question bar, not back to the button", async () => {
  const { api } = setup()
  api.clusterMap = async (_id, _progress, _partial, scope) => ({
    ...MAP,
    scope: scope ?? null,
  })
  await openCluster(api)
  await openMap()
  const trigger = screen.getByRole("button", {
    name: "Map scope: All namespaces",
  })
  trigger.focus()
  fireEvent.click(trigger)
  fireEvent.click(await screen.findByRole("button", { name: "default" }))
  await screen.findByRole("button", { name: "Map scope: default" })
  await openStatefulSet()
  await chooseAction("Show on map")
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull())
  const show = await screen.findByRole("button", { name: "Show kube-system" })
  await waitFor(() => expect(document.activeElement).toBe(show))
})
