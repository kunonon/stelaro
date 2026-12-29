// Looks up the users of many ConfigMaps, Secrets and PVCs in one namespace at once. usersOf makes
// the decision; this only narrows the input to the objects relevant to each name (so references are
// not re-extracted from every object once per name).
import { record, text } from "@/domain/json"
import { controllerOf } from "@/domain/owners"
import {
  claimUses,
  EARLIER,
  type ReferenceUser,
  selfOf,
  type UsedKind,
  type UserLists,
  usersOf,
  usesWithPulls,
} from "@/domain/reference-users"
import { claimTemplatesOf, isFinished, referencesOf } from "@/domain/references"

export interface IndexedUsers {
  // Same as the result of usersOf.
  users: ReferenceUser[]
  // Objects that reference the name. Includes finished Pods and Jobs.
  objects: readonly unknown[]
}

export function userIndex(
  kind: UsedKind,
  lists: UserLists,
): (name: string) => IndexedUsers {
  const { pods, workloads, serviceAccounts } = lists
  const order = new Map(
    [...workloads, ...pods].map((object, at) => [object, at]),
  )
  const byUid = new Map([...order.keys()].map((o) => [selfOf(o).uid, o]))
  const byName = new Map<string, unknown[]>()
  for (const object of order.keys()) {
    const names = usesWithPulls(object, kind, serviceAccounts).flatMap((use) =>
      use.kind === kind ? [use.name] : [],
    )
    for (const name of new Set(names)) {
      const known = byName.get(name)
      if (known) known.push(object)
      else byName.set(name, [object])
    }
  }
  // A PVC name is not fixed to one from a StatefulSet template, so check each name.
  const sets =
    kind === "PersistentVolumeClaim"
      ? workloads.filter((object) => claimTemplatesOf(object).length > 0)
      : []
  return (name) => {
    const target = { kind, name }
    const objects = [
      ...(byName.get(name) ?? []),
      ...sets.filter((set) => claimUses(set, target).length > 0),
    ]
    // Users are grouped by owner name, so pass the owners too.
    const kept = new Set(objects)
    for (const object of objects) {
      let owner = byUid.get(controllerOf(object)?.uid ?? "")
      while (owner !== undefined && !kept.has(owner)) {
        kept.add(owner)
        owner = byUid.get(controllerOf(owner)?.uid ?? "")
      }
    }
    const inOrder = [...kept].sort(
      (a, b) => (order.get(a) ?? 0) - (order.get(b) ?? 0),
    )
    const isPod = (object: unknown) => record(object).kind === "Pod"
    return {
      users: usersOf(target, {
        ...lists,
        pods: inOrder.filter(isPod),
        workloads: inOrder.filter((object) => !isPod(object)),
      }),
      objects,
    }
  }
}

// A ConfigMap or Secret classified by the references found. managed means a system manages it even
// without references.
export type DataUse = "none" | "revisions" | "managed" | "used"

export interface DataItem {
  name: string
  use: DataUse
  // Names of the referrers or of the system managing it.
  notes: string[]
}

const labelOf = ({ kind, name }: { kind: string; name: string }) =>
  `${kind}/${name}`
const unique = (names: readonly string[]) => [...new Set(names)]

// ConfigMaps with fixed names that the kubelet or controllers create.
const PUBLISHED = ["kube-root-ca.crt", "openshift-service-ca.crt"]

function managerOf(name: string, type: string, object: unknown): string | null {
  if (type === "helm.sh/release.v1" || name.startsWith("sh.helm.release.v1."))
    return "Helm release"
  if (type === "kubernetes.io/service-account-token")
    return "ServiceAccount token"
  if (type === "bootstrap.kubernetes.io/token") return "Bootstrap token"
  if (PUBLISHED.includes(name)) return "Published by the cluster"
  const owners = record(record(object).metadata).ownerReferences
  const [owner] = Array.isArray(owners) ? owners.map(record) : []
  return owner
    ? `Owned by ${labelOf({ kind: text(owner.kind), name: text(owner.name) })}`
    : null
}

// items is the list of that kind. type is the Secret type (empty for ConfigMaps). revisions are the
// ControllerRevisions read. Does not conclude "unneeded". A revision whose owner's current template
// was not read may be the current one, so it is not treated as old revisions only.
export function classifyData(
  kind: "ConfigMap" | "Secret",
  items: readonly { name: string; type: string; object: unknown }[],
  lists: UserLists,
  revisions: readonly unknown[],
): DataItem[] {
  const indexOf = userIndex(kind, lists)
  // The body of an earlier revision is in data. Shape it like an object with a template and extract
  // references with the same function.
  const earlier = new Map<string, string[]>()
  const unconfirmed = new Map<string, string[]>()
  const read = new Set(lists.workloads.map((object) => selfOf(object).uid))
  for (const revision of revisions) {
    const owner = controllerOf(revision)
    const { spec } = record(record(revision).data)
    const known = !owner || read.has(owner.uid)
    const label = labelOf(owner ?? selfOf(revision))
    const names = known ? earlier : unconfirmed
    for (const use of referencesOf({ kind: "ControllerRevision", spec }))
      if (use.kind === kind)
        names.set(use.name, [
          ...(names.get(use.name) ?? []),
          known ? label : `${label} (its current template was not read)`,
        ])
  }
  return items.map(({ name, type, object }): DataItem => {
    const { users, objects } = indexOf(name)
    const current = users.filter(({ note }) => note !== EARLIER)
    const using = unique([
      ...current.map(({ owner }) => labelOf(owner)),
      ...(unconfirmed.get(name) ?? []),
    ])
    if (using.length > 0) return { name, use: "used", notes: using }
    const old = unique([
      ...users.map(({ owner }) => labelOf(owner)),
      ...(earlier.get(name) ?? []),
    ])
    // Finished ones no longer read the value. Only report that the reference is written.
    const finished = objects.filter(isFinished).map(selfOf).map(labelOf)
    const also = finished.map((label) => `Finished: ${label}`)
    if (old.length > 0)
      return { name, use: "revisions", notes: [...old, ...also] }
    const manager = managerOf(name, type, object)
    return manager
      ? { name, use: "managed", notes: [manager, ...also] }
      : { name, use: "none", notes: also }
  })
}
