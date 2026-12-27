import { expect, it } from "vitest"
import { type NodeAllocation, nodeAllocation } from "@/domain/allocation"
import {
  compareNodes,
  gatedNote,
  isUnscheduled,
  notEvaluated,
} from "@/domain/node-comparison"
import type { ResourceRow } from "@/domain/resource"

const row = {} as ResourceRow
const node = (
  name: string,
  cpu: string,
  used: number | null,
  spec: object = {},
): NodeAllocation =>
  nodeAllocation(
    {
      metadata: { name },
      spec,
      status: { allocatable: { cpu, memory: "8Gi", pods: "10" } },
    },
    used === null
      ? null
      : [
          {
            row,
            node: name,
            daemonSet: false,
            amounts: new Map([
              ["cpu", used],
              ["pods", 1],
            ]),
          },
        ],
  )
const pod = (
  requests: object,
  spec: object = {},
  reason = "Unschedulable",
) => ({
  spec: { containers: [{ resources: { requests } }], ...spec },
  status: {
    conditions: [{ type: "PodScheduled", status: "False", reason }],
  },
})
const taints = [{ key: "gpu", value: "true", effect: "NoSchedule" }]

it("lists insufficient amounts and unmet conditions, ordered by fewest failed conditions, then name", () => {
  expect(
    compareNodes(pod({ cpu: "8" }, { nodeSelector: { disk: "ssd" } }), [
      node("n10", "4", 2000, { taints }),
      node("n9", "16", 1000),
      node("n2", "16", 1000),
    ]),
  ).toEqual([
    {
      name: "n2",
      unmet: ["Node selector disk=ssd is not met: the label is not set"],
      unknown: [],
    },
    {
      name: "n9",
      unmet: ["Node selector disk=ssd is not met: the label is not set"],
      unknown: [],
    },
    {
      name: "n10",
      unmet: [
        "CPU: needs 8, free 2",
        "Taint gpu=true:NoSchedule is not tolerated",
        "Node selector disk=ssd is not met: the label is not set",
      ],
      unknown: [],
    },
  ])
})

it("adds the difference when the written amounts look the same", () => {
  const nearly = nodeAllocation(
    {
      metadata: { name: "n1" },
      status: { allocatable: { memory: "10740000000", pods: "10" } },
    },
    [],
  )
  const [compared] = compareNodes(pod({ memory: "10760000000" }), [nearly])
  expect(compared.unmet).toEqual([
    "Memory: needs 10.0Gi, free 10.0Gi (short by 19Mi)",
  ])
})

it("does not decide free capacity unless Pods are fully read, and marks as unfit only what even a whole Node cannot satisfy", () => {
  expect(compareNodes(pod({ cpu: "8" }), [node("n1", "16", null)])).toEqual([
    {
      name: "n1",
      unmet: [],
      unknown: ["CPU, Pods: the free amount is unknown"],
    },
  ])
  expect(compareNodes(pod({ cpu: "80" }), [node("n1", "16", null)])[0]).toEqual(
    {
      name: "n1",
      unmet: ["CPU: needs 80, allocatable 16"],
      unknown: ["Pods: the free amount is unknown"],
    },
  )
})

it("lists only conditions this Pod uses that are not evaluated", () => {
  expect(notEvaluated(pod({}))).toEqual([])
  const required = {
    requiredDuringSchedulingIgnoredDuringExecution: [{}],
  }
  expect(
    notEvaluated(
      pod(
        {},
        {
          affinity: { podAffinity: required, podAntiAffinity: required },
          topologySpreadConstraints: [{ whenUnsatisfiable: "DoNotSchedule" }],
          volumes: [
            { configMap: {} },
            { persistentVolumeClaim: { claimName: "data" } },
          ],
          initContainers: [{ ports: [{ hostPort: 80 }] }],
          resourceClaims: [{ name: "gpu" }],
        },
      ),
    ),
  ).toEqual([
    "pod affinity",
    "pod anti-affinity",
    "topology spread",
    "volumes",
    "host ports",
    "resource claims",
  ])
  expect(
    notEvaluated(pod({}, { volumes: [{ configMap: {} }, { emptyDir: {} }] })),
  ).toEqual([])
})

it("targets only Pods with PodScheduled False and no Node, and writes that nothing has been tried yet while gated", () => {
  expect(isUnscheduled(pod({}))).toBe(true)
  expect(isUnscheduled(pod({}, { nodeName: "n1" }))).toBe(false)
  expect(isUnscheduled({ spec: {}, status: {} })).toBe(false)
  expect(isUnscheduled(null)).toBe(false)
  expect(gatedNote(pod({}))).toBe("")
  expect(
    gatedNote(
      pod({}, { schedulingGates: [{ name: "a/b" }] }, "SchedulingGated"),
    ),
  ).toContain("these scheduling gates are removed: a/b.")
})
