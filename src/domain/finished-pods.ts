import type { BulkItem } from "@/domain/bulk-change"
import { list, record, text } from "@/domain/json"
import { controllerOf } from "@/domain/owners"
import { isFinishedPod } from "@/domain/pod-removal"
import type { Listed } from "@/domain/read-note"
import { isFinished } from "@/domain/references"
import { POD_KIND } from "@/domain/resource"

// Cleans up finished Pods (phase Succeeded or Failed), grouped by reason and owner.

// Excludes unfinished phases. The Status text (such as Error) also appears on running Pods, so it
// is not used.
export const FINISHED_PODS =
  "status.phase!=Running,status.phase!=Pending,status.phase!=Unknown"

export const FINISHED_POD_FIELDS: readonly string[] = [
  "metadata/uid",
  "metadata/name",
  "metadata/namespace",
  "metadata/ownerReferences",
  "metadata/deletionTimestamp",
  "status/phase",
  "status/reason",
  "status/containerStatuses/state/terminated/reason",
  "status/containerStatuses/state/terminated/finishedAt",
  "status/initContainerStatuses/state/terminated/reason",
  "status/initContainerStatuses/state/terminated/finishedAt",
  "status/conditions/type",
  "status/conditions/lastTransitionTime",
]
export const FINISHED_JOB_FIELDS: readonly string[] = [
  "metadata/uid",
  "status/conditions",
]

// Only those finished before this are selected initially.
export const RECENT_MS = 60 * 60_000

export interface FinishedGroup {
  key: string
  // The reason it finished (Evicted, OOMKilled, Completed).
  reason: string
  // "Job load". Null if there is no owner.
  owner: string | null
  namespace: string
  // The reason it is not selected initially. Null if it is selected.
  held: string | null
  items: BulkItem[]
}

const terminatedOf = (pod: unknown) => {
  const { containerStatuses, initContainerStatuses } = record(
    record(pod).status,
  )
  return [...list(initContainerStatuses), ...list(containerStatuses)].map(
    (status) => record(record(record(status).state).terminated),
  )
}

function reasonOf(pod: unknown): string {
  const { phase, reason } = record(record(pod).status)
  if (text(reason)) return text(reason)
  if (phase === "Succeeded") return "Completed"
  return (
    terminatedOf(pod)
      .map(({ reason }) => text(reason))
      .find((reason) => reason !== "" && reason !== "Completed") ?? "Failed"
  )
}

// The finish time (milliseconds). An evicted Pod may have no container records, so the time a
// condition last changed fills in. Null if neither exists.
export function finishedAt(pod: unknown): number | null {
  const latest = (values: unknown[]) => {
    const times = values
      .map((value) => Date.parse(text(value)))
      .filter((time) => !Number.isNaN(time))
    return times.length > 0 ? Math.max(...times) : null
  }
  return (
    latest(terminatedOf(pod).map(({ finishedAt }) => finishedAt)) ??
    latest(
      list(record(record(pod).status).conditions).map(
        (condition) => record(condition).lastTransitionTime,
      ),
    )
  )
}

// A Job's Pods are used for its failure counting and investigation until the Job finishes.
function jobHold(pod: unknown, jobs: Listed): string | null {
  const owner = controllerOf(pod)
  if (owner?.group !== "batch" || owner.kind !== "Job") return null
  const job = jobs.items?.find(
    (job) => record(record(job).metadata).uid === owner.uid,
  )
  if (job !== undefined)
    return isFinished({ ...record(job), kind: "Job" })
      ? null
      : "The job has not finished"
  // If fully read, a missing Job is already gone.
  return jobs.items === null || jobs.truncated
    ? "Could not check whether the job has finished"
    : null
}

function heldReason(pod: unknown, jobs: Listed, now: number): string | null {
  const job = jobHold(pod, jobs)
  if (job) return job
  const at = finishedAt(pod)
  return at === null
    ? "The time it finished is not recorded"
    : now - at < RECENT_MS
      ? "Finished within the last hour"
      : null
}

export const hasJobPods = (pods: readonly unknown[]): boolean =>
  pods.some((pod) => {
    const owner = controllerOf(pod)
    return owner?.group === "batch" && owner.kind === "Job"
  })

// Groups Pods with the same reason, owner and reason for not being selected initially. Sorted by
// size, largest first, with initially selected groups first.
export function finishedGroups(
  pods: readonly unknown[],
  jobs: Listed,
  now: number,
): FinishedGroup[] {
  const groups = new Map<string, FinishedGroup>()
  for (const pod of pods) {
    const { uid, name, namespace, deletionTimestamp } = record(
      record(pod).metadata,
    )
    // They are read with a filter, but since they are deletion targets, they are also checked
    // locally.
    if (!isFinishedPod(pod) || !text(uid) || text(deletionTimestamp)) continue
    const reason = reasonOf(pod)
    const controller = controllerOf(pod)
    const owner = controller && `${controller.kind} ${controller.name}`
    const held = heldReason(pod, jobs, now)
    const key = JSON.stringify([
      reason,
      // The owner of static Pods (a Node) spans multiple namespaces.
      text(namespace),
      controller?.uid,
      held,
    ])
    const group = groups.get(key) ?? {
      key,
      reason,
      owner,
      namespace: text(namespace),
      held,
      items: [],
    }
    group.items.push({
      kind: POD_KIND,
      namespace: text(namespace),
      name: text(name),
      uid: text(uid),
    })
    groups.set(key, group)
  }
  return [...groups.values()].sort(
    (a, b) =>
      Number(a.held !== null) - Number(b.held !== null) ||
      b.items.length - a.items.length ||
      a.key.localeCompare(b.key),
  )
}
