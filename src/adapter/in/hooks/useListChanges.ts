import { useMemo, useState } from "react"
import { mergeTables } from "@/adapter/in/hooks/read-scoped"
import {
  diffLists,
  type GoneRow,
  isComparable,
  type ListDiff,
  type ListSnapshot,
} from "@/domain/list-diff"
import type { NamespaceGap } from "@/domain/namespace-scope"
import type { ResourceRow, ResourceTable } from "@/domain/resource"

// When the gap between two successful reads is longer than this, the previously read list becomes
// the automatic baseline.
export const AWAY_MS = 5 * 60_000
// Number of disappeared rows to keep. Beyond it, the oldest are discarded.
const GONE_LIMIT = 500
// Number of kind and scope pairs for which the previously read list and the automatic baseline are
// remembered. A single Pod table can be several MB.
const KEPT_LISTS = 4

export interface ListBaseline {
  // manual is one set with "Set baseline", auto is the previous list from before being away.
  kind: "manual" | "auto"
  at: number
  diff: ListDiff
  // The list being compared against. Retaking the baseline yields a different object.
  from: ListSnapshot
}

interface ListRecord {
  manual: ListSnapshot | null
  auto: ListSnapshot | null
  // Disappeared rows. Keys are row keys (uid), in the order they disappeared.
  gone: ReadonlyMap<string, GoneRow>
}

const EMPTY: ListRecord = { manual: null, auto: null, gone: new Map() }

// A list that was read.
export interface ReadList {
  // Marker of kind and scope. null means not read yet.
  tableKey: string | null
  table: ResourceTable | null
  removed: readonly ResourceRow[]
  gaps: readonly NamespaceGap[]
  cappedIn: readonly string[]
  // Time it was last known to be fresh.
  readAt: number | null
  // Time the whole list was read. During a watch, only readAt advances.
  tableAt: number | null
}

// What is remembered. Advanced with track each time a read list is passed.
interface Tracked {
  records: Readonly<Record<string, ListRecord>>
  // The previously read list per kind and scope pair. The more recently shown, the later. seen is
  // the number of rows reported as disappeared (removed) that have already been seen. Held so that
  // they are not added again after being discarded.
  last: ReadonlyMap<
    string,
    {
      snapshot: ListSnapshot
      table: ResourceTable
      tableAt: number
      seen: number
    }
  >
}

// Turns a read list into a form comparable with the previous one. Unreadable namespaces carry over
// the rows read before as is. If there are no rows to carry over, it becomes a namespace whose
// changes cannot be determined (rows that merely could not be read are counted as neither
// disappeared nor added).
function snapshotOf(
  table: ResourceTable,
  { gaps, cappedIn }: Pick<ReadList, "gaps" | "cappedIn">,
  at: number,
  before: ListSnapshot | undefined,
): ListSnapshot {
  if (gaps.length === 0) return { table, at, unsure: cappedIn }
  const missing = new Set(gaps.map(({ namespace }) => namespace))
  const known = before
    ? [...missing].filter((name) => !before.unsure.includes(name))
    : []
  const kept = (before?.table.rows ?? []).filter(
    ({ namespace }) => namespace !== null && missing.has(namespace),
  )
  return {
    table: before
      ? mergeTables([
          ["", table],
          ["", { ...before.table, truncated: false, rows: kept }],
        ])
      : table,
    at,
    unsure: [
      ...cappedIn,
      ...[...missing].filter((name) => !known.includes(name)),
    ],
  }
}

// Adds disappeared rows and removes rows found again. Also adds rows that disappeared without ever
// being in the previous list (rows only the watch knows).
function withGone(
  gone: ReadonlyMap<string, GoneRow>,
  before: ListSnapshot,
  after: ListSnapshot,
  removed: readonly ResourceRow[],
  // Time the whole of the before table was read.
  tableAt: number,
): ReadonlyMap<string, GoneRow> {
  const present = new Set(after.table.rows.map(({ key }) => key))
  const last = new Map(removed.map((row) => [row.key, row]))
  const lost = [
    ...diffLists(before, after).gone,
    ...removed.filter(({ key }) => !present.has(key)),
  ].filter(({ key }) => !gone.has(key))
  if (lost.length === 0 && ![...gone.keys()].some((key) => present.has(key)))
    return gone
  const next = new Map([...gone].filter(([key]) => !present.has(key)))
  for (const row of lost)
    next.set(row.key, {
      row: last.get(row.key) ?? row,
      readAt: last.has(row.key) ? after.at : (row.readAt ?? tableAt),
      after: before.at,
      by: after.at,
    })
  return new Map([...next].slice(-GONE_LIMIT))
}

