import type { ContainerLimits, PodResources } from "@/domain/usage"

// A kind of resource that can be listed. An empty group is the core group (/api/v1).
export interface ResourceKind {
  group: string
  version: string
  plural: string
  // The manifest kind (Pod and so on).
  kind: string
  // Whether the kind lives in a namespace. false for cluster-wide kinds such as Node.
  namespaced: boolean
  label: string
  // kubectl short names (svc and so on). Can be written in kind= values. Fixed kinds keep them in
  // the table; others use discovery values.
  shortNames?: readonly string[]
  // Only kinds known not to accept delete in the API have false.
  deletable?: boolean
}

// Categories of the left pane. ResourceKindList names them from the id.
export type CategoryId =
  | "workloads"
  | "network"
  | "config"
  | "storage"
  | "cluster"
  | "argo-cd"

export interface ResourceCategory {
  id: CategoryId
  kinds: ResourceKind[]
}

const kind = (
  label: string,
  name: string,
  group: string,
  plural: string,
  namespaced = true,
  version = "v1",
): ResourceKind => ({
  group,
  version,
  plural,
  kind: name,
  namespaced,
  label,
})

// Argo CD kinds. They are CRDs, so they are listed only in clusters that have them (checked by
// discovery).
const ARGO_CD_GROUP = "argoproj.io"
const ARGO_CD_VERSION = "v1alpha1"
export const ARGO_CD_GROUP_VERSION = `${ARGO_CD_GROUP}/${ARGO_CD_VERSION}`
export const APPLICATION_KIND = kind(
  "Applications",
  "Application",
  ARGO_CD_GROUP,
  "applications",
  true,
  ARGO_CD_VERSION,
)
export const APPLICATION_SET_KIND = kind(
  "ApplicationSets",
  "ApplicationSet",
  ARGO_CD_GROUP,
  "applicationsets",
  true,
  ARGO_CD_VERSION,
)
export const APP_PROJECT_KIND = kind(
  "AppProjects",
  "AppProject",
  ARGO_CD_GROUP,
  "appprojects",
  true,
  ARGO_CD_VERSION,
)
export const ARGO_CD_KINDS: ResourceKind[] = [
  APPLICATION_KIND,
  APPLICATION_SET_KIND,
  APP_PROJECT_KIND,
]

export const EVENT_KIND: ResourceKind = {
  ...kind("Events", "Event", "", "events"),
  shortNames: ["ev"],
}
export const POD_KIND: ResourceKind = {
  ...kind("Pods", "Pod", "", "pods"),
  shortNames: ["po"],
}
export const NAMESPACE_KIND: ResourceKind = {
  ...kind("Namespaces", "Namespace", "", "namespaces", false),
  shortNames: ["ns"],
}
export const NODE_KIND: ResourceKind = {
  ...kind("Nodes", "Node", "", "nodes", false),
  shortNames: ["no"],
}
// The kind for reading the Lease by which the kubelet signals it is alive. Not in the fixed
// categories.
export const LEASE_KIND: ResourceKind = kind(
  "Leases",
  "Lease",
  "coordination.k8s.io",
  "leases",
)

// The kind for reading StatefulSet and DaemonSet revisions. Not in the fixed categories.
export const CONTROLLER_REVISION_KIND: ResourceKind = kind(
  "ControllerRevisions",
  "ControllerRevision",
  "apps",
  "controllerrevisions",
)
// Kinds for reading a Pod's referenced targets and referrers. Not in the fixed categories.
export const SERVICE_ACCOUNT_KIND: ResourceKind = kind(
  "ServiceAccounts",
  "ServiceAccount",
  "",
  "serviceaccounts",
)
export const PRIORITY_CLASS_KIND: ResourceKind = kind(
  "PriorityClasses",
  "PriorityClass",
  "scheduling.k8s.io",
  "priorityclasses",
  false,
)
export const RUNTIME_CLASS_KIND: ResourceKind = kind(
  "RuntimeClasses",
  "RuntimeClass",
  "node.k8s.io",
  "runtimeclasses",
  false,
)
export const REPLICATION_CONTROLLER_KIND: ResourceKind = kind(
  "ReplicationControllers",
  "ReplicationController",
  "",
  "replicationcontrollers",
)
// Kinds read to look up permissions. Not in the fixed categories.
const rbacKind = (label: string, name: string, namespaced: boolean) =>
  kind(
    label,
    name,
    "rbac.authorization.k8s.io",
    label.toLowerCase(),
    namespaced,
  )
