import { useEffect, useMemo, useRef, useState } from "react"
import { CountBy } from "@/adapter/in/components/CountBy"
import { columnHeading } from "@/adapter/in/components/column-heading"
import { useCopyNotice } from "@/adapter/in/components/copy-notice"
import { localTime } from "@/adapter/in/components/date-time"
import type { RowWork } from "@/adapter/in/components/detail-tabs"
import { EntryMenu } from "@/adapter/in/components/EntryMenu"
import type { ExtraColumn } from "@/adapter/in/components/extra-column"
import { useFocusFallback } from "@/adapter/in/components/focus-fallback"
import type { KeyColumnsProps } from "@/adapter/in/components/KeyColumnPicker"
import {
  ListHeader,
  type ListHeaderProps,
} from "@/adapter/in/components/ListHeader"
import { Loading } from "@/adapter/in/components/Loading"
import type { MenuEntry } from "@/adapter/in/components/menu-entry"
import {
  NamespacePrompt,
  type NamespacePromptProps,
} from "@/adapter/in/components/NamespacePrompt"
import { type Note, NoteLines } from "@/adapter/in/components/NoteLines"
import { RowMenu } from "@/adapter/in/components/RowMenu"
import { RowNote } from "@/adapter/in/components/RowNote"
import { listCountText } from "@/adapter/in/components/result-count"
import { rowHeight } from "@/adapter/in/components/row-density"
import {
  holdTextSelection,
  openRowOnKey,
  openTabOnKey,
  pickOnClick,
  pickOnKey,
} from "@/adapter/in/components/row-keys"
import type { RowMark } from "@/adapter/in/components/row-mark"
import { rowMenuEntries } from "@/adapter/in/components/row-menu-entries"
import { PickedMark, SelectionBar } from "@/adapter/in/components/SelectionBar"
import { SortBasisMenu } from "@/adapter/in/components/SortBasisMenu"
import { limitNote } from "@/adapter/in/components/scope-notes"
import type { DetailTab } from "@/adapter/in/hooks/useDetailSections"
import type { RowPicking } from "@/adapter/in/hooks/useRowSelection"
import { Button } from "@/adapter/in/ui/button"
import { ChevronDownIcon } from "@/adapter/in/ui/icons"
import {
  Table,
  TableCell,
  type TableControls,
  TableHead,
  TableHeader,
  TableRow,
  VirtualTableBody,
} from "@/adapter/in/ui/table"
import type { BulkItem } from "@/domain/bulk-change"
import {
  availableColumns,
  cellText,
  columnWidths,
  nextSort,
  type Sort,
  shownColumns,
  sortRows,
  sortValue,
  withUnavailableColumns,
} from "@/domain/columns"
import { countableColumns } from "@/domain/count-by"
import { errorText } from "@/domain/error-text"
import { isKeyColumn, keyCounts, withKeyColumns } from "@/domain/key-columns"
import { matchesKey } from "@/domain/keys"
import { insertRows } from "@/domain/list-changes"
import { plural } from "@/domain/plural"
import { NOT_RETRIED } from "@/domain/read-note"
import {
  LIST_LIMIT,
  type ResourceRow,
  type ResourceTable,
  type RowDensity,
} from "@/domain/resource"
import { labelsOf } from "@/domain/row-labels"
import type { RowTone } from "@/domain/row-tone"
import { type Query, withNamedColumns } from "@/domain/search-query"
import { markdownText, tsvText } from "@/domain/table-text"

// columns is the column names for a notice about added columns (such as why usage cannot be read).
// Shown only while one of them is selected.
export interface ListNote extends Note {
  columns?: readonly string[]
}

