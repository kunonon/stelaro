import { expect, it } from "vitest"
import {
  labelColumn,
  labelDifferenceNote,
  labelDifferenceNotes,
} from "@/domain/label-differences"
import type { WorkloadPod } from "@/domain/workload-pods"

const pod = (
  uid: string,
  labels: Record<string, string>,
  { owner = "s1", phase = "Running" } = {},
) => ({
  metadata: {
    uid,
    labels,
    ownerReferences: owner
      ? [
          {
            apiVersion: "apps/v1",
            kind: "StatefulSet",
            uid: owner,
            controller: true,
          },
        ]
      : [],
  },
  status: { phase },
})
const listed = (items: unknown[] | null, more = {}) => ({
  items,
  error: "",
  truncated: false,
  ...more,
})
const line = (object: ReturnType<typeof pod>, more = {}) =>
  ({
    row: { key: object.metadata.uid, object },
    owned: true,
    finished: false,
    ...more,
  }) as unknown as WorkloadPod

it("shows in the table only labels with differing values, excluding index, name, version and placement labels", () => {
  const generated = (at: number) => ({
    app: "db",
    "apps.kubernetes.io/pod-index": String(at),
    "statefulset.kubernetes.io/pod-name": `db-${at}`,
    "controller-revision-hash": `r${at}`,
    "topology.kubernetes.io/zone": `zone-${at}`,
    "topology.kubernetes.io/region": `region-${at}`,
  })
  expect(
    labelColumn([line(pod("a", generated(0))), line(pod("b", generated(1)))]),
  ).toBeNull()
  expect(labelColumn([])).toBeNull()
  const column = labelColumn([
    line(pod("a", { ...generated(0), role: "primary" })),
    line(pod("b", { ...generated(1), role: "replica", shard: "1" })),
    // Pods with a different owner and finished Pods are not compared.
    line(pod("c", { role: "x" }), { owned: false }),
    line(pod("d", { role: "y" }), { finished: true }),
  ])
  expect([...(column ?? [])]).toEqual([
    ["a", "role=primary, shard not set"],
    ["b", "role=replica, shard=1"],
  ])
})

it("shows in the question values compared with Pods of the same owner, from the list read at the time of asking", () => {
  // The object in the UI is from before the role moved.
  const stale = pod("a", { role: "replica" })
  const others = [
    pod("b", { role: "replica" }),
    pod("c", { role: "other" }, { owner: "s2" }),
    pod("d", { role: "done" }, { phase: "Failed" }),
  ]
  expect(
    labelDifferenceNote(
      stale,
      listed([pod("a", { role: "primary" }), ...others]),
    ),
  ).toBe("Label role=primary (other pods: replica).")
  expect(labelDifferenceNote(stale, listed([pod("a", {}), ...others]))).toBe(
    "Label role not set (other pods: replica).",
  )
  // No differences, no other Pods, no owner.
  expect(labelDifferenceNote(stale, listed([stale, ...others]))).toBeNull()
  expect(labelDifferenceNote(stale, listed([stale]))).toBeNull()
  expect(
    labelDifferenceNote(pod("a", {}, { owner: "" }), listed([])),
  ).toBeNull()
})

it("writes that it could not be checked when the list is unreadable, lacks this Pod, or is cut off with no difference found", () => {
  const own = pod("a", { role: "replica" })
  const said =
    "Could not check how this pod's labels differ from the other pods"
  expect(labelDifferenceNote(own, listed(null, { error: "Forbidden" }))).toBe(
    `${said}: Forbidden.`,
  )
  expect(labelDifferenceNote(own, listed([pod("b", {})]))).toBe(
    `${said}: it was not found.`,
  )
  expect(labelDifferenceNote(own, listed([own], { truncated: true }))).toBe(
    `${said}: there are too many pods.`,
  )
})

it("writes each Pod by name when deleting in bulk, turning the excess into a remaining count", () => {
  const named = (name: string, role: string, namespace = "shop") => {
    const { metadata, ...rest } = pod(name, { role }, { owner: namespace })
    return { metadata: { ...metadata, name, namespace }, ...rest }
  }
  const shop = [
    named("db-0", "primary"),
    named("db-1", "replica"),
    named("db-2", "replica"),
  ]
  expect(labelDifferenceNotes([shop[0]], listed(shop))).toEqual([
    "db-0: label role=primary (other pods: replica).",
  ])
  const other = named("db-0", "x", "store")
  expect(
    labelDifferenceNotes([shop[1], other], listed([...shop, other])),
  ).toEqual(["shop/db-1: label role=replica (other pods: primary, replica)."])
  const same = shop.slice(1)
  expect(labelDifferenceNotes(same, listed(same))).toEqual([])
  expect(labelDifferenceNotes(same, listed(same, { truncated: true }))).toEqual(
    [expect.stringContaining("too many pods")],
  )
  // Pods without an owner are not compared.
  const alone = pod("x", { role: "a" }, { owner: "" })
  expect(
    labelDifferenceNotes(
      [alone],
      listed([alone, ...shop], { truncated: true }),
    ),
  ).toEqual([])
  const many = Array.from({ length: 7 }, (_, at) =>
    named(`db-${at}`, at === 0 ? "primary" : "replica"),
  )
  const notes = labelDifferenceNotes(many, listed(many))
  expect(notes).toHaveLength(6)
  expect(notes[5]).toBe(
    "2 more selected pods have labels that differ from the other pods of the same owner.",
  )
})
