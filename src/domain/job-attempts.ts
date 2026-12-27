// The rows of the "Attempts" table of a Job, JobSet or PyTorchJob, and the sentences written above
// and below it. Decided only from the object and its Pods (grouped by owner in workload-pods.ts).
import { batchKindOf } from "@/domain/batch-kinds"
import { list, record, text } from "@/domain/json"
import { runTimesOf } from "@/domain/overview"
import { plural } from "@/domain/plural"
import type { WorkloadPod, WorkloadPods } from "@/domain/workload-pods"

// Limit on the number of index rows and table rows. completions can be written up to 100,000.
export const ATTEMPT_ROW_LIMIT = 1_000
// Clocks are per Node, so failures within this time of the earliest one are considered equally
// earliest.
const CLOSE_MS = 5_000
// Number of index ranges listed in a sentence.
const LISTED_RANGES = 20

export interface AttemptFailure {
  // Empty for a failure of the Pod itself (such as eviction).
  container: string
  reason: string
  exitCode: number | null
  // Empty if unreadable.
  finishedAt: string
  // Whether it is how the run before a restart ended. Logs opens it under Previous run.
  previous: boolean
}

export interface Attempt {
  key: string
  // Null for the row of an index whose Pod is gone.
  pod: WorkloadPod | null
  // Indexed Job index.
  index: number | null
  // The sentence for the index column ("3", "workers 0 / 3, index 1", "Worker 1"). Empty if none.
  place: string
  status: string
  // The container that exited non-zero earliest. Null if not failed.
  failure: AttemptFailure | null
  failed: boolean
  earliest: boolean
  startedAt: string
  // When the Pod finished. Empty while running.
  finishedAt: string
}

export interface Attempts {
  // Failed ones (earliest end first), then running ones, then finished ones.
  rows: Attempt[]
  // Whether to show the index column.
  placed: boolean
  // Failed indexes. Null if not an Indexed Job.
  failed: { indexes: ReadonlySet<number>; line: string } | null
  // Lines above the table (retry count and so on).
  summary: string[]
  // Caveats below the table.
  notes: string[]
  // Number of rows not shown because of the limit.
  dropped: number
  // Whether the Pod list is cut off by the limit.
  truncated: boolean
  // When the running Job is cut off (milliseconds). Null if there is no deadline.
  deadline: number | null
}

const numberOr = (value: unknown, fallback: number): number =>
  typeof value === "number" ? value : fallback

const conditionTrue = (object: unknown, type: string): boolean =>
  list(record(record(object).status).conditions).some((condition) => {
    const entry = record(condition)
    return entry.type === type && entry.status === "True"
  })

const isFinished = (object: unknown): boolean =>
  conditionTrue(object, "Complete") ||
  conditionTrue(object, "Completed") ||
  conditionTrue(object, "Failed") ||
  conditionTrue(object, "Succeeded")

const statusesOf = (pod: unknown) => {
  const status = record(record(pod).status)
  return {
    inits: list(status.initContainerStatuses),
    all: [
      ...list(status.initContainerStatuses),
      ...list(status.containerStatuses),
    ],
  }
}

// Earliest end first. Those with an unknown time go last (localeCompare puts symbols before digits,
// so it is not used).
function byEndTime(a: string, b: string): number {
  if (a === b) return 0
  if (a === "" || b === "") return a === "" ? 1 : -1
  return a < b ? -1 : 1
}

// Whether it finished successfully. phase changes to Succeeded a little after all containers
// finish, so in between it is decided by whether every container except sidecars (in
// initContainers) exited with 0.
function isSucceeded(pod: unknown): boolean {
  const { phase, containerStatuses } = record(record(pod).status)
  if (phase === "Succeeded" || phase === "Failed") return phase === "Succeeded"
  const mains = list(containerStatuses)
  return (
    mains.length > 0 &&
    mains.every(
      (entry) => record(record(record(entry).state).terminated).exitCode === 0,
    )
  )
}

