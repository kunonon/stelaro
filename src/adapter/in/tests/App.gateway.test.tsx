import {
  cleanup,
  fireEvent,
  screen,
  waitFor,
  within,
} from "@testing-library/react"
import { afterEach, expect, it, vi } from "vitest"
import { fakeApi, openCluster } from "@/adapter/in/tests/fake-cluster-api"
import { fakeDesktopApi } from "@/adapter/in/tests/fake-desktop-api"
import { GATEWAY_KINDS } from "@/domain/gateway-api"
import { data, mapPod } from "@/domain/tests/cluster-map-data"
import type { ClusterApi } from "@/port/cluster-api"

// The terminal (xterm.js) and Monaco do not work in jsdom, so they are replaced with the parts in
// fake-ui.tsx.
vi.mock("@/adapter/in/ui/terminal", () => import("@/adapter/in/tests/fake-ui"))
vi.mock(
  "@/adapter/in/ui/code-editor",
  () => import("@/adapter/in/tests/fake-ui"),
)

afterEach(cleanup)

const PARENT = { name: "gw", namespace: "infra" }
const ROUTE = {
  metadata: { name: "web", namespace: "default", uid: "r1" },
  spec: {
    hostnames: ["shop.example.com", "*.example.com"],
    parentRefs: [PARENT],
    rules: [{ backendRefs: [{ name: "web" }] }],
  },
  status: {
    parents: [
      {
        parentRef: PARENT,
        conditions: [
          {
            type: "Accepted",
            status: "False",
            reason: "NotAllowedByListeners",
          },
        ],
      },
    ],
  },
}
const GATEWAY = {
  metadata: { name: "gw", namespace: "infra", uid: "g1" },
  spec: {
    listeners: [
      {
        name: "https",
        port: 443,
        protocol: "HTTPS",
        allowedRoutes: { namespaces: { from: "All" } },
      },
    ],
  },
  status: {
    listeners: [
      {
        name: "https",
        attachedRoutes: 2,
        conditions: [
          { type: "Programmed", status: "False", reason: "Invalid" },
        ],
      },
    ],
  },
}

// A cluster with Gateway API kinds and one HTTPRoute and one Gateway.
function gatewayApi(): ClusterApi {
  const { api } = fakeApi()
  const { listKinds, getResource } = api
  api.listKinds = async (...args) => {
    const found = await listKinds(...args)
    return {
      ...found,
      kinds: [
        ...found.kinds,
        ...GATEWAY_KINDS.map((kind) => ({ ...kind, shortNames: [] })),
      ],
    }
  }
  api.getResource = async (connectionId, target) =>
    target.kind.kind === "HTTPRoute"
      ? { kind: "HTTPRoute", ...ROUTE }
      : target.kind.kind === "Gateway"
        ? { kind: "Gateway", ...GATEWAY }
        : getResource(connectionId, target)
  api.readObjects = async (_connectionId, { kind }) => ({
    kind: "read",
    readAt: 1,
    table: {
      columns: [],
      truncated: false,
      rows: (kind === "HTTPRoute"
        ? [ROUTE]
        : kind === "Gateway"
          ? [GATEWAY]
          : []
      ).map((object) => ({
        key: object.metadata.uid,
        name: object.metadata.name,
        namespace: object.metadata.namespace,
        cells: [],
        object,
      })),
    },
  })
  return api
}
const button = (name: string | RegExp) => screen.getByRole("button", { name })

