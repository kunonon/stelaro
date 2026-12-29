import type { DetailContext } from "@/adapter/in/hooks/useDetailSections"
import { eventSelector } from "@/adapter/in/hooks/useResourceDetail"
import { readWorkloadEvents } from "@/adapter/in/hooks/useWorkloadEvents"
import { errorMessage } from "@/domain/error-text"
import { type EventLine, eventLines } from "@/domain/event-lines"
import { uidOf } from "@/domain/overview"
import { EVENT_KIND } from "@/domain/resource"
import {
  EVENT_FIELDS,
  hasOwnedEvents,
  OWNED_POD_FIELDS,
  sortTimeline,
  unmatchedNote,
} from "@/domain/workload-events"

export interface EventsRead {
  events: EventLine[]
  // Texts about what could not be read and what was cut off at the limit
  notes: string[]
  // Owned Pods. null if unreadable or for kinds whose owned resources are not read.
  pods: unknown[] | null
}

const same = (reason: string) => reason

// Reads events once, for a document handed to others. For the 6 workload kinds, also reads owned
// events and Pods.
// Failure to read is not an error; the reason is returned as text (to build a document from what
// could be read).
export async function readEvents(
  {
    api,
    connectionId,
    target,
  }: Pick<DetailContext, "api" | "connectionId" | "target">,
  object: unknown,
  podFields: readonly string[] = OWNED_POD_FIELDS,
): Promise<EventsRead> {
  const unread = (reason: string, notes: string[] = []): EventsRead => ({
    events: [],
    notes: [`Couldn't read events: ${reason}`, ...notes],
    pods: null,
  })
  try {
    if (hasOwnedEvents(target.kind)) {
      const read = await readWorkloadEvents(
        api,
        connectionId,
        target,
        object,
        same,
        podFields,
      )
      const { notes, selfNotes, pods } = read
      // Even if events cannot be read, the Pods that were read are returned
      if (read.kind === "refused") return { ...unread(read.error, notes), pods }
      const { rows, unmatched } = read
      const other = unmatchedNote(unmatched.self + unmatched.owned, true)
      return {
        events: sortTimeline(rows).map((row) => ({
          at: row.at,
          type: row.type,
          reason: row.reason,
          object: row.object,
          count: row.count ?? 1,
          message: row.message,
        })),
        notes: [...selfNotes, ...notes, ...(other ? [other] : [])],
        pods,
      }
    }
    const read = await api.readObjects(connectionId, EVENT_KIND, {
      namespace: target.namespace ?? undefined,
      fieldSelector: eventSelector(target, uidOf(object)),
      fields: EVENT_FIELDS,
    })
    if (read.kind === "refused") return unread(read.error)
    return {
      events: eventLines(read.table),
      notes: read.table.truncated
        ? [
            `Only the first ${read.table.rows.length.toLocaleString("en-US")} events were read. Some events may be missing.`,
          ]
        : [],
      pods: null,
    }
  } catch (cause) {
    return unread(errorMessage(cause))
  }
}