// Runs of containers that exited non-zero, earliest end first. One per container: the current run
// if it failed, otherwise the previous run (lastState). Taking the previous run when both failed
// (while waiting to retry) would point to a log the kubelet has already deleted. When the Pod
// finished successfully, a non-zero current run is a stopped sidecar and is not counted.
export function terminationsOf(pod: unknown): AttemptFailure[] {
  const succeeded = isSucceeded(pod)
  return statusesOf(pod)
    .all.flatMap((entry): AttemptFailure[] => {
      const { name, state, lastState } = record(entry)
      const failed = (ended: Record<string, unknown>) =>
        typeof ended.exitCode === "number" && ended.exitCode !== 0
      const current = record(record(state).terminated)
      const previous = succeeded || !failed(current)
      const ended = previous ? record(record(lastState).terminated) : current
      return failed(ended)
        ? [
            {
              container: text(name),
              reason: text(ended.reason) || "Error",
              exitCode: Number(ended.exitCode),
              finishedAt: runTimesOf(ended).finishedAt,
              previous,
            },
          ]
        : []
    })
    .sort((a, b) => byEndTime(a.finishedAt, b.finishedAt))
}

// "exit code 1, Error (app)". For a failure of the Pod itself, only the reason.
export const exitText = ({ exitCode, reason, container }: AttemptFailure) =>
  exitCode === null ? reason : `exit code ${exitCode}, ${reason} (${container})`

// Across containers, takes the run that ended earliest, so that containers stopped afterwards as
// collateral (137, 143) do not look like the cause.
function failureOf(pod: unknown): AttemptFailure | null {
  const [first] = terminationsOf(pod)
  if (first) return first
  const { phase, reason } = record(record(pod).status)
  return phase === "Failed"
    ? {
        container: "",
        reason: text(reason) || "Failed",
        exitCode: null,
        finishedAt: "",
        previous: false,
      }
    : null
}

const annotationsOf = (pod: unknown) =>
  record(record(record(pod).metadata).annotations)

const labelsOf = (pod: unknown) => record(record(record(pod).metadata).labels)

function indexOf(pod: unknown): number | null {
  const value = text(
    annotationsOf(pod)["batch.kubernetes.io/job-completion-index"],
  )
  return /^\d+$/.test(value) ? Number(value) : null
}

// For JobSet, "replicatedJob name number / count, index number within the child Job". For
// PyTorchJob, "role number".
function placeOf(pod: unknown): string {
  const labels = labelsOf(pod)
  const index = indexOf(pod)
  const jobSet = (key: string) => text(labels[`jobset.sigs.k8s.io/${key}`])
  if (jobSet("replicatedjob-name")) {
    const replicas = jobSet("replicatedjob-replicas")
    return `${jobSet("replicatedjob-name")} ${jobSet("job-index")}${replicas && ` / ${replicas}`}${index === null ? "" : `, index ${index}`}`
  }
  const role = text(labels["training.kubeflow.org/replica-type"])
  if (role)
    return `${role[0].toUpperCase()}${role.slice(1)} ${text(labels["training.kubeflow.org/replica-index"])}`
  return String(index ?? "")
}

function attemptOf(pod: WorkloadPod): Attempt {
  const { object, key } = pod.row
  const status = record(record(object).status)
  const failure = failureOf(object)
  // The end of the container that finished last.
  const finishedAt = pod.finished
    ? (statusesOf(object)
        .all.map(
          (entry) =>
            runTimesOf(record(record(entry).state).terminated).finishedAt,
        )
        .sort()
        .reverse()[0] ?? "")
    : ""
  return {
    key,
    pod,
    index: indexOf(object),
    place: placeOf(object),
    status: pod.terminating ? "Terminating" : pod.status,
    failure,
    failed: failure !== null,
    earliest: false,
    startedAt: text(status.startTime),
    finishedAt,
  }
}

// Index ranges in the "1,3-5,7" form (status.failedIndexes and status.completedIndexes).
export function parseIndexRanges(value: unknown): [number, number][] {
  return text(value)
    .split(",")
    .flatMap((part): [number, number][] => {
      const found = /^(\d+)(?:-(\d+))?$/.exec(part.trim())
      if (!found) return []
      const from = Number(found[1])
      return [[from, Number(found[2] ?? found[1])]]
    })
}