// Receives a read list and advances what is remembered. If nothing changes, returns what was passed
// as is.
function track(
  tracked: Tracked,
  { tableKey, table, removed, gaps, cappedIn, readAt, tableAt }: ReadList,
): Tracked {
  if (tableKey === null || table === null || readAt === null) return tracked
  const before = tracked.last.get(tableKey)
  if (before?.table === table) {
    if (before.snapshot.at === readAt) return tracked
    // Only known to be fresh; the contents are the same.
    const last = new Map(tracked.last).set(tableKey, {
      ...before,
      snapshot: { ...before.snapshot, at: readAt },
    })
    return { ...tracked, last }
  }
  const previous = before?.snapshot
  const snapshot = snapshotOf(table, { gaps, cappedIn }, readAt, previous)
  const last = new Map(tracked.last)
  last.delete(tableKey)
  last.set(tableKey, {
    snapshot,
    table,
    tableAt: tableAt ?? readAt,
    seen: removed.length,
  })
  const dropped = [...last.keys()].slice(0, -KEPT_LISTS)
  for (const key of dropped) last.delete(key)
  const records = Object.fromEntries(
    Object.entries(tracked.records).flatMap(([key, kept]) =>
      dropped.includes(key)
        ? kept.manual
          ? [[key, { ...EMPTY, manual: kept.manual }]]
          : []
        : [[key, kept]],
    ),
  )
  if (!before || !previous || !isComparable(table)) return { records, last }
  const record = records[tableKey] ?? EMPTY
  const away = readAt - previous.at >= AWAY_MS
  records[tableKey] = {
    ...record,
    auto: away ? previous : record.auto,
    // Rows that disappeared while away are shown as differences from the automatic baseline.
    gone: away
      ? record.gone
      : withGone(
          record.gone,
          previous,
          snapshot,
          removed.slice(before.seen <= removed.length ? before.seen : 0),
          before.tableAt,
        ),
  }
  return { records, last }
}

// Differences of a list from before. Remembers, per kind and scope pair, the baseline and the rows
// that disappeared while watching, until the tab is closed. The baseline is the one set by hand
// (setBaseline) if any; otherwise the previous list from before re-reading stopped for 5 minutes or
// more (the automatic baseline). The 5 minutes are counted from the time it was last known to be
// fresh (readAt). While connected by watch it advances even without changes, so no automatic
// baseline is created for a list that is being watched continuously.
export function useListChanges(list: ReadList) {
  const { tableKey, table, gaps, cappedIn } = list
  const [stored, setTracked] = useState<Tracked>({
    records: {},
    last: new Map(),
  })
  // Advanced during render. Advancing it in an effect would render a table without the disappeared
  // rows once, and focus on such a row would move to the neighboring row.
  const tracked = track(stored, list)
  if (tracked !== stored) setTracked(tracked)
  const { records, last } = tracked

  const record = (tableKey !== null && records[tableKey]) || EMPTY
  const base = record.manual ?? record.auto
  const baseline = useMemo<ListBaseline | null>(
    () =>
      base &&
      table && {
        kind: base === record.manual ? "manual" : "auto",
        at: base.at,
        from: base,
        diff: diffLists(
          base,
          snapshotOf(table, { gaps, cappedIn }, base.at, base),
        ),
      },
    [base, record.manual, table, gaps, cappedIn],
  )
  const change = (update: (record: ListRecord) => ListRecord) => {
    if (tableKey === null) return
    setTracked((current) => ({
      ...current,
      records: {
        ...current.records,
        [tableKey]: update(current.records[tableKey] ?? EMPTY),
      },
    }))
  }
  return {
    baseline,
    gone: record.gone,
    // Whether the current list can be made the baseline.
    canSet: table !== null && isComparable(table),
    setBaseline: () => {
      const now = tableKey === null ? undefined : last.get(tableKey)?.snapshot
      if (now) change((record) => ({ ...record, manual: now, auto: null }))
    },
    clearBaseline: () =>
      change((record) => ({ ...record, manual: null, auto: null })),
    clearGone: () => change((record) => ({ ...record, gone: new Map() })),
  }
}
