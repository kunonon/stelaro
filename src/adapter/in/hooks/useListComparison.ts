import { useState } from "react"
import {
  type ReadList,
  useListChanges,
} from "@/adapter/in/hooks/useListChanges"
import type { GoneRow, ListDiff, ListSnapshot } from "@/domain/list-diff"
import {
  isSameKind,
  POD_KIND,
  type ResourceKind,
  type ResourceRow,
  type ResourceTable,
} from "@/domain/resource"

// Counts of the differences from the baseline that match the current search.
export interface ComparedCounts {
  changed: number
  added: number
  gone: number
}

// Shows the list compared with the baseline point. Handles narrowing to only the differing rows and
// keeping disappeared rows in the list. shown is the table to display (after search filtering and
// advancing ages), filter is the search filter (the same conditions apply to disappeared rows).
// paused is while something else is shown instead of the list (full search results, another view of
// the table). Differences are not shown, but the baseline and disappeared rows are kept.
export function useListComparison(
  list: ReadList & { kind: ResourceKind },
  {
    shown,
    filter,
    paused,
  }: {
    shown: ResourceTable | null
    filter: (table: ResourceTable) => ResourceTable
    paused: boolean
  },
) {
  const changes = useListChanges(list)
  // The baseline for which only differing rows are shown. When the baseline is dropped or retaken,
  // a new automatic baseline appears, or the kind or scope changes, shows without narrowing.
  const [narrowedTo, setNarrowedTo] = useState<ListSnapshot | null>(null)
  const from = changes.baseline?.from ?? null
  if (narrowedTo !== null && narrowedTo !== from) setNarrowedTo(null)
  const baseline = paused ? null : changes.baseline
  const matching = (rows: ResourceRow[]) =>
    list.table === null || rows.length === 0
      ? []
      : filter({ ...list.table, rows, truncated: false }).rows
  const rows = shown?.rows ?? []
  const diff: ListDiff | null = baseline?.diff ?? null
  const changed = diff ? rows.filter(({ key }) => diff.changed.has(key)) : []
  const added = diff ? rows.filter(({ key }) => diff.added.has(key)) : []
  // If the contents just before disappearing are known, shows those, not the contents at the
  // baseline point.
  const lost = matching(
    (diff?.gone ?? []).map((row) => changes.gone.get(row.key)?.row ?? row),
  )
  const narrowed = diff !== null && narrowedTo === from
  // Rows that disappeared while watching are kept only in the Pod list.
  const kept =
    paused || !isSameKind(list.kind, POD_KIND)
      ? []
      : matching([...changes.gone.values()].map(({ row }) => row))
  const goneKeys = new Set((narrowed ? lost : kept).map(({ key }) => key))
  return {
    ...changes,
    baseline,
    counts: {
      changed: changed.length,
      added: added.length,
      gone: lost.length,
    } satisfies ComparedCounts,
    narrowed,
    setNarrowed: (on: boolean) => setNarrowedTo(on ? from : null),
    // The table to show. While narrowed, orders changed rows, added rows, then disappeared rows (so
    // that changed rows can be read first even in a list with many recreations).
    table:
      narrowed && shown
        ? { ...shown, rows: [...changed, ...added, ...lost] }
        : shown,
    // Disappeared rows to insert into the list order.
    keptGone: narrowed ? [] : kept,
    // What is known about a disappeared row. null if it has not disappeared.
    goneOf: (row: ResourceRow): GoneRow | null =>
      goneKeys.has(row.key)
        ? (changes.gone.get(row.key) ?? {
            row,
            readAt: row.readAt ?? baseline?.at ?? 0,
            after: baseline?.at ?? 0,
            by: list.readAt ?? 0,
          })
        : null,
  }
}