const countOf = (ranges: [number, number][]): number =>
  ranges.reduce((count, [from, to]) => count + to - from + 1, 0)

// Up to limit indexes from the start of the ranges.
function expand(ranges: [number, number][], limit: number): number[] {
  const indexes: number[] = []
  for (const [from, to] of ranges)
    for (let index = from; index <= to && indexes.length < limit; index++)
      indexes.push(index)
  return indexes
}

// Turns consecutive indexes into range notation.
function rangesOf(indexes: number[]): [number, number][] {
  const ranges: [number, number][] = []
  for (const index of [...indexes].sort((a, b) => a - b)) {
    const last = ranges[ranges.length - 1]
    if (last && index <= last[1] + 1) last[1] = index
    else ranges.push([index, index])
  }
  return ranges
}

function rangeText(ranges: [number, number][]): string {
  const listed = ranges
    .slice(0, LISTED_RANGES)
    .map(([from, to]) => (from === to ? String(from) : `${from}-${to}`))
    .join(", ")
  const rest = countOf(ranges.slice(LISTED_RANGES))
  return rest > 0
    ? `${listed} and ${rest.toLocaleString("en-US")} more`
    : listed
}

// Compares index column sentences treating the numbers inside as numbers.
const places = new Intl.Collator(undefined, { numeric: true })

const goneRow = (index: number, failed: boolean): Attempt => ({
  key: `gone-${index}`,
  pod: null,
  index,
  place: String(index),
  status: failed ? "Failed" : "Completed",
  failure: null,
  failed,
  earliest: false,
  startedAt: "",
  finishedAt: "",
})

// Rows of an Indexed Job for failed indexes and indexes whose Pods are gone. With
// backoffLimitPerIndex they are counted from status.failedIndexes; otherwise only what the
// remaining Pods tell.
function indexedRows(object: unknown, rows: Attempt[], truncated: boolean) {
  const { spec, status } = record(object)
  if (record(spec).completionMode !== "Indexed") return null
  const perIndex = record(spec).backoffLimitPerIndex !== undefined
  const completed = parseIndexRanges(record(status).completedIndexes)
  const isCompleted = (index: number) =>
    completed.some(([from, to]) => from <= index && index <= to)
  const succeeded = new Set(
    rows.flatMap(({ pod, index }) =>
      record(record(pod?.row.object).status).phase === "Succeeded" &&
      index !== null
        ? [index]
        : [],
    ),
  )
  const failedRanges = perIndex
    ? parseIndexRanges(record(status).failedIndexes)
    : rangesOf([
        ...new Set(
          rows.flatMap(({ failed, index }) =>
            failed &&
            index !== null &&
            !succeeded.has(index) &&
            !isCompleted(index)
              ? [index]
              : [],
          ),
        ),
      ])
  const count = countOf(failedRanges)
  const indexes = new Set(expand(failedRanges, ATTEMPT_ROW_LIMIT))
  // With a list cut off by the limit, a Pod of an index not in the rows cannot be said to be gone.
  const present = new Set(rows.map(({ index }) => index))
  const gone = (ranges: [number, number][], failed: boolean) =>
    truncated
      ? []
      : expand(ranges, ATTEMPT_ROW_LIMIT)
          .filter((index) => !present.has(index))
          .map((index) => goneRow(index, failed))
  const lost = [
    ...(perIndex ? gone(failedRanges, true) : []),
    ...gone(completed, false),
  ]
  const known = perIndex
    ? `${count.toLocaleString("en-US")} failed ${count === 1 ? "index" : "indexes"}`
    : "Failed indexes known from the remaining pods"
  return {
    lost,
    failed: {
      indexes,
      line: count > 0 ? `${known}: ${rangeText(failedRanges)}` : "",
    },
    // Number of indexes not turned into rows.
    dropped: truncated
      ? 0
      : Math.max(0, countOf(completed) - ATTEMPT_ROW_LIMIT) +
        (perIndex ? Math.max(0, count - ATTEMPT_ROW_LIMIT) : 0),
  }
}

