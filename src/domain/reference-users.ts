// Finds what uses a ConfigMap, Secret, PVC or ServiceAccount among the Pods and workloads of the
// same namespace. Some areas are not checked, so finding nothing never means "unused".
import { isRecord, list, record, text } from "@/domain/json"
import { type Controller, controllerOf, topOwner } from "@/domain/owners"
import {
  accountPulls,
  claimOrdinal,
  claimTemplatesOf,
  isEphemeralClaim,
  isFinished,
  pullSecretsOf,
  type ReferenceKind,
  type ReferenceUse,
  referenceKey,
  referencesOf,
} from "@/domain/references"
import { apiGroupOf } from "@/domain/resource"

export const USED_KINDS = [
  "ConfigMap",
  "Secret",
  "PersistentVolumeClaim",
  "ServiceAccount",
] as const satisfies readonly ReferenceKind[]
export type UsedKind = (typeof USED_KINDS)[number]

export interface UsedTarget {
  kind: UsedKind
  name: string
}

// What was read. Each has apiVersion and kind. Pass unreadable kinds as empty.
export interface UserLists {
  pods: readonly unknown[]
  // All kinds that have a template.
  workloads: readonly unknown[]
  // Read only for Secrets. null if unreadable (pull settings cannot be filled in).
  serviceAccounts: readonly unknown[] | null
  ingresses: readonly unknown[]
}

export interface ReferenceUser {
  owner: Omit<Controller, "uid"> & { uid: string }
  // Whether the owner itself was read. If not, only its name is known from the Pods.
  read: boolean
  uses: ReferenceUse[]
  // "in Pods, not in the current template" and the like. Empty if none.
  note: string
  // When a value change takes effect. Empty for kinds that pass no value.
  effect: string
  // Pods using this user. Finished and terminating ones are not included.
  pods: unknown[]
}

const IN_PODS = "in Pods, not in the current template"
export const EARLIER = "earlier revisions only"

// Kinds grouped under the owner's name even if the owner cannot be read. They are just one
// generation or one run, so on their own it is unknown whether they are current. Other kinds, such
// as a Deployment owned by an operator, count as the user themselves even if the owner cannot be
// read.
const PARTS = ["Pod", "ReplicaSet", "ReplicationController", "Job"]

const metadataOf = (object: unknown) => record(record(object).metadata)

export const selfOf = (object: unknown): Controller => {
  const { apiVersion, kind } = record(object)
  const { name, uid } = metadataOf(object)
  return {
    group: apiGroupOf(text(apiVersion)),
    kind: text(kind),
    name: text(name),
    uid: text(uid),
  }
}

// When a value change reaches the container.
export function effectOf(ownerKind: string, use: ReferenceUse): string {
  if (use.kind !== "ConfigMap" && use.kind !== "Secret") return ""
  if (ownerKind === "Ingress") return "Depends on the ingress controller"
  if (ownerKind === "CronJob") return "On the next Job run"
  if (ownerKind === "Job") return "Only in Pods created from now on"
  switch (use.delivery) {
    case "env":
      return "After Pod restart"
    case "subPath":
      return "After Pod restart (subPath)"
    case "volume":
      // An init container runs only once, so it does not re-read changed files.
      return use.container?.role === "init"
        ? "After Pod restart"
        : "Automatically, after a short delay"
    case "driver":
      return "Depends on the volume driver"
    case "pull":
      return "On the next image pull"
    case "none":
      return ""
  }
}

// StatefulSet PVC names are fixed as "template name-StatefulSet name-ordinal". Even without Pods,
// the next user is known.
export function claimUses(object: unknown, target: UsedTarget): ReferenceUse[] {
  if (target.kind !== "PersistentVolumeClaim") return []
  const spec = record(record(object).spec)
  const start = Number(record(spec.ordinals).start ?? 0)
  const replicas = Number(spec.replicas ?? 1)
  return claimTemplatesOf(object).flatMap(({ name }): ReferenceUse[] => {
    const at = claimOrdinal(target.name, name, selfOf(object).name)
    if (at === null) return []
    const inUse = at >= start && at < start + replicas
    return [
      {
        ...target,
        key: null,
        optional: false,
        delivery: "none",
        container: null,
        where: `volumeClaimTemplate ${name}, replica ${at}${inUse ? "" : " (not in use at the current scale)"}`,
        via: null,
      },
    ]
  })
}

