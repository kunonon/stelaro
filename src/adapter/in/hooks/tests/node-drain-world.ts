import { vi } from "vitest"
import type { ChangeOutcome } from "@/domain/change"
import type { ResourceKind, ResourceTable } from "@/domain/resource"
import type { ReadOutcome } from "@/port/cluster-api"

type Fields = Record<string, unknown>

export const BUDGET_KIND: ResourceKind = {
  group: "policy",
  version: "v1",
  kind: "PodDisruptionBudget",
  plural: "poddisruptionbudgets",
  namespaced: true,
  label: "PodDisruptionBudgets",
}

// Same as pick in Rust's map.rs. Drops everything but the requested fields.
function pick(value: unknown, paths: readonly string[][]): unknown {
  if (paths.some((path) => path.length === 0)) return value
  if (Array.isArray(value)) return value.map((item) => pick(item, paths))
  if (typeof value !== "object" || value === null) return undefined
  return Object.fromEntries(
    Object.entries(value).flatMap(([key, field]) => {
      const rest = paths
        .filter(([first]) => first.replace(/~1/g, "/") === key)
        .map((path) => path.slice(1))
      return rest.length > 0 ? [[key, pick(field, rest)]] : []
    }),
  )
}

export const ownedBy = (kind: string) => [
  { apiVersion: "apps/v1", kind, name: "own", uid: "o", controller: true },
]

export const podOf = (
  name: string,
  app: string,
  { metadata = {}, spec = {} }: { metadata?: Fields; spec?: Fields } = {},
) => ({
  metadata: {
    name,
    namespace: "shop",
    uid: `uid-${name}`,
    labels: { app },
    ownerReferences: ownedBy("ReplicaSet"),
    ...metadata,
  },
  spec: { nodeName: "n1", ...spec },
  status: { phase: "Running", conditions: [{ type: "Ready", status: "True" }] },
})

export const budgetOf = (app: string, allowed: number) => ({
  metadata: { name: app, namespace: "shop", generation: 1 },
  spec: { selector: { matchLabels: { app } } },
  status: {
    disruptionsAllowed: allowed,
    observedGeneration: 1,
    currentHealthy: 2 + allowed,
    desiredHealthy: 2,
  },
})

export const nodeOf = (name: string, spec: Fields = {}, ready = "True") => ({
  metadata: { name, uid: `uid-${name}`, resourceVersion: "7", labels: {} },
  spec,
  status: {
    nodeInfo: { kubeletVersion: "v1.33.1" },
    conditions: [{ type: "Ready", status: ready }],
  },
})

const rejected = (
  code: number,
  error: string,
  causes: { reason?: string; field: string; message: string }[] = [],
): ChangeOutcome => ({
  kind: "rejected",
  code,
  error,
  conflict: false,
  replaced: false,
  changed: false,
  causes,
})
export const DONE: ChangeOutcome = { kind: "done", object: {}, warnings: [] }
export const FORBIDDEN = rejected(
  403,
  'pods "a" is forbidden: User "dev" cannot create resource "pods/eviction" in API group "" in the namespace "shop"',
)
export const refusedRead = (code: number | null, error: string) => ({
  kind: "refused" as const,
  code,
  error,
  retryable: code === null || code >= 500 || code === 429,
})

type Item = { metadata: Fields; spec: Fields; status?: Fields }

// A fake cluster with one Node. Eviction behaves like the API server: it decreases the allowed
// count or rejects with 429.
export function nodeWorld({
  pods,
  budgets = [],
  nodes = [nodeOf("n1"), nodeOf("n2")],
}: {
  pods: ReturnType<typeof podOf>[]
  budgets?: ReturnType<typeof budgetOf>[]
  nodes?: Item[]
}) {
  const world = {
    pods: pods as Item[],
    budgets,
    nodes,
    volumes: [] as Item[],
    attachments: [] as Item[],
    // The next read failure per kind
    failing: {} as Record<string, ReturnType<typeof refusedRead> | undefined>,
    evict: undefined as ((name: string) => ChangeOutcome | null) | undefined,
  }
  const listOf = (kind: string): Item[] =>
    ({
      Pod: world.pods,
      PodDisruptionBudget: world.budgets,
      Node: world.nodes,
      PersistentVolume: world.volumes,
      VolumeAttachment: world.attachments,
    })[kind] ?? []
  const readObjects = vi.fn(
    async (
      _id: string,
      { kind }: ResourceKind,
      {
        fields,
        fieldSelector,
      }: { fields: readonly string[]; fieldSelector?: string },
    ): Promise<ReadOutcome<{ table: ResourceTable }>> => {
      const failure = world.failing[kind]
      if (failure) return failure
      const node = fieldSelector?.replace("spec.nodeName=", "")
      const paths = fields.map((field) => field.split("/"))
      return {
        kind: "read",
        readAt: Date.now(),
        table: {
          columns: ["Name", "Status", "Age"],
          truncated: false,
          rows: listOf(kind)
            .filter(({ spec }) => !node || spec.nodeName === node)
            .map((object) => ({
              key: String(object.metadata.uid ?? object.metadata.name),
              name: String(object.metadata.name),
              namespace: (object.metadata.namespace as string) ?? null,
              cells: [String(object.metadata.name), "Running", "1d"],
              object: pick(object, paths),
            })),
        },
      }
    },
  )
  const readObject = vi.fn(async (_id: string, { name }: { name: string }) => {
    const object = [...world.nodes, ...world.pods].find(
      ({ metadata }) => metadata.name === name,
    )
    return object
      ? { kind: "read" as const, readAt: Date.now(), object }
      : refusedRead(404, "not found")
  })
  const evictPod = vi.fn(
    async (
      _id: string,
      { name, uid }: { name: string; uid: string },
      _batch?: { id: string; label: string },
    ): Promise<ChangeOutcome> => {
      const forced = world.evict?.(name)
      if (forced) return forced
      const pod = world.pods.find(({ metadata }) => metadata.uid === uid)
      if (!pod) return DONE
      const budget = world.budgets.find(
        ({ metadata }) =>
          metadata.name === (pod.metadata.labels as Fields | undefined)?.app,
      )
      if (budget) {
        if (budget.status.disruptionsAllowed === 0)
          return rejected(429, "Cannot evict pod.", [
            {
              reason: "DisruptionBudget",
              field: "",
              message: `The disruption budget ${budget.metadata.name} needs 2 healthy pods and has 2 currently`,
            },
          ])
        budget.status.disruptionsAllowed -= 1
      }
      world.pods = world.pods.filter((other) => other !== pod)
      return DONE
    },
  )
  const changeObject = vi.fn(
    async (..._args: unknown[]): Promise<ChangeOutcome> => DONE,
  )
  return {
    world,
    api: { readObjects, readObject, evictPod, changeObject },
    reads: (kind: string) =>
      readObjects.mock.calls.filter(([, read]) => read.kind === kind).length,
  }
}
