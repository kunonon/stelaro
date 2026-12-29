import { describe, expect, it } from "vitest"
import {
  foldNotes,
  type OwnerRead,
  type RemovalReads,
  recreationText,
  removalNotes,
} from "@/domain/pod-removal"

const listed = (items: unknown[] | null, more: object = {}) => ({
  items,
  error: "",
  truncated: false,
  ...more,
})
const NONE: RemovalReads = {
  services: listed([]),
  budgets: listed([]),
  pods: listed([]),
}
const pod = (
  name: string,
  {
    owner,
    phase = "Running",
    ready = true,
    volumes = [],
  }: {
    owner?: [group: string, kind: string, name: string]
    phase?: string
    ready?: boolean
    volumes?: object[]
  } = {},
) => ({
  metadata: {
    name,
    uid: name,
    labels: { app: "web" },
    ownerReferences: owner
      ? [
          {
            apiVersion: owner[0] ? `${owner[0]}/v1` : "v1",
            kind: owner[1],
            name: owner[2],
            uid: "owner",
            controller: true,
          },
        ]
      : [],
  },
  spec: { volumes },
  status: {
    phase,
    conditions: [{ type: "Ready", status: ready ? "True" : "False" }],
  },
})
const found = (spec: object, more: object = {}): OwnerRead => ({
  state: "found",
  object: { metadata: { uid: "owner" }, spec, ...more },
})

describe("whether it is recreated", () => {
  const SET: [string, string, string] = ["apps", "ReplicaSet", "web-7d9f"]
  const DB: [string, string, string] = ["apps", "StatefulSet", "db"]
  it.each<[string, object, OwnerRead, string]>([
    ["no owner", pod("a"), { state: "checking" }, "Nothing will recreate"],
    [
      "ReplicaSet",
      pod("a", { owner: SET }),
      found({ replicas: 3 }),
      "Recreated by ReplicaSet web-7d9f.",
    ],
    [
      "a ReplicaSet with 0 replicas",
      pod("a", { owner: SET }),
      found({ replicas: 0 }),
      "is scaled to 0, so nothing recreates",
    ],
    [
      "only the name while reading",
      pod("a", { owner: SET }),
      { state: "checking" },
      "Controlled by ReplicaSet web-7d9f.",
    ],
    [
      "unreadable",
      pod("a", { owner: SET }),
      { state: "unknown", reason: "forbidden" },
      "Could not check whether it recreates this pod: forbidden",
    ],
    [
      "an owner that is gone",
      pod("a", { owner: SET }),
      { state: "missing" },
      "no longer exists",
    ],
    [
      "a recreated owner",
      pod("a", { owner: SET }),
      { state: "found", object: { metadata: { uid: "other" } } },
      "no longer exists",
    ],
    [
      "an owner being deleted",
      pod("a", { owner: SET }),
      found(
        { replicas: 3 },
        {
          metadata: { uid: "owner", deletionTimestamp: "2026-12-23T00:00:00Z" },
        },
      ),
      "is being deleted, so nothing recreates",
    ],
    [
      "ReplicaSet does not count finished Pods",
      pod("a", { owner: SET, phase: "Failed" }),
      found({ replicas: 3 }),
      "does not count this finished pod",
    ],
    [
      "StatefulSet recreates finished Pods too",
      pod("db-1", { owner: DB, phase: "Failed" }),
      found({ replicas: 3 }),
      "Recreated by StatefulSet db.",
    ],
    [
      "outside the number range",
      pod("db-3", { owner: DB }),
      found({ replicas: 3 }),
      "no longer needs this pod",
    ],
    [
      "a StatefulSet with a changed start number",
      pod("db-4", { owner: DB }),
      found({ replicas: 3, ordinals: { start: 2 } }),
      "Recreated by StatefulSet db.",
    ],
    [
      "static Pod",
      pod("a", { owner: ["", "Node", "node-1"] }),
      { state: "checking" },
      "The kubelet recreates this static pod",
    ],
    [
      "a running Job",
      pod("a", { owner: ["batch", "Job", "load"] }),
      found({}),
      "Job load may start another pod.",
    ],
    [
      "a finished Job",
      pod("a", { owner: ["batch", "Job", "load"] }),
      found(
        {},
        { status: { conditions: [{ type: "Complete", status: "True" }] } },
      ),
      "Job load has finished",
    ],
    [
      "an owner of unknown behavior",
      pod("a", { owner: ["kubeflow.org", "PyTorchJob", "train"] }),
      { state: "checking" },
      "Controlled by PyTorchJob train.",
    ],
  ])("%s", (_, target, owner, text) => {
    expect(recreationText(target, owner)).toContain(text)
  })
})

