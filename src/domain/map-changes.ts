import {
  type ApplicationNode,
  applicationErrors,
  applicationProblem,
} from "@/domain/argo-cd"
import { AUTOSCALER } from "@/domain/autoscaler"
import {
  type ClusterMapData,
  type ClusterMapModel,
  HEALTHS,
  type Health,
  isProblem,
  type MapObject,
  refOf,
  type ServiceNode,
  WORKLOAD_KINDS,
  type WorkloadNode,
} from "@/domain/cluster-map"
import { type FieldChange, fieldChanges } from "@/domain/field-changes"
import { record } from "@/domain/json"
import type { MapTarget } from "@/domain/map-locate"
import { plural } from "@/domain/plural"
import { APPLICATION_KIND } from "@/domain/resource"
import { selectsLabels } from "@/domain/service-ports"

// The difference between the map at a point in time (the baseline) and the current map.

export interface MapSnapshot {
  data: ClusterMapData
  model: ClusterMapModel
}

export interface MapChange {
  key: string
  kind: string
  namespace: string
  name: string
  before: string
  after: string
  // The target to show on the current map. Null if it no longer exists.
  target: MapTarget | null
}

export type ChangeGroup =
  // Newly failed or not ready. Includes those that got worse than before.
  | "problems"
  // The problem went away and it is running or finished successfully.
  | "recovered"
  // Scaled to 0, suspended, or no longer has Pods to run. Not necessarily fixed.
  | "idle"
  | "added"
  | "removed"
  // A Service that no longer selects Pods.
  | "services"
  | "policies"
  // Already failing or not ready before.
  | "standing"

export interface MapChanges {
  groups: Record<ChangeGroup, MapChange[]>
  // Kinds not compared because they were unreadable or not fully read at either time.
  skipped: string[]
}

const NONE = "not on the map"

// Kinds that were unreadable or not fully read. HorizontalPodAutoscaler only adds marks to rows and
// decides neither rows nor states, so it is not included.
export const gapsOf = ({
  failed,
  truncated,
  gatewayApiOutdated,
}: ClusterMapData): string[] => [
  ...[...failed.map(({ kind }) => kind), ...truncated].filter(
    (kind) => kind !== AUTOSCALER.kind,
  ),
  // There is no version the map reads, so not a single Route has been read.
  ...(gatewayApiOutdated ? ["Gateway API"] : []),
]

// The kinds that decide the rows of that kind. They are grouped into owners, so if an intermediate
// kind (ReplicaSet, Job) cannot be read, rows split differently.
function sourcesOf(kind: string): string[] {
  if (["Deployment", "ReplicaSet"].includes(kind))
    return ["Deployment", "ReplicaSet"]
  if (["CronJob", "Job"].includes(kind)) return ["CronJob", "Job"]
  if (WORKLOAD_KINDS.includes(kind)) return [kind]
  // Rows of standalone Pods and of owners of kinds not in the list are built from Pods and
  // intermediate kinds.
  return ["Pod", "ReplicaSet", "Job"]
}

const byName = ({ namespace, name }: { namespace: string; name: string }) =>
  `${namespace}/${name}`

const stateText = ({ summary, health }: WorkloadNode) =>
  `${summary} (${health})`

const applicationText = (app: ApplicationNode) =>
  [
    app.sync || "Unknown",
    app.argoHealth || "Unknown",
    ...applicationErrors(app),
  ].join(", ")

// Those that run once and finish. Being progressing while running is normal and is not counted as a
// problem.
const isRun = ({ group, kind }: WorkloadNode) =>
  group === "batch" && (kind === "Job" || kind === "CronJob")

const isTroubled = (row: WorkloadNode) =>
  isRun(row) ? row.health === "failing" : isProblem(row.health)

// Decides from the before and after states where to list it. Null if the change is not worth
// listing.
function groupOf(
  before: { health: Health; troubled: boolean } | undefined,
  after: { health: Health; troubled: boolean },
): ChangeGroup | null {
  if (after.troubled) {
    const worse =
      !before?.troubled ||
      HEALTHS.indexOf(after.health) < HEALTHS.indexOf(before.health)
    return worse ? "problems" : "standing"
  }
  if (!before) return "added"
  if (after.health === "idle") return before.health === "idle" ? null : "idle"
  if (!before.troubled) return null
  // A Job retrying after a failure is not fixed yet.
  return after.health === "progressing" ? "standing" : "recovered"
}