interface ResourceListProps
  extends Pick<ListHeaderProps, "view" | "age" | "lastRead" | "more"> {
  // Rows needing attention. In a list where it is passed (Pods), the count is shown in the heading,
  // and pressing it, or N and Shift+N, moves to the next or previous such row.
  needsAttention?: (row: ResourceRow) => boolean
  title: string
  // List to show. When filtering by search, the filtered one.
  table: ResourceTable | null
  // Count before filtering by search. null if not filtering.
  totalCount: number | null
  loading: boolean
  error: string
  rowDensity: RowDensity
  onRowDensityChange: (density: RowDensity) => void
  // Columns for this kind saved in the settings. undefined if not saved (shows the default
  // columns).
  savedColumns: string[] | undefined
  // The shown columns changed. null returns to the default columns.
  onColumnsChange: (names: string[] | null) => void
  // Sort specification. null if not sorting.
  sort: Sort | null
  onSortChange: (sort: Sort | null) => void
  // It was rejected for lack of permission (403), so it is not re-read automatically.
  refused?: boolean
  // Field that opens one namespace when rejected. Keep passing it during a re-read until the table
  // arrives.
  namespacePrompt?: NamespacePromptProps
  // Opens this connection's identity (Connection Details) from below the rejection reason.
  onShowIdentity?: () => void
  // Whether the list was read by passing the search conditions to the API server (the count
  // sentence changes).
  served?: boolean
  // Search conditions. Explicitly named columns are shown during the search even if hidden.
  query?: Query
  // Adds a column value to the search conditions. If not passed, Count by is not shown.
  onNarrowBy?: (field: string, value: string) => void
  // For a list cut off at the limit: the cut namespaces, and whether it cannot be narrowed further
  // by namespace.
  limit?: { cappedIn: readonly string[]; narrowed: boolean }
  // While filtering a list cut off at the limit, reads to the end and searches.
  onSearchAllItems?: () => void
  // Columns not in the API server's table (Pod CPU and Memory).
  extraColumns?: readonly ExtraColumn[]
  // Annotation keys that can be added as columns. If not passed, the field for adding label and
  // annotation columns is not shown.
  annotations?: KeyColumnsProps["annotations"]
  // Rows for counting label keys (loaded rows before filtering by search). If omitted, the shown
  // rows.
  labelRows?: readonly ResourceRow[]
  // Rows that disappeared while being watched. Shown at their position in the list order. Not
  // included in the count.
  goneRows?: readonly ResourceRow[]
  // Sentence shown instead of "No matches in Pods" when there are 0 items. It is not caused by
  // search, so the button to widen the scope is not shown.
  noMatchesText?: string
  // Whether finishing the last search condition (space or Enter) would allow searching beyond the
  // limit.
  unfinished?: boolean
  // Resource opened from the list and shown in the detail pane. When stepping to the previous or
  // next, the current row follows.
  follow?: Pick<ResourceRow, "namespace" | "name"> | null
  // While follow is set, called every time the order is rendered (the shown order, excluding
  // disappeared rows).
  onOrder?: (order: ResourceRow[]) => void
  // Selection of rows for bulk operations. itemOf is null for rows that cannot be selected (rows
  // without a uid). If not passed, rows cannot be selected.
  picking?: RowPicking & { itemOf: (row: ResourceRow) => BulkItem | null }
  // Mark of the difference from before. null for rows without one. A disappeared row is gone.
  markOf?: (row: ResourceRow) => RowMark | null
  // Notices shown above the table. In order of importance. The notices for update failure and being
  // cut off at the limit are put before these.
  notes?: ListNote[]
  // Notice shown below the table. For things that appear and disappear while being watched (placed
  // above, the rows being read would shift).
  tableNote?: Note | null
  onRefresh: () => void
  // A row was selected. Opens the detail pane. tab specifies opening on that tab, and order is the
  // order for stepping to previous and next (the shown order, excluding disappeared rows).
  onSelect: (
    row: ResourceRow,
    from?: { tab?: DetailTab; work?: string; order: ResourceRow[] },
  ) => void
  // Tabs that can be opened directly from a row of this kind.
  rowTabs?: readonly DetailTab[]
  // Work screens that can be opened directly from the menu of a row of this kind.
  rowWorks?: readonly RowWork[]
  // Copying row names and references, and the table. If not passed, copy items are not shown.
  copy?: {
    write: (text: string) => Promise<void>
    referenceOf: (row: ResourceRow) => string
    // Context name, search text, and read time written into the copied table.
    context: string
    search: string
    readAt: number | null
  }
  // Namespace of that row's resource. In the Namespace list, the row name. null if none.
  namespaceOf: (row: ResourceRow) => string | null
  // Color coding of that row. null for rows without color.
  toneOf: (row: ResourceRow) => RowTone | null
  // For kinds where the reason for the color does not appear in a column, sentence added after the
  // name (rowNote in row-tone.ts).
  noteOf?: (row: ResourceRow) => string | null
  // State of the row (rowStatus in row-tone.ts). Rows where this value or the color changed on
  // re-read flash. null for kinds without state.
  statusOf: (row: ResourceRow) => string | null
  // Searches all kinds for resources in that namespace.
  onShowNamespace: (namespace: string) => void
  // Widens the current search to all kinds. Shown in the body as the next step when nothing was
  // found (while there are matches, shown next to the search box).
  onSearchAll: () => void
  // Stops searching and shows everything of this kind. Likewise, the next step when nothing was
  // found.
  onClearSearch: () => void
  // Adds a resource. If not passed, the add button is not shown.
  onCreate?: () => void
  // Other ways of creating (items of New ▾).
  createEntries?: MenuEntry[]
  // While readonly, the add button is disabled.
  readOnly: boolean
  // Whether the selected view shows a table it read itself. Its count does not match the list, so
  // no count is shown in the heading.
  ownTable?: boolean
  // Content when a view other than List is selected in view. Shown instead of the table.
  children?: React.ReactNode
}

