import {
  cleanup,
  fireEvent,
  render,
  screen,
  within,
} from "@testing-library/react"
import { afterEach, expect, it, vi } from "vitest"
import { StatefulClusterMap as ClusterMap } from "@/adapter/in/components/tests/StatefulClusterMap"
import type { ClusterMapData } from "@/domain/cluster-map"
import { data, mapPod } from "@/domain/tests/cluster-map-data"

afterEach(cleanup)

const PARENT = { name: "gw", namespace: "infra" }
const route = (name: string, status?: unknown) => ({
  kind: "HTTPRoute",
  metadata: { name, namespace: "shop", uid: name },
  spec: {
    parentRefs: [PARENT],
    hostnames: [`${name}.example.com`],
    rules: [{ backendRefs: [{ name: "web" }] }],
  },
  status,
})
const DENIED = {
  parents: [
    {
      parentRef: PARENT,
      conditions: [
        { type: "Accepted", status: "False", reason: "NoMatchingParent" },
      ],
    },
  ],
}
const GATEWAY = {
  kind: "Gateway",
  metadata: { name: PARENT.name, namespace: PARENT.namespace, uid: "gw" },
  spec: { listeners: [{ name: "http", port: 80, protocol: "HTTP" }] },
}
const map = (
  routes: ReturnType<typeof route>[],
  parts: Partial<ClusterMapData> = {},
) => {
  const onOpen = vi.fn()
  render(
    <ClusterMap
      data={data({
        pods: [mapPod("shop", "web", { labels: { app: "web" } })],
        services: [
          {
            kind: "Service",
            metadata: { name: "web", namespace: "shop", uid: "s1" },
            spec: { selector: { app: "web" }, ports: [{ port: 80 }] },
          },
        ],
        gatewayApi: { routes, gateways: [GATEWAY], listenerSets: [] },
        ...parts,
      })}
      loading={false}
      progress={null}
      reading={false}
      error=""
      onRefresh={() => {}}
      onOpen={onOpen}
      onShowNamespace={() => {}}
    />,
  )
  return onOpen
}

it("lists all Routes under Exposed by when the collapsed Route row is pressed, and opens details from there", () => {
  const onOpen = map([route("a", DENIED), route("b"), route("c"), route("d")])
  fireEvent.click(screen.getByRole("button", { name: "3 more routes" }))
  const panel = screen.getByRole("complementary", { name: "Selection" })
  expect(
    within(panel)
      .getAllByRole("button", { name: /^Open HTTPRoute/ })
      .map((button) => button.getAttribute("aria-label")),
  ).toEqual(["a", "b", "c", "d"].map((name) => `Open HTTPRoute shop/${name}`))
  expect(
    within(panel).getByText("Not accepted by infra/gw: NoMatchingParent"),
  ).toBeTruthy()
  fireEvent.click(
    within(panel).getByRole("button", { name: "Open HTTPRoute shop/d" }),
  )
  expect(onOpen).toHaveBeenCalledWith(
    expect.objectContaining({ namespace: "shop", name: "d" }),
  )
})

it("states in Exposed by that Routes of other namespaces were not read on a scoped map", () => {
  const text = "Routes in other namespaces are not loaded."
  map([route("a")], { scope: "shop" })
  fireEvent.click(screen.getAllByTitle(/^Pod web:/)[0])
  expect(screen.getByText(text)).toBeTruthy()
  cleanup()
  map([route("a")])
  fireEvent.click(screen.getAllByTitle(/^Pod web:/)[0])
  expect(screen.queryByText(text)).toBeNull()
})

it("reports that Routes are not shown on a version without Gateway API v1", () => {
  map([], { gatewayApi: undefined, gatewayApiOutdated: true })
  expect(
    screen.getByText(
      "The cluster does not serve Gateway API v1, so routes are not shown.",
    ),
  ).toBeTruthy()
})