// Matches items present before or after by name. Recreation changes the uid, so they are not
// compared by uid.
function pairs<T>(
  before: readonly T[],
  after: readonly T[],
  keyOf: (item: T) => string,
): { key: string; before: T | undefined; after: T | undefined }[] {
  const old = new Map(before.map((item) => [keyOf(item), item]))
  const now = new Map(after.map((item) => [keyOf(item), item]))
  return [...new Set([...old.keys(), ...now.keys()])]
    .sort((a, b) => a.localeCompare(b))
    .map((key) => ({ key, before: old.get(key), after: now.get(key) }))
}

const valueText = (value: unknown) =>
  value === undefined ? "not set" : JSON.stringify(value)

// Lists changed fields. If there are many, shows only the first ones.
const MAX_FIELDS = 3
function fieldsText(changes: FieldChange[], side: "before" | "after") {
  const shown = changes
    .slice(0, MAX_FIELDS)
    .map((change) => `${change.label || "spec"}: ${valueText(change[side])}`)
  const rest = changes.length - shown.length
  return [
    ...shown,
    ...(rest > 0 ? [`and ${plural(rest, "more field")}`] : []),
  ].join("; ")
}

// The names that go into the unreadable list when the presence of Gateway API could not be checked.
const ROUTE_GAPS = ["Gateway API", "API groups"]

const suspended = ({ workloads }: ClusterMapData, { key }: WorkloadNode) =>
  workloads.some(
    ({ metadata, spec }) =>
      metadata.uid === key && record(spec).suspend === true,
  )