// Whether two uses are the same. default is filled in for ServiceAccount even in templates that do
// not write it, so differences in spelling are ignored.
const signature = ({ kind, where, key, delivery, container }: ReferenceUse) =>
  kind === "ServiceAccount"
    ? kind
    : JSON.stringify([where, key, delivery, container?.name])

const distinct = (uses: readonly ReferenceUse[]) => [
  ...new Map(uses.map((use) => [signature(use), use])).values(),
]

// One object's references. When looking for a Secret, also add to the template the pull settings
// copied from the ServiceAccount.
export function usesWithPulls(
  object: unknown,
  kind: UsedKind,
  serviceAccounts: UserLists["serviceAccounts"],
): ReferenceUse[] {
  const uses = referencesOf(object)
  if (kind !== "Secret" || record(object).kind === "Pod") return uses
  const name = uses.find(({ kind }) => kind === "ServiceAccount")?.name
  const account = serviceAccounts?.find(
    (account) => selfOf(account).name === name,
  )
  return [...uses, ...accountPulls(uses, account)]
}

interface Group {
  top: Controller
  object: unknown
  pods: unknown[]
  // The ReplicaSets underneath and unfinished Jobs.
  children: unknown[]
}

export function usersOf(target: UsedTarget, lists: UserLists): ReferenceUser[] {
  const { pods, workloads, serviceAccounts, ingresses } = lists
  const key = referenceKey(target)
  const byUid = new Map(
    [...workloads, ...pods].map((object) => [selfOf(object).uid, object]),
  )
  // For static Pods owned by a Node, the Pod itself is the user.
  const ownerOf = (object: unknown) => {
    const owner = controllerOf(object)
    if (!owner || (owner.group === "" && owner.kind === "Node")) return null
    return byUid.has(owner.uid) || PARTS.includes(text(record(object).kind))
      ? owner
      : null
  }
  const groups = new Map<string, Group>()
  const groupOf = (object: unknown) => {
    const top = topOwner(selfOf(object), ({ uid }) => ownerOf(byUid.get(uid)))
    const group = groups.get(top.uid) ?? {
      top,
      object: byUid.get(top.uid) ?? null,
      pods: [],
      children: [],
    }
    groups.set(top.uid, group)
    return group
  }
  for (const object of [...workloads, ...pods]) {
    // Finished ones no longer read the value. A reference from a CronJob template remains even
    // after its Jobs finish.
    if (isFinished(object)) continue
    const group = groupOf(object)
    if (record(object).kind === "Pod") group.pods.push(object)
    else if (group.object !== object) group.children.push(object)
  }

  const usesOf = (object: unknown): ReferenceUse[] =>
    [
      ...usesWithPulls(object, target.kind, serviceAccounts),
      ...claimUses(object, target),
    ].filter((use) => referenceKey(use) === key)

  const users: ReferenceUser[] = []
  const add = (
    group: Pick<Group, "top" | "object">,
    uses: readonly ReferenceUse[],
    note: (use: ReferenceUse) => string,
    using: unknown[],
    kind = group.top.kind,
  ) => {
    const rows = new Map<string, ReferenceUser>()
    for (const use of distinct(uses)) {
      const effect = effectOf(kind, use)
      const text = note(use)
      const row = rows.get(`${effect}\n${text}`)
      if (row) row.uses.push(use)
      else
        rows.set(`${effect}\n${text}`, {
          owner: group.top,
          read: group.object !== null,
          uses: [use],
          note: text,
          effect,
          pods: using,
        })
    }
    users.push(...rows.values())
  }

  for (const group of groups.values()) {
    const { object, children } = group
    const referring = group.pods.filter((pod) => usesOf(pod).length > 0)
    // Terminating Pods are no longer counted. Only the fact that they reference it is kept on the
    // row.
    const using = referring.filter((pod) => !metadataOf(pod).deletionTimestamp)
    const fromPods = referring.flatMap(usesOf)
    const isPod = record(object).kind === "Pod"
    if (object === null) {
      // Kinds that are not read (such as an Argo Rollout). The template is unknown, so do not say
      // whether it is current. Jobs and Job Pods are split out because their apply timing differs
      // from the others. For a CronJob, the next Job reads the current value.
      const ofJob = (part: unknown) =>
        group.top.kind !== "CronJob" &&
        (record(part).kind === "Job" || controllerOf(part)?.kind === "Job")
      for (const job of [false, true])
        add(
          group,
          [...children, ...referring]
            .filter((part) => ofJob(part) === job)
            .flatMap(usesOf),
          () => "",
          using.filter((pod) => ofJob(pod) === job),
          job ? "Job" : group.top.kind,
        )
      continue
    }
    const template = isPod ? fromPods : usesOf(object)
    const known = new Set(template.map(signature))
    // A StatefulSet PVC becomes a volume written by name on the Pod side.
    const claimed = !isPod && claimUses(object, target).length > 0
    const jobs = children.filter((child) => record(child).kind === "Job")
    const extra = claimed
      ? []
      : [...jobs.flatMap(usesOf), ...fromPods].filter(
          (use) => !known.has(signature(use)),
        )
    add(group, template, () => "", using)
    add(
      group,
      extra,
      // If ServiceAccounts cannot be read, where the pull settings came from is unknown.
      (use) =>
        isEphemeralClaim(use) ||
        (use.delivery === "pull" && serviceAccounts === null)
          ? ""
          : IN_PODS,
      using,
    )
    if (template.length === 0 && extra.length === 0)
      add(group, children.flatMap(usesOf), () => EARLIER, using)
  }

  if (target.kind === "Secret") {
    const outside = (object: unknown, where: string[]) =>
      add(
        { top: selfOf(object), object },
        where.map(
          (where): ReferenceUse => ({
            ...target,
            key: null,
            optional: false,
            delivery: where.startsWith("tls") ? "none" : "pull",
            container: null,
            where,
            via: null,
          }),
        ),
        () => "",
        [],
      )
    for (const account of serviceAccounts ?? [])
      if (pullSecretsOf(account).includes(target.name))
        outside(account, ["imagePullSecrets"])
    for (const ingress of ingresses)
      outside(
        ingress,
        list(record(record(ingress).spec).tls)
          .filter(isRecord)
          .filter(({ secretName }) => secretName === target.name)
          .map(({ hosts }) => {
            const names = list(hosts).map(text).join(", ")
            return names ? `tls (${names})` : "tls"
          }),
      )
  }
  return users.sort(
    (a, b) =>
      a.owner.kind.localeCompare(b.owner.kind) ||
      a.owner.name.localeCompare(b.owner.name),
  )
}

