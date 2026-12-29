// Rules for deciding who may revert a change to a resource (owner controller, Argo CD, Flux, Helm).
// Annotations and labels are used only as hints for finding the party. They can be copied to other
// resources or changed by configuration, so Argo CD and Flux are confirmed only when this resource
// is listed in the party's status.
import { parseApplication } from "@/domain/argo-cd"
import type { MapObject } from "@/domain/cluster-map"
import { isRecord, list, record, text } from "@/domain/json"
import {
  APPLICATION_KIND,
  apiGroupOf,
  type LinkedText,
  type RelatedRef,
} from "@/domain/resource"

export interface Manager {
  kind: "argoCd" | "fluxKustomization" | "fluxHelmRelease" | "helm"
  // "Argo CD application shop"
  name: string
  // A sentence added in parentheses (sync settings, whether it could be checked).
  note: string
  // The party to open. Null for Helm releases and Applications whose location is unknown.
  target: RelatedRef | null
  // Whether this resource was listed in the party's status.
  confirmed: boolean
  // What it can do to edited fields: "may revert this change (self-heal is on)". Empty if set not
  // to revert edits.
  effect: string
}

export interface ManagedBy {
  // Owners that are controllers, followed from nearest.
  owners: RelatedRef[]
  // Owners that are not controllers. Not followed.
  references: RelatedRef[]
  // Parties that directly manage the top owner (or this resource if there is none).
  managers: Manager[]
  // What could not be checked ("Could not check Argo CD applications") and why. Always shown in the
  // UI, so that it is not read as "will not be reverted".
  unknown: { what: string; reason: string }[]
}

// The resource name used to compare whether it is listed in the party's status.
export interface Subject {
  group: string
  kind: string
  // Empty for kinds without a namespace.
  namespace: string
  name: string
}

interface Place {
  namespace: string
  name: string
}

// Hints about the manager, learned from annotations and labels.
export interface ManagerClues {
  // marked is whether the tracking annotation points to this resource itself. If not, it is only a
  // label hint. namespace is set only when the Application is in a different namespace from Argo CD
  // itself.
  argoCd: { name: string; namespace: string | null; marked: boolean } | null
  // settings are the resource-side settings that change how Flux behaves.
  fluxKustomization: (Place & { settings: string[] }) | null
  fluxHelmRelease: (Place & { driftDetectionOff: boolean }) | null
  helm: Place | null
}

export const FLUX_KUSTOMIZATION = {
  group: "kustomize.toolkit.fluxcd.io",
  kind: "Kustomization",
}
export const FLUX_HELM_RELEASE = {
  group: "helm.toolkit.fluxcd.io",
  kind: "HelmRelease",
}

const TRACKING_ID = "argocd.argoproj.io/tracking-id"
const INSTANCE = "app.kubernetes.io/instance"
const RELEASE_NAME = "meta.helm.sh/release-name"
const RELEASE_NAMESPACE = "meta.helm.sh/release-namespace"
const RECONCILE = `${FLUX_KUSTOMIZATION.group}/reconcile`
const SSA = `${FLUX_KUSTOMIZATION.group}/ssa`
const DRIFT_DETECTION = `${FLUX_HELM_RELEASE.group}/driftDetection`

// The fields passed to readObject and readObjects. Only the annotations and labels used are read
// (last-applied-configuration is large and also contains Secret values).
const keyed = (path: string, keys: string[]) =>
  keys.map((key) => `${path}/${key.replace(/~/g, "~0").replace(/\//g, "~1")}`)
export const OWNER_FIELDS: readonly string[] = [
  "apiVersion",
  "kind",
  "metadata/name",
  "metadata/namespace",
  "metadata/uid",
  "metadata/ownerReferences",
  ...keyed("metadata/annotations", [
    TRACKING_ID,
    RELEASE_NAME,
    RELEASE_NAMESPACE,
    RECONCILE,
    SSA,
    DRIFT_DETECTION,
  ]),
  ...keyed("metadata/labels", [
    INSTANCE,
    ...[FLUX_KUSTOMIZATION, FLUX_HELM_RELEASE].flatMap(({ group }) => [
      `${group}/name`,
      `${group}/namespace`,
    ]),
    RECONCILE,
    SSA,
    DRIFT_DETECTION,
  ]),
]
export const APPLICATION_FIELDS: readonly string[] = [
  "metadata/name",
  "metadata/namespace",
  "spec/destination",
  "spec/syncPolicy",
  "status/resources",
]
export const FLUX_FIELDS: readonly string[] = [
  "spec/interval",
  "spec/suspend",
  "spec/kubeConfig",
  "spec/driftDetection",
  "status/inventory",
  "status/history",
]