export const ROLE_KIND = rbacKind("Roles", "Role", true)
export const CLUSTER_ROLE_KIND = rbacKind("ClusterRoles", "ClusterRole", false)
export const ROLE_BINDING_KIND = rbacKind("RoleBindings", "RoleBinding", true)
export const CLUSTER_ROLE_BINDING_KIND = rbacKind(
  "ClusterRoleBindings",
  "ClusterRoleBinding",
  false,
)
// The kind for reading which Node a PersistentVolume is attached to. Not in the fixed categories.
export const VOLUME_ATTACHMENT_KIND: ResourceKind = kind(
  "VolumeAttachments",
  "VolumeAttachment",
  "storage.k8s.io",
  "volumeattachments",
  false,
)
export const PERSISTENT_VOLUME_CLAIM_KIND: ResourceKind = {
  ...kind(
    "PersistentVolumeClaims",
    "PersistentVolumeClaim",
    "",
    "persistentvolumeclaims",
  ),
  shortNames: ["pvc"],
}
export const PERSISTENT_VOLUME_KIND: ResourceKind = {
  ...kind(
    "PersistentVolumes",
    "PersistentVolume",
    "",
    "persistentvolumes",
    false,
  ),
  shortNames: ["pv"],
}
export const STORAGE_CLASS_KIND: ResourceKind = {
  ...kind(
    "StorageClasses",
    "StorageClass",
    "storage.k8s.io",
    "storageclasses",
    false,
  ),
  shortNames: ["sc"],
}
export const REPLICA_SET_KIND: ResourceKind = {
  ...kind("ReplicaSets", "ReplicaSet", "apps", "replicasets"),
  shortNames: ["rs"],
}

export const SERVICE_KIND: ResourceKind = {
  ...kind("Services", "Service", "", "services"),
  shortNames: ["svc"],
}
export const INGRESS_KIND: ResourceKind = {
  ...kind("Ingresses", "Ingress", "networking.k8s.io", "ingresses"),
  shortNames: ["ing"],
}
export const NETWORK_POLICY_KIND: ResourceKind = {
  ...kind(
    "NetworkPolicies",
    "NetworkPolicy",
    "networking.k8s.io",
    "networkpolicies",
  ),
  shortNames: ["netpol"],
}

// The fixed categories of the left pane. Other kinds in the cluster (ServiceAccount, CRDs) are
// found by discovery and added per API group by kindsFromDiscovery and groupByApiGroup. Argo CD is
// added as a category by withArgoCd.
export const RESOURCE_CATEGORIES: ResourceCategory[] = [
  {
    id: "workloads",
    kinds: [
      POD_KIND,
      {
        ...kind("Deployments", "Deployment", "apps", "deployments"),
        shortNames: ["deploy"],
      },
      {
        ...kind("StatefulSets", "StatefulSet", "apps", "statefulsets"),
        shortNames: ["sts"],
      },
      {
        ...kind("DaemonSets", "DaemonSet", "apps", "daemonsets"),
        shortNames: ["ds"],
      },
      REPLICA_SET_KIND,
      kind("Jobs", "Job", "batch", "jobs"),
      {
        ...kind("CronJobs", "CronJob", "batch", "cronjobs"),
        shortNames: ["cj"],
      },
    ],
  },
  {
    id: "network",
    kinds: [SERVICE_KIND, INGRESS_KIND, NETWORK_POLICY_KIND],
  },
  {
    id: "config",
    kinds: [
      {
        ...kind("ConfigMaps", "ConfigMap", "", "configmaps"),
        shortNames: ["cm"],
      },
      kind("Secrets", "Secret", "", "secrets"),
    ],
  },
  {
    id: "storage",
    kinds: [
      PERSISTENT_VOLUME_CLAIM_KIND,
      PERSISTENT_VOLUME_KIND,
      STORAGE_CLASS_KIND,
    ],
  },
  {
    id: "cluster",
    kinds: [NODE_KIND, NAMESPACE_KIND, EVENT_KIND],
  },
]

