import type { LogTime, SavedLogView } from "@/domain/settings"

// The log display choices. Only the SavedLogView part is kept in settings.
export type LogViewOptions = SavedLogView & {
  // Auto scroll to the end. Even when on, it does not pull to the end while the user is reading
  // back.
  autoScroll: boolean
  // Whether to interleave Pod events between lines. While on they are read every 10 seconds, so it
  // is always off on open.
  events: boolean
  // Whether to interleave changes made from this app between lines. Omitted is the same as true (it
  // adds no requests, so it is shown from the start).
  ownChanges?: boolean
}

// How logs are read: latest follows from the tail, from reads once from a time onward, previous is
// the previous run
export type LogReading = "latest" | "from" | "previous"

export const LOG_TIME_LABELS: Record<LogTime, string> = {
  off: "Off",
  local: "Local",
  utc: "UTC",
}

// The log search. Kept only while the detail pane is open and not saved to the settings file.
export interface LogSearch {
  // The text in the search box. The syntax is "log" in domain/search-query.ts.
  text: string
  // Whether to show only matching lines and restart dividers
  onlyMatching: boolean
}

export const NO_LOG_SEARCH: LogSearch = { text: "", onlyMatching: false }
