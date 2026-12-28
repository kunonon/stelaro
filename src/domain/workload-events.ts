import { cellText } from "@/domain/columns"
import { formatElapsed } from "@/domain/format"
import { isRecord, list, record, text } from "@/domain/json"
import {
  apiGroupOf,
  LIST_LIMIT,
  type RelatedRef,
  type ResourceKind,
  type ResourceTable,
} from "@/domain/resource"

export const JOB_KIND: ResourceKind = {
  group: "batch",
  version: "v1",
  plural: "jobs",
  kind: "Job",
  namespaced: true,
  label: "Jobs",
}

// Kinds whose Events tab also shows child events.
export const hasOwnedEvents = ({ group, kind }: ResourceKind): boolean =>
  (group === "apps" &&
    ["Deployment", "StatefulSet", "DaemonSet", "ReplicaSet"].includes(kind)) ||
  (group === "batch" && ["Job", "CronJob"].includes(kind))

// Fields for reading child ReplicaSets and Jobs and child Pods. Owner uid and the status behind the
// "Why this … is not ready" rows.
export const OWNED_FIELDS: readonly string[] = [
  "metadata/uid",
  "metadata/name",
  "metadata/ownerReferences",
  "status/conditions",
]
export const OWNED_POD_FIELDS: readonly string[] = [
  ...OWNED_FIELDS,
  "status/containerStatuses",
  "status/initContainerStatuses",
  "status/ephemeralContainerStatuses",
]
export const EVENT_FIELDS: readonly string[] = [
  "involvedObject",
  "reason",
  "message",
  "count",
  "series",
  "lastTimestamp",
  "firstTimestamp",
  "eventTime",
]

// If children of a kind number this or fewer, read events one by one; otherwise read by kind.
const PER_OBJECT_LIMIT = 10

export interface EventSubject {
  group: string
  kind: string
  namespace: string | null
  name: string
  uid: string
  // The source of status reading. The object's own uses the body the screen has, so not held.
  object?: unknown
}

export interface TimelineRow {
  key: string
  // Time (UNIX milliseconds). null if unknown.
  at: number | null
  lastSeen: string
  // "Normal", "Warning", "Last exit", "Condition"
  type: string
  reason: string
  object: string
  // The child opened on press. null for the object's own row.
  target: RelatedRef | null
  // Whether it is a child row.
  owned: boolean
  message: string
  // Number of occurrences. Omitted if once.
  count?: number
}

// Last occurrence. Same order in which the API server builds the Last Seen text.
export function eventTimeOf(event: unknown): string {
  const value = record(event)
  return (
    text(record(value.series).lastObservedTime) ||
    text(value.lastTimestamp) ||
    text(value.firstTimestamp) ||
    text(value.eventTime)
  )
}

// Number of occurrences. 1 if unknown.
export function eventCountOf(event: unknown): number {
  const value = record(event)
  return Number(record(value.series).count ?? value.count) || 1
}

export function parseTime(value: string): number | null {
  const at = Date.parse(value)
  return Number.isNaN(at) ? null : at
}

export const ageAt = (now: number, at: number | null): string =>
  at === null ? "" : formatElapsed(now - at)

const objectLabel = (kind: string, name: string) =>
  `${kind.toLowerCase()}/${name}`

const nameKey = (group: string, kind: string, name: string) =>
  `${group}/${kind}/${name}`

// The set of fieldSelectors for reading events. The object itself and kinds with 10 or fewer are
// read one by one, by name; larger kinds by kind. Filtered by name, not uid, to count events with
// the same name but a different (or no) uid. Shown rows are decided by uid.
export function eventQueries(
  subjects: readonly EventSubject[],
): { kind: string; name: string | null }[] {
  const names = new Map<string, string[]>()
  for (const { kind, name } of subjects) {
    names.set(kind, [...(names.get(kind) ?? []), name])
  }
  return [...names].flatMap<{ kind: string; name: string | null }>(
    ([kind, found]) =>
      found.length > PER_OBJECT_LIMIT
        ? [{ kind, name: null }]
        : found.map((name) => ({ kind, name })),
  )
}

// Takes from the event table only rows with matching uid. Those with the same name but a different
// or no uid are only counted. self is the first of subjects.
export function eventRows(
  subjects: readonly EventSubject[],
  tables: readonly ResourceTable[],
  now: number,
): {
  rows: TimelineRow[]
  unmatched: { self: number; owned: number }
} {
  const self = subjects[0]
  const byUid = new Map(subjects.map((subject) => [subject.uid, subject]))
  const named = new Map(
    subjects.map((subject) => [
      nameKey(subject.group, subject.kind, subject.name),
      subject,
    ]),
  )
  const rows: TimelineRow[] = []
  const unmatched = { self: 0, owned: 0 }
  for (const table of tables) {
    for (const row of table.rows) {
      const event = record(row.object)
      const involved = record(event.involvedObject)
      const uid = text(involved.uid)
      const subject = uid ? byUid.get(uid) : undefined
      if (!subject) {
        const same = named.get(
          nameKey(
            apiGroupOf(text(involved.apiVersion)),
            text(involved.kind),
            text(involved.name),
          ),
        )
        if (same) unmatched[same === self ? "self" : "owned"] += 1
        continue
      }
      const at = parseTime(eventTimeOf(event))
      const count = eventCountOf(event)
      rows.push({
        key: `event/${row.key}`,
        at,
        lastSeen: cellText(table, row, "Last Seen") || ageAt(now, at),
        type: cellText(table, row, "Type"),
        reason: cellText(table, row, "Reason"),
        object:
          cellText(table, row, "Object") ||
          objectLabel(subject.kind, subject.name),
        target: subject === self ? null : targetOf(subject),
        owned: subject !== self,
        message: cellText(table, row, "Message"),
        ...(count > 1 ? { count } : {}),
      })
    }
  }
  return { rows, unmatched }
}

