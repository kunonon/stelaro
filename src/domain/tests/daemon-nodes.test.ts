import { expect, it } from "vitest"
import { daemonNodes, daemonSummary } from "@/domain/daemon-nodes"
import type { ResourceTable } from "@/domain/resource"
import type { WorkloadPod } from "@/domain/workload-pods"

const nodesOf = (
  nodes: Record<string, { labels?: object; [field: string]: unknown }>,
): ResourceTable => ({
  columns: [],
  rows: Object.entries(nodes).map(([name, { labels, ...spec }]) => ({
    key: name,
    name,
    namespace: null,
    cells: [],
    object: { metadata: { name, labels }, spec },
  })),
  truncated: false,
})
const podOn = (node: string, change: Partial<WorkloadPod> = {}, spec = {}) =>
  ({
    node,
    health: "ok",
    status: "Running",
    terminating: false,
    finished: false,
    row: { name: `ds-${node}`, object: { spec } },
    ...change,
  }) as WorkloadPod
const daemonSet = (spec: object = {}) => ({
  spec: { template: { spec } },
})
const target = (name: string) => ({
  affinity: {
    nodeAffinity: {
      requiredDuringSchedulingIgnoredDuringExecution: {
        nodeSelectorTerms: [
          {
            matchFields: [
              { key: "metadata.name", operator: "In", values: [name] },
            ],
          },
        ],
      },
    },
  },
})
const taint = (key: string, effect: string) => ({ taints: [{ key, effect }] })
const states = (nodes: ReturnType<typeof daemonNodes>) =>
  nodes.map(({ name, state }) => `${name} ${state}`)

it("separates running, not ready, not scheduled, missing and not targeted, listing ones needing care first", () => {
  const nodes = daemonNodes(
    daemonSet(),
    nodesOf({
      n1: {},
      n2: {},
      n3: {},
      n4: {},
      n5: taint("gpu", "NoSchedule"),
      // Allowed by tolerations the controller adds.
      n6: { unschedulable: true },
    }),
    [
      podOn("n1"),
      podOn("n2", { health: "failing", status: "CrashLoopBackOff" }),
      podOn("", { health: "progressing", status: "Pending" }, target("n3")),
      podOn("n6"),
    ],
  )
  expect(states(nodes)).toEqual([
    "n4 noPod",
    "n3 pending",
    "n2 notReady",
    "n1 running",
    "n6 running",
    "n5 notTargeted",
  ])
  // Text identical to the state name is not repeated.
  expect(nodes[1].reasons).toEqual([])
  expect(nodes[2].reasons).toEqual(["CrashLoopBackOff"])
  expect(nodes[5].reasons).toEqual(["Taint gpu:NoSchedule is not tolerated"])
  expect(daemonSummary(nodes)).toBe(
    "1 no pod, 1 pending, 1 not ready, 2 running, 1 not targeted",
  )
})

it("a Pod still running after no longer matching is running; notes whether the condition should delete it", () => {
  const nodes = daemonNodes(
    daemonSet(),
    nodesOf({
      n1: taint("gpu", "NoSchedule"),
      n2: taint("old", "NoExecute"),
    }),
    [podOn("n1"), podOn("n2")],
  )
  expect(states(nodes)).toEqual(["n1 running", "n2 running"])
  expect(nodes[0].reasons[0]).toBe("No longer matches. The running pod stays.")
  expect(nodes[1].reasons[0]).toBe(
    "No longer matches. The controller is expected to remove this pod.",
  )
})

it("when Pods are not fully read, Nodes without a found Pod are all undecided, keeping the condition reason", () => {
  const nodes = daemonNodes(
    daemonSet({ nodeSelector: { disk: "ssd" } }),
    nodesOf({ n1: { labels: { disk: "ssd" } }, n2: {} }),
    null,
  )
  expect(states(nodes)).toEqual(["n1 unknown", "n2 unknown"])
  expect(nodes[1].reasons).toEqual([
    "Pods were not fully read",
    "Node selector disk=ssd is not met: the label is not set",
  ])
})

it("a Node undecided due to an unknown operator is written as neither missing nor not targeted", () => {
  const nodes = daemonNodes(
    daemonSet({ tolerations: [{ key: "size", operator: "Gt", value: "1" }] }),
    nodesOf({ n1: taint("size", "NoSchedule") }),
    [],
  )
  expect(states(nodes)).toEqual(["n1 unknown"])
})

it("when two are on the same Node mid-update, picks the Pod not being deleted", () => {
  const [node] = daemonNodes(daemonSet(), nodesOf({ n1: {} }), [
    podOn("n1", { terminating: true }),
    podOn("n1", { health: "progressing", status: "ContainerCreating" }),
  ])
  expect(node.pod?.status).toBe("ContainerCreating")
  expect(node.state).toBe("notReady")
})
