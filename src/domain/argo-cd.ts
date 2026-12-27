// Turns Argo CD's Application, ApplicationSet and AppProject into the shape used by the map.
// Applications and the resources they manage are tied by kind, namespace and name in
// status.resources.
// Management marks (annotations and labels) are not used because they change with Argo CD settings
// (tracking method, instanceLabelKey).
import type { Health, MapObject } from "@/domain/cluster-map"
import { commitUrl, folderUrl } from "@/domain/git-link"
import { isRecord, list, record, text, texts } from "@/domain/json"

// The shape Rust (src-tauri/src/map.rs) returns. Only the fields used are in it.
export interface ArgoCdData {
  applications: MapObject[]
  applicationSets: MapObject[]
  appProjects: MapObject[]
}

// The mark put on resources an Application manages.
export interface ArgoMark {
  // The Application's key.
  app: string
  // The Application's name.
  name: string
  // The sync state of this resource (Synced, OutOfSync). Empty if unknown.
  sync: string
  // Gone from Git, to be deleted on the next sync (requiresPruning).
  prune: boolean
}

// A resource an Application manages (one item of status.resources).
export interface ManagedResource {
  group: string
  kind: string
  namespace: string
  name: string
  sync: string
  // Argo CD health (Healthy and so on). By default in Argo CD 3, per-resource health is not saved
  // on the Application,
  // so it is often empty.
  argoHealth: string
  prune: boolean
}

export interface ApplicationSource {
  repoURL: string
  path: string
  chart: string
  targetRevision: string
  // In multi-source, the name by which other sources read a Helm values file with $ref.
  ref: string
}

export interface ApplicationNode {
  key: string
  name: string
  namespace: string
  project: string
  // Synced, OutOfSync, Unknown. Empty if unreadable.
  sync: string
  // The revision used for comparison (status.sync). While OutOfSync it may be a commit not yet
  // applied.
  compared: RevisionAt[]
  // The revision the last sync (status.operationState) handled. If it did not succeed, it may not
  // be applied.
  synced: RevisionAt[]
  // The namespace where Argo CD itself is. Old versions do not write it, so it can be empty.
  controllerNamespace: string
  // Argo CD health (Healthy, Progressing, Degraded, Suspended, Missing, Unknown).
  argoHealth: string
  // The state used for the map color.
  health: Health
  message: string
  sources: ApplicationSource[]
  destination: { server: string; name: string; namespace: string }
  // Whether the destination is this cluster. If not, the managed resources are not in this cluster,
  // so they are not tied to the map.
  local: boolean
  // Automated sync. null if disabled.
  autoSync: { prune: boolean; selfHeal: boolean } | null
  operation: {
    phase: string
    message: string
    finishedAt: string
    dryRun: boolean
  } | null
  conditions: { type: string; message: string }[]
  resources: ManagedResource[]
  // The name of the ApplicationSet that created this Application.
  appSet: string | null
  // The key of the Application that manages this one in app-of-apps.
  parent: string | null
  // The keys of the Applications this Application manages.
  children: string[]
  externalURLs: string[]
}

export interface AppSetNode {
  name: string
  namespace: string
  // Generator kinds (list, git, clusters and so on).
  generators: string[]
  // problem is whether the condition indicates failure.
  conditions: {
    type: string
    status: string
    message: string
    problem: boolean
  }[]
}

export interface AppProjectNode {
  name: string
  namespace: string
  description: string
  destinations: { server: string; name: string; namespace: string }[]
  syncWindows: {
    kind: string
    schedule: string
    // The time zone for interpreting schedule. If not specified, Argo CD interprets it as UTC.
    timeZone: string
    duration: string
    applications: string[]
    namespaces: string[]
    clusters: string[]
    manualSync: boolean
  }[]
}

export interface ArgoCdModel {
  // In name order.
  applications: ApplicationNode[]
  // Keys are namespace/name.
  appSets: Map<string, AppSetNode>
  // Keys are namespace/name.
  projects: Map<string, AppProjectNode>
  // Marks of managed resources. Keys are markKey(group, kind, namespace, name).
  marks: Map<string, ArgoMark[]>
}

