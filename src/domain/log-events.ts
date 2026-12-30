// Pod events interleaved in logs. Which to show, and how the ordering time is decided.
import { cellText } from "@/domain/columns"
import { record, text } from "@/domain/json"
import type { PodLogLine } from "@/domain/log"
import type { LogSource } from "@/domain/log-sources"
import type { ResourceTable } from "@/domain/resource"
import { eventTimeOf } from "@/domain/workload-events"

// The range of times that may be shown. Both ends are inclusive; null means no limit.
export interface EventWindow {
  from: string | null
  to: string | null
}

// Puts a time into the same form as log lines (UTC with 9 digits of fractional seconds). Null if
// unreadable. The API server returns event times in UTC (Z).
export function lineTime(time: string): string | null {
  const parts = /^(\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d)(?:\.(\d+))?Z$/.exec(time)
  return parts
    ? `${parts[1]}.${(parts[2] ?? "").slice(0, 9).padEnd(9, "0")}Z`
    : null
}

// The API server combines repeats into one event. Only one line is shown at the last occurrence
// time, with the count. windowOf is the range in which events of that Pod are shown, or null if not
// shown.
export function logEventLines(
  table: ResourceTable,
  sources: ReadonlyMap<string, LogSource>,
  windowOf: (source: LogSource) => EventWindow | null,
): (PodLogLine & { id: string })[] {
  return table.rows
    .flatMap((row) => {
      const event = record(row.object)
      const source = sources.get(text(record(event.involvedObject).uid))
      const time = lineTime(eventTimeOf(event))
      if (!source || time === null) return []
      const window = windowOf(source)
      if (
        !window ||
        (window.from !== null && time < window.from) ||
        (window.to !== null && time > window.to)
      )
        return []
      const count = Number(record(event.series).count ?? event.count) || 1
      return [
        {
          // The time of an event that recurs advances. It is treated not as the same line moving
          // but as the previous line disappearing and a new one appearing (so that the line used as
          // the reading position anchor does not move to the end).
          id: `${row.key} ${time}`,
          source: { ...source, container: "" },
          time,
          text: "",
          divider: {
            kind: "event" as const,
            type: cellText(table, row, "Type"),
            reason: text(event.reason),
            message: text(event.message).trim().replace(/\s+/g, " "),
            count,
          },
        },
      ]
    })
    .sort((a, b) => a.time.localeCompare(b.time))
}