const NO_QUERY: Query = { type: "all" }

// One array for every render, so that the sorted order is not recalculated.
const NO_ROWS: readonly ResourceRow[] = []

// Mark added after the name. If only a column that is not shown changed, also write that column's
// name. Text and border use the row color so that it is readable on colored rows.
function RowMarkLabel({
  mark: { state, before },
  columns,
}: {
  mark: RowMark
  columns: readonly string[]
}) {
  const hidden = [...(before ?? [])].filter(([name]) => !columns.includes(name))
  const only = hidden.length > 0 && hidden.length === before?.size
  return (
    <span
      className="ml-1 rounded-sm border border-current/40 px-1 text-xs"
      title={
        only
          ? hidden.map(([name, was]) => `${name} was ${was}`).join("\n")
          : undefined
      }
    >
      {only ? `changed: ${hidden.map(([name]) => name).join(", ")}` : state}
    </span>
  )
}

// Right pane. Shows resources of the selected kind in a table. Renders only visible rows
// (VirtualTableBody in ui/table.tsx).
export function ResourceList({
  title,
  table: shownTable,
  totalCount,
  loading,
  error,
  rowDensity,
  onRowDensityChange,
  savedColumns,
  onColumnsChange,
  sort,
  onSortChange,
  refused = false,
  namespacePrompt,
  onShowIdentity,
  served = false,
  query = NO_QUERY,
  onNarrowBy,
  limit = { cappedIn: [], narrowed: false },
  onSearchAllItems,
  extraColumns = [],
  noMatchesText,
  unfinished = false,
  goneRows: removed = NO_ROWS,
  annotations,
  labelRows,
  markOf = () => null,
  follow = null,
  onOrder,
  picking,
  notes = [],
  tableNote = null,
  onRefresh,
  onSelect,
  rowTabs = [],
  rowWorks = [],
  copy,
  namespaceOf,
  toneOf,
  noteOf = () => null,
  statusOf,
  onShowNamespace,
  onSearchAll,
  onClearSearch,
  onCreate,
  createEntries,
  readOnly,
  needsAttention,
  view,
  age,
  lastRead,
  more,
  ownTable = false,
  children,
}: ResourceListProps) {
  const section = useRef<HTMLElement>(null)
  // Label and annotation columns add values to the table and are treated the same as other columns.
  const table = useMemo(
    () => shownTable && withKeyColumns(shownTable, savedColumns),
    [shownTable, savedColumns],
  )
  const goneRows = useMemo(
    () =>
      removed.length === 0 || !shownTable
        ? removed
        : withKeyColumns({ ...shownTable, rows: [...removed] }, savedColumns)
            .rows,
    [removed, shownTable, savedColumns],
  )
  // When the list opened by typing a name arrives, the field disappears.
  const prompt = useRef<HTMLFormElement>(null)
  useFocusFallback(prompt, !table && namespacePrompt !== undefined, section)
  // The right-clicked row.
  const [menuRow, setMenuRow] = useState<ResourceRow | null>(null)

  // If the table has a column of the same name, show the table's column (do not show two columns
  // with the same name side by side).
  const added = new Map(
    extraColumns
      .filter(({ name }) => !table || !availableColumns(table).includes(name))
      .map((column) => [column.name, column]),
  )
  const extra = [...added.keys()]
  // Selected columns. Shown in the column chooser, and changes are saved based on this.
  const selected = table
    ? shownColumns(
        table,
        extra,
        savedColumns,
        extra.filter((name) => added.get(name)?.hidden),
      )
    : []
  // When columns are changed, save while keeping saved columns not in the current table (such as
  // columns of another cluster).
  const changeColumns = (names: string[] | null) => {
    if (!names || !table || !savedColumns) return onColumnsChange(names)
    onColumnsChange(
      withUnavailableColumns(
        savedColumns,
        availableColumns(table, extra),
        names,
      ),
    )
  }
  // Keys that can be added as columns. The field is shown only in a list that received the
  // annotation reader.
  const keys = annotations && {
    labels: () => keyCounts(labelRows ?? shownTable?.rows ?? [], labelsOf),
    annotations,
  }
  // Columns shown on screen. Columns whose values cannot be read are excluded (not removed from the
  // selected columns).
  const readable = extra.filter((name) => !added.get(name)?.unavailable)
  const chosen =
    table && readable.length < extra.length
      ? shownColumns(table, readable, selected)
      : selected
  const columns = table
    ? withNamedColumns(query, availableColumns(table, readable), chosen)
    : chosen
  // Do not sort by a hidden column (what the order is based on would become invisible).
  const sorted = sort && columns.includes(sort.column) ? sort : null
  const isGone = (row: ResourceRow) => markOf(row)?.state === "gone"
  const all = useMemo(
    () =>
      goneRows.length === 0
        ? (table?.rows ?? NO_ROWS)
        : insertRows(table?.rows ?? NO_ROWS, goneRows),
    [table, goneRows],
  )
  // Sorting is repeated only when what the order depends on changes, not on every render.
  const sortColumn = sorted?.column
  const descending = sorted?.descending === true
  const sortBy =
    sortColumn === undefined ? undefined : added.get(sortColumn)?.sortValue
  // Only added columns leave disappeared rows without a value. Which rows have disappeared can
  // change while the table stays the same, and markOf is a new function on every render, so their
  // keys are compared as text.
  const goneKeys = sortBy
    ? JSON.stringify(all.filter(isGone).map(({ key }) => key))
    : "[]"
  const rows = useMemo(() => {
    if (!table || sortColumn === undefined) return all
    const gone = new Set<string>(JSON.parse(goneKeys))
    return sortRows(
      all,
      (row) => {
        if (!sortBy) return sortValue(cellText(table, row, sortColumn))
        // Usage and the like are looked up by name, so the values of another Pod recreated with
        // the same name would be attached to the disappeared row.
        return gone.has(row.key) ? null : sortBy(row)
      },
      descending,
    )
  }, [table, all, sortColumn, descending, sortBy, goneKeys])
  const itemOf = (row: ResourceRow) =>
    picking && !isGone(row) ? picking.itemOf(row) : null
  const pickOrder = () => rows.map(itemOf)
  const controls = useRef<TableControls>(null)
  // Positions of rows needing attention within the sorted order.
  const attention = needsAttention
    ? rows.flatMap((row, index) =>
        !isGone(row) && needsAttention(row) ? [index] : [],
      )
    : []
  // Moves to the next row needing attention in the direction of by. At an end, wraps to the
  // opposite end.
  const jump = (by: 1 | -1) =>
    controls.current?.focusRow((current) => {
      if (attention.length === 0) return null
      const ordered = by > 0 ? attention : [...attention].reverse()
      return (
        ordered.find(
          (index) => current === null || (index - current) * by > 0,
        ) ?? ordered[0]
      )
    })
  // Minimum width per column (in characters). Matched to the longest cell across all rows so that
  // column widths do not wobble when the rendered rows change. The shown columns are rebuilt on
  // every render, so compute for all selectable columns only when the table changes.
  const widths = useMemo(() => {
    if (!table) return new Map<string, number>()
    const names = availableColumns(table)
    const found = columnWidths(table, names)
    return new Map(names.map((name, at) => [name, found[at]]))
  }, [table])

  // Column to which the row mark is added.
  const markedColumn = columns.includes("Name") ? "Name" : columns[0]

  // Column for which counts per value are shown, and the title of that list.
  const [counted, setCounted] = useState<{
    title: string
    column: string
  } | null>(null)
  // Number of times Count by was opened. The item of the opening action disappears with the menu,
  // so move focus to the band only on opening (when the band is re-rendered by a re-read, do not
  // steal focus from the search box being typed in).
  const [countOpened, setCountOpened] = useState(0)
  const countSelect = useRef<HTMLSelectElement>(null)
  // biome-ignore lint/correctness/useExhaustiveDependencies: move only once each time it opens
  useEffect(() => countSelect.current?.focus(), [countOpened])
  const countable = useMemo(
    () => (table && onNarrowBy ? countableColumns(table) : []),
    [table, onNarrowBy],
  )
  const countEntry = (column: string, label: string): MenuEntry => ({
    id: "count-by",
    label,
    select: () => {
      setCounted({ title, column })
      setCountOpened((times) => times + 1)
    },
  })

  const menuOf = (column: string) => {
    const basis = added.get(column)?.basis
    if (basis) return <SortBasisMenu column={column} basis={basis} />
    // Normally hidden; shown only on hovering the heading and when focused. The width is reserved
    // from the start.
    return (
      countable.includes(column) && (
        <EntryMenu
          label={`${column} column`}
          icon={<ChevronDownIcon className="size-3" />}
          variant="ghost"
          align="start"
          className="size-5 opacity-0 group-hover/head:opacity-100 focus-visible:opacity-100 aria-expanded:opacity-100"
          entries={[countEntry(column, `Count by ${column}`)]}
        />
      )
    )
  }

  // Name of the column heading that chooses the basis. When sorting by something other than usage,
  // the basis is announced too.
  const headName = (column: string) => {
    const basis = added.get(column)?.basis
    if (!basis) return countable.includes(column) ? column : undefined
    const chosen = basis.options.find(({ id }) => id === basis.value)
    return chosen?.short ? `${column}, ${chosen.label}` : column
  }

  // Announced sentence for columns whose values are being read.
  const reading = [
    ...new Set(columns.flatMap((name) => added.get(name)?.reading ?? [])),
  ]
  const allNotes: Note[] = []
  if (error && table) {
    allNotes.push({
      id: "refresh",
      tone: "failed",
      text: `Could not refresh ${title}: ${error}${refused ? `. ${NOT_RETRIED}` : ""}`,
    })
  }
  // While a list cut off at the limit is sorted or filtered, make clear that sorting and searching
  // cover only the rows that were read. Also shown when filtering finds nothing. When several
  // namespaces were read, the count does not reveal where it was cut, so always show it.
  if (
    table?.truncated &&
    !notes.some(({ id }) => id === "limit") &&
    (sorted !== null || totalCount !== null || limit.cappedIn.length > 0)
  ) {
    allNotes.push(
      limitNote(
        limit.cappedIn,
        limit.narrowed,
        totalCount !== null && onSearchAllItems
          ? {
              label: "Search all items",
              onSelect: onSearchAllItems,
              disabled: loading,
            }
          : undefined,
        unfinished,
      ),
    )
  }
  allNotes.push(
    ...notes.filter(
      ({ columns: about }) =>
        !about ||
        about.some((name) => added.has(name) && selected.includes(name)),
    ),
  )
  // When filtering yields 0, show in every view the same sentence as the table and the button to
  // widen the search scope.
  const noMatches = table !== null && all.length === 0 && totalCount !== null
  const showsView = view !== undefined && view.value !== "list" && !noMatches
  // When moving to another kind or another view of the table, close Count by.
  if (counted && (counted.title !== title || showsView)) setCounted(null)

  // Disappeared rows are not included in row operations, the order for stepping to previous and
  // next, or the copied table.
  const listed = () => rows.filter((row) => !isGone(row))
  useEffect(() => {
    // During a re-read (while there is no table), keep the previous order.
    if (follow && table) onOrder?.(listed())
  })
  const open = (row: ResourceRow, tab?: DetailTab, work?: string) =>
    onSelect(row, { tab, ...(work && { work }), order: listed() })
  const countText =
    table &&
    listCountText(
      { ...table, rows: table.rows.filter((row) => !isGone(row)) },
      totalCount,
      limit.cappedIn,
      served,
    )

  const { notice, write } = useCopyNotice(
    copy?.write ?? (() => Promise.resolve()),
  )
  // Copies according to the shown filter, sort, and columns, including off-screen rows.
  const copyTable = (format: "markdown" | "tsv") => {
    if (!copy || !table) return
    const written = {
      columns,
      rows: listed().map((row) =>
        columns.map(
          (column) =>
            added.get(column)?.text(row) ?? cellText(table, row, column),
        ),
      ),
    }
    // What is missing and what is cut off are written from the same state as the on-screen notices.
    // In a list neither sorted nor filtered, the on-screen notice is only the count even when cut
    // off, so add it here.
    const sources = (
      table.truncated && !allNotes.some(({ id }) => id === "limit")
        ? [...allNotes, limitNote(limit.cappedIn, true, undefined)]
        : allNotes
    ).flatMap(({ source }) => source ?? [])
    const text =
      format === "tsv"
        ? tsvText([written])
        : markdownText(
            [
              `Context: ${copy.context}`,
              `Search: ${copy.search.trim()}`,
              `${title}: ${countText}`,
              ...(copy.readAt === null
                ? []
                : [
                    `Read at ${localTime(new Date(copy.readAt).toISOString())}`,
                  ]),
              ...sources,
            ],
            [written],
          )
    // TSV has no explanation, so also add it to the notice.
    const done = `Copied ${plural(written.rows.length, "row")}`
    write(text, sources.length > 0 ? [`${done}.`, ...sources].join(" ") : done)
  }
  const copyable = copy && table ? listed().length : 0
  const copyEntries: MenuEntry[] =
    copy && table
      ? (["markdown", "tsv"] as const).map((format) => ({
          id: `copy-${format}`,
          label: `Copy table as ${format === "tsv" ? "TSV" : "Markdown"} (${plural(copyable, "row")})`,
          group: "copy",
          disabled: showsView
            ? "Available in the List view."
            : copyable === 0
              ? "No rows to copy."
              : null,
          select: () => copyTable(format),
        }))
      : []

  // In a list cut off at the limit, show that only what was read was counted. When several
  // namespaces were read, the rows read are not necessarily the first ones.
  const attentionScope = !table?.truncated
    ? ""
    : limit.cappedIn.length > 0
      ? " in the rows read"
      : ` in the first ${LIST_LIMIT.toLocaleString("en-US")}`

  return (
    <section
      ref={section}
      tabIndex={-1}
      aria-label={title}
      className="flex min-h-0 min-w-0 flex-1 flex-col outline-none"
    >
      <ListHeader
        title={title}
        viewLabel={
          showsView
            ? view?.options.find(({ id }) => id === view.value)?.label
            : undefined
        }
        // In a view that does not show the table, the selected rows are invisible, so it is not
        // shown.
        selection={
          picking && picking.items.length > 0 && table && !showsView ? (
            <SelectionBar picking={picking} shown={pickOrder} />
          ) : null
        }
        count={showsView && ownTable ? null : countText}
        status={notice}
        attention={
          // In a view that does not show the table, there is nowhere to move to.
          table && !showsView && attention.length > 0
            ? {
                text: `${attention.length.toLocaleString("en-US")} ${attention.length === 1 ? "needs" : "need"} attention${attentionScope}`,
                onSelect: () => jump(1),
              }
            : undefined
        }
        loading={loading}
        // While it has never been read, shown in the body.
        progress={table ? "Loading…" : undefined}
        view={view}
        create={
          onCreate && { onSelect: onCreate, readOnly, entries: createEntries }
        }
        // In a view that does not show the table, changing row height and columns does not change
        // the screen.
        display={
          showsView
            ? undefined
            : {
                rowDensity,
                onRowDensityChange,
                columns: table
                  ? {
                      shown: selected,
                      available: availableColumns(table, extra),
                      onChange: changeColumns,
                      keys,
                    }
                  : undefined,
              }
        }
        age={age}
        lastRead={lastRead}
        onRefresh={onRefresh}
        more={[
          ...copyEntries,
          ...(table && onNarrowBy
            ? [
                {
                  ...countEntry(
                    countable.find((name) => columns.includes(name)) ??
                      countable[0],
                    "Count by…",
                  ),
                  disabled: showsView
                    ? "Available in the List view."
                    : countable.length === 0
                      ? "No column here has values that repeat."
                      : null,
                },
              ]
            : []),
          ...(more ?? []),
        ]}
      />
      {table && onNarrowBy && counted && (
        <CountBy
          selectRef={countSelect}
          // Like the count sentence, disappeared rows are not counted.
          table={{ ...table, rows: table.rows.filter((row) => !isGone(row)) }}
          columns={countable}
          column={counted.column}
          scope={
            attentionScope &&
            `Counted${attentionScope}${limit.cappedIn.length > 0 ? "" : " items"}`
          }
          onColumnChange={(column) => setCounted({ title, column })}
          onPick={onNarrowBy}
          onClose={() => {
            setCounted(null)
            section.current?.focus()
          }}
        />
      )}
      {/* "Reading…" in the headings is decorative; the announcement is made once here instead of
          being repeated per column. */}
      {reading.length > 0 && (
        <span role="status" className="sr-only">
          {reading.join(" ")}
        </span>
      )}

      {error && !table && (
        <p role="alert" className="p-3 text-sm break-words text-destructive">
          {errorText(error)}
        </p>
      )}
      {error && !table && refused && (
        <p className="px-3 pb-3 text-sm text-muted-foreground">{NOT_RETRIED}</p>
      )}
      {error && !table && refused && onShowIdentity && (
        // Let the user check as whom they were rejected.
        <div className="px-3 pb-3">
          <Button variant="outline" size="sm" onClick={onShowIdentity}>
            Connection Details…
          </Button>
        </div>
      )}
      {!table && namespacePrompt && (
        <NamespacePrompt formRef={prompt} {...namespacePrompt} />
      )}
      {/* When the kind is switched, close the opened notices. */}
      <NoteLines key={title} notes={allNotes} />
      {!error && !table && (
        <p className="p-3 text-sm">
          {/* If the kind is switched during loading, restart counting elapsed seconds. */}
          <Loading key={title} label={`Loading ${title}…`} />
        </p>
      )}
      {table && showsView && children}
      {table && !showsView && all.length === 0 && totalCount === null && (
        <p className="p-3 text-sm text-muted-foreground">No resources</p>
      )}
      {/* While re-reading to match the filter conditions, do not say "not found" based on the
          result of filtering the previous list. */}
      {noMatches && !loading && (
        <div className="flex flex-wrap items-center gap-3 p-3 text-sm text-muted-foreground">
          <span>
            {noMatchesText ??
              (unfinished
                ? `No matches in the first ${LIST_LIMIT.toLocaleString("en-US")} items. Press Enter or add a space to search the rest.`
                : `No matches in ${title}`)}
          </span>
          {noMatchesText === undefined && (
            <>
              <Button
                variant="outline"
                size="sm"
                data-scope-switch
                onClick={onSearchAll}
              >
                Search all kinds
              </Button>
              <Button variant="ghost" size="sm" onClick={onClearSearch}>
                Show all {title}
              </Button>
            </>
          )}
        </div>
      )}
      {table && !showsView && all.length > 0 && (
        <>
          <RowMenu
            className="min-h-0 flex-1"
            entries={
              menuRow
                ? rowMenuEntries({
                    name: menuRow.name,
                    rowNamespace: menuRow.namespace,
                    // It no longer exists, so it can only be opened to see the last values and
                    // events, and have its name copied.
                    namespace: isGone(menuRow) ? null : namespaceOf(menuRow),
                    tabs: isGone(menuRow) ? [] : rowTabs,
                    works: isGone(menuRow) ? [] : rowWorks,
                    reference:
                      isGone(menuRow) || !copy
                        ? undefined
                        : () => copy.referenceOf(menuRow),
                    onOpen: (tab, work) => open(menuRow, tab, work),
                    onCopy: (text) => write(text, "Copied"),
                    onShowNamespace,
                  })
                : []
            }
          >
            {/* The table is a single Tab stop and rows inside are navigated with arrow keys and
                the like, so expose it as a grid. */}
            <Table
              role="grid"
              rowHeight={rowHeight(rowDensity)}
              className={rowDensity === "compact" ? "text-xs" : undefined}
              aria-rowcount={rows.length + 1}
              aria-multiselectable={picking?.items.length ? true : undefined}
            >
              <TableHeader>
                <TableRow aria-rowindex={1}>
                  {columns.map((column) => (
                    <TableHead
                      key={column}
                      className="group/head"
                      // Add the left and right padding (px-2) and the menu button.
                      style={{
                        minWidth: `max(${Math.max(widths.get(column) ?? column.length, added.get(column)?.width ?? 0)}ch + 1rem, ${column.length}ch + ${countable.includes(column) ? 2.5 : 1}rem)`,
                      }}
                      // With a button for choosing the basis, that button's name gets mixed into
                      // the heading name.
                      aria-label={headName(column)}
                      title={isKeyColumn(column) ? column : undefined}
                      menu={menuOf(column)}
                      sort={
                        sorted?.column !== column
                          ? null
                          : sorted.descending
                            ? "descending"
                            : "ascending"
                      }
                      onSort={() => onSortChange(nextSort(sorted, column))}
                      note={
                        added.get(column)?.reading && (
                          <Loading className="text-xs" label="Reading…" />
                        )
                      }
                    >
                      {columnHeading(column, columns)}
                    </TableHead>
                  ))}
                </TableRow>
              </TableHeader>
              <VirtualTableBody
                count={rows.length}
                rowHeight={rowHeight(rowDensity)}
                rowKey={(index) => rows[index].key}
                focusable
                onExtend={
                  picking &&
                  ((from, to) => picking.extend(pickOrder(), to, from))
                }
                controls={controls}
                follow={
                  follow &&
                  (rows.find(
                    (row) =>
                      row.name === follow.name &&
                      row.namespace === follow.namespace,
                  )?.key ??
                    null)
                }
              >
                {(index, rowProps) => {
                  const row = rows[index]
                  const mark = markOf(row)
                  const gone = mark?.state === "gone"
                  const tone = gone ? null : toneOf(row)
                  const note = gone ? null : noteOf(row)
                  const status = gone ? null : statusOf(row)
                  const item = itemOf(row)
                  const picked =
                    item !== null && picking?.has(item.uid) === true
                  return (
                    <TableRow
                      {...rowProps}
                      // While selecting, convey the selected rows, not the current row.
                      {...(picking?.items.length && {
                        "aria-selected": picked,
                      })}
                      picked={picked}
                      tone={tone}
                      // Flash when Status, or the color decided from Status (such as Ready of
                      // Running), changes.
                      flashOn={
                        status === null ? undefined : `${status}|${tone ?? ""}`
                      }
                      className={
                        gone
                          ? "cursor-pointer text-muted-foreground"
                          : "cursor-pointer"
                      }
                      onMouseDown={(event) => holdTextSelection(event, picking)}
                      onClick={(event) => {
                        if (!pickOnClick(event, picking, item, pickOrder))
                          open(row)
                      }}
                      onContextMenu={() => setMenuRow(row)}
                      // A long press opens the menu without going through contextmenu.
                      onTouchStart={() => setMenuRow(row)}
                      onKeyDown={(event) => {
                        pickOnKey(event, picking, item)
                        openRowOnKey(event, () => open(row))
                        if (!gone)
                          openTabOnKey(event, rowTabs, (tab) => open(row, tab))
                        if (!needsAttention) return
                        const by = matchesKey("row.nextAttention", event)
                          ? 1
                          : matchesKey("row.previousAttention", event)
                            ? -1
                            : null
                        if (by === null) return
                        event.preventDefault()
                        jump(by)
                      }}
                    >
                      {columns.map((column, at) => (
                        <TableCell key={column}>
                          {picked && at === 0 && <PickedMark />}
                          {!added.has(column)
                            ? cellText(table, row, column)
                            : gone && !added.get(column)?.kept
                              ? null
                              : added.get(column)?.cell(row)}
                          {mark?.before?.has(column) && (
                            <span className="ml-1 text-xs">
                              {` was ${mark.before.get(column) || "empty"}`}
                            </span>
                          )}
                          {note && column === markedColumn && (
                            <RowNote>{note}</RowNote>
                          )}
                          {mark && column === markedColumn && (
                            <>
                              {" "}
                              <RowMarkLabel mark={mark} columns={columns} />
                            </>
                          )}
                        </TableCell>
                      ))}
                    </TableRow>
                  )
                }}
              </VirtualTableBody>
            </Table>
          </RowMenu>
          <NoteLines below notes={tableNote ? [tableNote] : []} />
        </>
      )}
    </section>
  )
}
