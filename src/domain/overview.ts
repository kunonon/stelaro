// The overview of the detail pane. Extracts the information corresponding to kubectl describe from
// the JSON the API server returns. There is no screen per kind; only fields every kind has and
// commonly used ones are shown. The whole is visible as YAML.

import {
  type ApplicationSource,
  appliedRevision,
  comparedRevisions,
  generatorKinds,
  historyLimitOf,
  isLocalDestination,
  lastSyncOf,
  operationText,
  type RevisionAt,
  revisionCopy,
  revisionLinks,
  revisionTexts,
  sourceName,
  sourcesOf,
  syncHistoryOf,
} from "@/domain/argo-cd"
import { customBatchOf } from "@/domain/batch-kinds"
import { cellText, sortRows, sortValue } from "@/domain/columns"
import { type ConditionSummary, summarizeConditions } from "@/domain/conditions"
import { formatElapsed } from "@/domain/format"
import { hasCommitPages } from "@/domain/git-link"
import { isRecord } from "@/domain/json"
import { wholeUrl, withoutCredentials } from "@/domain/link"
import { lastWriteOf } from "@/domain/managed-fields"
import {
  apiGroupOf,
  type LinkedText,
  podHealth,
  type RelatedRef,
  type ResourceTable,
} from "@/domain/resource"
import { rolloutKindOf } from "@/domain/rollout"
import { fieldSelector } from "@/domain/search-query"

// An action placed beside a value that opens an external page. url is shown in full in a
// confirmation bar before opening.
export interface ValueLink {
  label: string
  // The screen reader name. Written so that what will be opened is clear even with the same label
  // side by side.
  name: string
  url: string
}

// A copy button placed beside a value. label is the button name.
export interface ValueCopy {
  label: string
  text: string
}

// One line of a table cell.
export interface CellValue {
  text: string
  // The row under the name (namespace).
  below?: string
  // The target opened in the detail pane on click. If logs, adds a button to open logs too.
  target?: RelatedRef
  logs?: boolean
  links?: readonly ValueLink[]
  copy?: ValueCopy
}

// A table cell. An array is one item per line.
export type OverviewCell = string | CellValue | readonly CellValue[]

export interface OverviewField {
  label: string
  value: string
  links?: readonly ValueLink[]
  copy?: ValueCopy
  // The target when a value refers to another resource. Whether it exists in the cluster is not
  // checked.
  target?: RelatedRef
  // One-item-per-line values. If set, shown instead of value.
  lines?: readonly LinkedText[]
  // Whether it is a field not usually needed. The UI folds it under "Show all".
  folded?: boolean
}

export interface OverviewCondition {
  type: string
  status: string
  reason: string
  // When it last changed (lastTransitionTime). Kept as API text. Empty if absent or unknown.
  lastTransition: string
  message: string
}

// When the container started and finished. Kept as API text. Empty if absent or unknown.
export interface RunTimes {
  startedAt: string
  finishedAt: string
}

// A Node taint. added is when it was added, which may be absent.
export interface OverviewTaint {
  key: string
  value: string
  effect: string
  added: string
}

export interface OverviewContainer {
  // The name shown in the UI. Containers added by Debug get "(ephemeral)".
  name: string
  // The API name. Pass this one when opening logs.
  rawName: string
  image: string
  // The image name without registry location and digest.
  shortImage: string
  // The ID of the running image (imageID in status). Empty if not a Pod or not yet obtained.
  imageId: string
  // Whether it is running. Empty if not a Pod.
  state: string
  stateTimes: RunTimes
  restarts: number | null
  // The last terminated state. Shows the cause of a restart (OOMKilled or exit code). Empty if
  // none.
  lastState: string
  lastStateTimes: RunTimes
  // Whether there is a log from a previous run (same rule as previousContainersOf).
  previousRun: boolean
  // Set only on containers added by Debug: the container whose processes it sees. Empty if not
  // specified.
  target?: string
}

// A headed group per kind. Has fields, a table, or both.
export interface OverviewSection {
  title: string
  fields: OverviewField[]
  table?: { columns: string[]; rows: OverviewCell[][] }
  // Sentences added below the table.
  notes?: string[]
  // Initially closed.
  closed?: boolean
}

export interface ResourceOverview {
  fields: OverviewField[]
  labels: OverviewField[]
  annotations: OverviewField[]
  conditions: OverviewCondition[]
  conditionSummary: ConditionSummary
  containers: OverviewContainer[]
  // Set only for Nodes. Empty for other kinds.
  taints: OverviewTaint[]
  // Set only for Argo CD kinds (Application, ApplicationSet, AppProject). Empty for other kinds.
  sections: OverviewSection[]
}

const records = (value: unknown): Record<string, unknown>[] =>
  Array.isArray(value) ? value.filter(isRecord) : []

function getIn(value: unknown, path: readonly string[]): unknown {
  let current = value
  for (const key of path) {
    if (!isRecord(current)) return undefined
    current = current[key]
  }
  return current
}

const text = (value: unknown): string =>
  typeof value === "string" || typeof value === "number" ? String(value) : ""

