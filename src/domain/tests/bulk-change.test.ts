import { expect, it, vi } from "vitest"
import {
  type BulkItem,
  bulkBlocker,
  bulkLabel,
  bulkQueue,
  deletionEffects,
  podDeletionNotes,
  restartProblem,
} from "@/domain/bulk-change"
import {
  APPLICATION_KIND,
  kindKey,
  NAMESPACE_KIND,
  POD_KIND,
  RESOURCE_KINDS,
  type ResourceKind,
} from "@/domain/resource"

const kindNamed = (name: string) =>
  RESOURCE_KINDS.find(({ kind }) => kind === name) as ResourceKind
const item = (
  name: string,
  kind = POD_KIND,
  namespace: string | null = "shop",
): BulkItem => ({ kind, namespace, name, uid: `uid-${name}` })
const listed = (items: unknown[] | null, more: object = {}) => ({
  items,
  error: "",
  truncated: false,
  gaps: [] as { namespace: string; reason: string }[],
  ...more,
})
const WIDGET: ResourceKind = {
  group: "example.com",
  version: "v1",
  plural: "widgets",
  kind: "Widget",
  namespaced: true,
  label: "Widget",
}

it("the heading is count and kind, and resources when kinds are mixed", () => {
  expect(bulkLabel("delete", [item("a")])).toBe("Delete 1 pod")
  expect(bulkLabel("delete", [item("a"), item("b")])).toBe("Delete 2 pods")
  const policy = kindNamed("NetworkPolicy")
  expect(bulkLabel("delete", [item("a", policy), item("b", policy)])).toBe(
    `Delete 2 ${policy.label.toLowerCase()}`,
  )
  expect(bulkLabel("delete", [item("a", WIDGET), item("b", WIDGET)])).toBe(
    "Delete 2 widget resources",
  )
  expect(bulkLabel("delete", [item("a"), item("b", WIDGET)])).toBe(
    "Delete 2 resources",
  )
})

it("does not bulk delete name-typed kinds or Argo CD kinds, and restarts only workloads", () => {
  expect(bulkBlocker("delete", item("a"))).toBeNull()
  expect(bulkBlocker("delete", item("a", NAMESPACE_KIND, null))).toBe(
    "Delete this one from its own pane.",
  )
  expect(bulkBlocker("delete", item("a", APPLICATION_KIND))).toContain(
    "Argo CD",
  )
  expect(bulkBlocker("restart", item("a", kindNamed("Deployment")))).toBeNull()
  expect(bulkBlocker("restart", item("a"))).toBe(
    "Pod resources can't be restarted.",
  )
})

it("the reason it cannot restart is decided from the current state, and recreated objects are not sent", () => {
  const web = item("web", kindNamed("Deployment"))
  const object = (spec: object, uid = web.uid) => ({ metadata: { uid }, spec })
  const status = { updatedReplicas: 1 }
  expect(
    restartProblem(web, listed([{ ...object({ replicas: 1 }), status }])),
  ).toBeNull()
  expect(
    restartProblem(web, listed([object({ replicas: 1, paused: true })])),
  ).toContain("is paused")
  expect(restartProblem(web, listed([object({}, "other")]))).toContain(
    "created again",
  )
  // Do not decide if unreadable or not fully read.
  expect(restartProblem(web, listed(null))).toBeNull()
  expect(restartProblem(web, listed([], { truncated: true }))).toBeNull()
  const gaps = [{ namespace: "shop", reason: "forbidden" }]
  expect(restartProblem(web, listed([], { gaps }))).toBeNull()
})

it("checks the impact of Pods per namespace and names Pods that will not be recreated", () => {
  const pod = (name: string, namespace: string, owned = false) => ({
    metadata: {
      uid: `uid-${name}`,
      name,
      namespace,
      labels: { app: "web" },
      ownerReferences: owned
        ? [{ apiVersion: "apps/v1", kind: "ReplicaSet", controller: true }]
        : [],
    },
    status: { conditions: [{ type: "Ready", status: "True" }] },
  })
  const service = (namespace: string) => ({
    metadata: { name: "web", namespace },
    spec: { selector: { app: "web" } },
  })
  const notes = podDeletionNotes([item("a"), item("b", POD_KIND, "store")], {
    // store has one more Pod with the same labels.
    pods: listed([
      pod("a", "shop"),
      pod("b", "store", true),
      pod("c", "store", true),
    ]),
    services: listed([service("shop"), service("store")]),
    budgets: listed([]),
  })
  expect(notes).toEqual([
    "Nothing will recreate a.",
    "Controllers may start new pods in place of the other 1.",
    "shop: Service web will have no ready pods.",
  ])
})