export function mapChanges(
  before: MapSnapshot,
  after: MapSnapshot,
): MapChanges {
  const gaps = new Set([...gapsOf(before.data), ...gapsOf(after.data)])
  const known = (kinds: readonly string[]) =>
    !kinds.some((kind) => gaps.has(kind))
  const groups: MapChanges["groups"] = {
    problems: [],
    recovered: [],
    idle: [],
    added: [],
    removed: [],
    services: [],
    policies: [],
    standing: [],
  }
  const change = (
    { kind, group, namespace, name }: Omit<MapTarget, "uid">,
    from: string,
    to: string,
    present: boolean,
    uid = "",
  ): MapChange => ({
    key: `${group}/${kind}/${namespace}/${name}`,
    kind,
    namespace,
    name,
    before: from,
    after: to,
    target: present ? { group, kind, namespace, name, uid } : null,
  })

  const workloads = ({ model }: MapSnapshot) =>
    model.namespaces.flatMap((namespace) => namespace.workloads)
  for (const pair of pairs(
    workloads(before),
    workloads(after),
    (workload) => `${workload.group}/${workload.kind}/${byName(workload)}`,
  )) {
    const row = (pair.after ?? pair.before) as WorkloadNode
    if (!known(sourcesOf(row.kind))) continue
    // A standalone Pod is shown by uid.
    const uid = row.kind === "Pod" ? (pair.after?.pods[0]?.uid ?? "") : ""
    const item = change(
      row,
      pair.before ? stateText(pair.before) : NONE,
      pair.after ? stateText(pair.after) : NONE,
      pair.after !== undefined,
      uid,
    )
    if (!pair.after) groups.removed.push(item)
    // States are compared only when Pods could be read.
    else if (!known(["Pod"])) {
      if (!pair.before) groups.added.push(item)
    } else {
      const { before: was, after: now } = pair
      const group = groupOf(
        was && { health: was.health, troubled: isTroubled(was) },
        { health: now.health, troubled: isTroubled(now) },
      )
      // A CronJob whose history only disappeared because finished Jobs were cleaned up is not
      // listed as suspended.
      const cleared =
        group === "idle" &&
        isRun(now) &&
        was !== undefined &&
        !isTroubled(was) &&
        !suspended(after.data, now)
      if (group && !cleared) groups[group].push(item)
    }
  }

  // Argo CD Applications. Sync state counts as a problem under the same conditions as Problems
  // only.
  const applications = ({ model }: MapSnapshot) =>
    model.argoCd?.applications ?? []
  if (known(["Application", "Argo CD", "API groups"]))
    for (const pair of pairs(
      applications(before),
      applications(after),
      byName,
    )) {
      const { namespace, name } = (pair.after ?? pair.before) as ApplicationNode
      const state = (app: ApplicationNode) => ({
        health: app.health,
        troubled: applicationProblem(app),
      })
      const group = pair.after
        ? groupOf(pair.before && state(pair.before), state(pair.after))
        : "removed"
      if (group)
        groups[group].push(
          change(
            {
              group: APPLICATION_KIND.group,
              kind: APPLICATION_KIND.kind,
              namespace,
              name,
            },
            pair.before ? applicationText(pair.before) : NONE,
            pair.after ? applicationText(pair.after) : NONE,
            pair.after !== undefined,
          ),
        )
    }

  // Additions and removals of Services, Ingresses and Routes.
  const routes = ({ data }: MapSnapshot, kind: string) =>
    (data.gatewayApi?.routes ?? []).filter((route) => route.kind === kind)
  for (const [kind, of] of [
    ["Service", ({ data }: MapSnapshot) => data.services],
    ["Ingress", ({ data }: MapSnapshot) => data.ingresses],
    ["HTTPRoute", (snapshot: MapSnapshot) => routes(snapshot, "HTTPRoute")],
    ["GRPCRoute", (snapshot: MapSnapshot) => routes(snapshot, "GRPCRoute")],
  ] as const) {
    if (!known(kind.endsWith("Route") ? [kind, ...ROUTE_GAPS] : [kind]))
      continue
    for (const pair of pairs(of(before), of(after), ({ metadata }: MapObject) =>
      byName({ namespace: metadata.namespace ?? "", name: metadata.name }),
    )) {
      if (pair.before && pair.after) continue
      const { namespace = "", name } = (
        (pair.after ?? pair.before) as MapObject
      ).metadata
      const item = change(
        {
          group: refOf(kind, namespace, name)?.kind.group ?? "",
          kind,
          namespace,
          name,
        },
        pair.before ? "on the map" : NONE,
        pair.after ? "on the map" : NONE,
        pair.after !== undefined,
      )
      groups[pair.after ? "added" : "removed"].push(item)
    }
  }

  // The number of running Pods a Service selects. Only Services tied to a workload select 1 or
  // more.
  const selected = (snapshot: MapSnapshot) => {
    const counts = new Map<string, { service: ServiceNode; count: number }>()
    for (const { live, services } of workloads(snapshot))
      for (const service of services) {
        const count = live.filter(({ labels }) =>
          selectsLabels(service.selector, labels),
        ).length
        const found = counts.get(byName(service))
        counts.set(byName(service), {
          service,
          count: count + (found?.count ?? 0),
        })
      }
    return counts
  }
  if (known(["Service", "Pod"])) {
    const now = selected(after)
    const there = new Set(
      after.data.services.map(({ metadata }) =>
        byName({ namespace: metadata.namespace ?? "", name: metadata.name }),
      ),
    )
    for (const [key, { service, count }] of selected(before))
      if (there.has(key) && !now.has(key))
        groups.services.push(
          change(
            {
              group: "",
              kind: "Service",
              namespace: service.namespace,
              name: service.name,
            },
            `selects ${plural(count, "running Pod")}`,
            "selects no running Pods",
            true,
          ),
        )
  }

  if (known(["NetworkPolicy"]))
    for (const pair of pairs(
      before.data.networkPolicies,
      after.data.networkPolicies,
      ({ metadata }) =>
        byName({ namespace: metadata.namespace ?? "", name: metadata.name }),
    )) {
      const fields = fieldChanges(pair.before?.spec, pair.after?.spec)
      const both = pair.before !== undefined && pair.after !== undefined
      if (both && fields.length === 0) continue
      const { namespace = "", name } = (
        (pair.after ?? pair.before) as MapObject
      ).metadata
      groups.policies.push(
        change(
          {
            group: "networking.k8s.io",
            kind: "NetworkPolicy",
            namespace,
            name,
          },
          both
            ? fieldsText(fields, "before")
            : pair.before
              ? "present"
              : "none",
          both
            ? fieldsText(fields, "after")
            : pair.after
              ? "present"
              : "deleted",
          pair.after !== undefined,
        ),
      )
    }

  // Failing ones are shown before ones getting ready.
  const failing = new Set(
    [
      ...workloads(after),
      ...applications(after).map((app) => ({ ...app, ...APPLICATION_KIND })),
    ]
      .filter(({ health }) => health === "failing")
      .map(({ group, kind, namespace, name }) =>
        [group, kind, namespace, name].join("/"),
      ),
  )
  for (const group of ["problems", "standing"] as const)
    groups[group].sort(
      (a, b) => Number(failing.has(b.key)) - Number(failing.has(a.key)),
    )
  const compared = [
    ...WORKLOAD_KINDS,
    "Pod",
    "Service",
    "Ingress",
    "NetworkPolicy",
    "HTTPRoute",
    "GRPCRoute",
    "Gateway API",
    "Application",
    "Argo CD",
    "API groups",
  ]
  return { groups, skipped: compared.filter((kind) => gaps.has(kind)) }
}