// Number of retries used. For a Job with a per-index limit, the overall remainder is meaningless,
// so it is not shown.
function retryLines(object: unknown, { pods, truncated }: WorkloadPods) {
  const { spec, status } = record(object)
  const {
    backoffLimit,
    backoffLimitPerIndex,
    podFailurePolicy,
    template,
    completionMode,
  } = record(spec)
  if (backoffLimitPerIndex !== undefined && completionMode === "Indexed")
    return [`Retries are limited per index (${backoffLimitPerIndex}).`]
  const limit = numberOr(backoffLimit, 6)
  const used = (count: number, how = "") =>
    `${Math.min(count, limit)} of ${limit} retries used${how}`
  const ignored = podFailurePolicy
    ? ["Failures ignored by the pod failure policy are not counted."]
    : []
  if (record(record(template).spec).restartPolicy !== "OnFailure")
    return [used(numberOr(record(status).failed, 0)), ...ignored]
  // OnFailure counts by the total restarts of Pending and Running Pods (same as the Job
  // controller).
  if (isFinished(object))
    return [
      `Retry limit ${limit}. Restarts of deleted pods can't be counted.`,
      ...ignored,
    ]
  if (truncated)
    return [
      `Retry limit ${limit}. Not all pods were read, so used retries can't be counted.`,
      ...ignored,
    ]
  const restarts = pods
    .map(({ row }) => row.object)
    .filter((pod) =>
      ["Pending", "Running"].includes(text(record(record(pod).status).phase)),
    )
    .flatMap((pod) => statusesOf(pod).all)
    .reduce<number>(
      (sum, entry) => sum + numberOr(record(entry).restartCount, 0),
      0,
    )
  return [used(restarts, " (container restarts)"), ...ignored]
}

const MISSING = "The earliest failure may be missing."

const gonePods = (count: number) =>
  `At least ${plural(count, "pod")} ${count === 1 ? "is" : "are"} gone.`

// The caveat for when Pods are gone and cannot be compared. It does not claim there are none, so it
// is empty when nothing is known.
function missingNotes(
  object: unknown,
  { pods, truncated }: WorkloadPods,
  anyFailed: boolean,
): string[] {
  if (truncated) return [`Not all pods were read. ${MISSING}`]
  const { spec, status } = record(object)
  const counts = record(status)
  switch (batchKindOf(object)) {
    case "Job": {
      const { podFailurePolicy, podReplacementPolicy } = record(spec)
      // With the setting that waits until Failed to replace, terminating Pods are not in failed.
      // Otherwise they are, so they are not added.
      const waits =
        podReplacementPolicy === "Failed" || podFailurePolicy !== undefined
      const counted =
        numberOr(counts.failed, 0) +
        numberOr(counts.succeeded, 0) +
        numberOr(counts.active, 0) +
        (waits ? numberOr(counts.terminating, 0) : 0)
      if (counted > pods.length) {
        const failed = anyFailed || numberOr(counts.failed, 0) > 0
        return [
          `${gonePods(counted - pods.length)}${failed ? ` ${MISSING}` : ""}`,
        ]
      }
      return list(record(podFailurePolicy).rules).some(
        (rule) => record(rule).action === "Ignore",
      )
        ? [
            "The pod failure policy does not count some failures, so a deleted pod may go unnoticed.",
          ]
        : []
    }
    case "JobSet": {
      const restarts = numberOr(counts.restarts, 0)
      return restarts > 0
        ? [
            `Pods from before the ${plural(restarts, "restart")} are gone. ${MISSING}`,
          ]
        : []
    }
    case "PyTorchJob": {
      if (!isFinished(object)) return []
      const { runPolicy, pytorchReplicaSpecs } = record(spec)
      const { cleanPodPolicy } = record(runPolicy)
      if (cleanPodPolicy === "All" || cleanPodPolicy === "Running")
        return [
          `cleanPodPolicy ${cleanPodPolicy} removes pods when the job ends. ${MISSING}`,
        ]
      const wanted = Object.values(record(pytorchReplicaSpecs)).reduce<number>(
        (sum, replica) => sum + numberOr(record(replica).replicas, 1),
        0,
      )
      return wanted > pods.length
        ? [`${gonePods(wanted - pods.length)} ${MISSING}`]
        : []
    }
    default:
      return []
  }
}

