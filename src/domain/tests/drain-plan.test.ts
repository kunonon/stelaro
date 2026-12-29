import { expect, it } from "vitest"
import {
  type Drain,
  type DrainReads,
  drainLine,
  drainPlan,
  drainProgress,
  sentPods,
} from "@/domain/drain-plan"
import type { Listed } from "@/domain/read-note"

type Fields = Record<string, unknown>
const all = (...items: unknown[]): Listed => ({
  items,
  error: "",
  truncated: false,
})
const unread = (error: string): Listed => ({
  items: null,
  error,
  truncated: false,
})
const owner = (kind: string) => [
  { apiVersion: "apps/v1", kind, name: "own", uid: "o", controller: true },
]
const pod = (
  name: string,
  { metadata = {}, spec = {}, phase = "Running" } = {} as {
    metadata?: Fields
    spec?: Fields
    phase?: string
  },
) => ({
  metadata: {
    name,
    namespace: "shop",
    uid: `uid-${name}`,
    labels: { app: name },
    ownerReferences: owner("ReplicaSet"),
    ...metadata,
  },
  spec: { nodeName: "n1", ...spec },
  status: { phase, conditions: [{ type: "Ready", status: "True" }] },
})
const node = (name: string, { ready = "True", ...spec } = {} as Fields) => ({
  metadata: { name, labels: { "kubernetes.io/hostname": name } },
  spec,
  status: { conditions: [{ type: "Ready", status: ready }] },
})
const budget = (name: string, app: string, allowed: number) => ({
  metadata: { name, namespace: "shop", generation: 1 },
  spec: { selector: { matchLabels: { app } } },
  status: {
    disruptionsAllowed: allowed,
    observedGeneration: 1,
    currentHealthy: 2,
    desiredHealthy: 2,
  },
})
const volume = (
  name: string,
  claim: string,
  spec: Fields,
  phase = "Bound",
) => ({
  metadata: { name },
  spec: { claimRef: { namespace: "shop", name: claim }, ...spec },
  status: { phase },
})
const onHost = (...hosts: string[]) => ({
  nodeAffinity: {
    required: {
      nodeSelectorTerms: [
        {
          matchExpressions: [
            { key: "kubernetes.io/hostname", operator: "In", values: hosts },
          ],
        },
      ],
    },
  },
})
const claims = (claimName: string) => ({
  volumes: [{ name: "data", persistentVolumeClaim: { claimName } }],
})

const NODES = all(node("n1"), node("n2"))
function planOf(pods: unknown[], reads: Partial<DrainReads> = {}) {
  const plan = drainPlan("n1", {
    pods: all(...pods),
    budgets: all(),
    volumes: all(),
    nodes: NODES,
    ...reads,
  })
  if (!plan) throw new Error("no plan")
  return plan
}
const groupsOf = (pods: unknown[], reads?: Partial<DrainReads>) =>
  Object.fromEntries(
    planOf(pods, reads).pods.map(({ name, groups }) => [name, groups]),
  )

it("splits into blockers, what is lost and what remains, and one Pod can be in two or more", () => {
  const plan = planOf(
    [
      pod("plain"),
      pod("held"),
      pod("bare", {
        metadata: { ownerReferences: undefined },
        spec: { volumes: [{ name: "cache", emptyDir: {} }] },
      }),
      pod("daemon", { metadata: { ownerReferences: owner("DaemonSet") } }),
      pod("static", {
        metadata: { annotations: { "kubernetes.io/config.mirror": "abc" } },
      }),
      pod("going", { metadata: { deletionTimestamp: "2026-12-23T00:00:00Z" } }),
      pod("finished", {
        phase: "Succeeded",
        metadata: { ownerReferences: undefined },
        spec: { volumes: [{ name: "cache", emptyDir: {} }] },
      }),
    ],
    { budgets: all(budget("web", "held", 0)) },
  )
  expect(plan.pods.map(({ name, groups }) => [name, groups])).toEqual([
    ["plain", ["clear"]],
    ["held", ["budget"]],
    ["bare", ["unmanaged", "emptyDir"]],
    ["daemon", ["stays"]],
    ["static", ["stays"]],
    ["going", ["terminating"]],
    ["finished", ["clear"]],
  ])
  expect(plan.evict.map(({ name }) => name)).toEqual([
    "plain",
    "held",
    "bare",
    "finished",
  ])
  expect(plan.pods[2].facts).toEqual([
    "No controller recreates it",
    "emptyDir cache",
  ])
})