// The short image form. Omits the registry and repository location and the digest. If it has no tag
// and is referred to only by digest, keeps the start of the digest.
export function shortImage(image: string): string {
  const [path, digest = ""] = image.split("@")
  const name = path.slice(path.lastIndexOf("/") + 1)
  if (!digest || name.includes(":")) return name
  const [algorithm, hash = ""] = digest.split(":")
  return `${name}@${algorithm}:${hash.slice(0, 12)}`
}

// If the image ID has the registry digest form (name@sha256:…), that digest; otherwise empty. Some
// runtimes put a Node-local ID without a name, which cannot be told apart, so values without a name
// are not compared.
export const registryDigest = (imageId: string): string =>
  /@(sha256:[0-9a-f]{64})$/.exec(imageId)?.[1] ?? ""

// API time. 1970 or earlier is considered unknown and emptied (the startedAt of a container that
// failed to start is 1970-01-01T00:00:00Z). Values unreadable as date-times are left as is.
function timeOf(value: unknown): string {
  const raw = text(value)
  return new Date(raw).getUTCFullYear() <= 1970 ? "" : raw
}

// Extracts start and finish times from the contents of a container state (the running or terminated
// value). waiting has no times.
export function runTimesOf(detail: unknown): RunTimes {
  return {
    startedAt: timeOf(getIn(detail, ["startedAt"])),
    finishedAt: timeOf(getIn(detail, ["finishedAt"])),
  }
}

// When the Lease was last renewed. The kubelet keeps renewing it while alive.
export const leaseRenewTime = (lease: unknown): string =>
  timeOf(getIn(lease, ["spec", "renewTime"]))

// The running duration. Returned only when both start and finish are known and in order. Otherwise
// empty.
export function ranFor({ startedAt, finishedAt }: RunTimes): string {
  const ms = Date.parse(finishedAt) - Date.parse(startedAt)
  return ms >= 0 ? formatElapsed(ms) : ""
}

// As in kubectl describe, this long unreadable annotation is not shown.
const HIDDEN_ANNOTATION = "kubectl.kubernetes.io/last-applied-configuration"

const pairs = (value: unknown): OverviewField[] =>
  isRecord(value)
    ? Object.entries(value)
        .filter(([label]) => label !== HIDDEN_ANNOTATION)
        .map(([label, entry]) => ({ label, value: text(entry) }))
    : []

// Fields shown only when they have a value. Shown if present, whatever the kind.
const OPTIONAL_FIELDS: [string, string[]][] = [
  ["Phase", ["status", "phase"]],
  ["Node", ["spec", "nodeName"]],
  ["Pod IP", ["status", "podIP"]],
  ["Service account", ["spec", "serviceAccountName"]],
  ["Type", ["spec", "type"]],
  ["Type", ["type"]],
  ["Cluster IP", ["spec", "clusterIP"]],
  ["Schedule", ["spec", "schedule"]],
  ["Storage class", ["spec", "storageClassName"]],
]

// For PersistentVolumeClaim, the fields shown in the Storage section.
const CLAIM_SECTION_FIELDS = ["Phase", "Storage class"]
// For CronJob, the fields shown in the Schedule section.
const CRON_JOB_SECTION_FIELDS = ["Schedule"]

// Keeps only fields with values.
const present = (
  candidates: [string, string, RelatedRef?][],
): OverviewField[] =>
  candidates
    .filter(([, value]) => value !== "")
    .map(([label, value, target]) => ({
      label,
      value,
      ...(target && { target }),
    }))

const texts = (value: unknown): string[] =>
  Array.isArray(value) ? value.map(text).filter((entry) => entry !== "") : []

const isTerminatingNamespace = (object: unknown): boolean =>
  getIn(object, ["kind"]) === "Namespace" &&
  text(getIn(object, ["metadata", "deletionTimestamp"])) !== ""

// Whether it is a kind of the core group. CRDs can have the same kind or fields of the same name,
// so apiVersion is checked too.
const isCore = (object: unknown, kind: string): boolean =>
  getIn(object, ["kind"]) === kind && getIn(object, ["apiVersion"]) === "v1"

// The target an OPTIONAL_FIELDS value points to. CRDs with fields of the same name may not mean the
// same, so Node and Service account are attached only for Pods, and Storage class only for PVs.
function fieldTarget(
  object: unknown,
  label: string,
  name: string,
): RelatedRef | undefined {
  if (isCore(object, "Pod")) {
    if (label === "Node")
      return { group: "", kind: "Node", namespace: null, name }
    if (label === "Service account")
      return {
        group: "",
        kind: "ServiceAccount",
        namespace: namespaceOf(object),
        name,
      }
  }
  if (label === "Storage class" && isCore(object, "PersistentVolume"))
    return {
      group: "storage.k8s.io",
      kind: "StorageClass",
      namespace: null,
      name,
    }
  return undefined
}

const namespaceOf = (object: unknown): string | null =>
  text(getIn(object, ["metadata", "namespace"])) || null

