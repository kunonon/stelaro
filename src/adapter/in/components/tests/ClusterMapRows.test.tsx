import { cleanup, render, screen } from "@testing-library/react"
import { afterEach, expect, it } from "vitest"
import { StatefulClusterMap as ClusterMap } from "@/adapter/in/components/tests/StatefulClusterMap"
import type { ClusterMapData, MapPod } from "@/domain/cluster-map"
import { mapPod } from "@/domain/tests/cluster-map-data"

afterEach(cleanup)

const pod = (name: string, extra: Partial<MapPod> = {}): MapPod =>
  mapPod("shop", name, {
    owner: {
      apiVersion: "v1",
      kind: "ReplicationController",
      name: "legacy",
      uid: "rc-1",
      controller: true,
    },
    node: null,
    ...extra,
  })

const data: ClusterMapData = {
  namespaces: [],
  pods: [pod("legacy-a")],
  workloads: [],
  services: [],
  ingresses: [],
  networkPolicies: [],
  failed: [],
  truncated: [],
  otherPolicyApis: [],
}

const renderMap = () =>
  render(
    <ClusterMap
      data={data}
      loading={false}
      progress={null}
      reading={false}
      error=""
      onRefresh={() => {}}
      onOpen={() => {}}
      onShowNamespace={() => {}}
    />,
  )

it("shows the full name of a kind with no known abbreviation without cutting mid-word", () => {
  renderMap()
  expect(screen.getByText("ReplicationController")).toBeTruthy()
  expect(screen.queryByText("replic")).toBeNull()
})

it("widens the count column to fit long values so they do not overlap the right column", () => {
  renderMap()
  const count = screen.getByText("1/1")
  expect(count.className).toContain("min-w-8")
  expect(count.className).not.toMatch(/(^|\s)w-8(\s|$)/)
})

it("extends only the hit area of Pod dots vertically, keeping their visual size", () => {
  renderMap()
  const dot = screen.getByRole("button", { name: /^Pod legacy-a:/ })
  expect(dot.className).toContain("size-3.5")
  expect(dot.className).toContain("after:-inset-y-1.5")
})

it("keeps the selected background shade when hovering the selected Pod dot (not ghost's selected-hover)", () => {
  renderMap()
  const classes = screen
    .getByRole("button", { name: /^Pod legacy-a:/ })
    .className.split(" ")
  expect(classes).toContain("aria-pressed:hover:bg-selected")
  expect(classes).not.toContain("aria-pressed:hover:bg-selected-hover")
})

it("adds the HPA range and warning as text to workload rows", () => {
  render(
    <ClusterMap
      data={{
        ...data,
        autoscalers: [
          {
            kind: "HorizontalPodAutoscaler",
            metadata: { name: "legacy", namespace: "shop", uid: "h1" },
            spec: {
              scaleTargetRef: {
                apiVersion: "v1",
                kind: "ReplicationController",
                name: "legacy",
              },
              minReplicas: 1,
              maxReplicas: 3,
            },
            status: {
              conditions: [
                {
                  type: "ScalingLimited",
                  status: "True",
                  reason: "TooManyReplicas",
                },
              ],
            },
          },
        ],
      }}
      loading={false}
      progress={null}
      reading={false}
      error=""
      onRefresh={() => {}}
      onOpen={() => {}}
      onShowNamespace={() => {}}
    />,
  )
  expect(screen.getByText(/^HPA 1–3/).textContent).toBe("HPA 1–3 at max")
  expect(screen.getByText("at max").className).toContain("text-warning")
})
