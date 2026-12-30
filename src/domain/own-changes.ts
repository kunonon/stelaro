// How to decide where changes sent from this app appear as dividers at their time position in logs.
import type { Purpose } from "@/domain/change"
import type { PodLogLine } from "@/domain/log"
import { type EventWindow, lineTime } from "@/domain/log-events"
import type { LogSource } from "@/domain/log-sources"
import {
  changeUncertain,
  type Operation,
  type RequestInfo,
} from "@/domain/operation"

export interface OwnChange {
  // ID of the Operation Log record.
  id: number
  connectionId: string
  // When the change was made. UTC, in the same form as log lines.
  time: string
  localClock: boolean
  // "Saved", "Deleted" and so on.
  verb: string
  request: RequestInfo & { name: string }
  uncertain: boolean
}

// Changes to show. Creation and commands in containers are not shown.
const VERBS: Partial<Record<Purpose, string>> = {
  save: "Saved",
  patch: "Changed",
  evict: "Evicted",
  delete: "Deleted",
  kill: "Killed",
}

// Extracts from the records, oldest first, what this app changed (or may have changed). Rejected
// ones changed nothing and are excluded. The time is that of the API server response. Without a
// response, the clock offset is derived from the previous response of the same connection and the
// send time is corrected.
export function ownChangesOf(operations: readonly Operation[]): OwnChange[] {
  const changes: OwnChange[] = []
  // Per connection, the offset from the API server clock (milliseconds).
  const offsets = new Map<string, number>()
  for (const operation of operations) {
    const { connectionId, request, purpose, status, answeredAt, startedAt } =
      operation
    if (connectionId === null) continue
    if (answeredAt !== null) offsets.set(connectionId, answeredAt - startedAt)
    const verb = purpose && VERBS[purpose]
    if (!verb || request === null || request.name === null) continue
    const uncertain = changeUncertain(operation)
    if (!uncertain && (status === null || status >= 300)) continue
    const offset = offsets.get(connectionId)
    const at = answeredAt ?? startedAt + (offset ?? 0)
    const time = lineTime(new Date(at).toISOString())
    if (time === null) continue
    changes.push({
      id: operation.id,
      connectionId,
      time,
      localClock: answeredAt === null && offset === undefined,
      verb: request.subresource === "scale" ? "Scaled" : verb,
      request: { ...request, name: request.name },
      uncertain,
    })
  }
  return changes
}

// The targets changes apply to. Not decided by name prefix.
export interface OwnSubject {
  group: string
  // Plural form.
  resource: string
  // "Deployment web". Empty for the opened resource itself.
  label: string
  namespace: string | null
  name: string
}

export interface ChangeLine extends PodLogLine {
  key: number
}

// The key of divider lines. Avoids colliding with arriving log lines (0 and up) and event lines
// (decreasing from -1).
const keyOf = (id: number) => -1e9 - id

// Returns the divider lines to show, oldest first. subjects are the opened resource, its owners and
// workloads followed together, filtered by the whole range read. Pod deletions are filtered to Pods
// among the sources of the lines read, by each Pod's range.
export function ownChangeLines(
  changes: readonly OwnChange[],
  {
    connectionId,
    subjects,
    sources,
    windowOf,
    group,
  }: {
    connectionId: string
    subjects: readonly OwnSubject[]
    sources: readonly LogSource[]
    windowOf: (source: LogSource) => EventWindow | null
    // The log group of the opened resource (LogGroup.key).
    group: string
  },
): ChangeLine[] {
  const windows = sources.flatMap((source) => {
    const window = windowOf(source)
    return window ? [{ source, window }] : []
  })
  const inside = (time: string, { from, to }: EventWindow) =>
    (from === null || time >= from) && (to === null || time <= to)
  return changes.flatMap((change) => {
    const { request, time, id, verb, uncertain, localClock } = change
    if (change.connectionId !== connectionId) return []
    const subject = subjects.find(
      ({ group, resource, namespace, name }) =>
        group === request.group &&
        resource === request.resource &&
        namespace === request.namespace &&
        name === request.name,
    )
    const isPod = request.group === "" && request.resource === "pods"
    const own = windows.filter(
      ({ source }) =>
        isPod &&
        source.namespace === request.namespace &&
        source.pod === request.name,
    )
    if (!subject && own.length === 0) return []
    if (
      !(own.length > 0 ? own : windows).some(({ window }) =>
        inside(time, window),
      )
    )
      return []
    const label = subject ? subject.label : `Pod ${request.name}`
    return [
      {
        key: keyOf(id),
        source: {
          group,
          namespace: request.namespace ?? "",
          pod: own.length > 0 ? request.name : "",
          uid: "",
          container: "",
        },
        time,
        text: "",
        divider: {
          kind: "change" as const,
          what: label ? `${verb} ${label}` : verb,
          uncertain,
          localClock,
          operation: id,
        },
      },
    ]
  })
}