describe("what deletion would hurt", () => {
  const web = { metadata: { name: "web" }, spec: { selector: { app: "web" } } }

  it("writes nothing when nothing applies", () => {
    expect(removalNotes([pod("a")], NONE)).toEqual([])
  })

  it("writes it only for the last Ready Pod of a Service", () => {
    const services = listed([web])
    const notes = (removed: object, others: object[]) =>
      removalNotes([removed], { ...NONE, services, pods: listed(others) })
    expect(notes(pod("a"), [pod("a")])).toEqual([
      "This is the last ready pod of Service web.",
    ])
    expect(notes(pod("a"), [pod("a"), pod("b")])).toEqual([])
    expect(
      notes(pod("a"), [pod("a"), pod("b", { ready: false })]),
    ).toHaveLength(1)
    // If it is not Ready itself, deleting it does not reduce backends.
    expect(notes(pod("a", { ready: false }), [])).toEqual([])
  })

  it("does not write it for Services publishing not-ready Pods, ExternalName or Services without a selector", () => {
    const services = listed([
      {
        metadata: { name: "peers" },
        spec: { selector: { app: "web" }, publishNotReadyAddresses: true },
      },
      {
        metadata: { name: "outside" },
        spec: { selector: { app: "web" }, type: "ExternalName" },
      },
      { metadata: { name: "manual" }, spec: {} },
    ])
    expect(removalNotes([pod("a")], { ...NONE, services })).toEqual([])
  })

  it("does not call it the last Pod when the Pod list is cut off by the limit", () => {
    expect(
      removalNotes([pod("a")], {
        ...NONE,
        services: listed([web]),
        pods: listed([pod("a")], { truncated: true }),
      }),
    ).toEqual([
      "Could not check whether web keeps a ready pod: there are too many pods.",
    ])
  })

  it("mentions PodDisruptionBudget only when it lacks room, noting that a direct delete does not respect it", () => {
    const budget = (allowed: number, observedGeneration = 1) =>
      listed([
        {
          metadata: { name: "web", generation: 1 },
          spec: { selector: { matchLabels: { app: "web" } } },
          status: { disruptionsAllowed: allowed, observedGeneration },
        },
      ])
    const notes = (budgets: RemovalReads["budgets"], removed = [pod("a")]) =>
      removalNotes(removed, { ...NONE, budgets })
    expect(notes(budget(0))).toEqual([
      "PodDisruptionBudget web allows no disruptions now, but a direct delete does not respect it.",
    ])
    expect(notes(budget(1))).toEqual([])
    expect(notes(budget(1), [pod("a"), pod("b")])[0]).toContain(
      "allows only 1 disruption now",
    )
    // Values counted with previous settings, and finished Pods.
    expect(notes(budget(0, 0))).toEqual([])
    expect(notes(budget(0), [pod("a", { phase: "Failed" })])).toEqual([])
  })

  it("writes that emptyDir contents are lost, with the name", () => {
    const volumes = [
      { name: "cache", emptyDir: {} },
      { name: "config", configMap: {} },
    ]
    expect(removalNotes([pod("a", { volumes })], NONE)).toEqual([
      "The contents of its emptyDir volume (cache) are lost.",
    ])
  })

  it("writes that unreadable kinds could not be checked", () => {
    const refused = listed(null, { error: "forbidden" })
    expect(
      removalNotes([pod("a")], {
        services: refused,
        budgets: refused,
        pods: refused,
      }),
    ).toEqual([
      "Could not check Services: forbidden.",
      "Could not check PodDisruptionBudgets: forbidden.",
      "Could not check other pods: forbidden.",
    ])
  })
})

it("folds excess lines into the last line when there are too many", () => {
  expect(foldNotes(["a", "b"], 2)).toEqual(["a", "b"])
  expect(foldNotes(["a", "b", "c"], 2)).toEqual(["a", "b c"])
})
