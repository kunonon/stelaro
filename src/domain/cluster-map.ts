import {
  type ApplicationNode,
  type ArgoCdData,
  type ArgoCdModel,
  type ArgoMark,
  applicationProblem,
  buildArgoCd,
  markKey,
} from "@/domain/argo-cd"
import { AUTOSCALER, AUTOSCALER_KIND } from "@/domain/autoscaler"
import {
  DNS_NAMESPACES,
  type DnsTarget,
  dnsBlocker,
  findDnsService,
  isDnsCache,
} from "@/domain/cluster-dns"
import {
  backendLabel,
  GATEWAY_KINDS,
  hostsOf,
  hostsText,
  isMeshRoute,
  parentFinder,
  parentLabel,
  routeOf,
  routeProblems,
} from "@/domain/gateway-api"
import { ingressRoutes, missingPort } from "@/domain/ingress-routes"
import { isRecord, list, record, text, texts } from "@/domain/json"
import { type AutoscalerMark, autoscalerMarks } from "@/domain/map-autoscalers"
import type { MapFilter } from "@/domain/map-filter"
import { causeOfPod, problemPods } from "@/domain/map-shared-causes"
import {
  type Access,
  accessBetween,
  conditionsHold,
  isolatedBy,
  type PolicyContext,
  type PolicyPod,
  podSignature,
  policyContext,
  representativePods,
  selectorConditions,
} from "@/domain/network-policy"
import { mainOwner, topOwner } from "@/domain/owners"
import { plural } from "@/domain/plural"
import {
  ARGO_CD_KINDS,
  type PodHealth,
  podHealth,
  RESOURCE_KINDS,
  type ResourceRef,
  resourceRefOf,
} from "@/domain/resource"
import { isObserved, rolloutStatus } from "@/domain/rollout"
import {
  isHeadless,
  labelsOf,
  podPortFor,
  type ServicePort,
  selectsLabels,
  servicePortLabel,
  servicePortsOf,
  servicePortsText,
} from "@/domain/service-ports"

// The Cluster Map. Groups cluster resources by namespace and by workload.
// Map* and ClusterMapData below are the shapes Rust (src-tauri/src/map.rs) returns.

export interface MapOwner {
  // apps/v1 and so on. Used to tell apart CRDs with the same kind name as built-ins (such as
  // Volcano's Job).
  apiVersion?: string
  kind: string
  name: string
  uid: string
  controller?: boolean | null
}

export interface MapObject {
  kind: string
  metadata: {
    name: string
    namespace?: string
    uid: string
    labels?: Record<string, string>
    ownerReferences?: MapOwner[]
    // The spec generation. Compared with status.observedGeneration to decide whether the controller
    // has seen the latest spec.
    generation?: number
    // Used when picking a CronJob's latest Job, in place of a Job without startTime yet.
    creationTimestamp?: string
  }
  // Only the fields used are in it. NetworkPolicy and Ingress keep the shape the API server
  // returned.
  spec?: unknown
  status?: unknown
}

export interface MapPod {
  namespace: string
  name: string
  uid: string
  labels: Record<string, string>
  // What manages this Pod (ReplicaSet and so on). null for a lone Pod.
  owner: MapOwner | null
  // The same text as Status and Ready in kubectl get pods.
  status: string
  ready: string
  // Only the Restarts count. The elapsed time changes on every re-read, so Rust drops it.
  restarts: string
  phase: string
  node: string | null
  // The assigned IPs (IPv4 and IPv6 in dual stack). Empty if none yet.
  ips: string[]
  hostNetwork: boolean
  ports: { name: string; port: number; protocol: string }[]
  // How names are resolved. With the default ClusterFirst the field is absent.
  dnsPolicy?: string
  // The fields that decide the reason for a not-ready Pod (part of status and spec). Used to count
  // common causes.
  unready?: unknown
}

// One item of loading progress. One per kind (same shape as MapStep in Rust's map.rs).
export interface MapStep {
  name: string
  // The number of items read.
  items: number
  state: "reading" | "done" | "failed"
}

// A kind not fully read (same shape as MapFailure in Rust's map.rs).
// partial is a kind whose reading failed midway and whose read part is on the map.
export interface MapFailure {
  kind: string
  reason: string
  partial: boolean
  // Rejected for lack of permission (403). Not re-read until asked.
  refused?: boolean
}

export interface ClusterMapData {
  // The range read. When only one namespace was read, its name. When everything was read, null or
  // the field is absent.
  scope?: string | null
  // The scope namespace did not exist. Other kinds were not read.
  missing?: boolean
  // Not one built-in kind or Pod could be read. The reason is in failed.
  unreadable?: boolean
  namespaces: MapObject[]
  pods: MapPod[]
  // Deployment, StatefulSet, DaemonSet, ReplicaSet, Job, CronJob
  workloads: MapObject[]
  services: MapObject[]
  ingresses: MapObject[]
  networkPolicies: MapObject[]
  // Kinds not fully read and the reasons. If partial is false, not one could be read.
  failed: MapFailure[]
  // Kinds where only the head was read, because the count exceeded the limit or reading the rest
  // failed midway.
  truncated: string[]
  // Policy API groups in the cluster that the map does not evaluate.
  otherPolicyApis: string[]
  // Services with at least one destination ("namespace/name") in a map that could not fully read
  // Pods.
  // Absent when EndpointSlice could not be read and in a map that fully read Pods. If only partial,
  // truncated includes EndpointSlice.
  servedServices?: string[]
  // Argo CD resources. null in a cluster without Argo CD CRDs (absent in old-shape data).
  argoCd?: ArgoCdData | null
  // Gateway API resources. Absent when not installed or when it could not be confirmed.
  gatewayApi?: {
    // HTTPRoute and GRPCRoute
    routes: MapObject[]
    gateways: MapObject[]
    listenerSets: MapObject[]
  }
  // HorizontalPodAutoscaler. Absent when the cluster does not serve autoscaling/v2 or it could not
  // be confirmed.
  autoscalers?: MapObject[]
  // Gateway API is installed, but the v1 the map reads is not.
  gatewayApiOutdated?: boolean
  // Kinds not yet read. Only on maps arriving stage by stage during the first load.
  // Like unreadable kinds, not used for map judgments (reachability, Service warnings).
  pending?: string[]
}

// Kinds that become workload rows (kinds that go into Slot::Workloads in Rust's map.rs).
export const WORKLOAD_KINDS = [
  "Deployment",
  "StatefulSet",
  "DaemonSet",
  "ReplicaSet",
  "Job",
  "CronJob",
]

// Whether any kind that decides the map content (workloads, Services, Ingresses) was not fully
// read.
// If so, even a map with no content cannot say "none". Failures of Argo CD and API groups are not
// included.
export const contentUnread = ({ failed }: ClusterMapData): boolean =>
  failed.some(({ kind }) =>
    [...WORKLOAD_KINDS, "Pod", "Service", "Ingress"].includes(kind),
  )

// What is still unknown in a map arriving stage by stage. loading means there are kinds not yet
// read.
// rows means the workload rows are not yet known. pods means the Pod dots, and the state decided
// from them, are not yet known.
export function pendingParts(data: ClusterMapData): {
  loading: boolean
  rows: boolean
  pods: boolean
} {
  const pending = data.pending ?? []
  return {
    loading: pending.length > 0,
    rows: WORKLOAD_KINDS.some((kind) => pending.includes(kind)),
    pods: pending.includes("Pod"),
  }
}

// The workload state, in order of severity. idle means there are no Pods to run (scaled to 0 or
// suspended).
export type Health = "failing" | "progressing" | "ok" | "done" | "idle"
export const HEALTHS: Health[] = [
  "failing",
  "progressing",
  "ok",
  "done",
  "idle",
]