// time turns an API time (RFC 3339) into the form shown in the UI. The terminal time zone depends
// on the environment, so the formatting is received from the UI side. Sentence construction
// ("Succeeded at <time>" and so on) stays here.
export function overviewOf(
  object: unknown,
  time: (value: string) => string,
): ResourceOverview {
  // An empty value is returned as empty without formatting, and the field is not shown.
  const timeAt = (value: unknown) => {
    const raw = text(value)
    return raw ? time(raw) : ""
  }
  const replicas = getIn(object, ["spec", "replicas"])
  const ready = getIn(object, ["status", "readyReplicas"])
  const deleting = text(getIn(object, ["metadata", "deletionTimestamp"])) !== ""
  // Fields shown in the kind's main section are not shown here.
  const elsewhere = isCore(object, "PersistentVolumeClaim")
    ? CLAIM_SECTION_FIELDS
    : getIn(object, ["kind"]) === "CronJob" &&
        apiGroupOf(text(getIn(object, ["apiVersion"]))) === "batch"
      ? CRON_JOB_SECTION_FIELDS
      : []

  const finalizers = texts(getIn(object, ["metadata", "finalizers"])).join(", ")

  // Name and namespace are in the pane heading, so they are not shown. The owner is shown in
  // Managed by (managed-by.ts) as one party that may revert changes.
  const candidates: [string, string, RelatedRef?][] = [
    ["Kind", text(getIn(object, ["kind"]))],
    ["API version", text(getIn(object, ["apiVersion"]))],
    // The mark of deletion in progress. It is why a resource with finalizers that do not come off
    // remains (for Pods, when the grace period ends).
    [
      "Deletion timestamp",
      timeAt(getIn(object, ["metadata", "deletionTimestamp"])),
    ],
    // They are a reason it will not disappear, so they are not folded while deleting.
    ["Finalizers", deleting ? finalizers : ""],
    // A Namespace has spec.finalizers separately from metadata finalizers, removed differently
    // (only through the finalize subresource). A running Namespace always has kubernetes, so it is
    // shown as a separate line only while deleting, when one wants to know why it does not
    // disappear.
    [
      "Spec finalizers",
      isTerminatingNamespace(object)
        ? texts(getIn(object, ["spec", "finalizers"])).join(", ")
        : "",
    ],
    // For kinds that update, the counts split into old and new are shown in the Rollout section.
    [
      "Replicas",
      typeof replicas === "number" && !rolloutKindOf(object)
        ? `${typeof ready === "number" ? ready : 0} ready / ${replicas} desired`
        : "",
    ],
    ...OPTIONAL_FIELDS.filter(([label]) => !elsewhere.includes(label)).map(
      ([label, path]): [string, string, RelatedRef?] => {
        const value = text(getIn(object, path))
        return [label, value, fieldTarget(object, label, value)]
      },
    ),
    ["Last write", lastWriteText(object, time)],
  ]
  const folded: [string, string][] = [
    ["UID", text(getIn(object, ["metadata", "uid"]))],
    ["Created", timeAt(getIn(object, ["metadata", "creationTimestamp"]))],
    ["Finalizers", deleting ? "" : finalizers],
  ]
  const conditions = records(getIn(object, ["status", "conditions"])).map(
    (condition) => ({
      type: text(condition.type),
      status: text(condition.status),
      reason: text(condition.reason),
      lastTransition: timeOf(condition.lastTransitionTime),
      message: text(condition.message),
    }),
  )

  return {
    fields: [
      ...present(candidates),
      ...present(folded).map((field) => ({ ...field, folded: true })),
    ],
    labels: pairs(getIn(object, ["metadata", "labels"])),
    // Annotations whose whole value is a URL can be clicked open.
    annotations: pairs(getIn(object, ["metadata", "annotations"])).map(
      (field) => {
        const url = wholeUrl(field.value)
        return url ? { ...field, lines: [[{ text: field.value, url }]] } : field
      },
    ),
    conditions,
    conditionSummary: summarizeConditions(
      apiGroupOf(text(getIn(object, ["apiVersion"]))),
      text(getIn(object, ["kind"])),
      conditions,
    ),
    containers: containersOf(object),
    taints: taintsOf(object),
    sections: argoCdSections(object, timeAt),
  }
}

// When and by whom ConfigMap and Secret values were last written.
function lastWriteText(
  object: unknown,
  time: (value: string) => string,
): string {
  const write =
    isCore(object, "ConfigMap") || isCore(object, "Secret")
      ? lastWriteOf(object)
      : null
  if (!write) return ""
  if (!write.recorded) return `${time(write.time)} (created, no write recorded)`
  return write.manager
    ? `${time(write.time)} by ${write.manager}`
    : time(write.time)
}

// Some CRDs have spec.taints too, so only core Nodes.
const taintsOf = (object: unknown): OverviewTaint[] =>
  isCore(object, "Node")
    ? records(getIn(object, ["spec", "taints"])).map((taint) => ({
        key: text(taint.key),
        value: text(taint.value),
        effect: text(taint.effect),
        added: timeOf(taint.timeAdded),
      }))
    : []

// A table group. Not shown if there are no rows.
const tableSection = (
  title: string,
  columns: string[],
  rows: OverviewCell[][],
): OverviewSection[] =>
  rows.length > 0 ? [{ title, fields: [], table: { columns, rows } }] : []