export const DEFAULT_RESOURCE_KIND = POD_KIND

// All listable kinds.
export const RESOURCE_KINDS: ResourceKind[] = RESOURCE_CATEGORIES.flatMap(
  (category) => category.kinds,
)

// Whether two kinds are the same. Compares by kindKey, not reference (so a kind rebuilt by
// discovery and the like is equal).
export function isSameKind(a: ResourceKind, b: ResourceKind): boolean {
  return kindKey(a) === kindKey(b)
}

// A list row's namespace. For a Namespace row, its name.
export function namespaceOfRow(
  target: ResourceKind,
  row: { name: string; namespace: string | null },
): string | null {
  return isSameKind(target, NAMESPACE_KIND) ? row.name : row.namespace
}

// Kinds covered by all-kinds search. Events are not the resources being searched for, so they are
// excluded.
export function searchableKinds(
  kinds: readonly ResourceKind[],
): ResourceKind[] {
  return kinds.filter(
    (target) =>
      !isSameKind(target, EVENT_KIND) && !isSkippedGroup(target.group),
  )
}

// One entry for a kind in the cluster (returned by Rust's list_kinds). An empty group is the core
// group.
export interface DiscoveredKind {
  group: string
  version: string
  plural: string
  kind: string
  namespaced: boolean
  // SHORTNAMES from kubectl api-resources. Empty if none.
  shortNames: string[]
  // Whether the API accepts delete. Does not indicate whether the user has permission.
  deletable?: boolean
}

// A group and version (apps/v1 and so on) whose kind list could not be read, and why.
export interface KindFailure {
  groupVersion: string
  reason: string
}

// Listable kinds in the cluster. Unreadable groups go into failed.
export interface KindDiscovery {
  kinds: DiscoveredKind[]
  failed: KindFailure[]
}

// Groups shown in neither lists nor search. metrics.k8s.io holds usage values, not resources (Pod
// usage is shown separately), and events.k8s.io Events are the same as core Events.
const SKIPPED_GROUPS = ["metrics.k8s.io", "events.k8s.io"]

// Whether a group is shown in neither lists nor search. group/version (metrics.k8s.io/v1beta1) may
// also be passed.
export function isSkippedGroup(group: string): boolean {
  return SKIPPED_GROUPS.includes(group.split("/")[0])
}

// Turns discovered kinds into listable ones. Those with the same group and kind as a fixed kind
// (builtIn) use the fixed one, adding discovery short names if it has none. Kinds not in the fixed
// list use kind (Certificate and so on) as the display name, adding the group name if another group
// has a same-named kind. Groups shown in neither lists nor search are excluded.
export function kindsFromDiscovery(
  found: readonly DiscoveredKind[],
  builtIn: readonly ResourceKind[],
): ResourceKind[] {
  const listed = found.filter((target) => !isSkippedGroup(target.group))
  const sameKind = (a: { group: string; kind: string }) => (b: typeof a) =>
    a.group === b.group && a.kind === b.kind
  // The number of groups per kind name (fixed kinds are counted too).
  const groupsOf = new Map<string, Set<string>>()
  for (const target of [...builtIn, ...listed]) {
    groupsOf.set(
      target.kind,
      (groupsOf.get(target.kind) ?? new Set()).add(target.group),
    )
  }
  return listed.map((target): ResourceKind => {
    const fixed = builtIn.find(sameKind(target))
    // Set it only when known not to be accepted (unreadable and fixed kinds are treated as
    // accepting).
    const undeletable = target.deletable === false && { deletable: false }
    if (fixed) {
      const named =
        fixed.shortNames !== undefined || target.shortNames.length === 0
          ? fixed
          : { ...fixed, shortNames: target.shortNames }
      return undeletable ? { ...named, ...undeletable } : named
    }
    const shared = (groupsOf.get(target.kind)?.size ?? 0) > 1
    return {
      group: target.group,
      version: target.version,
      plural: target.plural,
      kind: target.kind,
      namespaced: target.namespaced,
      label: shared
        ? `${target.kind} (${target.group || "core"})`
        : target.kind,
      shortNames: target.shortNames,
      ...undeletable,
    }
  })
}