const targetOf = ({
  group,
  kind,
  namespace,
  name,
  uid,
}: EventSubject): RelatedRef => ({
  group,
  kind,
  namespace,
  name,
  uid,
  listed: true,
})

// The last change of each Condition. Those changed at the same time on the same object are combined
// into one row (a Pod has about 5, which would bury rows). Listing names in the combined row's
// Reason would push the adjacent Object column out of the pane, so show a number and put names in
// Message.
export function conditionRows(
  subject: EventSubject,
  object: unknown,
  owned: boolean,
  now: number,
): TimelineRow[] {
  const byTime = new Map<number, Record<string, unknown>[]>()
  for (const condition of list(record(record(object).status).conditions).filter(
    isRecord,
  )) {
    const at = parseTime(text(condition.lastTransitionTime))
    if (at !== null) byTime.set(at, [...(byTime.get(at) ?? []), condition])
  }
  // Write non-True ones first.
  const isTrue = (condition: Record<string, unknown>) =>
    Number(condition.status === "True")
  return [...byTime].map(([at, conditions]) => ({
    key: `condition/${subject.uid}/${at}`,
    at,
    lastSeen: ageAt(now, at),
    type: "Condition",
    reason:
      conditions.length === 1
        ? text(conditions[0].type)
        : `${conditions.length} conditions`,
    object: objectLabel(subject.kind, subject.name),
    target: owned ? targetOf(subject) : null,
    owned,
    message: [...conditions]
      .sort((a, b) => isTrue(a) - isTrue(b))
      .map((condition) => {
        const why = [text(condition.reason), text(condition.message)]
          .filter(Boolean)
          .join(": ")
        const state = `${text(condition.type)} is ${text(condition.status)}`
        return why ? `${state} (${why})` : state
      })
      .join("; "),
  }))
}

// A container's last termination (lastState.terminated). Only one per container remains.
export function lastExitRows(pod: EventSubject, now: number): TimelineRow[] {
  const status = record(record(pod.object).status)
  return [
    ...list(status.initContainerStatuses),
    ...list(status.containerStatuses),
    ...list(status.ephemeralContainerStatuses),
  ]
    .filter(isRecord)
    .flatMap((container) => {
      const exit = record(container.lastState).terminated
      if (!isRecord(exit)) return []
      const at = parseTime(text(exit.finishedAt))
      const code = typeof exit.exitCode === "number" ? exit.exitCode : "?"
      const signal =
        typeof exit.signal === "number" && exit.signal !== 0
          ? `, signal ${exit.signal}`
          : ""
      const why = text(exit.message).trim()
      return [
        {
          key: `exit/${pod.uid}/${text(container.name)}`,
          at,
          lastSeen: ageAt(now, at),
          type: "Last exit",
          reason: text(exit.reason),
          object: objectLabel(pod.kind, pod.name),
          target: targetOf(pod),
          owned: true,
          message: `Container ${text(container.name)} exited with code ${code}${signal}${why ? `: ${why}` : ""}`,
        },
      ]
    })
}

// Sorts oldest first, newest at the end. Ones without time are first.
export const sortTimeline = (rows: readonly TimelineRow[]): TimelineRow[] =>
  [...rows].sort((a, b) => (a.at ?? 0) - (b.at ?? 0))

const LIMIT = LIST_LIMIT.toLocaleString("en-US")

// Text for unreadable and cut off at the limit. plural is "ReplicaSets" or "Jobs".
export const unreadOwnersNote = (plural: string, reason: string) =>
  `Couldn't read ${plural}, so events from ${plural} and Pods are missing: ${reason}`
export const unreadPodsNote = (reason: string) =>
  `Couldn't read Pods, so their events are missing: ${reason}`
export const unreadEventsNote = (kind: string, reason: string) =>
  `Couldn't read all ${kind} events: ${reason.replace(/\.$/, "")}. Some events may be missing.`
export const cappedObjectsNote = (plural: string) =>
  `Only the first ${LIMIT} ${plural} were read. Events from other ${plural} may be missing.`
export const cappedEventsNote = (kind: string) =>
  `Only the first ${LIMIT} ${kind} events in this namespace were read. Some events may be missing.`

// Notice for events not shown. Says neither vanished nor not found. owned says whether children
// were counted too.
export function unmatchedNote(count: number, owned: boolean): string | null {
  if (count === 0) return null
  const named = owned ? "one of these objects" : "this resource"
  return count === 1
    ? `1 event names ${named} but carries a different UID or none, so it is not listed.`
    : `${count.toLocaleString("en-US")} events name ${named} but carry a different UID or none, so they are not listed.`
}

export const LAST_CHANGE_NOTE =
  "Last exit and Condition rows show only each container's previous exit and each condition's last change."