// The destination. server or name, with namespace.
function destinationOf(destination: unknown): string {
  const target =
    text(getIn(destination, ["server"])) || text(getIn(destination, ["name"]))
  const namespace = text(getIn(destination, ["namespace"]))
  if (!namespace) return target
  return target
    ? `${target} (namespace ${namespace})`
    : `namespace ${namespace}`
}

// Fields and tables shown only for Argo CD kinds. apiVersion is checked too because there is
// another CRD named Application.
function argoCdSections(
  object: unknown,
  time: (value: unknown) => string,
): OverviewSection[] {
  if (!text(getIn(object, ["apiVersion"])).startsWith("argoproj.io/")) return []
  let sections: OverviewSection[]
  switch (getIn(object, ["kind"])) {
    case "Application":
      sections = applicationSections(object, time)
      break
    case "ApplicationSet":
      sections = applicationSetSections(object)
      break
    case "AppProject":
      sections = appProjectSections(object)
      break
    default:
      return []
  }
  // Groups with no values at all are not shown.
  return sections.filter(
    (section) => section.fields.length > 0 || section.table,
  )
}

// One field per item. With multiple sources, listed with the source name.
function revisionFields(
  label: string,
  revisions: RevisionAt[],
  note = "",
): OverviewField[] {
  return revisions.map((entry) => {
    const name = revisions.length > 1 ? sourceName(entry) : ""
    return {
      label,
      value: `${entry.revision}${name ? ` (${name})` : ""}${note}`,
      links: revisionLinks(entry),
      copy: revisionCopy(entry.revision),
    }
  })
}

// The repository URL is shown without credentials. For hosts where commit pages cannot be built,
// adds a copy button. name is for telling copy buttons apart with multiple sources.
function repositoryValue(
  repoURL: string,
  name = "",
): { text: string; copy?: ValueCopy } {
  const shown = withoutCredentials(repoURL)
  return shown && !hasCommitPages(repoURL)
    ? {
        text: shown,
        copy: {
          label: `Copy repository URL${name && ` of ${name}`}`,
          text: shown,
        },
      }
    : { text: shown }
}

// The result of the last sync and the resources it handled.
function lastSyncSections(
  app: unknown,
  time: (value: unknown) => string,
  hasHistory: boolean,
): OverviewSection[] {
  const sync = lastSyncOf(app)
  if (!sync) return []
  const applied = appliedRevision(sync)
  // Opening a resource of another cluster would open a different object of the same name in this
  // cluster.
  const local = isLocalDestination(getIn(app, ["spec", "destination"]))
  const rows = sync.resources.map((resource): OverviewCell[] => [
    resource.syncPhase,
    resource.kind,
    {
      text: resource.name,
      below: resource.namespace,
      ...(local && {
        target: {
          group: resource.group,
          kind: resource.kind,
          namespace: resource.namespace || null,
          name: resource.name,
        },
        logs:
          resource.hook &&
          resource.group === "batch" &&
          resource.kind === "Job",
      }),
    },
    resource.result,
    resource.message,
  ])
  const notes = [
    ...(!applied && hasHistory
      ? ["The last successful full sync is at the top of Sync history."]
      : []),
    ...(!local && rows.length > 0
      ? [
          "These resources are in another cluster, so they can't be opened here.",
        ]
      : []),
  ]
  return [
    {
      title: "Last sync result",
      fields: [
        ...present([
          ["Phase", operationText(sync)],
          ["Started at", time(sync.startedAt)],
          ["Finished at", time(sync.finishedAt)],
        ]),
        // The revisions of unsuccessful syncs and dry runs are not necessarily applied.
        ...revisionFields(
          applied ? "Last sync revision" : "Attempted revision",
          sync.revisions,
          applied ? "" : ` (${operationText(sync)})`,
        ),
        ...present([
          ["Retries", sync.retryCount > 0 ? String(sync.retryCount) : ""],
          ["Started by", sync.initiatedBy],
          ["Message", sync.message],
        ]),
      ],
      ...(rows.length > 0 && {
        table: {
          columns: ["Phase", "Kind", "Name", "Result", "Message"],
          rows,
        },
      }),
      ...(notes.length > 0 && { notes }),
    },
  ]
}

function syncHistorySection(
  app: unknown,
  time: (value: unknown) => string,
): OverviewSection[] {
  const history = syncHistoryOf(app)
  if (history.length === 0) return []
  // In versions that do not record who started it, the whole column is omitted.
  const initiators = history.some((entry) => entry.initiatedBy !== "")
  const limit = historyLimitOf(app)
  return [
    {
      title: "Sync history",
      closed: true,
      fields: [],
      table: {
        columns: [
          "Deployed",
          "Revision",
          "Duration",
          ...(initiators ? ["Started by"] : []),
        ],
        rows: history.map((entry): OverviewCell[] => [
          time(entry.deployedAt),
          revisionTexts(entry.revisions).map((shown, at) => ({
            text: shown,
            links: revisionLinks(entry.revisions[at]),
            copy: revisionCopy(entry.revisions[at].revision),
          })),
          ranFor({
            startedAt: entry.startedAt,
            finishedAt: entry.deployedAt,
          }),
          ...(initiators ? [entry.initiatedBy] : []),
        ]),
      },
      notes: [
        "Only successful full syncs are recorded.",
        ...(history.length >= limit
          ? [`Older history is not kept (limit ${limit}).`]
          : []),
      ],
    },
  ]
}

