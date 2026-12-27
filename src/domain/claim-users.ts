// The Used by column of the PVC list. Shows the Pods using it and the names of workloads that may
// use it next even with no Pod.
// Does not decide whether it is unneeded.
import { list, record, text } from "@/domain/json"
import { userIndex } from "@/domain/reference-index"
import { claimUses, selfOf } from "@/domain/reference-users"
import { isFinished } from "@/domain/references"
import type { ResourceRow } from "@/domain/resource"

const POD_FIELDS = ["name", "persistentVolumeClaim", "ephemeral"]

const volumesUnder = (prefix: string) => [
  // Whether it is a Pod definition is decided by whether containers exists.
  `${prefix}/containers/name`,
  ...POD_FIELDS.map((field) => `${prefix}/volumes/${field}`),
]

const NAMED = ["apiVersion", "kind", "metadata/name", "metadata/uid"]

export const CLAIM_POD_FIELDS: readonly string[] = [
  ...NAMED,
  "metadata/ownerReferences",
  "metadata/deletionTimestamp",
  "status/phase",
  ...volumesUnder("spec"),
]

export const CLAIM_WORKLOAD_FIELDS: readonly string[] = [
  ...NAMED,
  "metadata/ownerReferences",
  "spec/replicas",
  "spec/suspend",
  "status/desiredNumberScheduled",
  "spec/ordinals/start",
  "spec/volumeClaimTemplates/metadata/name",
  ...volumesUnder("spec/template/spec"),
  ...volumesUnder("spec/jobTemplate/spec/template/spec"),
]

export interface ClaimUse {
  // Pods using it. Finished ones are not included.
  pods: string[]
  // Workloads that refer to this PVC even without a Pod.
  workloads: string[]
}

type Rows = readonly Pick<ResourceRow, "namespace" | "object">[]

// Makes it looked up from the read lists by PVC namespace and name.
export function claimUsers(
  pods: Rows,
  workloads: Rows,
): (namespace: string, name: string) => ClaimUse {
  const byNamespace = new Map<
    string,
    { pods: unknown[]; workloads: unknown[] }
  >()
  const add = (rows: Rows, to: "pods" | "workloads") => {
    for (const { namespace, object } of rows) {
      const key = namespace ?? ""
      const found = byNamespace.get(key) ?? { pods: [], workloads: [] }
      found[to].push(object)
      byNamespace.set(key, found)
    }
  }
  add(pods, "pods")
  add(workloads, "workloads")
  const indexes = new Map<string, ReturnType<typeof userIndex>>()
  return (namespace, name) => {
    const lists = byNamespace.get(namespace)
    if (!lists) return { pods: [], workloads: [] }
    const index =
      indexes.get(namespace) ??
      userIndex("PersistentVolumeClaim", {
        ...lists,
        serviceAccounts: null,
        ingresses: [],
      })
    indexes.set(namespace, index)
    const { users, objects } = index(name)
    const target = { kind: "PersistentVolumeClaim", name } as const
    const byUid = new Map(objects.map((object) => [selfOf(object).uid, object]))
    return {
      pods: objects.flatMap((object) => {
        if (record(object).kind !== "Pod" || isFinished(object)) return []
        const { deletionTimestamp } = record(record(object).metadata)
        return `${selfOf(object).name}${deletionTimestamp ? " (terminating)" : ""}`
      }),
      workloads: users.flatMap(({ owner: { uid, kind, name }, pods }) => {
        const object = byUid.get(uid)
        if (object === undefined || kind === "Pod") return []
        const template = claimUses(object, target)[0]?.where
        if (template)
          return pods.length > 0
            ? []
            : [`StatefulSet ${name}, ${/replica \d+/.exec(template)?.[0]}`]
        if (kind === "CronJob") return [`CronJob ${name}`]
        const { spec, status } = record(object)
        if (kind === "Job")
          return record(spec).suspend === true
            ? [`Job ${name} (suspended)`]
            : []
        // There is no matching Node.
        if (kind === "DaemonSet")
          return record(status).desiredNumberScheduled === 0
            ? [`DaemonSet ${name} (0 pods)`]
            : []
        return record(spec).replicas === 0
          ? [`${kind} ${name} (0 replicas)`]
          : []
      }),
    }
  }
}

// The time no Pod uses it anymore (a condition added from Kubernetes 1.37). null if absent or in
// use.
export function unusedSince(claim: unknown): number | null {
  const condition = list(record(record(claim).status).conditions)
    .map(record)
    .find(({ type }) => type === "Unused")
  if (condition?.status !== "True") return null
  const at = Date.parse(text(condition.lastTransitionTime))
  return Number.isNaN(at) ? null : at
}