// If found (the result of kindsFromDiscovery) has Argo CD kinds, appends the Argo CD category
// (argo-cd) at the end. Uses the found kinds (with discovery short names layered on). If there are
// none, or found is null (discovery unread), returns the given categories as is.
export function withArgoCd(
  categories: ResourceCategory[],
  found: readonly ResourceKind[] | null,
): ResourceCategory[] {
  const kinds = ARGO_CD_KINDS.flatMap((target) => {
    const same = found?.find((other) => isSameKind(other, target))
    return same ? [same] : []
  })
  return kinds.length === 0
    ? categories
    : [...categories, { id: "argo-cd", kinds }]
}

// Kinds outside the fixed categories, grouped by API group. An empty group is the core group.
export interface KindGroup {
  group: string
  kinds: ResourceKind[]
}

// Groups kinds by API group. The core group comes first, others by group name, and kinds inside by
// display name.
export function groupByApiGroup(kinds: readonly ResourceKind[]): KindGroup[] {
  const groups = new Map<string, ResourceKind[]>()
  for (const target of kinds) {
    groups.set(target.group, [...(groups.get(target.group) ?? []), target])
  }
  return [...groups]
    .sort(([a], [b]) => (a === "" ? -1 : b === "" ? 1 : a.localeCompare(b)))
    .map(([group, members]) => ({
      group,
      kinds: members.sort((a, b) => a.label.localeCompare(b.label)),
    }))
}

export function kindKey(target: ResourceKind): string {
  return `${target.group}/${target.version}/${target.plural}`
}

// The manifest apiVersion. For the core group it is just the version (v1).
export function apiVersionOf(target: ResourceKind): string {
  return target.group ? `${target.group}/${target.version}` : target.version
}

// The group of a manifest apiVersion. The core group's apiVersion is just the version (v1), so it
// gives an empty string.
export function apiGroupOf(apiVersion: string): string {
  return apiVersion.includes("/")
    ? apiVersion.slice(0, apiVersion.indexOf("/"))
    : ""
}

// The location of one resource.
export interface ResourceRef {
  kind: ResourceKind
  // null for kinds without a namespace.
  namespace: string | null
  name: string
}

// A key identifying one resource.
export const refKey = ({ kind, namespace, name }: ResourceRef): string =>
  `${kindKey(kind)}/${namespace}/${name}`

// The form used to refer to one resource in headings and prompts. "Deployment/web"
export const refLabel = (ref: ResourceRef): string =>
  `${ref.kind.kind}/${ref.name}`

// The target another resource's body points to. It lacks the plural name needed for the URL, so
// find the kind with resourceRefOf and then open it.
export interface RelatedRef {
  group: string
  kind: string
  // The referrer's namespace. Not used if the target kind has no namespace.
  namespace: string | null
  name: string
  // Set only when the reference has a uid (owners) and for event objects.
  uid?: string
  // Whether the uid is not an owner reference but that of the object shown in the event list.
  listed?: boolean
}

// One line of text. Only part of it is a link that opens the target.
export type LinkedText = readonly {
  text: string
  target?: RelatedRef
  // Whether the value is not yet settled (being looked up). The UI shows it faintly.
  muted?: boolean
  // A URL that is opened in the browser after confirmation when clicked.
  url?: string
}[]

// Where to open the target in the detail pane. The kind is found by group and kind, ignoring
// version. Without a group, by kind alone. null for kinds not in kinds (kind list unread, or cannot
// be listed), since they cannot be opened. Kinds without a namespace get namespace null; null if a
// namespaced kind's namespace is unknown.
export function resourceRefOf(
  kinds: readonly ResourceKind[],
  related: Omit<RelatedRef, "group" | "uid"> & { group?: string },
): ResourceRef | null {
  const { group, namespace, name } = related
  const found = kinds.find(
    (candidate) =>
      candidate.kind === related.kind &&
      (group === undefined || candidate.group === group),
  )
  if (!found || (found.namespaced && !namespace)) return null
  return { kind: found, namespace: found.namespaced ? namespace : null, name }
}

