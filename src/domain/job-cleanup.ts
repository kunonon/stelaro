// The conditions under which a finished Job disappears ("Cleanup" in Details). TTL is decided from
// the object alone, and the CronJob history limit from the CronJob and Jobs in the same namespace.
// The order is the same as kube-controller-manager: oldest start time disappears first.
import { historyLimits, jobEnd, jobStart } from "@/domain/cronjob-runs"
import { formatElapsed } from "@/domain/format"
import { list, record, text } from "@/domain/json"
import { controllerOf } from "@/domain/owners"
import { apiGroupOf, type ResourceTable } from "@/domain/resource"

export const CLEANUP_CRON_JOB_FIELDS: readonly string[] = [
  "metadata/uid",
  "spec/successfulJobsHistoryLimit",
  "spec/failedJobsHistoryLimit",
]

export const CLEANUP_JOB_FIELDS: readonly string[] = [
  "metadata/uid",
  "metadata/name",
  "metadata/creationTimestamp",
  "metadata/ownerReferences",
  "status/startTime",
  "status/conditions",
]

export type CronHistory =
  | { cronJob: unknown; jobs: ResourceTable }
  // There is no CronJob (deleted, or recreated with the same name).
  | { gone: true }
  | { error: string }

// The owning CronJob. Null if the owner is not a CronJob.
export function cronOwnerOf(job: unknown) {
  const owner = controllerOf(job)
  const reference = list(record(record(job).metadata).ownerReferences)
    .map(record)
    .find(({ uid }) => uid === owner?.uid)
  return owner?.kind === "CronJob" &&
    apiGroupOf(text(reference?.apiVersion)) === "batch"
    ? owner
    : null
}

function historyLine(job: unknown, history: CronHistory | null): string {
  const owner = cronOwnerOf(job)
  if (history === null) return "Checking the history limit…"
  if ("error" in history)
    return `The history limit can't be determined: ${history.error}`
  if (
    "gone" in history ||
    text(record(record(history.cronJob).metadata).uid) !== owner?.uid
  )
    return `May be deleted with its owner CronJob ${owner?.name}, which was not found`
  if (history.jobs.truncated)
    return "The history limit can't be determined: not all Jobs were read"
  const end = jobEnd(job)
  const result = end?.result ?? "Complete"
  const limit = historyLimits(history.cronJob)[result]
  const uid = text(record(record(job).metadata).uid)
  // Number of runs with the same result that started after this Job.
  const newer = history.jobs.rows.filter(
    ({ object }) =>
      controllerOf(object)?.uid === owner.uid &&
      text(record(record(object).metadata).uid) !== uid &&
      jobEnd(object)?.result === result &&
      jobStart(object) > jobStart(job),
  ).length
  const left = limit - newer
  const how = `(history limit ${limit})`
  if (left <= 0) return `Due for deletion ${how}`
  const run = result === "Complete" ? "successful" : "failed"
  return left === 1
    ? `Deleted after the next ${run} run ${how}`
    : `Deleted after ${left} more ${run} runs ${how}`
}

// Empty for an unfinished Job. history is what was read when a CronJob is the owner (null until
// reading finishes).
export function cleanupLines(
  job: unknown,
  history: CronHistory | null,
  now: number,
): string[] {
  const end = jobEnd(job)
  if (!end) return []
  const lines: string[] = []
  const ttl = record(record(job).spec).ttlSecondsAfterFinished
  const finishedAt = Date.parse(end.at)
  if (typeof ttl === "number" && !Number.isNaN(finishedAt)) {
    const left = finishedAt + ttl * 1000 - now
    // Even when overdue, does not claim it will disappear (it may remain because of a finalizer and
    // the like).
    lines.push(
      left > 0
        ? `Deleted in ${formatElapsed(left)} (TTL)`
        : `Deletion was due ${formatElapsed(-left)} ago (TTL)`,
    )
  }
  const owners = list(record(record(job).metadata).ownerReferences).map(record)
  if (cronOwnerOf(job)) lines.push(historyLine(job, history))
  else if (owners.length > 0)
    lines.push(
      `May be deleted with its owner ${text(owners[0].kind)}/${text(owners[0].name)}`,
    )
  if (lines.length > 1) lines.push("Whichever comes first")
  return lines.length > 0 ? lines : ["Not deleted automatically"]
}