// States that need care or waiting.
export const isProblem = (health: Health) =>
  health === "failing" || health === "progressing"

export interface PodNode extends MapPod, PolicyPod {
  health: PodHealth
}

export interface IngressNode {
  name: string
  namespace: string
  hosts: string[]
  // Points to a port the Service does not have. Empty if not.
  note: string
  warning: boolean
  // The Argo CD Applications managing this Ingress.
  argo: ArgoMark[]
}

// Gateway API HTTPRoute or GRPCRoute.
export interface RouteNode {
  key: string
  kind: "HTTPRoute" | "GRPCRoute"
  name: string
  namespace: string
  hosts: string[]
  // The list of hosts. If the parent could not be read, it says so.
  hostText: string
  // The parent Gateways. "infra/gw" if another namespace. If unreadable or absent, that is noted.
  parents: string[]
  // Such as not being accepted. Empty if none.
  note: string
  warning: boolean
  // The Argo CD Applications managing this Route.
  argo: ArgoMark[]
}

export interface ServiceNode {
  key: string
  name: string
  namespace: string
  type: string
  // The exposed ports (80, 443 and so on).
  ports: string
  servicePorts: ServicePort[]
  // The assigned IPs (two in dual stack). Empty for headless and ExternalName.
  clusterIPs: string[]
  headless: boolean
  // The labels that select Pods. Held to show only the Services selecting a Pod when that Pod is
  // selected.
  selector: Record<string, string>
  // Ports that select Pods but have no destination. Empty if none.
  note: string
  warning: boolean
  // Ingresses that send to this Service.
  ingresses: IngressNode[]
  // Routes that send to this Service. Some are from other namespaces.
  routes: RouteNode[]
  // The Argo CD Applications managing this Service.
  argo: ArgoMark[]
}

// Services, Ingresses and Routes attached to no workload, and NetworkPolicies that select no Pod.
export interface LooseNode {
  key: string
  kind: "Service" | "Ingress" | "NetworkPolicy" | "HTTPRoute" | "GRPCRoute"
  name: string
  namespace: string
  note: string
  // Text other than the name that filtering can search (Route hosts).
  hosts?: string[]
  // Possibly a configuration mistake (Services and NetworkPolicies selecting no Pod, Ingresses and
  // Routes with no destination).
  warning: boolean
  // The Argo CD Applications managing this.
  argo: ArgoMark[]
}

// One row of the map. Pods grouped by their top owner (Deployment and so on). A lone Pod makes one
// row by itself.
export interface WorkloadNode {
  key: string
  // The manifest kind. Pod for a lone Pod. For an owner of an unlisted kind (a CRD controller), its
  // kind.
  kind: string
  // The API group of kind. Held so that a CRD owner with the same kind name is not opened as a
  // built-in.
  group: string
  namespace: string
  name: string
  // Whether it is a ReplicaSet not traced up to its owner (the ReplicaSet or its owner was not
  // read).
  // The old and new revisions of one workload may be on separate rows.
  unowned: boolean
  // Pods ordered by severity.
  pods: PodNode[]
  // Pods that can be traffic peers (excluding finished Pods).
  live: PodNode[]
  health: Health
  // A description of the state (2/3 ready and so on).
  summary: string
  // The ready count and the desired count (2/3). Empty for kinds that cannot be expressed in
  // numbers (CronJob).
  count: string
  // The Pod template labels. Even without Pods, used to find which NetworkPolicy selects. null for
  // unread kinds.
  template: Record<string, string> | null
  // The selector that selects Pods (spec.selector). null for kinds without it (CronJob and lone
  // Pods) and unread kinds.
  selector: Record<string, unknown> | null
  // Services selecting this Pod.
  services: ServiceNode[]
  // NetworkPolicies selecting the Pod in that direction. null when reachability cannot be shown.
  isolation: { ingress: string[]; egress: string[] } | null
  // The Argo CD Applications managing this workload.
  argo: ArgoMark[]
  // The HorizontalPodAutoscalers deciding the replicas of this workload.
  autoscalers: AutoscalerMark[]
  // The reason and policy name when other egress is allowed but cluster DNS UDP is blocked.
  // Empty if not blocked or it cannot be asserted.
  dnsBlocked: string
}

export interface NamespaceNode {
  name: string
  workloads: WorkloadNode[]
  loose: LooseNode[]
  // The Argo CD Applications placed in this namespace.
  applications: ApplicationNode[]
  health: Health
  // The names of NetworkPolicies in this namespace.
  policies: string[]
}

export interface ClusterMapModel {
  // The range read. null in a map that read everything. If only one namespace, traffic with other
  // namespaces cannot be decided.
  scope: string | null
  namespaces: NamespaceNode[]
  // null in a cluster without Argo CD CRDs.
  argoCd: ArgoCdModel | null
  // Whether the map read Gateway API Routes.
  gatewayApi: boolean
  // Used for the reachability judgment. null when NetworkPolicy or Namespace is not fully read.
  // Showing "no restriction" without having read would be wrong, so no judgment is shown then.
  policy: PolicyContext | null
  // NetworkPolicies that could be read. Unlike policy, the read part is held even when not fully
  // read (shown in the policy list).
  policies: PolicyContext
  // Pods or workloads not fully read. Even if it looks like no Pod is selected, it cannot be said
  // there is none.
  selectionUnsure: boolean
  // The cluster DNS Service and the Pods behind it.
  dns: DnsTarget
  // Kinds not fully read.
  policyGaps: string[]
  policyCount: number
}

const count = (value: unknown): number =>
  typeof value === "number" ? value : 0
const unique = <T>(values: T[]): T[] => [...new Set(values)]

export function worstHealth(healths: Health[]): Health {
  return HEALTHS.find((health) => healths.includes(health)) ?? "idle"
}

const conditionIs = (object: MapObject, type: string, status: string) =>
  list(record(object.status).conditions).some(
    (condition) =>
      record(condition).type === type && record(condition).status === status,
  )

interface Draft {
  key: string
  kind: string
  group: string
  namespace: string
  name: string
  // The resource read from the list. undefined when the owner's kind is not in the list.
  object: MapObject | undefined
  pods: PodNode[]
  // Child resources. Read only when deciding a CronJob's state from its latest Job.
  children: MapObject[]
  services: ServiceNode[]
}

// Running Pods. Finished Pods (completed, evicted, a Job's failures before retry) are not included.
// Only running Pods are traffic peers and counted in the workload state (finished Pods still appear
// as dots).
// However, rows with no owner to recreate them (lone Pods, static Pods, rows with an unlisted owner
// and no running Pod)
// also count failures of finished Pods. Nobody recreates them, so they stay as failures until
// deleted.
const isLive = (pod: { phase: string }) =>
  pod.phase !== "Succeeded" && pod.phase !== "Failed"

const anyFailing = (pods: PodNode[]) =>
  pods.some((pod) => isLive(pod) && pod.health === "failing")

function jobState(job: MapObject, pods: PodNode[]): Health {
  if (conditionIs(job, "Failed", "True")) return "failing"
  if (conditionIs(job, "Complete", "True")) return "done"
  if (record(job.spec).suspend === true) return "idle"
  // Even if a Pod before a retry failed, the Job has not failed yet.
  return anyFailing(pods) ? "failing" : "progressing"
}

