import type { DetailContext } from "@/adapter/in/hooks/useDetailSections"
import { useNow } from "@/adapter/in/hooks/useNow"
import { useRead } from "@/adapter/in/hooks/useRead"
import { batchKindOf } from "@/domain/batch-kinds"
import { CRON_JOB_KIND, jobEnd } from "@/domain/cronjob-runs"
import {
  CLEANUP_CRON_JOB_FIELDS,
  CLEANUP_JOB_FIELDS,
  type CronHistory,
  cleanupLines,
  cronOwnerOf,
} from "@/domain/job-cleanup"
import { uidOf } from "@/domain/overview"
import { JOB_KIND } from "@/domain/workload-events"
import type { ClusterApi, ReadOutcome } from "@/port/cluster-api"

// The "Cleanup" row in Details of a finished Job. If a CronJob owns it, reads the Jobs in the same
// namespace as the CronJob once when opened. null for unfinished Jobs and other kinds.
export function useJobCleanup({
  api,
  connectionId,
  target: { namespace },
  object,
  live,
  reconnects,
  brief,
}: DetailContext) {
  const finished = batchKindOf(object) === "Job" && jobEnd(object) !== null
  const owner = finished ? cronOwnerOf(object) : null
  const uid = uidOf(object)
  const read = useRead(
    owner && namespace
      ? () => readHistory(api, connectionId, namespace, owner.name)
      : null,
    {
      key: `${connectionId}/${uid}`,
      every: "open",
      active: live,
      reloads: reconnects,
    },
  )
  // Advances the remaining time.
  const clock = useNow(live && finished)
  if (!finished) return null
  const history =
    read.value ?? (read.error ? { error: brief(read.error) } : null)
  return {
    lines: cleanupLines(object, history, clock.now),
    refresh: owner ? read.refresh : undefined,
  }
}

async function readHistory(
  api: Pick<ClusterApi, "readObject" | "readObjects">,
  connectionId: string,
  namespace: string,
  name: string,
): Promise<ReadOutcome<CronHistory>> {
  const cronJob = await api.readObject(
    connectionId,
    { kind: CRON_JOB_KIND, namespace, name },
    CLEANUP_CRON_JOB_FIELDS,
  )
  if (cronJob.kind === "refused")
    return cronJob.code === 404
      ? { kind: "read", readAt: Date.now(), gone: true }
      : cronJob
  const jobs = await api.readObjects(connectionId, JOB_KIND, {
    namespace,
    fields: CLEANUP_JOB_FIELDS,
  })
  if (jobs.kind === "refused") return jobs
  return {
    kind: "read",
    readAt: jobs.readAt,
    cronJob: cronJob.object,
    jobs: jobs.table,
  }
}