// The limit on items read per kind by lists, search and the map. Keep it equal to Rust's PAGE_SIZE
// × MAX_PAGES (cluster.rs).
export const LIST_LIMIT = 5000

// A resource list. The API server decides the columns (the same as kubectl get).
export interface ResourceTable {
  columns: string[]
  // Columns added by kubectl get -o wide (Pod IP, Node and so on). Hidden by default. Search looks
  // at them only when named as a field (node=…, ip:…).
  wideColumns?: string[]
  // Columns the CRD declares as dates. The values are elapsed time. Age of built-in kinds and the
  // like are not included (live-cells.ts identifies them by name).
  elapsedColumns?: string[]
  rows: ResourceRow[]
  // The count exceeds the limit and only the first part is held.
  truncated: boolean
  // A token for receiving the rest of this list by watch. Attached only to lists read to the end
  // with no filter passed. Do not read its contents; pass it as is to the port's watchResources.
  cursor?: ListCursor
}

export interface ListCursor {
  readonly resourceVersion: string
  readonly columns: readonly unknown[]
}

export interface ResourceRow {
  key: string
  name: string
  // null for kinds without a namespace.
  namespace: string | null
  cells: string[]
  // Values of wideColumns.
  wideCells?: string[]
  // Pod requests and limits. Attached only in Pod lists.
  resources?: PodResources
  // Limits per container that has limits. Attached only in Pod lists.
  containerLimits?: ContainerLimits[]
  // Names of containers with a previous run (before a restart), i.e. with lastState.terminated in
  // status. Attached only in Pod lists; omitted if none.
  previousContainers?: string[]
  // The resource with only the requested fields kept (the field list is in row-fields.ts). Rows
  // read without requesting fields do not have it.
  object?: unknown
  // The arrival time (ms) of a row received by watch. If absent, the row was read with the whole
  // list.
  readAt?: number
}

const DONE_STATUS = /^(Completed|Succeeded)$/
// Reasons indicating failure as shown in kubectl get pods Status. Includes prefixed forms such as
// Init:Error. OutOfcpu and NodeAffinity are reasons for Pods the kubelet refused to admit, left
// with phase Failed. Intermediate states such as Init:0/1, ContainerCreating and Terminating are
// not included.
const FAILING_STATUS =
  /Error|BackOff|Err[A-Z]|OOMKilled|Evicted|Invalid|Failed|Unknown|ExitCode|Signal|DeadlineExceeded|ContainerCannotRun|OutOf|NodeAffinity/
// Pod state. ok is running and ready, progressing is starting or waiting to be ready, failing has
// failed, done completed successfully.
export type PodHealth = "ok" | "progressing" | "failing" | "done"

// Decides the Pod state from the kubectl get pods Status and Ready values. Failure and completion
// are identified the same way as row coloring (row-tone.ts).
export function podHealth(status: string, ready: string): PodHealth {
  if (DONE_STATUS.test(status)) return "done"
  if (FAILING_STATUS.test(status)) return "failing"
  const [have, want] = ready.split("/")
  return status === "Running" && have === want ? "ok" : "progressing"
}

// List row height. compact, like k9s, fits many rows on one screen.
export type RowDensity = "comfortable" | "standard" | "compact"

// Values that can be saved in settings. UI options are ordered this way. UI names and heights (px)
// live in adapter/in/components/row-density.ts.
export const ROW_DENSITIES: readonly RowDensity[] = [
  "comfortable",
  "standard",
  "compact",
]

export const DEFAULT_ROW_DENSITY: RowDensity = "standard"

export function isRowDensity(value: unknown): value is RowDensity {
  return ROW_DENSITIES.some((density) => density === value)
}

// Rows found by all-kinds search, grouped by kind. The columns are the same as that kind's list.
export interface SearchGroup {
  kind: ResourceKind
  table: ResourceTable
}
