import type { DetailContext } from "@/adapter/in/hooks/useDetailSections"
import { useRead } from "@/adapter/in/hooks/useRead"
import { batchKindOf } from "@/domain/batch-kinds"
import { errorMessage } from "@/domain/error-text"
import { record, text } from "@/domain/json"
import {
  currentWorkload,
  KUEUE_JOB_UID,
  KUEUE_QUEUE_NAME,
  KUEUE_WORKLOAD_FIELDS,
  type KueueWorkload,
  kueueKind,
  positionText,
} from "@/domain/kueue"
import { uidOf } from "@/domain/overview"
import type { ResourceKind } from "@/domain/resource"
import type { ClusterApi, ReadOutcome } from "@/port/cluster-api"

interface Queue {
  // The Workload of this Job. null if none.
  workload: KueueWorkload | null
  // Name of the ClusterQueue. Read from the LocalQueue before quota is reserved. The reason text if
  // it cannot be read.
  clusterQueue: string
  // Position text. Empty if it is not waiting in line.
  position: string
}

// Values of the Job's Queue section. shown is returned only when a Workload matching the Job's uid
// is found. Reads once when opened, and re-reads on Refresh. The Workload is created after the Job,
// so refresh is returned even while it is not found.
export function useKueueQueue({
  api,
  connectionId,
  target: { namespace },
  kinds,
  object,
  live,
  reconnects,
  brief,
}: DetailContext) {
  const workloads = kueueKind(kinds, "Workload")
  const uid = uidOf(object)
  const wanted =
    batchKindOf(object) === "Job" && workloads && uid && namespace !== null
  const read = useRead(
    wanted
      ? () =>
          readQueue(api, connectionId, namespace, uid, {
            workloads,
            localQueues: kueueKind(kinds, "LocalQueue"),
          })
      : null,
    {
      key: `${connectionId}/${uid}`,
      every: "open",
      active: live,
      reloads: reconnects,
    },
  )
  if (!wanted) return null
  const found = read.value?.workload ?? null
  // If it has never been found, the read failure is shown only for Jobs that say they queue in
  // Kueue.
  const labelled = Boolean(
    record(record(record(object).metadata).labels)[KUEUE_QUEUE_NAME],
  )
  const error = labelled || found ? brief(read.error) : ""
  return {
    shown:
      // While reading, shows only for Jobs that say they queue in Kueue. For other Jobs it cannot
      // yet be said that they use it.
      found || error || (labelled && read.loading)
        ? {
            workload: found,
            clusterQueue: read.value?.clusterQueue ?? "",
            position: read.value?.position ?? "",
            error,
            loading: read.loading && !found,
            readAt: read.readAt,
          }
        : null,
    refresh: read.refresh,
  }
}

export type KueueQueueSection = NonNullable<
  NonNullable<ReturnType<typeof useKueueQueue>>["shown"]
>

async function readQueue(
  api: Pick<ClusterApi, "readObjects" | "readObject" | "kueuePendingWorkloads">,
  connectionId: string,
  namespace: string,
  uid: string,
  kinds: { workloads: ResourceKind; localQueues: ResourceKind | null },
): Promise<ReadOutcome<Queue>> {
  const read = await api.readObjects(connectionId, kinds.workloads, {
    namespace,
    labelSelector: `${KUEUE_JOB_UID}=${uid}`,
    fields: KUEUE_WORKLOAD_FIELDS,
  })
  if (read.kind === "refused") return read
  const workload = currentWorkload(read.table.rows)
  const queue: Queue = {
    workload,
    clusterQueue: workload?.clusterQueue ?? "",
    position: "",
  }
  const done = { kind: "read" as const, readAt: read.readAt }
  if (!workload?.queued || !workload.localQueue) return { ...done, ...queue }
  if (!queue.clusterQueue && kinds.localQueues) {
    try {
      const local = await api.readObject(
        connectionId,
        { kind: kinds.localQueues, namespace, name: workload.localQueue },
        ["spec/clusterQueue"],
      )
      queue.clusterQueue =
        local.kind === "read"
          ? text(record(record(local.object).spec).clusterQueue)
          : `Can't read the LocalQueue: ${local.error}`
    } catch (cause) {
      queue.clusterQueue = `Can't read the LocalQueue: ${errorMessage(cause)}`
    }
  }
  try {
    const pending = await api.kueuePendingWorkloads(
      connectionId,
      namespace,
      workload.localQueue,
    )
    queue.position =
      pending.kind === "refused"
        ? `Can't read the position: ${pending.error}`
        : positionText(workload, pending.items)
  } catch (cause) {
    queue.position = `Can't read the position: ${errorMessage(cause)}`
  }
  return { ...done, ...queue }
}
