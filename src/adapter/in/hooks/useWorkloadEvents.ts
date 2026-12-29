import { useMemo } from "react"
import { settleLimited } from "@/adapter/in/hooks/read-scoped"
import type { DetailContext } from "@/adapter/in/hooks/useDetailSections"
import { useRead } from "@/adapter/in/hooks/useRead"
import { errorMessage } from "@/domain/error-text"
import { podQueryOf, uidOf } from "@/domain/overview"
import { controllerOf } from "@/domain/owners"
import {
  EVENT_KIND,
  POD_KIND,
  REPLICA_SET_KIND,
  type ResourceKind,
  type ResourceRef,
  type ResourceTable,
} from "@/domain/resource"
import { fieldSelector } from "@/domain/search-query"
import {
  cappedEventsNote,
  cappedObjectsNote,
  conditionRows,
  EVENT_FIELDS,
  type EventSubject,
  eventQueries,
  eventRows,
  hasOwnedEvents,
  JOB_KIND,
  lastExitRows,
  OWNED_FIELDS,
  OWNED_POD_FIELDS,
  sortTimeline,
  unreadEventsNote,
  unreadOwnersNote,
  unreadPodsNote,
} from "@/domain/workload-events"
import type { ClusterApi, ReadOutcome } from "@/port/cluster-api"

// The number of event requests sent at once.
const EVENT_CONCURRENCY = 4
// The limit on the number of Jobs used to filter a CronJob's Pods by the job-name label. If more,
// read the whole namespace and select by uid.
export const JOB_SELECTOR_LIMIT = 50

// The value of a workload's Events tab. Mixes the events of itself and its current descendants with
// the last termination and Condition lines.
// It does not re-read on a timer. It reads when the tab is opened and on Refresh. null for kinds
// that do not apply.
export function useWorkloadEvents({
  api,
  connectionId,
  target,
  object,
  tab,
  visible,
  reconnects,
  brief,
}: DetailContext) {
  const offered = hasOwnedEvents(target.kind)
  const uid = uidOf(object)
  const read = useRead(
    offered && uid && tab === "events"
      ? () => readWorkloadEvents(api, connectionId, target, object, brief)
      : null,
    {
      key: `${connectionId}/${uid}`,
      every: "open",
      active: visible,
      reloads: reconnects,
    },
  )
  const value = read.value
  const failed = read.error !== ""
  // Its own Conditions are built from the body the screen holds (catching up with a body re-read by
  // Refresh).
  // When nothing else could be read, show them alongside the reason.
  const rows = useMemo(() => {
    if (!value && !failed) return null
    const own = conditionRows(
      {
        group: target.kind.group,
        kind: target.kind.kind,
        namespace: target.namespace,
        name: target.name,
        uid,
      },
      object,
      false,
      value?.readAt ?? Date.now(),
    )
    if (!value && own.length === 0) return null
    return sortTimeline([...(value?.rows ?? []), ...own])
  }, [value, failed, object, target, uid])
  if (!offered) return null
  return {
    rows,
    notes: value?.notes ?? [],
    selfNotes: value?.selfNotes ?? [],
    unmatched: value?.unmatched ?? { self: 0, owned: 0 },
    error: brief(read.error),
    readAt: read.readAt,
    refresh: read.refresh,
  }
}

export type WorkloadEventsSection = NonNullable<
  ReturnType<typeof useWorkloadEvents>
>