// Marks the earliest end, and ends within a few seconds of it, only when there are two or more
// failures.
function markEarliest(rows: Attempt[]): { rows: Attempt[]; notes: string[] } {
  const failures = rows.flatMap(({ failure }) => failure ?? [])
  if (failures.length < 2) return { rows, notes: [] }
  const times = failures
    .map(({ finishedAt }) => Date.parse(finishedAt))
    .filter((time) => !Number.isNaN(time))
  const first = Math.min(...times)
  const marked = rows.map((row) => ({
    ...row,
    // Those without a time become NaN and do not match.
    earliest: Date.parse(row.failure?.finishedAt ?? "") - first <= CLOSE_MS,
  }))
  return {
    rows: marked,
    notes: [
      ...(times.length > 0
        ? [
            "End times come from each node's clock, so failures a few seconds apart may be in either order.",
          ]
        : []),
      ...(times.length < failures.length
        ? ["Failures without an end time are not compared."]
        : []),
    ],
  }
}

// Sort tiers: failed, running, finished, indexes whose Pods are gone.
const groupOf = ({ pod, failed }: Attempt): number =>
  failed ? 0 : pod === null ? 3 : pod.finished ? 2 : 1

export function jobAttempts(object: unknown, pods: WorkloadPods): Attempts {
  const kind = batchKindOf(object)
  // Pods of a JobSet from before recreation with the same name are excluded by the uid label.
  const uid = text(record(record(object).metadata).uid)
  const own =
    kind === "JobSet"
      ? pods.pods.filter(({ row }) => {
          const owner = text(
            labelsOf(row.object)["jobset.sigs.k8s.io/jobset-uid"],
          )
          return owner === "" || owner === uid
        })
      : pods.pods
  const kept = { ...pods, pods: own }
  const listed = own.map(attemptOf)
  const indexed =
    kind === "Job" ? indexedRows(object, listed, pods.truncated) : null
  const all = [...listed, ...(indexed?.lost ?? [])].sort(
    (a, b) =>
      groupOf(a) - groupOf(b) ||
      byEndTime(a.failure?.finishedAt ?? "", b.failure?.finishedAt ?? "") ||
      places.compare(a.place, b.place),
  )
  const marked = markEarliest(all)
  const { spec, status } = record(object)
  const deadlineSeconds = record(spec).activeDeadlineSeconds
  const startTime = Date.parse(text(record(status).startTime))
  const { restarts } = record(status)
  const maxRestarts = record(record(spec).failurePolicy).maxRestarts
  return {
    rows: marked.rows.slice(0, ATTEMPT_ROW_LIMIT),
    placed: marked.rows.some(({ place }) => place !== ""),
    failed: indexed?.failed ?? null,
    summary:
      kind === "Job"
        ? retryLines(object, kept)
        : kind === "JobSet" && typeof restarts === "number" && restarts > 0
          ? [
              `Restarted ${plural(restarts, "time")}${typeof maxRestarts === "number" ? ` (max ${maxRestarts})` : ""}`,
            ]
          : [],
    notes: [
      ...missingNotes(
        object,
        kept,
        marked.rows.some(({ failed }) => failed),
      ),
      ...marked.notes,
    ],
    dropped:
      Math.max(0, marked.rows.length - ATTEMPT_ROW_LIMIT) +
      (indexed?.dropped ?? 0),
    truncated: pods.truncated,
    // Time is not counted while suspended, so it is shown only while running.
    deadline:
      kind === "Job" &&
      typeof deadlineSeconds === "number" &&
      !Number.isNaN(startTime) &&
      !isFinished(object) &&
      record(spec).suspend !== true
        ? startTime + deadlineSeconds * 1000
        : null,
  }
}
