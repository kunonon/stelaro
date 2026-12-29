import { clockTime } from "@/adapter/in/components/date-time"
import type { Note } from "@/adapter/in/components/NoteLines"
import type { FullSearch } from "@/adapter/in/hooks/useFullSearch"
import type {
  CappedKind,
  NamespaceGap,
  NamespaceScope,
  SearchFailure,
} from "@/domain/namespace-scope"
import { LIST_LIMIT } from "@/domain/resource"

// What to suggest when finishing the last condition would let it be passed to the API server and
// search beyond the limit
const FINISH = " Press Enter or add a space to search the rest."

const number = (value: number) => value.toLocaleString("en-US")

// Namespaces that could not be read in a list narrowed to several. what is the kind name.
export function gapsNote(
  what: string,
  gaps: readonly NamespaceGap[],
): Note | null {
  if (gaps.length === 0) return null
  const source = `Could not read ${what} in ${gaps
    .map(({ namespace, reason }) => `${namespace} (${reason})`)
    .join(", ")}.`
  return {
    id: "gaps",
    tone: "warning",
    text: `${source} Rows from the other namespaces are shown.`,
    source,
  }
}

// The notice for a list cut off at the count limit.
// cappedIn is the cut namespaces, set only when 2 or more were read. narrowed means it cannot be
// narrowed further by namespace.
// unfinished means the last condition is not finished yet.
export function limitNote(
  cappedIn: readonly string[],
  narrowed: boolean,
  action: Note["action"],
  unfinished = false,
): Note {
  const range =
    cappedIn.length === 0
      ? `Only the first ${number(LIST_LIMIT)} items were read.`
      : `Only the first ${number(LIST_LIMIT)} items were read in ${cappedIn.join(", ")}.`
  const next = unfinished
    ? FINISH
    : narrowed
      ? ""
      : " Narrow with namespace=… or label:key=value to read the rest."
  const source = `${range} Sorting and filtering cover those items only.`
  return {
    id: "limit",
    tone: "warning",
    text: `${source}${next}`,
    action,
    source,
  }
}

// The notice for kinds cut off at the count limit in an all-kinds search. scope is the search
// scope.
// A kind cut off on the cluster-wide URL while narrowed to 2 or more namespaces can be read on that
// namespace's URL if narrowed to 1.
export function searchLimitNote(
  capped: readonly CappedKind[],
  scope: NamespaceScope,
  unfinished = false,
): Note {
  const next = unfinished
    ? FINISH
    : scope.length === 0
      ? " Narrow the search with namespace=… or label:key=value to cover the rest."
      : scope.length > 1 && capped.some(({ namespace }) => !namespace)
        ? " Search one namespace at a time to cover more."
        : ""
  const source = `Only the first items of these kinds were searched: ${capped
    .map((kind) => `${failureName(kind)} (first ${number(LIST_LIMIT)})`)
    .join(", ")}.`
  return {
    id: "limit",
    tone: "warning",
    text: `${source}${next}`,
    source,
  }
}

// Progress and results while searching beyond the limit. It writes that everything was searched
// only when read to the end.
export function fullSearchNote(
  what: string,
  { state, read, found, reason, endedAt }: FullSearch,
  { start, stop }: { start: () => void; stop: () => void },
): Note {
  const again = { label: "Search all items", onSelect: start }
  const kept =
    found > LIST_LIMIT
      ? ` Only the first ${number(LIST_LIMIT)} of them are shown.`
      : ""
  const at = endedAt === null ? "" : ` at ${clockTime(endedAt)}`
  const partly = `${number(found)} found in the part that was read.${kept}`
  const manual = " Not refreshed automatically."
  switch (state) {
    case "reading": {
      const source = `Searching all ${what}: ${number(read)} read, ${number(found)} found so far.${kept}`
      return {
        id: "limit",
        tone: "warning",
        text: source,
        action: { label: "Stop", onSelect: stop },
        source,
      }
    }
    case "done": {
      const source = `Searched all ${number(read)} ${what}${at}, ${number(found)} found.${kept}`
      return {
        id: "limit",
        tone: "muted",
        text: `${source}${manual} Use Refresh to go back to the live list.`,
        source,
      }
    }
    case "stopped": {
      const source = `Stopped${at} after reading ${number(read)} ${what}, ${partly}`
      return {
        id: "limit",
        tone: "warning",
        text: `${source}${manual}`,
        action: again,
        source,
      }
    }
    case "failed": {
      const source = `Reading stopped${at} after ${number(read)} ${what}: ${reason}. ${partly}`
      return {
        id: "limit",
        tone: "failed",
        text: `${source}${manual}`,
        action: again,
        source,
      }
    }
  }
}

// The name of a kind that could not be read. If only one namespace is unreadable, its name is
// added.
export const failureName = ({
  kind,
  namespace,
}: Pick<SearchFailure, "kind" | "namespace">) =>
  namespace === undefined ? kind : `${kind} in ${namespace}`

// The time added to the name when showing previously read results that were kept
export const keptText = ({ keptFrom }: SearchFailure) =>
  keptFrom === undefined ? "" : `, showing results from ${clockTime(keptFrom)}`

// The notice for kinds an all-kinds search could not read for reasons other than lacking permission
// (which SearchRefusals shows)
export function searchFailedNote(
  failures: readonly SearchFailure[],
): Note | null {
  const unread = failures.filter(({ refused }) => !refused)
  // Kinds unreadable for the same reason are combined (so that when all kinds fail for one reason,
  // it is not listed once per kind)
  const byReason = new Map<string, string[]>()
  for (const failure of unread) {
    const reason = `${failure.reason}${keptText(failure)}`
    byReason.set(reason, [
      ...(byReason.get(reason) ?? []),
      failureName(failure),
    ])
  }
  if (byReason.size === 0) return null
  const names = unread.map(failureName).join(", ")
  return {
    id: "failed",
    tone: "failed",
    // It gets long when reasons differ, so list the unreadable kinds first
    text:
      byReason.size === 1
        ? `Could not search: ${names} (${[...byReason.keys()][0]})`
        : `Could not search ${kindCount(unread)}: ${names}. Reasons: ${[
            ...byReason,
          ]
            .map(([reason, kinds]) => `${reason} (${kinds.join(", ")})`)
            .join("; ")}`,
  }
}

// Number of kinds. The same kind failing in 2 or more namespaces counts as one.
export function kindCount(failures: readonly SearchFailure[]): string {
  const count = new Set(failures.map(({ kind }) => kind)).size
  return `${number(count)} ${count === 1 ? "kind" : "kinds"}`
}

// Names up to 3 rejected kinds, otherwise the number
export function refusalsText(failures: readonly SearchFailure[]): string {
  if (failures.length <= 3)
    return `Not allowed to list ${failures.map(failureName).join(", ")}.`
  const kinds = kindCount(failures)
  return failures.some(({ namespace }) => namespace !== undefined)
    ? `Not allowed to list ${kinds} in at least one of these namespaces.`
    : `Not allowed to list ${kinds}.`
}