function applicationSections(
  app: unknown,
  time: (value: unknown) => string,
): OverviewSection[] {
  const spec = getIn(app, ["spec"])
  const sources = sourcesOf(isRecord(spec) ? spec : {})
  // With multiple sources, joining values per field loses which source a Path or Chart belongs to.
  // A table per source is used.
  const single = sources.length === 1 ? sources[0] : undefined
  const automated = getIn(app, ["spec", "syncPolicy", "automated"])
  // In Argo CD 3.x, it can be stopped with enabled: false while keeping automated.
  const options = [
    getIn(automated, ["prune"]) === true ? "prune" : "",
    getIn(automated, ["selfHeal"]) === true ? "self-heal" : "",
  ].filter((entry) => entry !== "")
  const automatedSync =
    !isRecord(automated) || automated.enabled === false
      ? "Off"
      : options.length > 0
        ? `Enabled (${options.join(", ")})`
        : "Enabled"
  const sync = getIn(app, ["status", "sync"])
  // With multiple sources, the compared revisions are shown per source too. revisions are in the
  // same order as the sources. When counts do not match (empty values, right after changing spec
  // and so on), they are shown joined so as not to mix them up.
  const revisions = texts(getIn(sync, ["revisions"]))
  const perSource =
    sources.length > 1 &&
    !text(getIn(sync, ["revision"])) &&
    revisions.length === sources.length
  const compared = comparedRevisions(app)
  const comparedFields = perSource
    ? []
    : compared.length === 1
      ? revisionFields("Compared revision", compared)
      : present([
          [
            "Compared revision",
            text(getIn(sync, ["revision"])) || revisions.join(", "),
          ],
        ])
  const repository = repositoryValue(single?.repoURL ?? "")
  const urls = texts(getIn(app, ["status", "summary", "externalURLs"]))
  const sourceRow = (
    entry: ApplicationSource,
    index: number,
  ): OverviewCell[] => {
    // Links only when the source at comparison time is the same as the current spec.
    const at = compared.find(
      (other) =>
        other.revision === revisions[index] &&
        other.repoURL === entry.repoURL &&
        other.path === entry.path,
    )
    const source = repositoryValue(entry.repoURL, sourceName(entry))
    return [
      source.copy ? source : source.text,
      entry.path,
      entry.chart,
      entry.targetRevision,
      ...(perSource
        ? [
            {
              text: revisions[index],
              links: at ? revisionLinks(at) : [],
              copy: revisionCopy(revisions[index]),
            },
          ]
        : []),
    ]
  }
  const history = syncHistorySection(app, time)

  return [
    {
      title: "Argo CD",
      fields: [
        ...present([["Project", text(getIn(app, ["spec", "project"]))]]),
        ...(repository.text
          ? [
              {
                label: "Repository",
                value: repository.text,
                ...(repository.copy && { copy: repository.copy }),
              },
            ]
          : []),
        ...present([
          ["Path", single?.path ?? ""],
          ["Chart", single?.chart ?? ""],
          ["Target revision", single?.targetRevision ?? ""],
          ["Destination", destinationOf(getIn(app, ["spec", "destination"]))],
          ["Sync status", text(getIn(sync, ["status"]))],
        ]),
        ...comparedFields,
        ...present([
          ["Health", text(getIn(app, ["status", "health", "status"]))],
          ["Health message", text(getIn(app, ["status", "health", "message"]))],
          ["Automated sync", automatedSync],
        ]),
        ...(urls.length > 0
          ? [
              {
                label: "URLs",
                value: "",
                lines: urls.map((value) => {
                  const url = wholeUrl(value)
                  return [{ text: value, ...(url && { url }) }]
                }),
              },
            ]
          : []),
        ...present([
          ["Reconciled at", time(getIn(app, ["status", "reconciledAt"]))],
        ]),
      ],
    },
    ...tableSection(
      "Sources",
      [
        "Repository",
        "Path",
        "Chart",
        "Target revision",
        ...(perSource ? ["Compared revision"] : []),
      ],
      sources.length > 1 ? sources.map(sourceRow) : [],
    ),
    ...lastSyncSections(app, time, history.length > 0),
    ...managedResources(records(getIn(app, ["status", "resources"]))),
    ...history,
  ]
}

