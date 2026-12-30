// Builds the values for a Job's "Queue" section and the marks on map rows from a Kueue Workload.
// Label and condition names are those in kueue's pkg/controller/constants and workload_types.go in
// apis/kueue.
import { list, record, text } from "@/domain/json"
import type { ResourceKind, ResourceRow } from "@/domain/resource"

const GROUP = "kueue.x-k8s.io"
// The uid of the originating Job, attached to a Workload.
export const KUEUE_JOB_UID = `${GROUP}/job-uid`
// The name of the LocalQueue to queue in, attached to a Job.
export const KUEUE_QUEUE_NAME = `${GROUP}/queue-name`

export const KUEUE_WORKLOAD_FIELDS: readonly string[] = [
  "metadata/uid",
  "metadata/name",
  "metadata/labels",
  "spec/queueName",
  "status/conditions",
  "status/admission/clusterQueue",
]

// The Kueue kind the cluster exposes. Null if not installed.
export const kueueKind = (
  kinds: readonly ResourceKind[],
  kind: "Workload" | "LocalQueue",
): ResourceKind | null =>
  kinds.find((entry) => entry.group === GROUP && entry.kind === kind) ?? null

export interface QueueCondition {
  type: string
  status: string
  reason: string
  message: string
}

export interface KueueWorkload {
  name: string
  jobUid: string
  localQueue: string
  // Empty before quota is reserved.
  clusterQueue: string
  state: "Finished" | "Admitted" | "Quota reserved" | "Evicted" | "Pending"
  // Whether it is waiting in the queue (no quota reserved and not finished).
  queued: boolean
  conditions: QueueCondition[]
}

export function kueueWorkloadOf({ name, object }: ResourceRow): KueueWorkload {
  const { metadata, spec, status } = record(object)
  const conditions = list(record(status).conditions).map((entry) => {
    const { type, status, reason, message } = record(entry)
    return {
      type: text(type),
      status: text(status),
      reason: text(reason),
      message: text(message),
    }
  })
  const holds = (type: string) =>
    conditions.some((entry) => entry.type === type && entry.status === "True")
  const state = holds("Finished")
    ? "Finished"
    : holds("Admitted")
      ? "Admitted"
      : holds("QuotaReserved")
        ? "Quota reserved"
        : holds("Evicted")
          ? "Evicted"
          : "Pending"
  return {
    name,
    jobUid: text(record(record(metadata).labels)[KUEUE_JOB_UID]),
    localQueue: text(record(spec).queueName),
    clusterQueue: text(record(record(status).admission).clusterQueue),
    state,
    queued: state === "Pending" || state === "Evicted",
    conditions,
  }
}

// The Workload for a Job. If recreation left several, takes an unfinished one.
export function currentWorkload(
  rows: readonly ResourceRow[],
): KueueWorkload | null {
  const workloads = rows.map(kueueWorkloadOf)
  return (
    workloads.find(({ state }) => state !== "Finished") ?? workloads[0] ?? null
  )
}

// The number the queue position API returns. Beyond this is unknown.
const PENDING_LIMIT = 1000

// The position sentence ("3 in team-a"). pending is the Workloads waiting in the LocalQueue, and
// position counts from 0.
export function positionText(
  { name, localQueue }: KueueWorkload,
  pending: readonly { name: string; position: number }[],
): string {
  const own = pending.find((entry) => entry.name === name)
  if (own) return `${own.position + 1} in ${localQueue}`
  return pending.length >= PENDING_LIMIT
    ? `Not among the first ${PENDING_LIMIT.toLocaleString("en-US")} pending workloads`
    : "Not in the pending list"
}