// The workload state and its description.
function stateOf(draft: Draft): {
  health: Health
  summary: string
  count: string
} {
  const { kind, object, pods } = draft
  const failing = anyFailing(pods)
  if (kind === "Pod" && pods.length === 1) {
    // There is no owner to recreate it, so the failure of a finished Pod also becomes the row state
    // (the exception in the isLive comment).
    const [{ health, status, ready }] = pods
    return { health, summary: `${status} ${ready}`, count: ready }
  }
  const spec = record(object?.spec)
  const status = record(object?.status)
  if (object && kind === "Job") {
    const done = `${count(status.succeeded)}/${count(spec.completions) || 1}`
    return {
      health: jobState(object, pods),
      summary: `${done} completed`,
      count: done,
    }
  }
  if (object && kind === "CronJob") {
    const schedule = text(spec.schedule)
    const state = (health: Health, note: string) => ({
      health,
      summary: `${schedule} · ${note}`,
      count: "",
    })
    if (spec.suspend === true) return state("idle", "suspended")
    // Makes the result of the most recently started Job the CronJob state.
    // startTime is absent right after creation and while suspended, so the creation time
    // substitutes (both are UTC RFC 3339, where string order is time order).
    const startedAt = (job: MapObject) =>
      text(record(job.status).startTime) ||
      (job.metadata.creationTimestamp ?? "")
    const latest = [...draft.children].sort((a, b) =>
      startedAt(b).localeCompare(startedAt(a)),
    )[0]
    // With a setting that keeps no Jobs (history limit 0), there is no Job even while running.
    if (!latest) {
      return state(
        "idle",
        text(status.lastScheduleTime) ? "no job history" : "no runs yet",
      )
    }
    const run = jobState(
      latest,
      pods.filter((pod) => pod.owner?.uid === latest.metadata.uid),
    )
    return run === "failing"
      ? state(
          "failing",
          conditionIs(latest, "Failed", "True")
            ? "last run failed"
            : "last run is failing",
        )
      : run === "done"
        ? state("ok", "last run succeeded")
        : run === "idle"
          ? state("idle", "last run is suspended")
          : state("progressing", "running")
  }
  if (
    object &&
    ["Deployment", "StatefulSet", "ReplicaSet", "DaemonSet"].includes(kind)
  ) {
    const [desired, ready] =
      kind === "DaemonSet"
        ? [count(status.desiredNumberScheduled), count(status.numberReady)]
        : // replicas defaults to 1 when omitted
          [
            typeof spec.replicas === "number" ? spec.replicas : 1,
            count(status.readyReplicas),
          ]
    // Whether it is mid-update or stalled is decided by the same judgment as detail (rollout.ts).
    // The map reads only kinds in the apps group.
    // Ones where old Pods remain as configured (paused, OnDelete, partition) are neither in
    // progress nor failing.
    // The available count is seen from the ready count below (detail's unavailable may just be
    // waiting out the time counted after becoming ready).
    const phase = rolloutStatus({ ...object, apiVersion: "apps/v1" })?.phase
    // ReplicaSet has no updates. When it cannot create Pods (quota limits and so on), it is failing
    // even with no Pods.
    const stuck = phase
      ? phase === "stalled"
      : conditionIs(object, "ReplicaFailure", "True")
    const updating = phase
      ? ["unobserved", "updating", "waiting"].includes(phase)
      : !isObserved(object)
    // Adds the red reason, and the reason it is mid-way even when counts match, to the count. The
    // words for stopping match the detail heading.
    const note =
      desired === 0
        ? ""
        : stuck
          ? phase
            ? " · stalled"
            : " · replica failure"
          : updating && ready >= desired
            ? " · updating"
            : ""
    return {
      health:
        desired === 0
          ? "idle"
          : failing || stuck
            ? "failing"
            : ready >= desired && !updating
              ? "ok"
              : "progressing",
      summary: `${ready}/${desired} ready${note}`,
      count: `${ready}/${desired}`,
    }
  }
  // Owners of unlisted kinds. Decided from Pod state only. If there are running Pods, finished ones
  // are not counted.
  // If there is no running Pod, it is unknown whether it will be recreated, so failures of finished
  // Pods are counted too (the exception in the isLive comment).
  const live = pods.filter(isLive)
  const ready = live.filter((pod) => pod.health === "ok").length
  const shown = live.length > 0 ? `${ready}/${live.length}` : ""
  const health = worstHealth(
    (live.length > 0 ? live : pods).map((pod) => pod.health),
  )
  return {
    health,
    summary: shown
      ? `${shown} ready`
      : pods.length === 0
        ? "no pods"
        : health === "failing"
          ? "failed"
          : "completed",
    count: shown,
  }
}

const selects = (
  service: ServiceNode,
  pod: { labels: Record<string, string> },
) => selectsLabels(service.selector, pod.labels)

// The workload's template labels (Rust's map.rs passes only the labels from the template).
function templateLabels({ kind, spec }: MapObject): Record<string, string> {
  const holder =
    kind === "CronJob" ? record(record(spec).jobTemplate).spec : spec
  return labelsOf(record(record(record(holder).template).metadata).labels)
}

function selectorOf(object: MapObject | undefined) {
  const { selector } = record(object?.spec)
  return isRecord(selector) ? selector : null
}

// The note for a NetworkPolicy that selects nothing.
export const SELECTS_NOTHING = "Selects no pods right now"
// The note for a Service without a selector.
export const NO_SELECTOR = "no selector"
// The note for a Service selecting only finished Pods, and the Ingress sending to it.
const FINISHED_ONLY = "selects only finished pods"

// The sentence for ports pointing to a port none of the selected Pods has. Empty if none. Uses the
// same function as Overview's Endpoints to decide targets.
function unservedPorts(
  ports: readonly ServicePort[],
  pods: readonly MapPod[],
): string {
  const unserved = ports
    .filter((port) => pods.every((pod) => podPortFor(port, pod.ports) === null))
    .map(servicePortLabel)
  return unserved.length === 0
    ? ""
    : `${unserved.length === 1 ? "port" : "ports"} ${unserved.join(", ")} ${unserved.length === 1 ? "has" : "have"} no endpoints`
}

// Argo CD kinds and their presence. A map narrowed to one namespace often cannot read them, so they
// are told separately from built-ins.
const ARGO_CD_PARTS = ["Argo CD", ...ARGO_CD_KINDS.map(({ kind }) => kind)]
// Gateway API likewise.
const GATEWAY_PARTS = ["Gateway API", ...GATEWAY_KINDS.map(({ kind }) => kind)]

// Splits the kinds not fully read into 5 for the notices on the map.
// unread are kinds with not one read, refused are rejected for lack of permission, refusedArgoCd
// and refusedGateway are Argo CD and Gateway API kinds rejected on a narrowed map,
// partial are kinds whose reading failed midway, and capped are kinds cut off at the count limit.
export function readGaps(data: ClusterMapData): {
  unread: MapFailure[]
  refused: MapFailure[]
  refusedArgoCd: string[]
  refusedGateway: string[]
  partial: MapFailure[]
  capped: string[]
} {
  const partial = data.failed.filter((failure) => failure.partial)
  const whole = data.failed.filter((failure) => !failure.partial)
  const refused = whole.filter((failure) => failure.refused)
  const aside =
    (parts: string[]) =>
    ({ kind }: MapFailure) =>
      typeof data.scope === "string" && parts.includes(kind)
  const refusedIn = (parts: string[]) =>
    refused.filter(aside(parts)).map(({ kind }) => kind)
  return {
    unread: whole.filter((failure) => !failure.refused),
    refused: refused.filter(
      (failure) => !aside([...ARGO_CD_PARTS, ...GATEWAY_PARTS])(failure),
    ),
    refusedArgoCd: refusedIn(ARGO_CD_PARTS),
    refusedGateway: refusedIn(GATEWAY_PARTS),
    partial,
    capped: data.truncated.filter(
      (kind) => !partial.some((failure) => failure.kind === kind),
    ),
  }
}