// By default Argo CD 3.x does not put health in status.resources. If no row has it, a column of
// blanks looks like it failed to load, so the Health column is omitted altogether. A row without
// health is left empty rather than Unknown.
function managedResources(
  resources: Record<string, unknown>[],
): OverviewSection[] {
  const rows = resources.map((resource) => [
    text(resource.kind),
    text(resource.namespace),
    text(resource.name),
    resource.requiresPruning === true
      ? `${text(resource.status)} (prune)`
      : text(resource.status),
    text(getIn(resource, ["health", "status"])),
  ])
  const hasHealth = rows.some((row) => row[4] !== "")
  return tableSection(
    "Managed resources",
    hasHealth
      ? ["Kind", "Namespace", "Name", "Sync", "Health"]
      : ["Kind", "Namespace", "Name", "Sync"],
    hasHealth ? rows : rows.map((row) => row.slice(0, 4)),
  )
}

function applicationSetSections(set: unknown): OverviewSection[] {
  const generators = generatorKinds(getIn(set, ["spec", "generators"]))
  const template = getIn(set, ["spec", "template", "spec"])
  return [
    {
      title: "Argo CD",
      fields: present([
        ["Generators", generators.join(", ")],
        ["Template project", text(getIn(template, ["project"]))],
        [
          "Template destination",
          destinationOf(getIn(template, ["destination"])),
        ],
      ]),
    },
    ...tableSection(
      "Applications",
      ["Name", "Namespace", "Status", "Health"],
      records(getIn(set, ["status", "resources"])).map((resource) => [
        text(resource.name),
        text(resource.namespace),
        text(resource.status),
        text(getIn(resource, ["health", "status"])),
      ]),
    ),
  ]
}

function appProjectSections(project: unknown): OverviewSection[] {
  const spec = getIn(project, ["spec"])
  const list = (key: string) => texts(getIn(spec, [key])).join(", ")
  return [
    {
      title: "Argo CD",
      fields: present([
        ["Description", text(getIn(spec, ["description"]))],
        ["Source repos", list("sourceRepos")],
        ["Source namespaces", list("sourceNamespaces")],
      ]),
    },
    ...tableSection(
      "Destinations",
      ["Server", "Name", "Namespace"],
      records(getIn(spec, ["destinations"])).map((destination) => [
        text(destination.server),
        text(destination.name),
        text(destination.namespace),
      ]),
    ),
    ...tableSection(
      "Sync windows",
      [
        "Kind",
        "Schedule",
        "Time zone",
        "Duration",
        "Applications",
        "Namespaces",
        "Clusters",
        "Manual sync",
      ],
      records(getIn(spec, ["syncWindows"])).map((syncWindow) => [
        text(syncWindow.kind),
        text(syncWindow.schedule),
        // Without a setting, Argo CD interprets it in UTC.
        text(syncWindow.timeZone) || "UTC",
        text(syncWindow.duration),
        texts(syncWindow.applications).join(", "),
        texts(syncWindow.namespaces).join(", "),
        texts(syncWindow.clusters).join(", "),
        syncWindow.manualSync === true ? "Allowed" : "Not allowed",
      ]),
    ),
  ]
}

// For Pods, container states are added. For Deployment and others, the template containers are
// shown. CronJob has its template under jobTemplate, so it is read from there (to know the images;
// not made log targets).
function containersOf(object: unknown): OverviewContainer[] {
  const spec =
    [
      ["spec", "template", "spec"],
      ["spec", "jobTemplate", "spec", "template", "spec"],
    ]
      .map((path) => getIn(object, path))
      .find(isRecord) ?? getIn(object, ["spec"])
  const statuses = [
    ...records(getIn(object, ["status", "initContainerStatuses"])),
    ...records(getIn(object, ["status", "containerStatuses"])),
    ...records(getIn(object, ["status", "ephemeralContainerStatuses"])),
  ]
  const ephemeral = records(getIn(spec, ["ephemeralContainers"]))
  return [
    ...records(getIn(spec, ["initContainers"])),
    ...records(getIn(spec, ["containers"])),
    ...ephemeral,
  ].map((container) => {
    const status = statuses.find((entry) => entry.name === container.name)
    const rawName = text(container.name)
    const image = text(container.image)
    return {
      // Containers added by Debug get "(ephemeral)", as in Terminal.
      name: ephemeral.includes(container) ? `${rawName} (ephemeral)` : rawName,
      rawName,
      image,
      shortImage: shortImage(image),
      imageId: text(status?.imageID),
      state: stateOf(status?.state),
      stateTimes: runTimesOf(detailOf(status?.state)),
      restarts:
        typeof status?.restartCount === "number" ? status.restartCount : null,
      lastState: stateOf(status?.lastState),
      lastStateTimes: runTimesOf(detailOf(status?.lastState)),
      previousRun: isRecord(getIn(status, ["lastState", "terminated"])),
      ...(ephemeral.includes(container)
        ? { target: text(container.targetContainerName) }
        : {}),
    }
  })
}

// The contents under the state name in { terminated: { exitCode: 1 } }.
const detailOf = (state: unknown): unknown =>
  isRecord(state) ? Object.values(state)[0] : undefined

// Turns { waiting: { reason: "CrashLoopBackOff" } } into "waiting (CrashLoopBackOff)". Adds the
// exit code for finished containers: "terminated (OOMKilled), exit code 137".
function stateOf(state: unknown): string {
  if (!isRecord(state)) return ""
  const [name, detail] = Object.entries(state)[0] ?? []
  if (!name) return ""
  const reason = text(getIn(detail, ["reason"]))
  const exitCode = getIn(detail, ["exitCode"])
  const summary = reason ? `${name} (${reason})` : name
  return typeof exitCode === "number"
    ? `${summary}, exit code ${exitCode}`
    : summary
}

