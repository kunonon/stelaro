import { expect, it } from "vitest"
import { daemonTolerations, nodeFit, targetNodeOf } from "@/domain/node-fit"

const nodeOf = (
  spec: object = {},
  labels: Record<string, string> = {},
  name = "n1",
) => ({ metadata: { name, labels }, spec })
const taint = (key: string, effect: string, value?: string) => ({
  key,
  effect,
  ...(value && { value }),
})
const affinity = (...nodeSelectorTerms: object[]) => ({
  affinity: {
    nodeAffinity: {
      requiredDuringSchedulingIgnoredDuringExecution: { nodeSelectorTerms },
    },
  },
})
const where = (key: string, operator: string, ...values: string[]) => ({
  matchExpressions: [{ key, operator, values }],
})
const unmet = (...args: Parameters<typeof nodeFit>) =>
  nodeFit(...args).unmet.map(({ text }) => text)

it("lists only untolerated NoSchedule and NoExecute, not PreferNoSchedule", () => {
  const node = nodeOf({
    taints: [
      taint("gpu", "NoSchedule", "true"),
      taint("old", "NoExecute"),
      taint("soft", "PreferNoSchedule"),
    ],
  })
  expect(nodeFit({}, node).unmet).toEqual([
    {
      kind: "taint",
      text: "Taint gpu=true:NoSchedule is not tolerated",
      evicts: false,
    },
    {
      kind: "taint",
      text: "Taint old:NoExecute is not tolerated",
      evicts: true,
    },
  ])
  expect(
    unmet(
      {
        tolerations: [
          { key: "gpu", value: "true", effect: "NoSchedule" },
          { key: "old", operator: "Exists" },
        ],
      },
      node,
    ),
  ).toEqual([])
  // A different value is not tolerated. Exists without a key tolerates everything.
  expect(
    unmet({ tolerations: [{ key: "gpu", value: "false" }] }, node),
  ).toHaveLength(2)
  expect(unmet({ tolerations: [{ operator: "Exists" }] }, node)).toEqual([])
})

it("a toleration with an unknown operator is undecidable, and decided if another toleration tolerates it", () => {
  const node = nodeOf({ taints: [taint("size", "NoSchedule", "4")] })
  const greater = { key: "size", operator: "Gt", value: "2" }
  expect(nodeFit({ tolerations: [greater] }, node)).toEqual({
    unmet: [],
    unknown: ["Can't evaluate the toleration of taint size=4:NoSchedule"],
  })
  expect(
    nodeFit({ tolerations: [greater, { operator: "Exists" }] }, node),
  ).toEqual({ unmet: [], unknown: [] })
  // If the key differs, it is irrelevant even with an unknown operator.
  expect(
    nodeFit({ tolerations: [{ ...greater, key: "other" }] }, node).unmet,
  ).toHaveLength(1)
})

it("does not count cordon twice with its taint, and removes it when a toleration tolerates it", () => {
  const node = nodeOf({
    unschedulable: true,
    taints: [taint("node.kubernetes.io/unschedulable", "NoSchedule")],
  })
  expect(unmet({}, node)).toEqual(["Node is cordoned"])
  expect(unmet({ tolerations: [{ operator: "Exists" }] }, node)).toEqual([])
})

it("nodeSelector distinguishes a different value from a missing label", () => {
  const spec = { nodeSelector: { disk: "ssd", zone: "a", constructor: "x" } }
  expect(unmet(spec, nodeOf({}, { disk: "hdd", zone: "a" }))).toEqual([
    "Node selector disk=ssd is not met: the label is hdd",
    "Node selector constructor=x is not met: the label is not set",
  ])
})

it("affinity needs any one term, and all conditions within a term", () => {
  const node = nodeOf({}, { zone: "b", cores: "8" })
  expect(
    unmet(affinity(where("zone", "In", "a"), where("zone", "In", "b")), node),
  ).toEqual([])
  expect(
    unmet(
      affinity({
        matchExpressions: [
          { key: "zone", operator: "In", values: ["b"] },
          { key: "cores", operator: "Gt", values: ["8"] },
        ],
      }),
      node,
    ),
  ).toEqual(["Node affinity is not met: cores > 8"])
  expect(unmet(affinity(where("cores", "Gt", "7")), node)).toEqual([])
  expect(unmet(affinity(where("cores", "Lt", "10")), node)).toEqual([])
  // A non-integer label does not satisfy greater-than or less-than conditions.
  expect(unmet(affinity(where("zone", "Lt", "10")), node)).toHaveLength(1)
  // An empty term and a spec without terms match nothing.
  expect(unmet(affinity({}), node)).toHaveLength(1)
  expect(unmet(affinity(), node)).toEqual([
    "Node affinity is not met: it has no terms",
  ])
  // preferred is not used as a reason.
  expect(
    unmet(
      {
        affinity: {
          nodeAffinity: {
            preferredDuringSchedulingIgnoredDuringExecution: [{}],
          },
        },
      },
      node,
    ),
  ).toEqual([])
})

it("affinity with an unknown operator is undecidable only when other conditions do not decide it", () => {
  const node = nodeOf({}, { zone: "b" })
  const odd = { key: "zone", operator: "Like", values: ["b*"] }
  expect(nodeFit(affinity({ matchExpressions: [odd] }), node)).toEqual({
    unmet: [],
    unknown: ["Can't evaluate node affinity zone Like b*"],
  })
  // If a condition in the same term fails, it is decided not to match.
  expect(
    nodeFit(
      affinity({
        matchExpressions: [odd, { key: "zone", operator: "In", values: ["a"] }],
      }),
      node,
    ).unmet,
  ).toHaveLength(1)
  // If another term is satisfied, it is decided to match.
  expect(
    nodeFit(
      affinity({ matchExpressions: [odd] }, where("zone", "Exists")),
      node,
    ),
  ).toEqual({ unmet: [], unknown: [] })
})

it("evaluates the Node targeted by matchFields and extracts its name", () => {
  const spec = affinity({
    matchFields: [{ key: "metadata.name", operator: "In", values: ["n1"] }],
  })
  expect(unmet(spec, nodeOf())).toEqual([])
  expect(unmet(spec, nodeOf({}, {}, "n2"))).toHaveLength(1)
  expect(targetNodeOf(spec)).toBe("n1")
  expect(targetNodeOf({})).toBe("")
})

it("includes the tolerations the DaemonSet controller adds, adding network-unavailable only for hostNetwork", () => {
  const node = nodeOf({
    unschedulable: true,
    taints: [
      taint("node.kubernetes.io/not-ready", "NoExecute"),
      taint("node.kubernetes.io/disk-pressure", "NoSchedule"),
      taint("node.kubernetes.io/network-unavailable", "NoSchedule"),
    ],
  })
  expect(unmet({}, node, daemonTolerations({}))).toEqual([
    "Taint node.kubernetes.io/network-unavailable:NoSchedule is not tolerated",
  ])
  const host = { hostNetwork: true }
  expect(unmet(host, node, daemonTolerations(host))).toEqual([])
})