// Maps Argo CD health to the map state. Missing (not created yet) is preparing, and.
// Suspended and Unknown are treated the same as having no Pods to run.
// It is a Map so that looking up an Object.prototype key such as constructor still falls back to
// the default.
const ARGO_HEALTH = new Map<string, Health>([
  ["Healthy", "ok"],
  ["Progressing", "progressing"],
  ["Missing", "progressing"],
  ["Degraded", "failing"],
  ["Suspended", "idle"],
  ["Unknown", "idle"],
])

// Destinations that point to this cluster (the URL and name Argo CD gives its own cluster).
// ponytail: if your own cluster is registered under another URL or name, it is treated as a
// different cluster.
export const IN_CLUSTER_SERVER = "https://kubernetes.default.svc"
export const IN_CLUSTER_NAME = "in-cluster"

// Includes group. There are different kinds with the same kind name, such as Knative's Service
// (serving.knative.dev).
export const markKey = (
  group: string,
  kind: string,
  namespace: string,
  name: string,
) => `${group}/${kind}/${namespace}/${name}`

export const applicationKey = (namespace: string, name: string) =>
  `Application/${namespace}/${name}`

const source = (value: unknown): ApplicationSource => {
  const entry = record(value)
  return {
    repoURL: text(entry.repoURL),
    path: text(entry.path),
    chart: text(entry.chart),
    targetRevision: text(entry.targetRevision),
    ref: text(entry.ref),
  }
}

// Each element of generators holds the kind name as a key, like { list: {...} }.
// The selector beside it is a filter for the generated candidates (post selector), not a kind.
export function generatorKinds(generators: unknown): string[] {
  return [
    ...new Set(
      list(generators)
        .flatMap((entry) => Object.keys(record(entry)))
        .filter((key) => key !== "selector"),
    ),
  ]
}

// Decided in the same order as Argo CD (ApplicationSpec.GetSources): sourceHydrator, non-empty
// sources, source.
// sourceHydrator gives the destination that the hydrated result is synced to (syncSource).
export function sourcesOf(spec: Record<string, unknown>): ApplicationSource[] {
  if (isRecord(spec.sourceHydrator)) {
    const sync = record(spec.sourceHydrator.syncSource)
    return [
      {
        repoURL:
          text(sync.repoURL) ||
          text(record(spec.sourceHydrator.drySource).repoURL),
        path: text(sync.path),
        chart: "",
        targetRevision: text(sync.targetBranch),
        ref: "",
      },
    ]
  }
  const sources = list(spec.sources)
  if (sources.length > 0) return sources.map(source)
  return spec.source ? [source(spec.source)] : []
}

// One revision and the source it was read from. When it cannot be tied to a source, repoURL and so
// on are empty.
export interface RevisionAt {
  revision: string
  repoURL: string
  path: string
  chart: string
}

const UNKNOWN_SOURCE = { repoURL: "", path: "", chart: "" }

const revisionAt = (from: unknown, revision: string): RevisionAt => {
  const { repoURL, path, chart } = source(from)
  return { revision, repoURL, path, chart }
}

// The short revision (the first 7 characters of a Git commit).
export const shortRevision = (revision: string) =>
  /^([0-9a-f]{40}|[0-9a-f]{64})$/i.test(revision)
    ? revision.slice(0, 7)
    : revision

