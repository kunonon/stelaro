// The "Runs" tab of a CronJob: the list of Jobs remaining in the cluster and the history limit
// text.
import { exitText, terminationsOf } from "@/domain/job-attempts"
import { list, record, text } from "@/domain/json"
import { controllerOf } from "@/domain/owners"
import { plural } from "@/domain/plural"
import type {
  ResourceKind,
  ResourceRow,
  ResourceTable,
} from "@/domain/resource"

export const CRON_JOB_KIND: ResourceKind = {
  group: "batch",
  version: "v1",
  plural: "cronjobs",
  kind: "CronJob",
  namespaced: true,
  label: "CronJobs",
}

export const RUN_JOB_FIELDS: readonly string[] = [
  "metadata/uid",
  "metadata/name",
  "metadata/creationTimestamp",
  "metadata/ownerReferences",
  "spec/manualSelector",
  "spec/suspend",
  "status",
]

export const RUN_POD_FIELDS: readonly string[] = [
  "metadata/uid",
  "metadata/name",
  "metadata/ownerReferences",
  // Used by terminationsOf to identify stopped sidecars.
  "status/phase",
  "status/containerStatuses",
  "status/initContainerStatuses",
]

export interface JobEnd {
  result: "Complete" | "Failed"
  // The finish time. Empty if it cannot be read.
  at: string
  // The failure reason (BackoffLimitExceeded and so on) and description.
  reason: string
  message: string
}

// The result of a finished Job. null while running.
export function jobEnd(job: unknown): JobEnd | null {
  const { status } = record(job)
  const ended = list(record(status).conditions)
    .map(record)
    .find(
      ({ type, status }) =>
        (type === "Complete" || type === "Failed") && status === "True",
    )
  if (!ended) return null
  const result = ended.type === "Complete" ? "Complete" : "Failed"
  return {
    result,
    at:
      (result === "Complete" && text(record(status).completionTime)) ||
      text(ended.lastTransitionTime),
    reason: result === "Failed" ? text(ended.reason) : "",
    message: result === "Failed" ? text(ended.message) : "",
  }
}

// The time the Job started. Before starting (right after creation, while suspended), ordered by
// creation time.
export const jobStart = (job: unknown): string =>
  text(record(record(job).status).startTime) ||
  text(record(record(job).metadata).creationTimestamp)

// Jobs owned by this CronJob, newest first.
export function ownedRuns(jobs: ResourceTable, uid: string): ResourceRow[] {
  return jobs.rows
    .filter(({ object }) => controllerOf(object)?.uid === uid)
    .sort((a, b) => jobStart(b.object).localeCompare(jobStart(a.object)))
}

export type RunPods =
  | { table: ResourceTable }
  // The reason it could not be read. code is the HTTP code.
  | { error: string; code: number | null }

export interface CronRun {
  key: string
  name: string
  startedAt: string
  // Empty while running.
  finishedAt: string
  result: "Succeeded" | "Failed" | "Running" | "Suspended" | "Pending"
  reason: string
  // The termination of the last failed container. When unknown, a short sentence with the reason.
  lastExit: string
}

const podsRefusal = (code: number | null) =>
  code === 403 ? "Not allowed to list pods" : "Couldn't read pods"

function lastExitOfRun(job: unknown, pods: RunPods): string {
  // API reasons are long, so they are not repeated per row but shown once below the table
  // (runPodsNote).
  if ("error" in pods) return podsRefusal(pods.code)
  const uid = text(record(record(job).metadata).uid)
  const own = pods.table.rows.filter(
    ({ object }) => controllerOf(object)?.uid === uid,
  )
  if (own.length > 0) {
    // The one that ended latest.
    const [last] = own
      .flatMap(({ object }) => terminationsOf(object))
      .sort((a, b) => b.finishedAt.localeCompare(a.finishedAt))
    return last ? exitText(last) : "—"
  }
  if (pods.table.truncated) return "Not all pods were read"
  // Pods of a Job with its own selector may lack the job-name label.
  if (record(record(job).spec).manualSelector === true)
    return "Cannot match its pods"
  const { failed, succeeded } = record(record(job).status)
  return jobEnd(job) || failed || succeeded ? "Its pods are gone" : "—"
}

// The text of why Pods could not be read. error is the reason shortened for the screen.
export const runPodsNote = (error: string, code: number | null) =>
  `${podsRefusal(code)}, so the last exit is unknown: ${error}`

export function cronRuns(jobs: ResourceRow[], pods: RunPods): CronRun[] {
  return jobs.map(({ key, name, object }) => {
    const end = jobEnd(object)
    const { startTime } = record(record(object).status)
    return {
      key,
      name,
      startedAt: text(startTime),
      finishedAt: end?.at ?? "",
      result: end
        ? end.result === "Complete"
          ? "Succeeded"
          : "Failed"
        : record(record(object).spec).suspend === true
          ? "Suspended"
          : startTime
            ? "Running"
            : "Pending",
      reason: end?.reason ?? "",
      lastExit: lastExitOfRun(object, pods),
    }
  })
}

// The number of runs kept. If not written, the Kubernetes defaults (3 successful, 1 failed).
export function historyLimits(cronJob: unknown) {
  const { successfulJobsHistoryLimit, failedJobsHistoryLimit } = record(
    record(cronJob).spec,
  )
  return {
    Complete:
      typeof successfulJobsHistoryLimit === "number"
        ? successfulJobsHistoryLimit
        : 3,
    Failed:
      typeof failedJobsHistoryLimit === "number" ? failedJobsHistoryLimit : 1,
  }
}

export function retentionLine(cronJob: unknown): string {
  const { Complete, Failed } = historyLimits(cronJob)
  return `Keeps the last ${plural(Complete, "successful run")} and ${plural(Failed, "failed run")}. Older runs are not in the cluster.`
}
