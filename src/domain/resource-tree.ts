// The tree of parents and children linked by ownerReferences, and the state of one item placed in
// the tree. Relationships without an owner reference do not appear here. Callers do not assert "no
// children".
import { type Condition, conditionState } from "@/domain/conditions"
import { isRecord, list, record, text } from "@/domain/json"
import type { RelatedRef } from "@/domain/resource"

// One item read, and its owner uids.
export interface Owned {
  ref: RelatedRef & { uid: string }
  owners: readonly string[]
}

export interface TreeEntry {
  ref: RelatedRef & { uid: string }
  // Direct children of the root are 1.
  depth: number
}

// The limit on children shown in the tree.
export const TREE_LIMIT = 200

export const ownerUidsOf = (object: unknown): string[] =>
  list(record(record(object).metadata).ownerReferences)
    .map((owner) => text(record(owner).uid))
    .filter((uid) => uid !== "")

// Returns what is under the root, with children right after their parent. An object with two owners
// appears only under the one found first, and even with cyclic references an object already emitted
// is not emitted again. What exceeds limit is dropped and counted in omitted.
export function treeBelow(
  root: string,
  items: readonly Owned[],
  limit = TREE_LIMIT,
): { entries: TreeEntry[]; omitted: boolean } {
  const children = new Map<string, Owned[]>()
  for (const item of items)
    for (const owner of new Set(item.owners)) {
      const found = children.get(owner)
      if (found) found.push(item)
      else children.set(owner, [item])
    }
  const order = ({ ref }: Owned) =>
    `${ref.kind}/${ref.namespace ?? ""}/${ref.name}`
  const below = (uid: string, depth: number) =>
    [...(children.get(uid) ?? [])]
      .sort((a, b) => order(a).localeCompare(order(b)))
      // Pushed from the back, so reverse.
      .reverse()
      .map(({ ref }) => ({ ref, depth }))
  const entries: TreeEntry[] = []
  const seen = new Set([root])
  const stack = below(root, 1)
  while (stack.length > 0) {
    const next = stack.pop() as TreeEntry
    if (seen.has(next.ref.uid)) continue
    if (entries.length === limit) return { entries, omitted: true }
    seen.add(next.ref.uid)
    entries.push(next)
    stack.push(...below(next.ref.uid, next.depth + 1))
  }
  return { entries, omitted: false }
}

// Fields requested to read the status.
export const STATUS_FIELDS: readonly string[] = [
  "metadata/uid",
  "status/conditions",
  "status/phase",
  "spec/replicas",
  "status/replicas",
  "status/readyReplicas",
  "status/desiredNumberScheduled",
  "status/numberReady",
]

export interface Readiness {
  status: string
  reason: string
  // When the Condition last transitioned. Empty if none.
  changedAt: string
  abnormal: boolean
}

// Condition types that represent the state. Earlier ones take priority.
const MAIN_TYPES = ["Ready", "Available", "Complete", "Failed", "Established"]

const count = (value: unknown): number =>
  typeof value === "number" ? value : 0

// A missing readyReplicas is read as 0 replicas only for built-in kinds that omit it when 0. Custom
// resources may not have readyReplicas.
const omitsZeroReady = (group: string, kind: string): boolean =>
  group === "apps" || (group === "" && kind === "ReplicationController")

// A workload's "1 of 3 ready". null for kinds without a Pod count.
function replicasOf(
  group: string,
  kind: string,
  object: unknown,
): { ready: number; wanted: number } | null {
  const spec = record(record(object).spec)
  const status = record(record(object).status)
  if (typeof status.desiredNumberScheduled === "number")
    return {
      ready: count(status.numberReady),
      wanted: status.desiredNumberScheduled,
    }
  return typeof spec.replicas === "number" &&
    (typeof status.readyReplicas === "number" ||
      (omitsZeroReady(group, kind) && typeof status.replicas === "number"))
    ? { ready: count(status.readyReplicas), wanted: spec.replicas }
    : null
}

const notReadyText = (type: string): string => `Not ${type.toLowerCase()}`

export function readinessOf(
  group: string,
  kind: string,
  object: unknown,
): Readiness {
  const status = record(record(object).status)
  const raw = list(status.conditions).filter(isRecord)
  const conditions: (Condition & { message: string })[] = raw.map((entry) => ({
    type: text(entry.type),
    status: text(entry.status),
    reason: text(entry.reason),
    message: text(entry.message),
  }))
  const changedAt = raw
    .map((entry) => text(entry.lastTransitionTime))
    .filter((at) => !Number.isNaN(Date.parse(at)))
    .reduce(
      (last, at) => (Date.parse(at) > Date.parse(last || "0") ? at : last),
      "",
    )
  const bad = conditions.filter(
    (entry) => conditionState(group, kind, entry) === "abnormal",
  )
  // Failed represents the state only when True (False just means it has not failed).
  const main = MAIN_TYPES.map((type) =>
    conditions.find(
      (entry) =>
        entry.type === type && (type !== "Failed" || entry.status === "True"),
    ),
  ).find((entry) => entry !== undefined)
  const reasonOf = (entry: (typeof conditions)[number] | undefined) =>
    entry
      ? [entry.reason, entry.message].filter((part) => part !== "").join(": ")
      : ""
  // Reason for a row whose status text shows no problem. If none is written, say which Condition it
  // is (not by color alone).
  const badReason = () =>
    reasonOf(bad[0]) || (bad[0] ? `${bad[0].type}: ${bad[0].status}` : "")
  const phase = text(status.phase)
  // Ready=False on a finished Pod is not a failure.
  if (kind === "Pod" && group === "" && /^(Succeeded|Failed)$/.test(phase))
    return {
      status: phase,
      reason: reasonOf(phase === "Failed" ? bad[0] : undefined),
      changedAt,
      abnormal: phase === "Failed",
    }
  const replicas = replicasOf(group, kind, object)
  if (replicas) {
    const short = replicas.ready < replicas.wanted
    return {
      status: `${replicas.ready} of ${replicas.wanted} ready`,
      reason: badReason(),
      changedAt,
      abnormal: short || bad.length > 0,
    }
  }
  if (main)
    return {
      status:
        main.status === "True"
          ? main.type
          : main.status === "False"
            ? notReadyText(main.type)
            : `${main.type}: ${main.status || "Unknown"}`,
      reason: reasonOf(main),
      changedAt,
      abnormal: conditionState(group, kind, main) === "abnormal",
    }
  return {
    status:
      phase ||
      // cert-manager Orders and Challenges write to state rather than phase or Conditions.
      text(status.state) ||
      (Object.keys(status).length > 0 && raw.length === 0
        ? "No conditions"
        : "No status"),
    reason: badReason(),
    changedAt,
    abnormal: bad.length > 0,
  }
}
