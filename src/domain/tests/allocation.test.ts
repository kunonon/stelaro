import { expect, it } from "vitest"
import {
  allocationCell,
  extendedResources,
  freeOf,
  freeSummary,
  heldText,
  nodeAllocations,
  shareText,
  shownResources,
} from "@/domain/allocation"
import type { ResourceTable } from "@/domain/resource"

const tableOf = (
  objects: { metadata: { name: string } }[],
  truncated = false,
): ResourceTable => ({
  columns: [],
  rows: objects.map((object) => ({
    key: object.metadata.name,
    name: object.metadata.name,
    namespace: null,
    cells: [],
    object,
  })),
  truncated,
})
const node = (
  name: string,
  cpu: string,
  spec: object = {},
  more: Record<string, string> = {},
) => ({
  metadata: { name },
  spec,
  status: {
    allocatable: { cpu, memory: "8Gi", pods: "110", ...more },
    capacity: { cpu, memory: "8Gi", pods: "110", ...more },
  },
})
const pod = (
  name: string,
  nodeName: string,
  requests: Record<string, string>,
  { owner = "ReplicaSet", phase = "Running" } = {},
) => ({
  metadata: {
    name,
    ownerReferences: [
      { apiVersion: "apps/v1", kind: owner, controller: true, uid: "1" },
    ],
  },
  spec: { nodeName, containers: [{ resources: { requests } }] },
  status: { phase },
})

const GPU = "nvidia.com/gpu"
const taints = [{ key: "gpu", effect: "NoSchedule" }]
const NODES = tableOf([
  node("n1", "4"),
  node("n2", "8", { taints }, { [GPU]: "8", "kubernetes.io/odd": "1" }),
  node("n3", "16", { unschedulable: true }),
])
const PODS = tableOf([
  pod("a", "n1", { cpu: "1500m" }),
  pod("b", "n1", { cpu: "500m" }, { owner: "DaemonSet" }),
  pod("done", "n1", { cpu: "2" }, { phase: "Succeeded" }),
  pod("g", "n2", { cpu: "1", [GPU]: "3" }),
  pod("waiting", "", { cpu: "9" }),
])

it("aggregates requests, DaemonSet share and Pod count per Node, excluding finished and unscheduled Pods", () => {
  const [n1, n2, n3] = nodeAllocations(NODES, PODS)
  expect(heldText(n1, "cpu")).toBe("2 of 4 requested, 500m by DaemonSets")
  expect(heldText(n1, "pods")).toBe("2 of 110, 1 by DaemonSets")
  expect(freeOf(n1, "cpu")).toBe(2000)
  expect(freeOf(n2, GPU)).toBe(5)
  expect(n2.taints).toEqual(["gpu:NoSchedule"])
  expect(n3.cordoned).toBe(true)
  expect(freeOf(n3, "cpu")).toBe(16000)
})

it("the heading shows total free and the most on one Node, listing tainted Nodes separately", () => {
  const open = nodeAllocations(NODES, PODS).filter(({ cordoned }) => !cordoned)
  expect(freeSummary(open, "cpu")).toEqual([
    "9 of 12 CPU is free on 2 nodes. The most free on one node is 7.",
    "7 of the free amount is on nodes with taints. Only pods that tolerate them can use it.",
  ])
  // A Node that does not have the resource is not counted in the number of Nodes.
  expect(freeSummary(open, GPU)[0]).toBe(
    `5 of 8 ${GPU} is free on 1 node. The most free on one node is 5.`,
  )
})

it("does not determine requests and free if Pods are unreadable or cut off at the limit", () => {
  for (const pods of [null, { ...PODS, truncated: true }]) {
    const all = nodeAllocations(NODES, pods)
    expect(all[0].held).toBeNull()
    expect(freeOf(all[0], "cpu")).toBeNull()
    expect(freeSummary(all, "cpu")).toEqual([])
    expect(heldText(all[0], "cpu")).toBe("4 allocatable")
    // The requests line is not drawn.
    expect(allocationCell("cpu", all[0], 1000)?.gauge).toMatchObject({
      fill: 0.25,
      mark: null,
    })
  }
})

it("selects only extended resources that have at least one in the cluster", () => {
  const all = nodeAllocations(
    tableOf([
      ...NODES.rows.map(({ object }) => object),
      node("n4", "1", {}, { "amd.com/gpu": "0" }),
    ] as never),
    PODS,
  )
  expect(extendedResources(all)).toEqual([GPU])
  expect(shownResources(all[0])).toEqual(["cpu", "memory", "pods"])
  expect(shownResources(all[1])).toEqual(["cpu", "memory", "pods", GPU])
})

it("the bar width is allocatable, and without usage only the line is drawn without fill", () => {
  const [n1] = nodeAllocations(NODES, PODS)
  const cell = allocationCell("cpu", n1, 1000)
  expect(cell?.gauge).toMatchObject({ fill: 0.25, mark: 0.5 })
  expect(cell?.detail).toBe("Usage 1 (25%) · Requested 2 (50%) · Allocatable 4")
  expect(cell && shareText(cell)).toBe("req 50% · used 25%")
  const pods = allocationCell("pods", n1, null)
  expect(pods?.gauge.fill).toBe(0)
  expect(pods?.detail).toBe("Requested 2 (2%) · Allocatable 110")
  expect(allocationCell(GPU, n1, null)).toBeNull()
})