it("shows a PersistentVolume pinned to this Node with its name and terms", () => {
  const reads = {
    volumes: all(
      volume("pv-local", "local", {
        local: { path: "/data" },
        ...onHost("n1"),
      }),
      volume("pv-here", "here", { csi: { driver: "x" }, ...onHost("n1") }),
      volume("pv-both", "both", {
        csi: { driver: "x" },
        ...onHost("n1", "n2"),
      }),
      volume("pv-old", "old", onHost("n1"), "Released"),
    ),
  }
  const pods = ["local", "here", "both", "old"].map((name) =>
    pod(name, { spec: claims(name) }),
  )
  const plan = planOf(pods, reads)
  expect(plan.pods.map(({ groups }) => groups)).toEqual([
    ["pinned"],
    ["pinned"],
    ["clear"],
    // The one for the previous PersistentVolumeClaim is not used.
    ["undecided"],
  ])
  expect(plan.pods[0].facts).toEqual([
    "PersistentVolume pv-local is a directory on n1",
  ])
  expect(plan.pods[1].facts[0]).toContain(
    "No other node can use PersistentVolume pv-here",
  )
})

it("does not claim there are no blockers when a list is unreadable or cut off", () => {
  const pods = [pod("plain"), pod("data", { spec: claims("data") })]
  expect(groupsOf(pods, { budgets: unread("forbidden") })).toEqual({
    plain: ["undecided"],
    data: ["undecided"],
  })
  expect(groupsOf(pods, { volumes: unread("forbidden") })).toEqual({
    plain: ["clear"],
    data: ["undecided"],
  })
  expect(
    groupsOf(pods, { budgets: { ...all(), truncated: true } }).plain,
  ).toEqual(["undecided"])
  // If other Nodes cannot be read, whether a CSI volume can move cannot be determined either.
  expect(
    groupsOf([pod("data", { spec: claims("data") })], {
      volumes: all(volume("pv", "data", { csi: {}, ...onHost("n1") })),
      nodes: unread("forbidden"),
    }),
  ).toEqual({ data: ["undecided"] })
  // No plan is made unless all Pods have been read.
  const none = { budgets: all(), volumes: all(), nodes: NODES }
  expect(drainPlan("n1", { ...none, pods: unread("forbidden") })).toBeNull()
  expect(
    drainPlan("n1", { ...none, pods: { ...all(), truncated: true } }),
  ).toBeNull()
})

it("says so only when it is known that no other Ready Node matches the terms", () => {
  const picky = pod("picky", { spec: { nodeSelector: { disk: "ssd" } } })
  expect(groupsOf([picky])).toEqual({ picky: ["noFit"] })
  expect(planOf([picky]).pods[0].facts[0]).toContain(
    "n2: Node selector disk=ssd",
  )
  // A Node that is not Ready does not count as a place to schedule.
  const alone = planOf([pod("plain")], {
    nodes: all(node("n1"), node("n2", { ready: "Unknown" })),
  })
  expect(alone.pods[0].groups).toEqual(["clear"])
  expect(alone.notes).toEqual([
    "There is no other Ready node, so pods that are recreated stay Pending.",
  ])
  expect(
    planOf([picky], { nodes: unread("forbidden") }).pods[0].groups,
  ).toEqual(["clear"])
})