it("for other kinds, writes what disappears, what gets recreated, finalizers and unreadable kinds", () => {
  const set = kindNamed("StatefulSet")
  const items = [item("db", set), item("w", WIDGET)]
  const notes = deletionEffects(
    items,
    new Map([
      [
        kindKey(set),
        listed([
          {
            metadata: { uid: "uid-db", finalizers: ["example.com/keep"] },
            spec: {
              volumeClaimTemplates: [{ metadata: { name: "data" } }],
              persistentVolumeClaimRetentionPolicy: { whenDeleted: "Delete" },
            },
          },
        ]),
      ],
      [kindKey(WIDGET), listed(null, { error: "forbidden" })],
    ]),
  )
  expect(notes).toEqual([
    "The pods of the workloads are deleted too.",
    "The PersistentVolumeClaims of db are deleted too.",
    "db stays until its finalizers finish.",
    "Could not check the owners and finalizers of Widget: forbidden",
  ])
})

it("attaches reasons to what cannot be sent, and passes the same batch to every request", async () => {
  const send = vi.fn(async () => ({ kind: "unanswered", error: "" }) as const)
  const batch = { id: "b1", label: "Delete 2 pods" }
  const queue = bulkQueue([item("a"), item("b", POD_KIND, "other")], {
    batch,
    done: "Deleted",
    problemOf: ({ namespace }) =>
      namespace === "other" ? "Writable only in shop." : null,
    send,
  })
  expect(queue.map(({ skip }) => skip)).toEqual([
    undefined,
    "Writable only in shop.",
  ])
  for (const { send } of queue) await send()
  expect(send.mock.calls).toEqual([
    [item("a"), batch],
    [item("b", POD_KIND, "other"), batch],
  ])
})

it("does not say deleted for objects that remain until finalizers finish even if the request is accepted", () => {
  const [{ done }] = bulkQueue([item("a")], {
    batch: { id: "b1", label: "Delete 1 configmap" },
    done: "Deleted",
    problemOf: () => null,
    send: vi.fn(),
  })
  const doneText = (object: unknown) =>
    typeof done === "string" ? done : done(object)
  const deletionTimestamp = "2026-12-23T00:00:00Z"
  expect(
    doneText({ metadata: { deletionTimestamp, finalizers: ["a/b"] } }),
  ).toBe("Terminating. Waiting for finalizers: a/b")
  // A Pod without finalizers remains only for the grace period.
  expect(doneText({ metadata: { deletionTimestamp } })).toBe("Deleted a")
  expect(doneText({ kind: "Status" })).toBe("Deleted a")
  expect(doneText(null)).toBe("Deleted a")
})

it("when some namespaces are unreadable or lists cut off, writes the unchecked range with the reason", () => {
  const gaps = [{ namespace: "store", reason: "forbidden" }]
  const items = [item("a"), item("b", POD_KIND, "store")]
  const a = { metadata: { uid: "uid-a", name: "a", namespace: "shop" } }
  const b = { metadata: { uid: "uid-b", name: "b", namespace: "store" } }
  const reads = { services: listed([]), budgets: listed([]) }
  expect(
    podDeletionNotes(items, {
      ...reads,
      pods: listed([a, b]),
      services: listed([], { gaps }),
    }),
  ).toEqual([
    "Nothing will recreate a, b.",
    "Could not check Services in store: forbidden",
  ])
  expect(
    podDeletionNotes(items, { ...reads, pods: listed([a], { gaps }) }),
  ).toEqual([
    "Could not check what this affects in store: forbidden",
    "Nothing will recreate a.",
  ])
  expect(
    podDeletionNotes(items, {
      ...reads,
      pods: listed([a], { truncated: true }),
    }),
  ).toEqual([
    "Could not check what this affects (1 of 2): there are too many to read.",
    "Nothing will recreate a.",
  ])
  // Do not report a gap in a namespace that only has Pods not being sent.
  expect(
    podDeletionNotes([item("a")], { ...reads, pods: listed([a], { gaps }) }),
  ).toEqual(["Nothing will recreate a."])

  const service = kindNamed("Service")
  const services = [item("a", service), item("b", service, "store")]
  expect(
    deletionEffects(
      services,
      new Map([[kindKey(service), listed([a], { gaps })]]),
    ),
  ).toEqual([
    `Could not check the owners and finalizers of ${service.label} in store: forbidden`,
  ])
})

it("for Node, writes that the machines keep running", () => {
  const node = kindNamed("Node")
  expect(
    deletionEffects(
      [item("n1", node, null), item("n2", node, null)],
      new Map(),
    ),
  ).toEqual([
    "The machines keep running, but the pods on them are removed from the cluster.",
  ])
})

it("if only selected Pods have different label values, writes that before the impact", () => {
  const pod = (name: string, role: string) => ({
    metadata: {
      uid: `uid-${name}`,
      name,
      namespace: "shop",
      labels: { role },
      ownerReferences: [
        {
          apiVersion: "apps/v1",
          kind: "StatefulSet",
          uid: "s",
          controller: true,
        },
      ],
    },
  })
  expect(
    podDeletionNotes([item("db-0")], {
      pods: listed([pod("db-0", "primary"), pod("db-1", "replica")]),
      services: listed([]),
      budgets: listed([]),
    }),
  ).toEqual([
    "db-0: label role=primary (other pods: replica).",
    "Controllers may start new pods in place of these.",
  ])
})
