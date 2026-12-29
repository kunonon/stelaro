import { expect, it } from "vitest"
import { replicaTable } from "@/domain/ordinals"
import type { Listed } from "@/domain/read-note"
import type { ResourceTable } from "@/domain/resource"
import { workloadPods } from "@/domain/workload-pods"

const set = (spec: object = {}) => ({
  apiVersion: "apps/v1",
  kind: "StatefulSet",
  metadata: { name: "db", namespace: "shop", uid: "s1" },
  spec: {
    replicas: 3,
    volumeClaimTemplates: [{ metadata: { name: "data" } }],
    ...spec,
  },
})
const podsOf = (object: unknown, names: string[], truncated = false) => {
  const table: ResourceTable = {
    columns: ["Namespace", "Name", "Ready", "Status", "Restarts"],
    wideColumns: [],
    rows: names.map((name) => ({
      key: name,
      name,
      namespace: "shop",
      cells: ["shop", name, "1/1", "Running", "0"],
      wideCells: [],
      object: {
        metadata: {
          ownerReferences: [
            {
              apiVersion: "apps/v1",
              kind: "StatefulSet",
              name: "db",
              uid: "s1",
              controller: true,
            },
          ],
        },
      },
    })),
    truncated,
  }
  return workloadPods(object, table, null, { newest: null })
}
const claim = (name: string, more: object = {}) => ({
  metadata: { name },
  spec: { resources: { requests: { storage: "2Gi" } } },
  status: { phase: "Bound", capacity: { storage: "1Gi" } },
  ...more,
})
const listed = (...items: unknown[]): Listed => ({
  items,
  error: "",
  truncated: false,
})
const UNREAD: Listed = { items: null, error: "", truncated: false }
const show = (table: ReturnType<typeof replicaTable>) =>
  table?.rows?.map(
    ({ name, status, outside, claims }) =>
      `${name} ${status}${outside ? " outside" : ""} [${claims
        .map(({ name, status, size }) => `${name} ${status} ${size}`.trim())
        .join("; ")}]`,
  )

it("orders by number, marking numbers without Pods as Missing and tying PVCs by name", () => {
  const object = set()
  const table = replicaTable(
    object,
    podsOf(object, ["db-2", "db-0"]),
    listed(
      claim("data-db-0"),
      claim("data-db-1", { status: { phase: "Pending" } }),
      // PVCs of another StatefulSet (db-1) are not mixed in even with similar names.
      claim("data-db-1-0"),
      claim("other-db-2"),
    ),
  )
  expect(show(table)).toEqual([
    "db-0 Running [data-db-0 Bound 1Gi]",
    "db-1 Missing [data-db-1 Pending 2Gi requested]",
    "db-2 Running [data-db-2 Missing]",
  ])
  expect(table?.leftover).toEqual([])
  expect(table?.range).toBe("db-0 to db-2")
})

it("decides the number range from start and replicas, separating PVCs outside it and Pods about to be removed", () => {
  const object = set({ replicas: 2, ordinals: { start: 5 } })
  const table = replicaTable(
    object,
    podsOf(object, ["db-5", "db-6", "db-7"]),
    listed(
      ...[10, 8, 7, 6, 5, 4].map((at) => claim(`data-db-${at}`)),
      claim("data-db-0", { metadata: { name: "x", deletionTimestamp: "t" } }),
    ),
  )
  expect(show(table)).toEqual([
    "db-5 Running [data-db-5 Bound 1Gi]",
    "db-6 Running [data-db-6 Bound 1Gi]",
    // The Pod still exists, so it is not put in leftover PVCs.
    "db-7 Running outside [data-db-7 Bound 1Gi]",
  ])
  expect(table?.leftover.map(({ name }) => name)).toEqual([
    "data-db-4",
    "data-db-8",
    "data-db-10",
  ])
  expect(table?.range).toBe("db-5 to db-6")
})

it("does not write Missing when the list is cut off by the limit, and leaves unread PVCs empty", () => {
  const object = set({ replicas: 1 })
  const cut = { ...listed(), truncated: true }
  expect(show(replicaTable(object, podsOf(object, [], true), cut))).toEqual([
    "db-0 Not read [data-db-0 Not read]",
  ])
  expect(show(replicaTable(object, podsOf(object, []), UNREAD))).toEqual([
    "db-0 Missing []",
  ])
  // Leftover PVCs are known even if Pods cannot be read.
  const table = replicaTable(object, null, listed(claim("data-db-3")))
  expect(table?.rows).toBeNull()
  expect(table?.leftover).toHaveLength(1)
})

it("lists PVCs of both templates when there are 2, and creates no rows for 0 replicas", () => {
  const templates = {
    volumeClaimTemplates: [
      { metadata: { name: "data" } },
      { metadata: { name: "logs" } },
    ],
  }
  const one = set({ replicas: 1, ...templates })
  expect(
    show(replicaTable(one, podsOf(one, ["db-0"]), listed(claim("data-db-0")))),
  ).toEqual(["db-0 Running [data-db-0 Bound 1Gi; logs-db-0 Missing]"])
  const none = set({ replicas: 0, ...templates })
  const table = replicaTable(none, podsOf(none, []), listed(claim("logs-db-0")))
  expect(table?.rows).toEqual([])
  expect(table?.range).toBe("")
  expect(table?.leftover).toHaveLength(1)
})

it("caps the number of rows even for huge replicas, and is null for other than StatefulSet", () => {
  const huge = set({ replicas: 2_000_000_000 })
  expect(replicaTable(huge, podsOf(huge, []), UNREAD)?.rows).toHaveLength(5000)
  const other = { ...set(), kind: "Deployment" }
  expect(replicaTable(other, podsOf(other, []), UNREAD)).toBeNull()
})