// Whether all the kinds that decide the map's base (excluding Argo CD, Gateway API,
// HorizontalPodAutoscaler and the presence of API groups) were rejected for lack of permission.
// Until asked, re-reading adds nothing.
export const allRefused = (data: ClusterMapData): boolean =>
  data.unreadable === true &&
  data.failed.every(
    ({ kind, refused }) =>
      refused ||
      kind === "API groups" ||
      kind === AUTOSCALER.kind ||
      ARGO_CD_PARTS.includes(kind) ||
      GATEWAY_PARTS.includes(kind),
  )

// The reason sentence for a map that read nothing. It states which kinds and which scope the reason
// is for.
// The rejection reason is preferred, because narrowing the scope may make it readable. hasMap is
// whether a previously read map is shown.
// In that case, the reason this read failed (such as a communication failure) comes first, so it is
// not mistaken for the reason of kinds rejected earlier.
export function unreadableReason(
  data: ClusterMapData,
  hasMap: boolean,
): string {
  const first =
    data.failed.find(({ refused }) => Boolean(refused) !== hasMap) ??
    data.failed[0]
  const where = data.scope ? ` in ${data.scope}` : ""
  return first
    ? `failed to read ${first.kind}${where}: ${first.reason}`
    : "failed to read the cluster"
}

