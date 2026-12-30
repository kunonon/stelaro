import type { DetailContext } from "@/adapter/in/hooks/useDetailSections"
import { useRead } from "@/adapter/in/hooks/useRead"
import { JOB_SELECTOR_LIMIT } from "@/adapter/in/hooks/useWorkloadEvents"
import {
  CRON_JOB_KIND,
  type CronRun,
  cronRuns,
  ownedRuns,
  RUN_JOB_FIELDS,
  RUN_POD_FIELDS,
  type RunPods,
  retentionLine,
  runPodsNote,
} from "@/domain/cronjob-runs"
import { errorMessage } from "@/domain/error-text"
import { uidOf } from "@/domain/overview"
import { cappedNote } from "@/domain/read-note"
import { isSameKind, LIST_LIMIT, POD_KIND } from "@/domain/resource"
import { JOB_KIND } from "@/domain/workload-events"
import type { ClusterApi, ReadOutcome } from "@/port/cluster-api"

// Values of the CronJob Runs tab. Reads Jobs and Pods every 60 seconds only while the tab is shown.
// null for inapplicable kinds.
export function useCronJobRuns({
  api,
  connectionId,
  target,
  object,
  tab,
  visible,
  reconnects,
  brief,
}: DetailContext) {
  const offered = isSameKind(target.kind, CRON_JOB_KIND)
  const uid = uidOf(object)
  const namespace = target.namespace
  const read = useRead(
    offered && uid && namespace && tab === "runs"
      ? () => readRuns(api, connectionId, namespace, uid)
      : null,
    {
      key: `${connectionId}/${uid}`,
      every: "60s",
      active: visible,
      reloads: reconnects,
    },
  )
  if (!offered) return null
  const refused = read.value?.podsError
  return {
    // The namespace when moving to a Job's detail
    namespace,
    // null until loaded
    runs: read.value?.runs ?? null,
    notes: [
      ...(refused ? [runPodsNote(brief(refused.error), refused.code)] : []),
      ...(read.value?.truncated ? [cappedNote("Jobs", LIST_LIMIT)] : []),
    ],
    retention: object === null ? "" : retentionLine(object),
    error: brief(read.error),
    readAt: read.readAt,
    refresh: read.refresh,
  }
}

export type CronJobRunsSection = NonNullable<ReturnType<typeof useCronJobRuns>>

async function readRuns(
  api: Pick<ClusterApi, "readObjects">,
  connectionId: string,
  namespace: string,
  uid: string,
): Promise<
  ReadOutcome<{
    runs: CronRun[]
    truncated: boolean
    // Why Pods could not be read. null if read.
    podsError: { error: string; code: number | null } | null
  }>
> {
  const jobs = await api.readObjects(connectionId, JOB_KIND, {
    namespace,
    fields: RUN_JOB_FIELDS,
  })
  if (jobs.kind === "refused") return jobs
  const owned = ownedRuns(jobs.table, uid)
  let pods: RunPods = {
    table: { columns: [], rows: [], truncated: false },
  }
  // Not read if there are no Jobs (the API server rejects job-name in ())
  if (owned.length > 0) {
    try {
      const read = await api.readObjects(connectionId, POD_KIND, {
        namespace,
        labelSelector:
          owned.length <= JOB_SELECTOR_LIMIT
            ? `job-name in (${owned.map(({ name }) => name).join(",")})`
            : undefined,
        fields: RUN_POD_FIELDS,
      })
      pods =
        read.kind === "read"
          ? { table: read.table }
          : { error: read.error, code: read.code }
    } catch (cause) {
      pods = { error: errorMessage(cause), code: null }
    }
  }
  return {
    kind: "read",
    readAt: jobs.readAt,
    runs: cronRuns(owned, pods),
    truncated: jobs.table.truncated,
    podsError: "error" in pods ? pods : null,
  }
}
