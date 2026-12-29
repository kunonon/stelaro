import { dayTime } from "@/adapter/in/components/date-time"
import type { MenuEntry } from "@/adapter/in/components/menu-entry"
import type { Note } from "@/adapter/in/components/NoteLines"
import type { ListBaseline } from "@/adapter/in/hooks/useListChanges"
import type { ComparedCounts } from "@/adapter/in/hooks/useListComparison"
import { diffText } from "@/domain/list-diff"
import { plural } from "@/domain/plural"

// The notice of differences from the baseline. Differences accumulated while away (automatic
// baseline) are shown only when there are any.
export function baselineNote(
  baseline: ListBaseline | null,
  counts: ComparedCounts,
  narrowed: boolean,
  onNarrow: (on: boolean) => void,
): Note | null {
  if (baseline === null) return null
  const found = counts.changed + counts.added + counts.gone > 0
  if (!found && !narrowed && baseline.kind === "auto") return null
  const text = diffText(
    dayTime(baseline.at, Date.now()),
    counts,
    baseline.diff.unsure,
  )
  return {
    id: "since",
    tone: "muted",
    text,
    source: narrowed
      ? `Only the rows that differ are included. ${text}`
      : undefined,
    action:
      found || narrowed
        ? {
            label: narrowed ? "Show all rows" : "Show only these",
            onSelect: () => onNarrow(!narrowed),
          }
        : undefined,
  }
}

// The notice about disappeared Pods kept in the list
export const goneNote = (count: number, onClear: () => void): Note | null =>
  count === 0
    ? null
    : {
        id: "gone",
        tone: "muted",
        text: `${plural(count, "pod")} no longer in the list ${count === 1 ? "is" : "are"} kept here, marked "gone", with the last values that were read.`,
        action: { label: "Clear gone pods", onSelect: onClear },
      }

// Why a baseline cannot be taken now. null if it can.
export function baselineBlock({
  view,
  searchedAll,
  read,
  comparable,
}: {
  // How the list is viewed (the value of ListViewChoice)
  view: string
  // Whether the result of searching to the end is shown
  searchedAll: boolean
  // Whether the list has been read
  read: boolean
  comparable: boolean
}): string | null {
  if (view !== "list") return "Switch to List to compare rows"
  if (searchedAll) return "Not available for the results of Search all items"
  if (!read) return "The list has not been read yet"
  return comparable
    ? null
    : "These rows have no ID, so they can't be compared over time"
}

// The text shown when filtering to changed rows only and there is none. The button that removes the
// filter is on the baseline notice row.
export const noChangesText = (baseline: ListBaseline) =>
  `No changed, new, or gone rows since ${dayTime(baseline.at, Date.now())}.`

// The baseline entries of the "⋯" menu on the list and the map
export function baselineEntries(
  baseline: Pick<ListBaseline, "at"> | null,
  blocked: string | null,
  { set, clear }: { set: () => void; clear: () => void },
): MenuEntry[] {
  const entries: MenuEntry[] = [
    {
      id: "set-baseline",
      label: "Set baseline",
      group: "baseline",
      disabled: blocked,
      select: set,
    },
  ]
  if (baseline)
    entries.push({
      id: "clear-baseline",
      label: `Clear baseline from ${dayTime(baseline.at, Date.now())}`,
      group: "baseline",
      select: clear,
    })
  return entries
}