// Arranges resources read from the cluster into the shape of the map.
export function buildClusterMap(data: ClusterMapData): ClusterMapModel {
  // Kinds with not one read, and kinds not yet read (a map arriving stage by stage). Kinds read
  // partway are handled by truncated.
  const unread = (kind: string) =>
    (data.pending ?? []).includes(kind) ||
    data.failed.some((failure) => failure.kind === kind && !failure.partial)
  const scope = data.scope ?? null
  const context = policyContext(data.networkPolicies, data.namespaces)
  const policyGaps = [
    ...["NetworkPolicy", "Namespace"].filter(
      (kind) =>
        (unread(kind) || data.truncated.includes(kind)) &&
        // Even if a single-namespace map cannot read Namespaces, the judgment does not change
        // without label-using policies.
        !(kind === "Namespace" && scope && !context.usesNamespaceLabels),
    ),
    // When Pods could not be read, the peers are unknown. If merely not fully read, show for the
    // Pods on the map.
    ...(unread("Pod") ? ["Pod"] : []),
  ]
  const policy = policyGaps.length === 0 ? context : null
  const argoCd = buildArgoCd(data.argoCd ?? null)
  const autoscalersOf = autoscalerMarks(data.autoscalers ?? [])
  // Read kinds (Service, Ingress and so on) get group from the list's kind. Workload rows pass the
  // row's group.
  const marksOf = (
    kind: string,
    namespace: string,
    name: string,
    group = refOf(kind, namespace, name)?.kind.group ?? "",
  ) => argoCd?.marks.get(markKey(group, kind, namespace, name)) ?? []

  const objects = new Map(
    data.workloads.map((object) => [object.metadata.uid, object]),
  )
  // Traces up to the top owner within the read kinds (Pod → ReplicaSet → Deployment, Pod → Job →
  // CronJob).
  // Does not go up to an owner of an unread kind (such as a CRD controller),
  // so that the state of the read kind (desired count, ReplicaFailure, Failed) is judged by that
  // kind's rules.
  const parentOf = (owner: MapOwner): MapOwner | null => {
    const parent = mainOwner(objects.get(owner.uid)?.metadata.ownerReferences)
    return parent && objects.has(parent.uid) ? parent : null
  }

  const drafts = new Map<string, Draft>()
  const draftOf = (
    key: string,
    kind: string,
    namespace: string,
    name: string,
    // The apiVersion of an unread owner. Read resources get group from the list's kind.
    apiVersion = "",
  ): Draft => {
    let draft = drafts.get(key)
    if (!draft) {
      const object = objects.get(key)
      draft = {
        key,
        kind,
        group: object
          ? (refOf(kind, namespace, name)?.kind.group ?? "")
          : apiVersion.includes("/")
            ? apiVersion.slice(0, apiVersion.indexOf("/"))
            : "",
        namespace,
        name,
        object,
        pods: [],
        children: [],
        services: [],
      }
      drafts.set(key, draft)
    }
    return draft
  }

  for (const object of data.workloads) {
    const { uid, name, namespace = "", ownerReferences } = object.metadata
    // If the owner is read, merge into its row. If not, make this one the row.
    const controller = mainOwner(ownerReferences)
    const owner =
      controller && objects.has(controller.uid)
        ? topOwner(controller, parentOf)
        : null
    if (owner) {
      draftOf(owner.uid, owner.kind, namespace, owner.name).children.push(
        object,
      )
    } else if (
      // Old ReplicaSets scaled to 0 of an unread owner (such as an Argo Rollouts Rollout) are not
      // made rows.
      !(
        object.kind === "ReplicaSet" &&
        controller &&
        record(object.spec).replicas === 0
      )
    ) {
      draftOf(uid, object.kind, namespace, name)
    }
  }
  for (const pod of data.pods) {
    const node: PodNode = {
      ...pod,
      // A Pod that failed and finished is a failure regardless of its Status text (OutOfcpu and so
      // on).
      health:
        pod.phase === "Failed" ? "failing" : podHealth(pod.status, pod.ready),
      signature: podSignature(pod),
    }
    // Node-owned Pods (static Pods) are treated as lone Pods.
    const owner =
      pod.owner && pod.owner.kind !== "Node"
        ? topOwner(pod.owner, parentOf)
        : null
    const draft = owner
      ? draftOf(
          // An unread owner may be cluster-scoped and can have Pods in multiple namespaces. Split
          // rows per namespace.
          objects.has(owner.uid) ? owner.uid : `${pod.namespace}/${owner.uid}`,
          owner.kind,
          pod.namespace,
          owner.name,
          owner.apiVersion,
        )
      : draftOf(pod.uid, "Pod", pod.namespace, pod.name)
    draft.pods.push(node)
  }

  const byNamespace = new Map<string, Draft[]>()
  for (const draft of drafts.values()) {
    const own = byNamespace.get(draft.namespace) ?? []
    own.push(draft)
    byNamespace.set(draft.namespace, own)
  }
  const inNamespace = (namespace: string) => byNamespace.get(namespace) ?? []
  const loose: LooseNode[] = []
  // If Pods are not fully read, not finding Pods matching the selector cannot be called a Service
  // mistake. The description for that case.
  const podsGap = unread("Pod")
    ? "pods could not be read"
    : data.truncated.includes("Pod")
      ? "selects no pods on the map"
      : ""
  const served = data.servedServices && new Set(data.servedServices)
  // Target Services, and the description when attached to no workload.
  const services = new Map<
    string,
    { node: ServiceNode; attached: boolean; note: string; warning: boolean }
  >()
  for (const service of data.services) {
    const { uid, name, namespace = "" } = service.metadata
    const spec = record(service.spec)
    // An ExternalName Service selects no Pods even if a selector remains.
    const selector = spec.type === "ExternalName" ? {} : labelsOf(spec.selector)
    const servicePorts = servicePortsOf(spec)
    const headless = isHeadless(spec)
    const node: ServiceNode = {
      key: uid,
      name,
      namespace,
      type: text(spec.type) || "ClusterIP",
      ports: servicePortsText(servicePorts),
      servicePorts,
      clusterIPs: headless ? [] : texts(spec.clusterIPs ?? [spec.clusterIP]),
      headless,
      selector,
      note: "",
      warning: false,
      ingresses: [],
      routes: [],
      argo: marksOf("Service", namespace, name),
    }
    const hasSelector = Object.keys(selector).length > 0
    // A Service without a selector selects no Pods (Endpoints placed separately, or ExternalName).
    // Only workloads selecting running Pods are tied (only running Pods enter Endpoints).
    const chosen = (draft: Draft) =>
      draft.pods.filter((pod) => selects(node, pod))
    const targets = inNamespace(namespace).filter((draft) =>
      chosen(draft).some(isLive),
    )
    for (const draft of targets) draft.services.push(node)
    // If Pods are not fully read, a Pod not on the map may have that port.
    if (targets.length > 0 && podsGap === "") {
      node.note = unservedPorts(
        servicePorts,
        targets.flatMap((draft) => chosen(draft).filter(isLive)),
      )
      node.warning = node.note !== ""
    }
    // Selects only finished Pods (such as after a Job run). Not necessarily a misconfiguration, so
    // no warning.
    const finished =
      targets.length === 0 &&
      inNamespace(namespace).some((draft) => chosen(draft).length > 0)
    const unsure = hasSelector && podsGap !== ""
    // Even if the Pods are not on the map, EndpointSlice shows whether there is a destination. Say
    // there is none only when everything was read.
    const gap = finished ? `${FINISHED_ONLY} on the map` : podsGap
    const gapNote = served?.has(`${namespace}/${name}`)
      ? "its pods are not on the map"
      : served && !data.truncated.includes("EndpointSlice")
        ? `no endpoints; ${gap}`
        : gap
    const note = unsure
      ? gapNote
      : finished
        ? FINISHED_ONLY
        : hasSelector
          ? "selects no pods"
          : text(spec.externalName)
            ? `ExternalName → ${text(spec.externalName)}`
            : NO_SELECTOR
    const warning = hasSelector && !unsure && !finished
    services.set(`${namespace}/${name}`, {
      node,
      attached: targets.length > 0,
      note,
      warning,
    })
    if (targets.length === 0) {
      loose.push({
        key: uid,
        kind: "Service",
        name,
        namespace,
        note,
        warning,
        argo: node.argo,
      })
    }
  }
  // The target Service of a route. node is returned only when tied to a workload.
  // An unread Service is not said to be absent. ports are the ports of the Service the route points
  // to.
  const backendNote = (
    ref: { namespace: string; name: string },
    ports: readonly (number | string | null)[] = [],
  ): { node: ServiceNode | null; note: string; warning: boolean } => {
    const service = services.get(`${ref.namespace}/${ref.name}`)
    if (service) {
      const { node, attached } = service
      // An ExternalName Service points to the outside name regardless of the port written.
      const missing =
        node.type === "ExternalName"
          ? ""
          : unique(
              ports.map((port) => missingPort({ port }, node.servicePorts)),
            )
              .filter((text) => text !== "")
              // Placed mid-sentence.
              .map((text) => text[0].toLowerCase() + text.slice(1))
              .join("; ")
      if (attached) return { node, note: missing, warning: missing !== "" }
      if (service.warning)
        return { node: null, note: "no pods behind it", warning: true }
      return {
        node: null,
        note: missing || service.note,
        warning: missing !== "",
      }
    }
    const note =
      scope !== null && ref.namespace !== scope
        ? "namespace not loaded"
        : unread("Service")
          ? "services could not be read"
          : data.truncated.includes("Service")
            ? "not among the services that were read"
            : ""
    return {
      node: null,
      note: note || "service not found",
      warning: note === "",
    }
  }
  for (const ingress of data.ingresses) {
    const { uid, name, namespace = "" } = ingress.metadata
    const routed = ingressRoutes(ingress).flatMap(({ backend }) =>
      backend?.service ? [backend] : [],
    )
    const backends = unique(routed.map(({ service }) => service))
    const hosts = unique(
      list(record(ingress.spec).rules).map(
        (rule) => text(record(rule).host) || "*",
      ),
    )
    const argo = marksOf("Ingress", namespace, name)
    for (const backend of backends) {
      const service = backendNote(
        { namespace, name: backend },
        routed
          .filter(({ service }) => service === backend)
          .map(({ port }) => port),
      )
      if (service.node) {
        const { note, warning } = service
        service.node.ingresses.push({
          name,
          namespace,
          hosts,
          note,
          warning,
          argo,
        })
        continue
      }
      loose.push({
        key: `${uid}/${backend}`,
        kind: "Ingress",
        name,
        namespace,
        note: `→ ${backend} (${service.note})`,
        warning: service.warning,
        argo,
      })
    }
    if (backends.length === 0) {
      loose.push({
        key: uid,
        kind: "Ingress",
        name,
        namespace,
        note: "no service backend",
        warning: false,
        argo,
      })
    }
  }

  const { gatewayApi } = data
  const findParent = parentFinder(
    gatewayApi ?? { gateways: [], listenerSets: [] },
    (kind, namespace) =>
      unread(kind) ||
      data.truncated.includes(kind) ||
      (scope !== null && namespace !== scope),
  )
  for (const object of gatewayApi?.routes ?? []) {
    const { uid } = object.metadata
    const kind = object.kind === "GRPCRoute" ? "GRPCRoute" : "HTTPRoute"
    const route = routeOf(object)
    const { name, namespace } = route
    const current = route.parents.filter((line) => line.current)
    // Only parents confirmed absent in the read range. An unread parent cannot be said to be
    // absent.
    const problems = [
      ...unique(
        current
          .filter(({ ref }) => findParent(ref).state === "missing")
          .map(({ ref }) => `parent ${parentLabel(ref, namespace)} not found`),
      ),
      ...routeProblems(route),
    ]
    const found = hostsOf(route, findParent)
    const argo = marksOf(kind, namespace, name)
    const node: RouteNode = {
      key: uid,
      kind,
      name,
      namespace,
      hosts: found.hosts,
      hostText: hostsText(found),
      parents: unique(
        current.map(({ ref }) => {
          const { state } = findParent(ref)
          return `${parentLabel(ref, namespace)}${state === "unread" ? " (not loaded)" : state === "missing" ? " (not found)" : ""}`
        }),
      ),
      note: problems.join("; "),
      warning: problems.length > 0,
      argo,
    }
    const addLoose = (key: string, note: string, warning = false) =>
      loose.push({
        key,
        kind,
        name,
        namespace,
        note: [note, ...problems].join("; "),
        hosts: found.hosts,
        warning: warning || problems.length > 0,
        argo,
      })
    // Service mesh routes are not listed with entry points from outside.
    if (isMeshRoute(route)) {
      addLoose(uid, `mesh route for ${node.parents.join(", ")}`)
      continue
    }
    for (const backend of route.backends) {
      const label = backendLabel(backend, namespace)
      const key = `${uid}/${backend.group}/${backend.kind}/${backend.namespace}/${backend.name}`
      if (backend.group !== "" || backend.kind !== "Service") {
        addLoose(key, `→ ${label} (not a Service)`)
        continue
      }
      const service = backendNote(backend)
      if (service.node) service.node.routes.push(node)
      else addLoose(key, `→ ${label} (${service.note})`, service.warning)
    }
    if (route.backends.length === 0)
      addLoose(uid, route.redirects ? "redirect only" : "no backend")
  }

  const selectionUnsure = [...WORKLOAD_KINDS, "Pod"].some(
    (kind) => unread(kind) || data.truncated.includes(kind),
  )
  // Policies matching no Pod and no template of a read workload (including old ReplicaSets not made
  // rows).
  // An empty podSelector also selects Pods created later, so it is excluded. A namespace with no
  // Pods or workloads is.
  // often just having its policy placed first, so it is excluded.
  const populated = new Set([
    ...data.pods.map((pod) => pod.namespace),
    ...data.workloads.map((object) => object.metadata.namespace),
  ])
  for (const { metadata, spec } of selectionUnsure
    ? []
    : data.networkPolicies) {
    const { uid, name, namespace = "" } = metadata
    const conditions = selectorConditions(record(spec).podSelector)
    const chosen = (labels: Record<string, string>) =>
      conditionsHold(conditions, labels)
    if (
      conditions.length === 0 ||
      !populated.has(namespace) ||
      data.pods.some(
        (pod) => pod.namespace === namespace && chosen(pod.labels),
      ) ||
      data.workloads.some(
        (object) =>
          object.metadata.namespace === namespace &&
          chosen(templateLabels(object)),
      )
    )
      continue
    loose.push({
      key: uid,
      kind: "NetworkPolicy",
      name,
      namespace,
      note: SELECTS_NOTHING,
      warning: true,
      argo: marksOf("NetworkPolicy", namespace, name),
    })
  }

  const dnsService = findDnsService(
    data.services.map(({ metadata }) => metadata),
  )
  const dnsNode =
    dnsService && services.get(`${dnsService.namespace}/${dnsService.name}`)
  const dns: DnsTarget = dnsNode
    ? {
        state: "found",
        service: dnsNode.node,
        pods: inNamespace(dnsNode.node.namespace)
          .flatMap((draft) => draft.pods)
          .filter((pod) => isLive(pod) && selects(dnsNode.node, pod)),
      }
    : {
        state: unread("Service")
          ? "unread"
          : scope !== null && !DNS_NAMESPACES.includes(scope)
            ? "not loaded"
            : data.truncated.includes("Service")
              ? "partial"
              : "missing",
      }

  // If Pods are not fully read, it cannot be said there is no Pod answering DNS inside the node.
  const dnsBlockedFor =
    data.truncated.includes("Pod") ||
    data.pods.some((pod) => isLive(pod) && isDnsCache(pod))
      ? () => ""
      : dnsBlocker(dns, policy)

  const severity = (pod: PodNode) => HEALTHS.indexOf(pod.health)
  const workloads: WorkloadNode[] = [...drafts.values()].map((draft) => {
    const pods = [...draft.pods].sort(
      (a, b) => severity(a) - severity(b) || a.name.localeCompare(b.name),
    )
    const live = pods.filter(isLive)
    const selectedBy = (direction: "ingress" | "egress") =>
      policy
        ? unique(live.flatMap((pod) => isolatedBy(direction, pod, policy)))
        : []
    return {
      key: draft.key,
      kind: draft.kind,
      group: draft.group,
      namespace: draft.namespace,
      name: draft.name,
      unowned:
        draft.kind === "ReplicaSet" &&
        (!draft.object ||
          mainOwner(draft.object.metadata.ownerReferences) !== null),
      pods,
      live,
      ...stateOf(draft),
      template: draft.object ? templateLabels(draft.object) : null,
      selector: selectorOf(draft.object),
      services: draft.services,
      isolation: policy
        ? { ingress: selectedBy("ingress"), egress: selectedBy("egress") }
        : null,
      argo: marksOf(draft.kind, draft.namespace, draft.name, draft.group),
      autoscalers: autoscalersOf(draft),
      dnsBlocked: dnsBlockedFor(live),
    }
  })

  const applications = argoCd?.applications ?? []
  // Even when the Namespace list could not be read, show namespaces known from resources.
  const names = unique([
    // The chosen namespace shows a card even if empty and even if Namespaces cannot be read.
    ...(scope && !data.missing ? [scope] : []),
    ...data.namespaces.map((namespace) => namespace.metadata.name),
    ...workloads.map((workload) => workload.namespace),
    ...loose.map((entry) => entry.namespace),
    ...applications.map((app) => app.namespace),
  ]).sort((a, b) => a.localeCompare(b))
  return {
    scope,
    namespaces: names.map((name) => {
      const own = workloads
        .filter((workload) => workload.namespace === name)
        .sort((a, b) => a.name.localeCompare(b.name))
      const apps = applications.filter((app) => app.namespace === name)
      return {
        name,
        workloads: own,
        loose: loose.filter((entry) => entry.namespace === name),
        applications: apps,
        health: worstHealth([
          ...own.map((workload) => workload.health),
          ...apps.map((app) => app.health),
        ]),
        policies: data.networkPolicies
          .filter((object) => object.metadata.namespace === name)
          .map((object) => object.metadata.name),
      }
    }),
    argoCd,
    gatewayApi: gatewayApi !== undefined,
    policy,
    policies: context,
    selectionUnsure,
    dns,
    policyGaps,
    policyCount: data.networkPolicies.length,
  }
}