const metadataOf = (object: unknown) => record(record(object).metadata)

export function subjectOf(object: unknown): Subject {
  const { name, namespace } = metadataOf(object)
  return {
    group: apiGroupOf(text(record(object).apiVersion)),
    kind: text(record(object).kind),
    namespace: text(namespace),
    name: text(name),
  }
}

// An owner is in the same namespace or has no namespace (the owner of a static Pod is a Node).
// Which one is determined by the kind, so it is decided when opening (resourceRefOf).
export function ownersOf(object: unknown): {
  controller: RelatedRef | null
  references: RelatedRef[]
} {
  const metadata = metadataOf(object)
  const owners = list(metadata.ownerReferences).filter(isRecord)
  const refOf = (owner: Record<string, unknown>): RelatedRef => ({
    group: apiGroupOf(text(owner.apiVersion)),
    kind: text(owner.kind),
    namespace: text(metadata.namespace) || null,
    name: text(owner.name),
    uid: text(owner.uid),
  })
  const controller = owners.find((owner) => owner.controller === true)
  return {
    controller: controller ? refOf(controller) : null,
    references: owners.filter((owner) => owner !== controller).map(refOf),
  }
}

// What the tracking annotation "<Application>:<group>/<kind>:<namespace>/<name>" points to. RBAC
// names contain ":", so only the first 2 are split on.
function trackedBy(id: string): { app: string; subject: Subject } | null {
  const [app, type, ...rest] = id.split(":")
  const place = rest.join(":")
  if (!app || !type?.includes("/") || !place.includes("/")) return null
  const cut = (value: string) => [
    value.slice(0, value.indexOf("/")),
    value.slice(value.indexOf("/") + 1),
  ]
  const [group, kind] = cut(type)
  const [namespace, name] = cut(place)
  return { app, subject: { group, kind, namespace, name } }
}

// Kinds without a namespace may have the destination namespace written, so namespaces are compared
// only for kinds that have one.
const isSameSubject = (listed: Subject, subject: Subject) =>
  listed.group === subject.group &&
  listed.kind === subject.kind &&
  listed.name === subject.name &&
  (subject.namespace === "" || listed.namespace === subject.namespace)

// The hints. Null if there are none.
export function cluesOf(object: unknown): ManagerClues | null {
  const labels = record(metadataOf(object).labels)
  const annotations = record(metadataOf(object).annotations)
  // Flux settings can be written as annotations or labels.
  const setting = (key: string) => text(annotations[key]) || text(labels[key])
  const placeOf = (group: string): Place | null => {
    const name = text(labels[`${group}/name`])
    const namespace = text(labels[`${group}/namespace`])
    return name && namespace ? { name, namespace } : null
  }

  const tracked = trackedBy(text(annotations[TRACKING_ID]))
  // An annotation pointing to another resource was copied, so it is not used.
  const marked =
    tracked !== null && isSameSubject(tracked.subject, subjectOf(object))
  const app = marked ? tracked.app : text(labels[INSTANCE])
  // An Application in a different namespace from the main install is written as "namespace_name".
  // Kubernetes names cannot contain underscores.
  const at = app.indexOf("_")

  const kustomization = placeOf(FLUX_KUSTOMIZATION.group)
  const ssa = setting(SSA)
  const helmRelease = placeOf(FLUX_HELM_RELEASE.group)
  const release = {
    name: text(annotations[RELEASE_NAME]),
    namespace: text(annotations[RELEASE_NAMESPACE]),
  }
  const clues: ManagerClues = {
    argoCd: app
      ? {
          name: app.slice(at + 1),
          namespace: at > 0 ? app.slice(0, at) : null,
          marked,
        }
      : null,
    fluxKustomization: kustomization && {
      ...kustomization,
      settings: [
        ...(setting(RECONCILE).toLowerCase() === "disabled"
          ? ["reconcile: disabled"]
          : []),
        // Merge overwrites the fields in the source, so it is the same as not being set.
        ...(["ignore", "ifnotpresent"].includes(ssa.toLowerCase())
          ? [`ssa: ${ssa}`]
          : []),
      ],
    },
    fluxHelmRelease: helmRelease && {
      ...helmRelease,
      driftDetectionOff: setting(DRIFT_DETECTION).toLowerCase() === "disabled",
    },
    helm: release.name && release.namespace ? release : null,
  }
  return Object.values(clues).some((clue) => clue !== null) ? clues : null
}

