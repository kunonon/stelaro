import { LIST_LIMIT } from "@/domain/resource"

// Text that conveys the range that was read and that something is missing. Build it with these
// functions instead of writing it per screen. what is a plural noun placed mid-sentence ("pods",
// "HorizontalPodAutoscalers"), and reason is the errorMessage text (its first letter stays
// lowercase). clock is the display of the read time. It depends on the machine's time zone, so the
// UI formats it and passes it in.

// How many names to list. The rest are given as a count.
const SHOWN_NAMES = 3

// When it has never been read successfully.
export const unreadNote = (what: string, reason: string) =>
  `Could not read ${what}: ${reason}`

// When a refresh fails while the previously read values are still shown. Uses the same word order
// as the detail pane notice (App.tsx).
export const staleNote = (reason: string, clock: string) =>
  `Showing what was read at ${clock}. Could not refresh: ${reason}`

// When cut off at the item limit (ResourceTable.truncated).
export const cappedNote = (what: string, count = LIST_LIMIT) =>
  `Only the first ${count.toLocaleString("en-US")} ${what} were read. Some ${what} are not shown.`

// When only some namespaces were read. names has at least one.
export function namespacesNote(what: string, names: readonly string[]) {
  const shown = names.slice(0, SHOWN_NAMES).join(", ")
  const rest = names.length - SHOWN_NAMES
  return names.length === 1
    ? `Only ${what} in namespace ${shown} were read.`
    : `Only ${what} in these namespaces were read: ${shown}${rest > 0 ? ` and ${rest.toLocaleString("en-US")} more` : ""}.`
}

// Guidance when reading all namespaces is rejected. The list, the all-kinds search and the map use
// the same text.
export const singleNamespaceHint =
  "You may still have access to a single namespace."

// Text added when a request is rejected for lack of permission. The list, the all-kinds search and
// the map use the same text.
export const NOT_RETRIED =
  "Not retried automatically. Use Refresh to try again."

// Kinds that cannot be read for lack of permission and are not re-read until asked.
export const notAllowedNote = (what: readonly string[]) =>
  `Not allowed to list ${what.join(", ")}. ${NOT_RETRIED}`

// The time of the read.
export const asOfNote = (clock: string) => `As of ${clock}`

// The result of reading a list. If items is null, it has not been read yet or could not be read
// (the reason is in error).
export interface Listed {
  items: readonly unknown[] | null
  error: string
  // Whether it was cut off at the item limit. A cut-off list supports neither "none" nor "all".
  truncated: boolean
}

// Text for a list that could not be read or was cut off at the limit. Empty if everything was read.
export const listedNote = (what: string, { error, truncated }: Listed) =>
  error ? unreadNote(what, error) : truncated ? cappedNote(what) : ""