// Whether a Service with a port lacking a destination, a Route not accepted, or an Ingress pointing
// to a missing port targets it.
// Even with healthy Pods, it may not be reachable from outside.
const hasPathWarning = ({ services }: WorkloadNode): boolean =>
  services.some((service) =>
    [service, ...service.routes, ...service.ingresses].some(
      ({ warning }) => warning,
    ),
  )

// Whether to keep as a problem row even with healthy Pods. Besides path warnings, when an HPA
// cannot increase further or cannot read metrics,
// and when cluster DNS is blocked.
const hasWarning = (workload: WorkloadNode): boolean =>
  hasPathWarning(workload) ||
  workload.dnsBlocked !== "" ||
  workload.autoscalers.some(({ warning }) => warning !== "")

// The Pods matching the common-cause filter (Node, Application, cause). null when not filtering by
// Pods.
function narrowedPods(
  workload: WorkloadNode,
  { node, application, cause, problemsOnly }: MapFilter,
): PodNode[] | null {
  if (application && workload.argo[0]?.app !== application) return []
  // A workload kept only by path, HPA or DNS warnings has no problem Pods, so it is not filtered by
  // Pods.
  if (
    problemsOnly &&
    !node &&
    !cause &&
    hasWarning(workload) &&
    problemPods(workload).length === 0
  )
    return null
  // If filtering only by Application and not Problems only, workloads without Pods are kept too.
  if (!node && !cause && !(application && problemsOnly)) return null
  return (problemsOnly ? problemPods(workload) : workload.pods).filter(
    (pod) =>
      (!node || pod.node === node) && (!cause || causeOfPod(pod) === cause),
  )
}

// The keys of rows kept by conditions other than name and Pods (related peers, zone).
export interface KeptRows {
  workloads: ReadonlySet<string>
  loose: ReadonlySet<string>
  applications: ReadonlySet<string>
}