// The label selector (the string passed to the API) for the Pods under it. Selects the same way as
// kubectl logs deployment/x. Returned for kinds with a Pod template and spec.selector (Deployment,
// StatefulSet, DaemonSet, ReplicaSet, Job), null otherwise. Pods of other controllers with
// overlapping labels are selected too.
export function podSelectorOf(object: unknown): string | null {
  const custom = customBatchOf(object)
  if (custom) return custom.selector
  if (!isRecord(getIn(object, ["spec", "template", "spec"]))) return null
  return labelSelectorText(getIn(object, ["spec", "selector"])) || null
}

// Writes a label selector (matchLabels and matchExpressions) like kubectl's -l. An empty selector
// is empty.
export function labelSelectorText(selector: unknown): string {
  const matchLabels = getIn(selector, ["matchLabels"])
  const labels = isRecord(matchLabels)
    ? Object.entries(matchLabels).map(([key, value]) => `${key}=${text(value)}`)
    : []
  const expressions = records(getIn(selector, ["matchExpressions"])).map(
    (expression) => {
      const key = text(expression.key)
      const values = Array.isArray(expression.values)
        ? expression.values.map(text).join(",")
        : ""
      switch (expression.operator) {
        case "In":
          return `${key} in (${values})`
        case "NotIn":
          return `${key} notin (${values})`
        case "DoesNotExist":
          return `!${key}`
        default:
          return key
      }
    },
  )
  return [...labels, ...expressions].join(",")
}

// How to read the Pod list shown in the overview. selector is Pods under it (filtered by label
// selector and namespace), node is Pods on that Node (from all namespaces, filtered by placement).
// Null for kinds that show no Pods. The list is read within a namespace, so that users allowed to
// list only that namespace can read it.
export interface PodQuery {
  basis: "selector" | "node"
  labels?: string
  fields?: string
  namespace?: string
}

export function podQueryOf(object: unknown): PodQuery | null {
  if (isCore(object, "Node"))
    return {
      basis: "node",
      fields: fieldSelector(
        "spec.nodeName",
        text(getIn(object, ["metadata", "name"])),
      ),
    }
  const labels = podSelectorOf(object)
  const namespace = namespaceOf(object)
  return labels && namespace ? { basis: "selector", labels, namespace } : null
}

// The annotation naming the container kubectl logs and exec select when none is specified.
const DEFAULT_CONTAINER = "kubectl.kubernetes.io/default-container"

// The templates of the Pods under it. Multiple for kinds with a template per role (JobSet,
// PyTorchJob). Empty for kinds without Pods under them.
function podTemplatesOf(object: unknown): unknown[] {
  const custom = customBatchOf(object)
  if (custom) return custom.templates
  return podSelectorOf(object) !== null
    ? [getIn(object, ["spec", "template"])]
    : []
}

// The name of the container selected first. For a Pod, its own annotation; for kinds with Pods
// under them, that of the (first) template. Empty if none.
export function defaultContainerOf(object: unknown): string {
  const metadata =
    getIn(object, ["kind"]) === "Pod"
      ? getIn(object, ["metadata"])
      : getIn(podTemplatesOf(object)[0], ["metadata"])
  return text(getIn(metadata, ["annotations", DEFAULT_CONTAINER]))
}

// The container to select: the current selection (pinned; chosen means the user chose it rather
// than automatically), then the annotated name, then the first. missing means the annotated name
// was not among the choices and a substitute was chosen automatically.
export function pickContainer(
  names: readonly string[],
  pinned: { name: string; chosen: boolean },
  preferred: string,
): { name: string; missing: boolean } {
  const kept = names.includes(pinned.name)
  const offered = names.includes(preferred)
  return {
    name: kept ? pinned.name : offered ? preferred : (names[0] ?? ""),
    missing:
      preferred !== "" &&
      names.length > 0 &&
      !offered &&
      !(kept && pinned.chosen),
  }
}

// Names of containers whose logs can be read. Returned for Pods and kinds with Pods under them
// (template containers). Empty otherwise.
export function logContainers(object: unknown): string[] {
  const specs =
    getIn(object, ["kind"]) === "Pod"
      ? [getIn(object, ["spec"])]
      : podTemplatesOf(object).map((template) => getIn(template, ["spec"]))
  const names = specs.flatMap((spec) =>
    [
      ...records(getIn(spec, ["containers"])),
      ...records(getIn(spec, ["initContainers"])),
      // Containers added by Debug. Rust's log following can read their state too.
      ...records(getIn(spec, ["ephemeralContainers"])),
    ].map((container) => text(container.name)),
  )
  // The same name in templates of different roles is a single choice.
  return [...new Set(names)]
}

export function uidOf(object: unknown): string {
  return text(getIn(object, ["metadata", "uid"]))
}