const UNCONFIRMED = "may revert this change (not confirmed)"

const applicationRef = (namespace: string, name: string): RelatedRef => ({
  group: APPLICATION_KIND.group,
  kind: APPLICATION_KIND.kind,
  namespace,
  name,
})

// Argo CD. objects are the Applications read, filtered by the names in the hints (empty if they
// could not be read or the kind does not exist). Confirms only those whose destination is this
// cluster and that are listed in status.resources. When it cannot be confirmed, nothing is shown if
// there is only a label (Helm charts often set app.kubernetes.io/instance too).
export function argoCdManagers(
  clue: NonNullable<ManagerClues["argoCd"]>,
  subject: Subject,
  objects: readonly unknown[],
): Manager[] {
  const applications = objects
    .filter((object) => text(metadataOf(object).name) === clue.name)
    .map((object) => parseApplication(object as MapObject))
  const confirmed = applications.flatMap((app): Manager[] => {
    const resource = app.local
      ? app.resources.find((entry) => isSameSubject(entry, subject))
      : undefined
    if (!resource) return []
    // A setting value, not the actual behavior (sync may be stopped even when enabled, as after a
    // rollback).
    const policy = app.autoSync
      ? app.autoSync.selfHeal
        ? "auto-sync, self-heal"
        : "auto-sync"
      : "manual"
    return [
      {
        kind: "argoCd",
        name: `Argo CD application ${app.name}`,
        note: `sync policy: ${policy}${resource.prune ? "; may delete this resource at its next sync" : ""}`,
        target: applicationRef(app.namespace, app.name),
        confirmed: true,
        effect: !app.autoSync
          ? "may overwrite this change when it is synced (sync policy: manual)"
          : app.autoSync.selfHeal
            ? "may revert this change (self-heal is on)"
            : "may overwrite this change at its next sync (self-heal is off)",
      },
    ]
  })
  if (confirmed.length > 0 || !clue.marked) return confirmed
  // If there is only one Application with that name, it can be opened even when not confirmed.
  const only = applications.length === 1 ? applications[0] : null
  return [
    {
      kind: "argoCd",
      name: `Argo CD application ${clue.name}`,
      note: "from an annotation, not confirmed",
      target: only && applicationRef(only.namespace, only.name),
      confirmed: false,
      effect: UNCONFIRMED,
    },
  ]
}

// Whether it is in the Flux inventory (status.inventory). IDs are "namespace_name_group_kind", with
// ":" in RBAC names written as "__".
const isInInventory = (object: unknown, subject: Subject) => {
  const id = `${subject.namespace}_${subject.name.replace(/:/g, "__")}_${subject.group}_${subject.kind}`
  return list(record(record(record(object).status).inventory).entries).some(
    (entry) => record(entry).id === id,
  )
}

const RESUMES = "suspended, may overwrite changes when it resumes"
const RESUMES_EFFECT = "may overwrite this change when it resumes (suspended)"

const fluxManager = (
  kind: "fluxKustomization" | "fluxHelmRelease",
  { namespace, name }: Place,
  notes: string[] | null,
  effect: string,
): Manager => {
  const type =
    kind === "fluxKustomization" ? FLUX_KUSTOMIZATION : FLUX_HELM_RELEASE
  return {
    kind,
    name: `Flux ${type.kind} ${namespace}/${name}`,
    note: notes === null ? "from a label, not confirmed" : notes.join(", "),
    target: { ...type, namespace, name },
    confirmed: notes !== null,
    effect,
  }
}

// A Flux Kustomization. object is what the label points to (null if unreadable or absent). If not
// in the inventory, it is shown noting that it rests on the label alone. One that deploys to
// another cluster (kubeConfig) is not confirmed.
export function kustomizationManager(
  clue: NonNullable<ManagerClues["fluxKustomization"]>,
  subject: Subject,
  object: unknown,
): Manager {
  const spec = record(record(object).spec)
  // With any of these settings (reconcile: disabled, ssa: Ignore, ssa: IfNotPresent), Flux does not
  // rewrite the existing resource.
  const fixed = clue.settings.length > 0
  if (isRecord(spec.kubeConfig) || !isInInventory(object, subject))
    return fluxManager(
      "fluxKustomization",
      clue,
      null,
      fixed ? "" : UNCONFIRMED,
    )
  const interval = text(spec.interval)
  return fluxManager(
    "fluxKustomization",
    clue,
    [
      ...(spec.suspend === true
        ? [RESUMES]
        : interval
          ? [`every ${interval}`]
          : []),
      ...clue.settings,
    ],
    fixed
      ? ""
      : spec.suspend === true
        ? RESUMES_EFFECT
        : `may revert this change at its next reconciliation${interval ? ` (every ${interval})` : ""}`,
  )
}