// Filters by name. When keeps is passed, only rows in all of them remain. With problemsOnly, only
// failing or preparing workloads, ones with path, HPA or DNS warnings, and.
// Applications with sync or health problems remain. If an Argo CD Application name matches, what it
// manages is kept too.
// While filtering, namespaces with nothing left are not shown.
export function filterMap(
  namespaces: NamespaceNode[],
  filter: MapFilter,
  keeps: readonly KeptRows[] = [],
): NamespaceNode[] {
  const { text: query, problemsOnly, node, application, cause } = filter
  const needle = query.trim().toLowerCase()
  // While filtering by Node, Application or cause, keep only workloads with matching Pods.
  const byPods = Boolean(node || application || cause)
  if (needle === "" && !problemsOnly && !byPods && keeps.length === 0)
    return namespaces
  const kept = (rows: keyof KeptRows, key: string) =>
    keeps.every((keep) => keep[rows].has(key))
  return namespaces
    .map((namespace) => {
      // If the namespace name matches, keep all its contents.
      const whole = namespace.name.toLowerCase().includes(needle)
      const named = (name: string, argo: ArgoMark[] = []) =>
        whole ||
        name.toLowerCase().includes(needle) ||
        argo.some((mark) => mark.name.toLowerCase().includes(needle))
      const namedWorkloads = namespace.workloads.filter(
        (workload) =>
          kept("workloads", workload.key) &&
          // The Service, Ingress and Route rows under a workload are also searchable by name.
          (named(workload.name, workload.argo) ||
            workload.services.some(
              (service) =>
                named(service.name, service.argo) ||
                service.ingresses.some(
                  (ingress) =>
                    named(ingress.name, ingress.argo) ||
                    ingress.hosts.some((host) => named(host)),
                ) ||
                service.routes.some(
                  (route) =>
                    named(route.name, route.argo) ||
                    route.hosts.some((host) => named(host)),
                ),
            )) &&
          (!problemsOnly || isProblem(workload.health) || hasWarning(workload)),
      )
      const workloads = namedWorkloads.flatMap((workload) => {
        const pods = narrowedPods(workload, filter)
        if (pods === null) return [workload]
        return pods.length > 0 ? [{ ...workload, pods }] : []
      })
      const applications = byPods
        ? []
        : namespace.applications.filter(
            (app) =>
              kept("applications", app.key) &&
              named(app.name) &&
              (!problemsOnly || applicationProblem(app)),
          )
      return {
        ...namespace,
        workloads,
        loose: byPods
          ? []
          : namespace.loose.filter(
              (entry) =>
                kept("loose", entry.key) &&
                (named(entry.name, entry.argo) ||
                  entry.hosts?.some((host) => named(host))) &&
                (!problemsOnly || entry.warning),
            ),
        applications,
        // The card frame takes the state of the visible rows (matching the heading failing and the
        // By application frame).
        // Failures of hidden rows are known from the failing count on the map.
        health: worstHealth([
          ...workloads.map((workload) => workload.health),
          ...applications.map((app) => app.health),
        ]),
      }
    })
    .filter(
      (namespace) =>
        namespace.workloads.length > 0 ||
        namespace.loose.length > 0 ||
        namespace.applications.length > 0,
    )
}

// One row inside a card.
export type MapRow =
  | { type: "application"; key: string; application: ApplicationNode }
  | { type: "workload"; key: string; workload: WorkloadNode }
  | { type: "service"; key: string; service: ServiceNode }
  | { type: "route"; key: string; route: RouteNode }
  // Routes not made rows. All appear in the right panel when the workload is selected.
  | { type: "more-routes"; key: string; text: string; workload: WorkloadNode }
  | { type: "loose"; key: string; loose: LooseNode }

// Rows listed top to bottom in the namespace card. Argo CD Applications come first.
// Services appear right below the workload they select.
export function rowsOf(namespace: NamespaceNode): MapRow[] {
  return [
    ...namespace.applications.map(
      (application): MapRow => ({
        type: "application",
        key: application.key,
        application,
      }),
    ),
    ...resourceRows(namespace.workloads, namespace.loose),
  ]
}

// The number of Routes shown one per row under one Service. Beyond that, only warning ones are rows
// and the rest are folded into one row.
const MAX_ROUTE_ROWS = 3

function routeRows(workload: WorkloadNode, service: ServiceNode): MapRow[] {
  const { routes } = service
  const shown =
    routes.length > MAX_ROUTE_ROWS
      ? routes.filter(({ warning }) => warning)
      : routes
  const rest = routes.length - shown.length
  const key = `${workload.key}/${service.key}`
  return [
    ...shown.map(
      (route): MapRow => ({ type: "route", key: `${key}/${route.key}`, route }),
    ),
    ...(rest > 0
      ? [
          {
            type: "more-routes" as const,
            key: `${key}/routes`,
            text: plural(rest, shown.length > 0 ? "more route" : "route"),
            workload,
          },
        ]
      : []),
  ]
}

// Rows of workloads with their Services and Routes, unattached Services and Ingresses, and
// NetworkPolicies that select nothing.
function resourceRows(workloads: WorkloadNode[], loose: LooseNode[]): MapRow[] {
  return [
    ...workloads.flatMap((workload): MapRow[] => [
      { type: "workload", key: workload.key, workload },
      ...workload.services.flatMap((service): MapRow[] => [
        {
          type: "service",
          key: `${workload.key}/${service.key}`,
          service,
        },
        ...routeRows(workload, service),
      ]),
    ]),
    ...loose.map(
      (entry): MapRow => ({
        type: "loose",
        key: `loose/${entry.key}`,
        loose: entry,
      }),
    ),
  ]
}

// One card of the map. When ordered by namespace, only namespace cards.
// When ordered by Argo CD Application, what an Application manages is gathered in the Application
// card, and
// the rest (unmanaged, and Applications themselves) stay in the namespace card.
export interface MapCard {
  // The layout key. A namespace card uses the namespace name (used for edges to point to namespace
  // cards),
  // an Application card uses the Application key.
  id: string
  namespace: NamespaceNode | null
  application: ApplicationNode | null
  rows: MapRow[]
  health: Health
}

// When ordering by Application, the key of the Application card to put the row in. null to keep it
// in the namespace card.
// Something managed by several Applications goes in the first Application's card (a row can be in
// only one place).
// Pass the unfiltered namespaces so that placement does not change with filtering.
function applicationOwner(
  namespaces: NamespaceNode[],
): (argo: ArgoMark[]) => string | null {
  const grouped = new Set(
    namespaces
      .flatMap((namespace) => namespace.applications)
      .filter((app) => app.local)
      .map((app) => app.key),
  )
  return (argo) => {
    const app = argo[0]?.app
    return app !== undefined && grouped.has(app) ? app : null
  }
}

export function cardsOf(
  namespaces: NamespaceNode[],
  byApplication: boolean,
  // The namespaces before filtering. Which card each row goes in is decided by these.
  all: NamespaceNode[] = namespaces,
): MapCard[] {
  const namespaceCard = (namespace: NamespaceNode): MapCard => ({
    id: namespace.name,
    namespace,
    application: null,
    rows: rowsOf(namespace),
    health: namespace.health,
  })
  if (!byApplication) return namespaces.map(namespaceCard)
  const owner = applicationOwner(all)
  const matched = new Set(
    namespaces.flatMap((namespace) =>
      namespace.applications.map((app) => app.key),
    ),
  )
  const applications = all
    .flatMap((namespace) => namespace.applications)
    .filter((app) => app.local)
    .sort((a, b) => a.name.localeCompare(b.name))
  const applicationCards = applications.flatMap((application): MapCard[] => {
    const workloads = namespaces.flatMap((namespace) =>
      namespace.workloads.filter(
        (workload) => owner(workload.argo) === application.key,
      ),
    )
    const loose = namespaces.flatMap((namespace) =>
      namespace.loose.filter((entry) => owner(entry.argo) === application.key),
    )
    // Even if the Application is filtered out, show the card if what it manages remains.
    if (
      !matched.has(application.key) &&
      workloads.length === 0 &&
      loose.length === 0
    ) {
      return []
    }
    return [
      {
        id: application.key,
        namespace: null,
        application,
        rows: resourceRows(workloads, loose),
        health: worstHealth([
          application.health,
          ...workloads.map((workload) => workload.health),
        ]),
      },
    ]
  })
  const rest = namespaces
    .map((namespace) => {
      const workloads = namespace.workloads.filter(
        (workload) => owner(workload.argo) === null,
      )
      return {
        ...namespace,
        workloads,
        loose: namespace.loose.filter((entry) => owner(entry.argo) === null),
        health: worstHealth([
          ...workloads.map((workload) => workload.health),
          ...namespace.applications.map((app) => app.health),
        ]),
      }
    })
    .filter(
      (namespace) =>
        namespace.workloads.length > 0 ||
        namespace.loose.length > 0 ||
        namespace.applications.length > 0,
    )
  return [...applicationCards, ...rest.map(namespaceCard)]
}