it("says Pods are evicted in turn when more Pods share a PodDisruptionBudget than it allows", () => {
  const labels = { app: "web" }
  const pods = ["a", "b", "c"].map((name) =>
    pod(name, { metadata: { labels } }),
  )
  expect(planOf(pods, { budgets: all(budget("web", "web", 1)) }).notes).toEqual(
    [
      "PodDisruptionBudget web in shop allows 1 disruption now and covers 3 pods here, so they leave in turns.",
    ],
  )
  expect(planOf(pods, { budgets: all(budget("web", "web", 3)) }).notes).toEqual(
    [],
  )
})

it("does not send a Pod matched by multiple PodDisruptionBudgets, and sends finished and Pending Pods", () => {
  const labels = { app: "web" }
  const plan = planOf(
    [
      pod("running", { metadata: { labels } }),
      pod("done", { metadata: { labels }, phase: "Succeeded" }),
      pod("pending", { metadata: { labels }, phase: "Pending" }),
    ],
    { budgets: all(budget("one", "web", 5), budget("two", "web", 5)) },
  )
  expect(
    plan.evict.map(({ name, problem }) => [name, Boolean(problem)]),
  ).toEqual([
    ["running", true],
    ["done", false],
    ["pending", false],
  ])
  // It is not put in the groups that are evicted after waiting.
  expect(plan.pods[0].groups).toEqual(["refused"])
  expect(sentPods(plan).map(({ name }) => name)).toEqual(["done", "pending"])
})

const DRAIN: Drain = {
  id: "d",
  node: "n1",
  pods: new Set(["uid-a", "uid-b"]),
  cordoned: true,
  evicted: new Set(),
}
const NONE = new Map<string, number>()
const lineOf = (
  drain: Drain,
  pods: unknown[],
  running = false,
  waiting: ReadonlyMap<string, number> = NONE,
) => drainLine(drain, drainProgress(drain, pods), { running, waiting })

it("writes what is left and the PodDisruptionBudgets being waited on while in progress", () => {
  expect(
    lineOf(DRAIN, [pod("a"), pod("b")], true, new Map([["web", 1]])),
  ).toEqual({
    tone: "progress",
    text: "Draining n1: 2 of 2 pods left, 1 waiting for PodDisruptionBudget web",
  })
})

it("decides completion by the Pods remaining on the Node, and does not call a partial stop done", () => {
  const going = pod("a", { metadata: { deletionTimestamp: "x" } })
  const daemon = pod("d", {
    metadata: { ownerReferences: owner("DaemonSet") },
  })
  expect(lineOf(DRAIN, [going, daemon])).toEqual({
    tone: "progress",
    text: "Draining n1: 1 of 2 pods left, 1 terminating",
  })
  expect(lineOf(DRAIN, [daemon])).toEqual({
    tone: "done",
    text: "Drained n1. It was left cordoned. 1 DaemonSet pod stays.",
  })
  expect(lineOf(DRAIN, [pod("late")])).toMatchObject({ tone: "note" })
  expect(lineOf(DRAIN, [pod("a"), going])).toMatchObject({
    tone: "failed",
    text: "The drain of n1 stopped. 1 pod was not evicted. The node was left cordoned.",
  })
  // A list read right after acceptance does not yet carry the deletion mark.
  expect(
    lineOf({ ...DRAIN, evicted: new Set(["uid-a"]) }, [pod("a")]),
  ).toMatchObject({ tone: "progress" })
  expect(lineOf({ ...DRAIN, cordoned: false }, [pod("a")])).toMatchObject({
    tone: "failed",
    text: "Nothing was evicted, because n1 could not be confirmed as cordoned.",
  })
})

it("marks a Debug copy made by this tab as such", () => {
  const copy = pod("debug", { metadata: { ownerReferences: undefined } })
  const plan = drainPlan(
    "n1",
    { pods: all(copy), budgets: all(), volumes: all(), nodes: NODES },
    new Set(["uid-debug"]),
  )
  expect(plan?.pods[0].facts[0]).toContain("Debug copy made from this tab")
})