// A Flux HelmRelease. In versions without an inventory, it is confirmed if the current release
// (first of status.history) matches the Helm annotations.
export function helmReleaseManager(
  clue: NonNullable<ManagerClues["fluxHelmRelease"]>,
  helm: ManagerClues["helm"],
  subject: Subject,
  object: unknown,
): Manager {
  const spec = record(record(object).spec)
  const status = record(record(object).status)
  const release = record(list(status.history)[0])
  const listed = isRecord(status.inventory)
    ? isInInventory(object, subject)
    : helm !== null &&
      release.name === helm.name &&
      release.namespace === helm.namespace
  if (isRecord(spec.kubeConfig) || !listed)
    return fluxManager("fluxHelmRelease", clue, null, UNCONFIRMED)
  const interval = text(spec.interval)
  const mode = clue.driftDetectionOff
    ? "disabled"
    : text(record(spec.driftDetection).mode)
  // Only enabled corrects drift. Otherwise the change remains until the next upgrade.
  const drift =
    mode === "enabled"
      ? `drift detection on${interval && spec.suspend !== true ? `, every ${interval}` : ""}`
      : mode === "warn"
        ? "drift detection warns only"
        : "drift detection off"
  return fluxManager(
    "fluxHelmRelease",
    clue,
    [...(spec.suspend === true ? [RESUMES] : []), drift],
    spec.suspend === true
      ? RESUMES_EFFECT
      : mode === "enabled"
        ? `may revert this change (${drift})`
        : `may overwrite this change at its next upgrade (${drift})`,
  )
}

// A Helm release is not a cluster resource, so a note says it was judged from annotations alone.
export const helmManager = ({ namespace, name }: Place): Manager => ({
  kind: "helm",
  name: `Helm release ${namespace}/${name}`,
  note: "from annotations",
  target: null,
  confirmed: false,
  effect: "may overwrite this change at its next upgrade",
})

export const CHECKING_MANAGERS = "Checking what manages this resource…"

const ownerText = (owner: RelatedRef) => ({
  text: `${owner.kind} ${owner.name}`,
  target: owner,
})

const managerText = ({ name, note, target }: Manager): LinkedText => [
  { text: name, ...(target && { target }) },
  ...(note ? [{ text: ` (${note})` }] : []),
]

const joined = (lines: LinkedText[], separator: string): LinkedText =>
  lines.flatMap((line, at) =>
    at === 0 ? line : [{ text: separator }, ...line],
  )

const unknownText = ({ unknown }: ManagedBy): LinkedText[] =>
  unknown.map(({ what, reason }) => [{ text: `${what}: ${reason}` }])

// Parties that may revert a change. Management through owners is written after the top owner, so
// that it is not read as management of this resource itself.
const reverting = ({ owners, managers }: ManagedBy): LinkedText[] => {
  const managed = managers.map(managerText)
  if (owners.length === 0) return managed
  const top = owners.length - 1
  return owners.map((owner, at) =>
    at === top && managed.length > 0
      ? [
          ownerText(owner),
          { text: ", which is managed by " },
          ...joined(managed, " and "),
        ]
      : [ownerText(owner)],
  )
}

// Whether there is a party that may revert a change.
export const mayRevert = ({ owners, managers }: ManagedBy): boolean =>
  owners.length > 0 || managers.length > 0

// Lines shown under Managed by in the overview. One item per line.
export const managedByLines = (value: ManagedBy): LinkedText[] => [
  ...reverting(value),
  ...unknownText(value),
]

// Owners that are not controllers. They do not revert changes, so they are shown as a separate
// field from Managed by.
export const referenceLines = ({ references }: ManagedBy): LinkedText[] =>
  references.map((owner) => [ownerText(owner)])

// The one line shown on the YAML tab. The full reason it could not be checked is left to Managed by
// in the overview. Null if there is neither a party that may revert nor one that could not be
// checked. The middle dot separates different parties, so intermediate owners are not listed, only
// the top owner.
export function managedBySummary(value: ManagedBy): LinkedText | null {
  const managers = reverting({ ...value, owners: value.owners.slice(-1) })
  const lines = [
    ...managers,
    ...value.unknown.map(({ what }) => [{ text: what }]),
  ]
  if (lines.length === 0) return null
  return [
    ...(managers.length > 0 ? [{ text: "Managed by " }] : []),
    ...joined(lines, " · "),
  ]
}