// The Application of the map. null if gone.
export function applicationOf(
  model: ClusterMapModel,
  key: string,
): ApplicationNode | null {
  return model.argoCd?.applications.find((app) => app.key === key) ?? null
}

// The place to open in the detail pane. null for kinds not in the list (CRD controllers) since they
// cannot be opened.
// For non-namespaced kinds (Namespace, PersistentVolume and so on), namespace is null, and
// for namespaced kinds with unknown namespace, the place is undetermined, so null.
export function refOf(
  kind: string,
  namespace: string,
  name: string,
  // When passed, group is matched too (there are CRDs with the same kind name). Only read built-in
  // kinds are determined by kind alone.
  group?: string,
): ResourceRef | null {
  return resourceRefOf(
    [...RESOURCE_KINDS, ...ARGO_CD_KINDS, ...GATEWAY_KINDS, AUTOSCALER_KIND],
    {
      group,
      kind,
      namespace,
      name,
    },
  )
}

// What is selected on the map. Selecting a namespace, workload or Pod shows reachability, and.
// selecting an Argo CD Application shows what it manages.
export type MapSelection =
  | { type: "namespace"; name: string }
  | { type: "workload"; key: string }
  | { type: "pod"; uid: string }
  | { type: "application"; key: string }

export interface MapSubject {
  selection: MapSelection
  kind: string
  // The API group of kind. Used when opening in the detail pane so as not to mistake a CRD with the
  // same kind name.
  group: string
  namespace: string
  name: string
  pods: PodNode[]
  // Pods that can be traffic peers.
  live: PodNode[]
  // null when a namespace is selected.
  workload: WorkloadNode | null
  // The exposing Services. When a Pod is selected, only Services selecting it. Empty when a
  // namespace is selected.
  services: ServiceNode[]
}

// Applies the selection to the current map content. null if the target is gone
// (Pod names change every time they are recreated). null for Application, which is not a target of
// reachability checks.
export function subjectOf(
  model: ClusterMapModel,
  selection: MapSelection | null,
): MapSubject | null {
  if (selection === null || selection.type === "application") return null
  if (selection.type === "namespace") {
    const namespace = model.namespaces.find(
      (candidate) => candidate.name === selection.name,
    )
    if (!namespace) return null
    return {
      selection,
      kind: "Namespace",
      group: "",
      namespace: namespace.name,
      name: namespace.name,
      pods: namespace.workloads.flatMap((workload) => workload.pods),
      live: namespace.workloads.flatMap((workload) => workload.live),
      workload: null,
      services: [],
    }
  }
  for (const namespace of model.namespaces) {
    for (const workload of namespace.workloads) {
      if (selection.type === "workload" && workload.key === selection.key) {
        return {
          selection,
          kind: workload.kind,
          group: workload.group,
          namespace: workload.namespace,
          name: workload.name,
          pods: workload.pods,
          live: workload.live,
          workload,
          services: workload.services,
        }
      }
      const pod =
        selection.type === "pod"
          ? workload.pods.find((candidate) => candidate.uid === selection.uid)
          : undefined
      if (pod) {
        return {
          selection,
          kind: "Pod",
          group: "",
          namespace: pod.namespace,
          name: pod.name,
          pods: [pod],
          live: workload.live.filter((candidate) => candidate === pod),
          workload,
          // Finished Pods are not in any Service's Endpoints.
          services: isLive(pod)
            ? workload.services.filter((service) => selects(service, pod))
            : [],
        }
      }
    }
  }
  return null
}

// Traffic between the selection and a workload. out is from the selection to the other, in from the
// other to the selection.
export interface AccessPair {
  out: Access | null
  in: Access | null
}

// Reachability between the selection and every workload. Keys are workload keys.
// null when no judgment can be shown (NetworkPolicy not fully read).
// ponytail: examines every pair of target Pods and all Pods. Pods with the same labels are examined
// only once, but.
// if labels differ per Pod, or IPs fall in separate ipBlocks, the number of judgments approaches
// target Pods × all Pods.
// The screen computes it during rendering on every selection, and when accessInputs changes on a
// re-read while selected (such as Pods being replaced).
// If it gets heavy, remember results per workload or move it to a Web Worker.
export function accessMap(
  model: ClusterMapModel,
  subject: MapSubject,
): Map<string, AccessPair> | null {
  const { policy } = model
  if (policy === null) return null
  // The target Pods are used in pairs with every workload, so reduce them first.
  const live = representativePods(subject.live, policy)
  return new Map(
    model.namespaces.flatMap((namespace) =>
      namespace.workloads.map((workload): [string, AccessPair] => [
        workload.key,
        {
          out: accessBetween(live, workload.live, policy),
          in: accessBetween(workload.live, live, policy),
        },
      ]),
    ),
  )
}

// A string listing the inputs that decide the accessMap result (policies, Namespace labels, peer
// Pods with their keys and IPs).
// Used to keep the previous result when a re-read changes only Pod status text (Restarts counts,
// Ready and so on).
export function accessInputs(
  model: ClusterMapModel,
  subject: MapSubject,
): string {
  const pods = (live: PodNode[]) =>
    live.map((pod) => [pod.uid, pod.signature, pod.ips])
  return JSON.stringify([
    model.policy && [[...model.policy.policies], [...model.policy.namespaces]],
    pods(subject.live),
    model.namespaces.flatMap((namespace) =>
      namespace.workloads.map((workload) => [
        workload.key,
        pods(workload.live),
      ]),
    ),
  ])
}

// The direction of traffic seen from the selection. out is from the selection to the other (the
// selection's egress), in from the other to the selection (the selection's ingress).
export type EdgeDirection = "out" | "in"

// An edge drawn on the map. The other end is a workload row or a namespace card.
export interface MapEdge {
  direction: EdgeDirection
  target:
    | { type: "workload"; key: string }
    | { type: "namespace"; name: string }
  // Results differ by Pod.
  partial: boolean
}

// Draws edges for traffic policies allow. Not drawn for unrestricted traffic (open).
// (to avoid edges for every pair in an unrestricted cluster).
// When all workloads of another namespace are allowed, merge into one edge to the card.
// Pass the same value to byApplication as to cardsOf (if rows moved to Application cards, the
// namespace card does not represent all).
export function accessEdges(
  namespaces: NamespaceNode[],
  access: Map<string, AccessPair>,
  subject: MapSubject,
  byApplication = false,
): MapEdge[] {
  const owner = applicationOwner(byApplication ? namespaces : [])
  const edges: MapEdge[] = []
  for (const namespace of namespaces) {
    // When a namespace is selected, do not draw to the rows inside it.
    if (subject.workload === null && namespace.name === subject.namespace)
      continue
    const whole = namespace.workloads.every(
      (workload) => owner(workload.argo) === null,
    )
    for (const direction of ["out", "in"] as const) {
      const states = namespace.workloads
        .filter((workload) => workload !== subject.workload)
        .flatMap((workload) => {
          const found = access.get(workload.key)?.[direction]
          return found ? [{ key: workload.key, ...found }] : []
        })
      // In the same namespace as the selected row, draw per row without merging. The merged card
      // would contain the selected row itself,
      // so which row is reached could not be read.
      if (
        whole &&
        namespace.name !== subject.namespace &&
        states.length > 1 &&
        states.every((entry) => entry.state === "allowed")
      ) {
        edges.push({
          direction,
          target: { type: "namespace", name: namespace.name },
          partial: false,
        })
        continue
      }
      for (const { key, state, byPolicy } of states) {
        // Even when only some Pods get through, draw if there is a policy-allowed part.
        if (state === "allowed" || (state === "partial" && byPolicy)) {
          edges.push({
            direction,
            target: { type: "workload", key },
            partial: state === "partial",
          })
        }
      }
    }
  }
  return edges
}