// The uid the kubelet writes as the event target. Only for static Pods does it differ from the uid
// of the copy on the API server (mirror Pod): it is the uid of the original Pod. The copy holds it
// in an annotation (the same view as kubectl describe).
export function eventUidOf(object: unknown): string {
  return (
    text(
      getIn(object, ["metadata", "annotations", "kubernetes.io/config.mirror"]),
    ) || uidOf(object)
  )
}

export function resourceVersionOf(object: unknown): string {
  return text(getIn(object, ["metadata", "resourceVersion"]))
}

// Orders names of the Pods under it in the order their logs should be read. Running ready Pods
// first, finished Pods last. kubectl logs deployment/x also picks running Pods. Finished Pods are
// not excluded, since for Jobs their logs matter. Within the same state, arrival order (name order)
// is kept.
export function podsForLogs(table: ResourceTable): string[] {
  const rank = { ok: 0, progressing: 1, failing: 1, done: 2 }
  return sortRows(
    table.rows,
    (row) =>
      rank[
        podHealth(cellText(table, row, "Status"), cellText(table, row, "Ready"))
      ],
    false,
  ).map((row) => row.name)
}

// Names of the containers in one Pod that have a previous run (before a restart): those with
// lastState.terminated in status. Same rule as the previousContainers Rust attaches to Pod list
// rows.
export function previousContainersOf(pod: unknown): string[] {
  return [
    ...records(getIn(pod, ["status", "containerStatuses"])),
    ...records(getIn(pod, ["status", "initContainerStatuses"])),
    ...records(getIn(pod, ["status", "ephemeralContainerStatuses"])),
  ]
    .filter((status) => isRecord(getIn(status, ["lastState", "terminated"])))
    .map((status) => text(status.name))
}

// The events table of one resource. Removes the Namespace and Object columns, which are the same on
// every row, and orders by oldest last occurrence like kubectl describe (newest at the end).
export function resourceEvents(table: ResourceTable): ResourceTable {
  const kept = table.columns.flatMap((column, at) =>
    column === "Namespace" || column === "Object" ? [] : [at],
  )
  // Last Seen is an elapsed time (5m, 3h2m), so the larger the older.
  return {
    ...table,
    columns: kept.map((at) => table.columns[at]),
    rows: sortRows(
      table.rows,
      (row) => sortValue(cellText(table, row, "Last Seen")),
      true,
    ).map((row) => ({ ...row, cells: kept.map((at) => row.cells[at] ?? "") })),
  }
}

// Containers of a Pod that terminals (Shell, Attach, Debug) and Files (file transfer) can target.
// When changing the conditions, check the effect on both terminals and Files. ephemeral is a
// container added by Debug: it can be reconnected to but cannot be a Debug target
// (targetContainerName). sidecar is an init container with restartPolicy: Always (a native
// sidecar): it runs as long as the Pod does, so a terminal can enter it. Whether it can be a Debug
// target has not been verified, so it is excluded from targets.
export interface PodContainer {
  name: string
  ephemeral: boolean
  sidecar: boolean
}

export function podContainers(pod: unknown): PodContainer[] {
  const names = (
    key: string,
    keep = (_container: Record<string, unknown>) => true,
  ) =>
    records(getIn(pod, ["spec", key]))
      .filter(keep)
      .map((container) => text(container.name))
      .filter((name) => name !== "")
  // Ordinary init containers finish first, so they are not terminal targets.
  const sidecar = (container: Record<string, unknown>) =>
    container.restartPolicy === "Always"
  return [
    ...names("containers").map((name) => ({
      name,
      ephemeral: false,
      sidecar: false,
    })),
    ...names("initContainers", sidecar).map((name) => ({
      name,
      ephemeral: false,
      sidecar: true,
    })),
    ...names("ephemeralContainers").map((name) => ({
      name,
      ephemeral: true,
      sidecar: false,
    })),
  ]
}

// TCP ports declared by Pod containers. name is empty if the declaration has none. A declaration
// without protocol is treated as TCP. UDP and SCTP cannot be port-forwarded, so they are not
// included.
export interface DeclaredPort {
  container: string
  name: string
  port: number
}

export function declaredPorts(pod: unknown): DeclaredPort[] {
  // Includes ports of init containers with restartPolicy: Always (native sidecars). Ordinary init
  // containers finish first.
  const ports = [
    ...records(getIn(pod, ["spec", "containers"])),
    ...records(getIn(pod, ["spec", "initContainers"])).filter(
      (container) => container.restartPolicy === "Always",
    ),
  ].flatMap((container) =>
    records(container.ports)
      .filter(
        (entry) =>
          typeof entry.containerPort === "number" &&
          (entry.protocol === undefined || entry.protocol === "TCP"),
      )
      .map((entry) => ({
        container: text(container.name),
        name: text(entry.name),
        port: entry.containerPort as number,
      })),
  )
  // If the same container declares the same port twice, as with declarations differing only in
  // hostPort, only the first is kept.
  const seen = new Set<string>()
  return ports.filter(({ container, port }) => {
    const key = `${container}/${port}`
    if (seen.has(key)) return false
    seen.add(key)
    return true
  })
}
