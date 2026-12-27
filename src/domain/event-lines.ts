// Event lines written into documents handed to others (the summary and the investigation record).
import { cellText } from "@/domain/columns"
import { record, text } from "@/domain/json"
import type { ResourceTable } from "@/domain/resource"
import { eventCountOf, eventTimeOf, parseTime } from "@/domain/workload-events"

export interface EventLine {
  // When it last occurred (UNIX milliseconds). Null if unknown.
  at: number | null
  // Normal, Warning, Last exit
  type: string
  reason: string
  // The "pod/web-0" form.
  object: string
  // Number of occurrences. 1 if unknown.
  count: number
  message: string
}

// Turns the events table into lines ordered from the oldest last occurrence. Those without a time
// come first.
export function eventLines(table: ResourceTable): EventLine[] {
  return table.rows
    .map((row) => {
      const event = record(row.object)
      return {
        at: parseTime(eventTimeOf(event)),
        type: cellText(table, row, "Type"),
        reason: cellText(table, row, "Reason"),
        object: cellText(table, row, "Object"),
        count: eventCountOf(event),
        message: cellText(table, row, "Message"),
      }
    })
    .sort((a, b) => (a.at ?? 0) - (b.at ?? 0))
}

// The contents of events.txt in the investigation record. time is a time with a time zone.
export function eventsText(
  lines: readonly EventLine[],
  time: (at: number) => string,
): string {
  if (lines.length === 0) return "No events were returned.\n"
  return `${lines
    .map(({ at, type, reason, object, count, message }) =>
      [
        at === null ? "(no time)" : time(at),
        type,
        reason,
        object,
        count > 1 ? `x${count}` : "",
        text(message).replace(/\s*\n\s*/g, " "),
      ]
        .filter(Boolean)
        .join("  "),
    )
    .join("\n")}\n`
}
