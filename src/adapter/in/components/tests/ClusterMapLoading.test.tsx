import {
  cleanup,
  fireEvent,
  render,
  screen,
  within,
} from "@testing-library/react"
import { afterEach, expect, it } from "vitest"
import { StatefulClusterMap as ClusterMap } from "@/adapter/in/components/tests/StatefulClusterMap"
import type { ClusterMapData } from "@/domain/cluster-map"

afterEach(cleanup)

const renderMap = (
  data: ClusterMapData | null,
  state: { loading: boolean; reading: boolean; error?: string },
) =>
  render(
    <ClusterMap
      data={data}
      loading={state.loading}
      progress={null}
      reading={state.reading}
      error={state.error ?? ""}
      onRefresh={() => {}}
      onOpen={() => {}}
      onShowNamespace={() => {}}
    />,
  )

const empty: ClusterMapData = {
  namespaces: [],
  pods: [],
  workloads: [],
  services: [],
  ingresses: [],
  networkPolicies: [],
  failed: [],
  truncated: [],
  otherPolicyApis: [],
}

it("shows a map of placeholder cards instead of a loading screen while nothing has arrived", () => {
  renderMap(null, { loading: true, reading: true })
  expect(screen.getByRole("region", { name: "Map canvas" })).toBeTruthy()
  expect(screen.getByText("Reading the cluster…")).toBeTruthy()
  // Do not have placeholder cards announced as namespace cards.
  expect(screen.queryByRole("group")).toBeNull()
})

it("shows rows with skeleton dots, counts, and state colors at the stage where workloads have arrived but Pods have not", () => {
  renderMap(
    {
      ...empty,
      namespaces: [
        { kind: "Namespace", metadata: { name: "shop", uid: "ns-shop" } },
      ],
      workloads: [
        {
          kind: "Deployment",
          metadata: { name: "web", namespace: "shop", uid: "deploy-web" },
          spec: { replicas: 2 },
          status: { replicas: 2, readyReplicas: 0 },
        },
      ],
      pending: ["Pod", "Service", "Ingress", "NetworkPolicy", "API groups"],
    },
    { loading: true, reading: true },
  )
  const shop = screen.getByRole("group", { name: "Namespace shop" })
  expect(shop.hasAttribute("inert")).toBe(true)
  expect(shop.hasAttribute("data-health")).toBe(false)
  expect(within(shop).getByText("web")).toBeTruthy()
  const row = within(shop).getByText("web").closest("[data-selected]")
  expect(row?.hasAttribute("data-health")).toBe(false)
  // Do not yet show the dot meaning no Pods (idle) or the 0/2 count.
  expect(within(shop).queryByText("0/2")).toBeNull()
  expect(shop.querySelector('[data-slot="skeleton"]')).not.toBeNull()
  // While building, do not show notes about kinds that could not be read or about reachability
  // either.
  expect(screen.queryByText(/could not be read/)).toBeNull()
})

it("shows skeleton rows in cards at the stage where only Namespaces have arrived, and does not apply the typed filter until rows arrive", () => {
  renderMap(
    {
      ...empty,
      namespaces: [
        { kind: "Namespace", metadata: { name: "shop", uid: "ns-shop" } },
      ],
      pending: [
        "Deployment",
        "StatefulSet",
        "DaemonSet",
        "ReplicaSet",
        "Job",
        "CronJob",
        "Pod",
        "Service",
        "Ingress",
        "NetworkPolicy",
        "API groups",
      ],
    },
    { loading: true, reading: true },
  )
  const shop = screen.getByRole("group", { name: "Namespace shop" })
  expect(
    shop.querySelectorAll('[data-slot="skeleton"]').length,
  ).toBeGreaterThan(0)

  // Cards without rows are dropped by the filter, so applying it would remove all cards.
  fireEvent.change(screen.getByRole("textbox", { name: "Filter map" }), {
    target: { value: "web" },
  })
  expect(screen.getByRole("group", { name: "Namespace shop" })).toBeTruthy()
  expect(screen.queryByText("No matches")).toBeNull()
})

it("shows the reason without leaving skeletons when the first load fails", () => {
  renderMap(null, {
    loading: false,
    reading: false,
    error: "connection refused",
  })
  expect(screen.getByRole("alert")).toBeTruthy()
  expect(screen.queryByRole("region", { name: "Map canvas" })).toBeNull()
})