// Reads the descendants to decide uids, then reads events. podFields are the fields to keep on
// descendant Pods (must include OWNED_POD_FIELDS).
// The returned pods are the descendant Pods read, or null if unreadable. Even when returning
// refused because events cannot be read, notes and pods are returned.
export async function readWorkloadEvents(
  api: Pick<ClusterApi, "readObjects">,
  connectionId: string,
  target: ResourceRef,
  object: unknown,
  brief: (reason: string) => string,
  podFields = OWNED_POD_FIELDS,
) {
  const { kind, name } = target
  const namespace = target.namespace ?? undefined
  const uid = uidOf(object)
  const self: EventSubject = {
    group: kind.group,
    kind: kind.kind,
    namespace: target.namespace,
    name,
    uid,
  }
  const owned: EventSubject[] = []
  // The latest time among the requests that could be read.
  let readAt = 0
  // Notices about descendants.
  const notes: string[] = []

  // Reads what owners manage and adds it to the descendants. null if unreadable.
  const readOwned = async (
    resource: ResourceKind,
    labelSelector: string | undefined,
    fields: readonly string[],
    owners: ReadonlySet<string>,
    unread: (reason: string) => string,
  ) => {
    const outcome = await api.readObjects(connectionId, resource, {
      namespace,
      labelSelector,
      fields,
    })
    if (outcome.kind === "refused") {
      notes.push(unread(brief(outcome.error)))
      return null
    }
    readAt = Math.max(readAt, outcome.readAt)
    if (outcome.table.truncated)
      notes.push(cappedObjectsNote(`${resource.kind}s`))
    const found = outcome.table.rows
      .filter((row) => owners.has(controllerOf(row.object)?.uid ?? ""))
      .map((row) => ({
        group: resource.group,
        kind: resource.kind,
        namespace: target.namespace,
        name: row.name,
        uid: uidOf(row.object),
        object: row.object,
      }))
    owned.push(...found)
    return found
  }

  // Labels are used only to narrow the range read. Whether something is a descendant is decided by
  // the owner's uid.
  let podSelector = podQueryOf(object)?.labels
  let owners: readonly EventSubject[] = [self]
  let ownersUnread = false
  const middle =
    kind.kind === "Deployment"
      ? REPLICA_SET_KIND
      : kind.kind === "CronJob"
        ? JOB_KIND
        : null
  if (middle) {
    const found = await readOwned(
      middle,
      podSelector,
      OWNED_FIELDS,
      new Set([uid]),
      (reason) => unreadOwnersNote(`${middle.kind}s`, reason),
    )
    owners = found ?? []
    ownersUnread = found === null
    if (middle === JOB_KIND)
      podSelector =
        owners.length <= JOB_SELECTOR_LIMIT
          ? `job-name in (${owners.map((job) => job.name).join(",")})`
          : undefined
  }
  // Do not read for a CronJob with no descendant Job (job-name in () is rejected by the API
  // server).
  const found =
    owners.length > 0
      ? await readOwned(
          POD_KIND,
          podSelector,
          podFields,
          new Set(owners.map((owner) => owner.uid)),
          unreadPodsNote,
        )
      : []
  // If the intermediate ReplicaSet or Job cannot be read, it is unknown, not that there are no
  // Pods.
  const pods = found && !ownersUnread ? found.map((pod) => pod.object) : null

  const subjects = [self, ...owned]
  // The first is itself (the first of subjects, and never the same kind as a descendant).
  const queries = eventQueries(subjects)
  const results = await settleLimited(
    queries.map(
      (query) => () =>
        api.readObjects(connectionId, EVENT_KIND, {
          namespace,
          fieldSelector: [
            fieldSelector("involvedObject.kind", query.kind),
            ...(query.name === null
              ? []
              : [fieldSelector("involvedObject.name", query.name)]),
          ].join(","),
          fields: EVENT_FIELDS,
        }),
    ),
    () => false,
    EVENT_CONCURRENCY,
  )
  const tables: ResourceTable[] = []
  const unread = new Map<string, string>()
  const capped = new Set<string>()
  results.forEach((result, at) => {
    const { kind: queried } = queries[at]
    if (result.status === "rejected")
      unread.set(queried, errorMessage(result.reason))
    else if (result.value.kind === "refused")
      unread.set(queried, result.value.error)
    else {
      tables.push(result.value.table)
      readAt = Math.max(readAt, result.value.readAt)
      if (result.value.table.truncated) capped.add(queried)
    }
  })
  // Notices about itself are shown even when descendants are not included.
  const selfNotes: string[] = []
  const noteFor = (queried: string) =>
    queried === kind.kind ? selfNotes : notes
  for (const [queried, reason] of unread)
    noteFor(queried).push(unreadEventsNote(queried, brief(reason)))
  for (const queried of capped) noteFor(queried).push(cappedEventsNote(queried))

  const { rows, unmatched } = eventRows(subjects, tables, readAt)
  for (const subject of owned) {
    rows.push(...conditionRows(subject, subject.object, true, readAt))
    if (subject.kind === "Pod") rows.push(...lastExitRows(subject, readAt))
  }
  // If no event at all could be read and no line can be shown, return it as a failure (the table
  // read before remains).
  const own = results[0]
  if (tables.length === 0 && rows.length === 0) {
    const found = { notes, selfNotes, pods }
    // A failure before sending. Retrying does not help (the same as when useRead receives an
    // exception).
    if (own.status === "rejected")
      return {
        kind: "refused" as const,
        code: null,
        error: errorMessage(own.reason),
        retryable: false,
        ...found,
      }
    if (own.value.kind === "refused") return { ...own.value, ...found }
  }
  const outcome = {
    kind: "read" as const,
    readAt,
    rows,
    notes,
    selfNotes,
    unmatched,
    pods,
  }
  return outcome satisfies ReadOutcome<object>
}