it("opens Published Hosts from the left list, confirms the URL to open in a browser, copies and goes to the owner", async () => {
  const { desktop, opened, clipboard } = fakeDesktopApi()
  await openCluster(gatewayApi(), undefined, desktop)
  fireEvent.click(button("Published Hosts"))
  const pane = await screen.findByRole("region", { name: "Published Hosts" })
  await within(pane).findByText("2 items")
  // Tab stops only on the button of the current row (the first at the start). Arrow keys move to
  // other rows.
  const stops = () =>
    within(pane)
      .getAllByRole("row")
      .slice(1)
      .map((row) =>
        within(row)
          .getAllByRole("button")
          .map((each) => each.tabIndex),
      )
  expect(stops()).toEqual([
    [0, 0],
    [-1, -1, -1],
  ])
  fireEvent.focusIn(button("Open https://shop.example.com/ in browser"))
  expect(stops()).toEqual([
    [-1, -1],
    [0, 0, 0],
  ])
  // Shown in place of the list and search box.
  expect(
    screen.queryByRole("combobox", { name: "Search resources" }),
  ).toBeNull()
  expect(within(pane).getAllByText(/Not accepted by infra\/gw/)).toHaveLength(2)

  // Wildcards get no open button.
  expect(
    within(pane).getAllByRole("button", { name: /in browser$/ }),
  ).toHaveLength(1)
  const open = button("Open https://shop.example.com/ in browser")
  open.focus()
  fireEvent.click(open)
  const bar = within(pane).getByText(
    "Open this link in your browser? https://shop.example.com/",
  )
  expect(bar).toBeTruthy()
  expect(opened).toEqual([])
  // Canceling does not open, and focus returns to the pressed button.
  fireEvent.click(button("Cancel"))
  expect(opened).toEqual([])
  expect(document.activeElement).toBe(open)
  fireEvent.click(open)
  fireEvent.click(button("Open link"))
  await waitFor(() => expect(opened).toEqual(["https://shop.example.com/"]))

  fireEvent.click(button("Copy *.example.com"))
  await within(pane).findByText("Copied *.example.com")
  expect(clipboard.text).toBe("*.example.com")

  fireEvent.click(
    within(pane).getAllByRole("button", {
      name: "Open HTTPRoute default/web",
    })[0],
  )
  const dialog = await screen.findByRole("dialog")
  await within(dialog).findByRole("region", { name: "Parents" })
  expect(within(dialog).getByText("NotAllowedByListeners")).toBeTruthy()
  expect(within(dialog).getByText("1 parent has a problem")).toBeTruthy()
  // Can move to the parent Gateway.
  fireEvent.click(
    within(dialog).getByRole("button", { name: "Open Gateway/gw" }),
  )
  await waitFor(() =>
    expect(dialog.querySelector("h2")?.textContent).toContain("gw"),
  )
  const listeners = await within(dialog).findByRole("region", {
    name: "Listeners",
  })
  expect(within(listeners).getByText("Not ready")).toBeTruthy()
  expect(within(listeners).getByText("443 HTTPS")).toBeTruthy()
  expect(within(listeners).getByText("Invalid")).toBeTruthy()
})

it("the HTTPRoute detail can be opened from the Route row on the map", async () => {
  const api = gatewayApi()
  api.clusterMap = async () =>
    data({
      pods: [mapPod("default", "web", { labels: { app: "web" } })],
      services: [
        {
          kind: "Service",
          metadata: { name: "web", namespace: "default", uid: "s1" },
          spec: { selector: { app: "web" }, ports: [{ port: 80 }] },
        },
      ],
      gatewayApi: {
        routes: [{ kind: "HTTPRoute", ...ROUTE }],
        gateways: [{ kind: "Gateway", ...GATEWAY }],
        listenerSets: [],
      },
    })
  await openCluster(api)
  fireEvent.click(button("Cluster Map"))
  const card = await screen.findByRole("group", { name: "Namespace default" })
  // Even with only healthy Pods, the namespace stays under Problems only.
  fireEvent.click(button("Problems only"))
  await waitFor(() =>
    expect(screen.queryByRole("group", { name: "Namespace infra" })).toBeNull(),
  )
  fireEvent.click(
    within(card).getByTitle(
      "HTTPRoute default/web: shop.example.com, *.example.com via infra/gw. not accepted by infra/gw: NotAllowedByListeners",
    ),
  )
  const dialog = await screen.findByRole("dialog")
  await within(dialog).findByRole("region", { name: "Parents" })
})