const RESTARTED = ["Deployment", "StatefulSet", "DaemonSet"]

// Whether the user would read the changed value after a restart. Looks only at references from the
// template (references that remain only in Pods disappear on restart).
export const needsRestart = ({ owner, read, note, effect }: ReferenceUser) =>
  read &&
  note === "" &&
  owner.group === "apps" &&
  RESTARTED.includes(owner.kind) &&
  effect.startsWith("After Pod restart")

// Text for the range not counted as users. failed lists unreadable kinds and reasons. revisions
// says whether ControllerRevisions were also checked.
export function uncheckedNotes(
  { kind }: UsedTarget,
  failed: readonly { what: string; reason: string }[],
  revisions = false,
): string[] {
  const always = [
    "custom resources",
    "clients that read the API directly",
    "PersistentVolumes",
    ...(revisions ? [] : ["earlier revisions of StatefulSets and DaemonSets"]),
    ...(kind === "ServiceAccount" ? ["RoleBindings"] : []),
  ]
  return [
    "Finished Pods and Jobs are not counted.",
    `Not checked: ${always.join(", ")}.`,
    ...(failed.length > 0
      ? [
          `Not checked: ${failed.map(({ what, reason }) => `${what} (${reason})`).join(", ")}`,
        ]
      : []),
  ]
}

// Text for the kinds that were read. If all workload kinds were read, they are combined into one
// word.
export function checkedNote(
  read: readonly string[],
  workloads: readonly string[],
): string {
  const whole = workloads.every((kind) => read.includes(kind))
  const names = new Set(
    read.map((kind) =>
      whole && workloads.includes(kind) ? "workloads" : kind,
    ),
  )
  return names.size > 0
    ? `Checked in this namespace: ${[...names].join(", ")}.`
    : ""
}

// Text for when nothing is found. Writes only the range that was checked. partial says whether some
// kind was unreadable or cut off at the limit.
export function noUsersNote({ kind }: UsedTarget, partial: boolean): string {
  if (partial) return "No references found in what could be read."
  return kind === "Secret"
    ? "No references found in the Pods, workloads, Ingresses, and ServiceAccount image pull secrets of this namespace."
    : "No references found in the Pods and workloads of this namespace."
}