// A short name to tell which source a value is from, with multiple sources. Empty when it cannot be
// tied to a source.
export const sourceName = ({
  repoURL,
  chart,
}: Pick<RevisionAt, "repoURL" | "chart">): string =>
  chart ||
  repoURL
    .replace(/(\.git)?\/*$/, "")
    .split(/[/:]/)
    .slice(-1)[0]

// The short sentences for listing multiple revisions. Which source it belongs to is put in front.
export function revisionTexts(revisions: readonly RevisionAt[]): string[] {
  return revisions.map((entry) => {
    const name = revisions.length > 1 ? sourceName(entry) : ""
    return `${name ? `${name}: ` : ""}${shortRevision(entry.revision)}`
  })
}

// Actions to open the commit and folder of that revision. Shown only for repositories on hosts
// where they can be built.
// name is the accessible name, so that with identical actions listed, which one opens is clear.
export function revisionLinks({ repoURL, revision, path }: RevisionAt) {
  const commit = commitUrl(repoURL, revision)
  const folder = folderUrl(repoURL, revision, path)
  const short = shortRevision(revision)
  return [
    ...(commit
      ? [{ label: "Open commit", name: `Open commit ${short}`, url: commit }]
      : []),
    ...(folder
      ? [
          {
            label: "Open folder",
            name: `Open folder ${path} at ${short}`,
            url: folder,
          },
        ]
      : []),
  ]
}

export const revisionCopy = (revision: string) => ({
  label: `Copy revision ${shortRevision(revision)}`,
  text: revision,
})

// Ties holder's revision or revisions to from's source or sources. revisions are in the same order
// as the sources.
// When the numbers do not match (empty values, right after spec changes and so on), they are not
// tied to sources, to avoid mixing them up.
function revisionsAt(holder: unknown, from: unknown): RevisionAt[] {
  const { revision, revisions } = record(holder)
  const sources = list(record(from).sources)
  const many = list(revisions).map(text)
  if (sources.length > 0 && many.length === sources.length)
    return many.flatMap((entry, at) =>
      entry ? [revisionAt(sources[at], entry)] : [],
    )
  if (text(revision))
    return [
      sources.length > 1
        ? { ...UNKNOWN_SOURCE, revision: text(revision) }
        : revisionAt(sources[0] ?? record(from).source, text(revision)),
    ]
  return texts(revisions).map((entry) => ({
    ...UNKNOWN_SOURCE,
    revision: entry,
  }))
}

// The revisions used for comparison. The sources are taken from the copy at comparison time
// (status.sync.comparedTo). Combining with.
// the current spec's sources would point to commits of another repository between changing the
// source and the next comparison.
export function comparedRevisions(app: unknown): RevisionAt[] {
  const sync = record(record(record(app).status).sync)
  return revisionsAt(sync, sync.comparedTo)
}

// The revisions the last sync handled.
export function syncedRevisions(app: unknown): RevisionAt[] {
  const operation = record(record(record(app).status).operationState)
  return revisionsAt(operation.syncResult, operation.syncResult)
}

// The initiator. Automated for automated sync. Empty on versions that do not record it.
const initiatorOf = (value: unknown): string =>
  text(record(value).username) ||
  (record(value).automated === true ? "Automated" : "")

export interface SyncResult {
  group: string
  kind: string
  namespace: string
  name: string
  // PreSync, Sync, PostSync, SyncFail.
  syncPhase: string
  // For hooks, the execution state (Succeeded, Failed and so on); for others, the apply result
  // (Synced, SyncFailed and so on).
  // Those that failed from health worsening after applying, and those still waiting, write the
  // state first (Failed (Synced)).
  result: string
  hook: boolean
  state: "failed" | "running" | "other"
  message: string
}

export interface LastSync {
  phase: string
  // A trial sync that applies nothing to the cluster.
  dryRun: boolean
  message: string
  startedAt: string
  finishedAt: string
  retryCount: number
  initiatedBy: string
  revisions: RevisionAt[]
  // Failed, running, then the rest.
  resources: SyncResult[]
}

const STATE_ORDER = { failed: 0, running: 1, other: 2 }

function syncResultOf(value: unknown): SyncResult {
  const entry = record(value)
  const status = text(entry.status)
  const hookPhase = text(entry.hookPhase)
  const hook = text(entry.hookType) !== ""
  const state =
    status === "SyncFailed" || hookPhase === "Failed" || hookPhase === "Error"
      ? "failed"
      : hookPhase === "Running" || hookPhase === "Terminating"
        ? "running"
        : "other"
  return {
    group: text(entry.group),
    kind: text(entry.kind),
    namespace: text(entry.namespace),
    name: text(entry.name),
    syncPhase: text(entry.syncPhase),
    result: hook
      ? hookPhase || status
      : state !== "other" && status && status !== "SyncFailed"
        ? `${hookPhase} (${status})`
        : status || hookPhase,
    hook,
    state,
    message: text(entry.message),
  }
}

const isDryRun = (operationState: Record<string, unknown>) =>
  record(record(operationState.operation).sync).dryRun === true

// Whether the last sync applied the revision. When it did not succeed or was a dry run, it cannot
// be said to have applied.
export const appliedRevision = (
  operation: Pick<LastSync, "phase" | "dryRun"> | null,
) => operation?.phase === "Succeeded" && !operation.dryRun

export const operationText = (
  operation: Pick<LastSync, "phase" | "dryRun"> | null,
) => `${operation?.phase || "Unknown"}${operation?.dryRun ? ", dry run" : ""}`

// The result of the last sync. null if never synced.
export function lastSyncOf(app: unknown): LastSync | null {
  const operation = record(record(record(app).status).operationState)
  if (!text(operation.phase)) return null
  return {
    phase: text(operation.phase),
    dryRun: isDryRun(operation),
    message: text(operation.message),
    startedAt: text(operation.startedAt),
    finishedAt: text(operation.finishedAt),
    retryCount:
      typeof operation.retryCount === "number" ? operation.retryCount : 0,
    initiatedBy: initiatorOf(record(operation.operation).initiatedBy),
    revisions: syncedRevisions(app),
    resources: list(record(operation.syncResult).resources)
      .map(syncResultOf)
      .sort((a, b) => STATE_ORDER[a.state] - STATE_ORDER[b.state]),
  }
}

export interface SyncHistoryEntry {
  id: number
  deployedAt: string
  startedAt: string
  initiatedBy: string
  revisions: RevisionAt[]
}

// Sync history, newest first. Argo CD keeps only syncs that succeeded, are not dry runs, and did
// not select resources.
export function syncHistoryOf(app: unknown): SyncHistoryEntry[] {
  return list(record(record(app).status).history)
    .map((value) => {
      const entry = record(value)
      return {
        id: typeof entry.id === "number" ? entry.id : 0,
        deployedAt: text(entry.deployedAt),
        startedAt: text(entry.deployStartedAt),
        initiatedBy: initiatorOf(entry.initiatedBy),
        revisions: revisionsAt(entry, entry),
      }
    })
    .sort((a, b) => b.deployedAt.localeCompare(a.deployedAt) || b.id - a.id)
}

// The number of history entries kept (spec.revisionHistoryLimit; 10 if not specified).
export function historyLimitOf(app: unknown): number {
  const limit = record(record(app).spec).revisionHistoryLimit
  return typeof limit === "number" ? limit : 10
}

export const isLocalDestination = (destination: unknown): boolean =>
  text(record(destination).server) === IN_CLUSTER_SERVER ||
  text(record(destination).name) === IN_CLUSTER_NAME

// One deployment. synced is a successful sync in the history, failed and running are the most
// recent operation.
export interface Deployment {
  key: string
  outcome: "synced" | "failed" | "running"
  time: string
  namespace: string
  name: string
  // The destinationLabel sentence.
  destination: string
  revisions: RevisionAt[]
  startedBy: string
  // The limit put only on the oldest row of an Application whose history reached the limit. Older
  // history does not remain.
  limit: number | null
}

const OUTCOMES = new Map<string, Deployment["outcome"]>([
  ["Failed", "failed"],
  ["Error", "failed"],
  ["Running", "running"],
  ["Terminating", "running"],
])

// Deployments of all Applications, newest first. apps are Application bodies (only the fields used
// are needed).
export function deploymentsOf(apps: readonly unknown[]): Deployment[] {
  return apps
    .flatMap((app) => {
      const metadata = record(record(app).metadata)
      const destination = record(record(record(app).spec).destination)
      const of = {
        namespace: text(metadata.namespace),
        name: text(metadata.name),
        destination: destinationLabel({
          destination: {
            server: text(destination.server),
            name: text(destination.name),
            namespace: text(destination.namespace),
          },
        }),
      }
      const key = `${of.namespace}/${of.name}`
      const history = syncHistoryOf(app)
      const limit = historyLimitOf(app)
      const synced = history.map(
        (entry, at): Deployment => ({
          ...of,
          key: `${key}/${entry.id}/${entry.deployedAt}`,
          outcome: "synced",
          time: entry.deployedAt,
          revisions: entry.revisions,
          startedBy: entry.initiatedBy,
          limit:
            at === history.length - 1 && history.length >= limit ? limit : null,
        }),
      )
      const last = lastSyncOf(app)
      const outcome = OUTCOMES.get(last?.phase ?? "")
      // A dry run is not a deployment.
      return last && outcome && !last.dryRun
        ? [
            {
              ...of,
              key: `${key}/last`,
              outcome,
              time: last.finishedAt || last.startedAt,
              revisions: last.revisions,
              startedBy: last.initiatedBy,
              limit: null,
            },
            ...synced,
          ]
        : synced
    })
    .sort((a, b) => b.time.localeCompare(a.time))
}

// The Application page in the Argo CD UI. base is the url in argocd-cm and may have a subpath.
// For an Application in the same namespace as Argo CD itself, the URL has no namespace (opens on
// old versions too).
export function applicationPageUrl(
  base: string,
  controllerNamespace: string,
  namespace: string,
  name: string,
): string {
  const url = new URL(base)
  url.search = ""
  url.hash = ""
  const path = [
    ...(namespace === controllerNamespace ? [] : [namespace]),
    name,
  ].map(encodeURIComponent)
  url.pathname = `${url.pathname.replace(/\/+$/, "")}/applications/${path.join("/")}`
  return url.href
}

export function parseApplication(object: MapObject): ApplicationNode {
  const { name, namespace = "", ownerReferences } = object.metadata
  const spec = record(object.spec)
  const status = record(object.status)
  const destination = record(spec.destination)
  const sync = record(status.sync)
  const health = record(status.health)
  const automated = spec.syncPolicy ? record(spec.syncPolicy).automated : null
  const operation = status.operationState ? record(status.operationState) : null
  const argoHealth = text(health.status)
  const server = text(destination.server)
  const cluster = text(destination.name)
  return {
    key: applicationKey(namespace, name),
    name,
    namespace,
    project: text(spec.project),
    sync: text(sync.status),
    compared: comparedRevisions(object),
    synced: syncedRevisions(object),
    controllerNamespace: text(status.controllerNamespace),
    argoHealth,
    health: ARGO_HEALTH.get(argoHealth) ?? "idle",
    message: text(health.message),
    sources: sourcesOf(spec),
    destination: {
      server,
      name: cluster,
      namespace: text(destination.namespace),
    },
    local: isLocalDestination(destination),
    // From Argo CD 3 it can be stopped with automated.enabled: false.
    autoSync:
      isRecord(automated) && automated.enabled !== false
        ? {
            prune: automated.prune === true,
            selfHeal: automated.selfHeal === true,
          }
        : null,
    operation: operation
      ? {
          phase: text(operation.phase),
          message: text(operation.message),
          finishedAt: text(operation.finishedAt),
          dryRun: isDryRun(operation),
        }
      : null,
    conditions: list(status.conditions).map((entry) => ({
      type: text(record(entry).type),
      message: text(record(entry).message),
    })),
    resources: list(status.resources).map((entry) => {
      const resource = record(entry)
      return {
        group: text(resource.group),
        kind: text(resource.kind),
        namespace: text(resource.namespace),
        name: text(resource.name),
        sync: text(resource.status),
        argoHealth: text(record(resource.health).status),
        prune: resource.requiresPruning === true,
      }
    }),
    appSet:
      ownerReferences?.find((owner) => owner.kind === "ApplicationSet")?.name ??
      null,
    parent: null,
    children: [],
    externalURLs: texts(record(status.summary).externalURLs),
  }
}

export function buildArgoCd(data: ArgoCdData | null): ArgoCdModel | null {
  if (data === null) return null
  const applications = data.applications
    .map(parseApplication)
    .sort(
      (a, b) =>
        a.name.localeCompare(b.name) || a.namespace.localeCompare(b.namespace),
    )
  const byKey = new Map(applications.map((app) => [app.key, app]))
  const marks = new Map<string, ArgoMark[]>()
  for (const app of applications) {
    for (const resource of app.resources) {
      // app-of-apps: make managed Applications traceable as parent and child.
      if (resource.group === "argoproj.io" && resource.kind === "Application") {
        // If the destination is another cluster, the listed Applications are also in that cluster
        // and differ from ones here with the same name.
        // An Application that manages its own definition does not make itself its child.
        const child = app.local
          ? byKey.get(applicationKey(resource.namespace, resource.name))
          : undefined
        if (child && child.key !== app.key) {
          app.children.push(child.key)
          child.parent ??= app.key
        }
        continue
      }
      // Resources of an Application that deploys to another cluster are not in this cluster.
      if (!app.local) continue
      const key = markKey(
        resource.group,
        resource.kind,
        resource.namespace,
        resource.name,
      )
      marks.set(key, [
        ...(marks.get(key) ?? []),
        {
          app: app.key,
          name: app.name,
          sync: resource.sync,
          prune: resource.prune,
        },
      ])
    }
  }
  const appSets = new Map(
    data.applicationSets.map((object): [string, AppSetNode] => {
      const { name, namespace = "" } = object.metadata
      const spec = record(object.spec)
      const status = record(object.status)
      return [
        `${namespace}/${name}`,
        {
          name,
          namespace,
          generators: generatorKinds(spec.generators),
          conditions: list(status.conditions).map((entry) => {
            const type = text(record(entry).type)
            const status = text(record(entry).status)
            return {
              type,
              status,
              message: text(record(entry).message),
              // Argo CD regards only a True ErrorOccurred as failure (Degraded).
              // On failure, ResourcesUpToDate and others also become False, but with the same
              // message, so they are not marked.
              problem: type === "ErrorOccurred" && status === "True",
            }
          }),
        },
      ]
    }),
  )
  const projects = new Map(
    data.appProjects.map((object): [string, AppProjectNode] => {
      const { name, namespace = "" } = object.metadata
      const spec = record(object.spec)
      return [
        `${namespace}/${name}`,
        {
          name,
          namespace,
          description: text(spec.description),
          destinations: list(spec.destinations).map((entry) => ({
            server: text(record(entry).server),
            name: text(record(entry).name),
            namespace: text(record(entry).namespace),
          })),
          syncWindows: list(spec.syncWindows).map((entry) => {
            const window = record(entry)
            return {
              kind: text(window.kind),
              schedule: text(window.schedule),
              timeZone: text(window.timeZone) || "UTC",
              duration: text(window.duration),
              applications: texts(window.applications),
              namespaces: texts(window.namespaces),
              clusters: texts(window.clusters),
              manualSync: window.manualSync === true,
            }
          }),
        },
      ]
    }),
  )
  return { applications, appSets, projects, marks }
}

// An Application's project. AppProject is placed in Argo CD's namespace (usually argocd), and.
// is also referred to by name from Applications in other namespaces.
export function projectOf(
  model: ArgoCdModel,
  app: ApplicationNode,
): AppProjectNode | null {
  return (
    model.projects.get(`${app.namespace}/${app.project}`) ??
    [...model.projects.values()].find(
      (project) => project.name === app.project,
    ) ??
    null
  )
}

// The ApplicationSet that created the Application (placed in the same namespace).
export function appSetOf(
  model: ArgoCdModel,
  app: ApplicationNode,
): AppSetNode | null {
  return app.appSet === null
    ? null
    : (model.appSets.get(`${app.namespace}/${app.appSet}`) ?? null)
}

// How the destination is written: the name if given by name, the URL if given by URL.
export function destinationLabel(
  app: Pick<ApplicationNode, "destination">,
): string {
  const cluster = app.destination.name || app.destination.server
  return app.destination.namespace
    ? `${cluster} / ${app.destination.namespace}`
    : cluster
}

// Errors blocking sync. Returns the types of Conditions whose type ends in Error (told apart the
// same way as Argo CD's IsError,
// such as ComparisonError) and the fact that the last sync failed (Failed, Error).
// Even if health and sync state look fine, Git changes are not being applied.
export function applicationErrors(app: ApplicationNode): string[] {
  const conditions = app.conditions
    .map((condition) => condition.type)
    .filter((type) => type.endsWith("Error"))
  const phase = app.operation?.phase ?? ""
  return [
    ...new Set(conditions),
    ...(phase === "Failed" || phase === "Error" ? [`last sync ${phase}`] : []),
  ]
}

// There is a problem in sync or health, or there is an error blocking sync (kept by "Problems
// only").
export const applicationProblem = (app: ApplicationNode) =>
  app.health === "failing" ||
  app.health === "progressing" ||
  app.sync === "OutOfSync" ||
  applicationErrors(app).length > 0
