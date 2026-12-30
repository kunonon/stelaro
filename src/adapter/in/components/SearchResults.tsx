import { type ComponentProps, useMemo, useRef, useState } from "react"
import { useCopyNotice } from "@/adapter/in/components/copy-notice"
import { localTime } from "@/adapter/in/components/date-time"
import { rowTabsOf, rowWorksOf } from "@/adapter/in/components/detail-tabs"
import { useFocusFallback } from "@/adapter/in/components/focus-fallback"
import {
  ListHeader,
  type ListHeaderProps,
} from "@/adapter/in/components/ListHeader"
import type { MenuEntry } from "@/adapter/in/components/menu-entry"
import {
  NamespacePrompt,
  type NamespacePromptProps,
} from "@/adapter/in/components/NamespacePrompt"
import { type Note, NoteLines } from "@/adapter/in/components/NoteLines"
import { RowMenu } from "@/adapter/in/components/RowMenu"
import { matchCountText } from "@/adapter/in/components/result-count"
import { rowMenuEntries } from "@/adapter/in/components/row-menu-entries"
import { SearchGroupTables } from "@/adapter/in/components/SearchGroupTables"
import { SearchRefusals } from "@/adapter/in/components/SearchRefusals"
import { SelectionBar } from "@/adapter/in/components/SelectionBar"
import {
  failureName,
  keptText,
  searchFailedNote,
  searchLimitNote,
} from "@/adapter/in/components/scope-notes"
import { groupShape } from "@/adapter/in/components/search-group-shape"
import type { Progress } from "@/adapter/in/hooks/read-scoped"
import type { DetailTab } from "@/adapter/in/hooks/useDetailSections"
import { TableScrollArea } from "@/adapter/in/ui/table"
import { withKeyColumns } from "@/domain/key-columns"
import {
  ALL_NAMESPACES,
  type CappedKind,
  type NamespaceScope,
  type SearchFailure,
} from "@/domain/namespace-scope"
import { plural } from "@/domain/plural"
import {
  kindKey,
  namespaceOfRow,
  type ResourceKind,
  type ResourceRef,
  type ResourceRow,
  type SearchGroup,
} from "@/domain/resource"
import type { Query } from "@/domain/search-query"
import { markdownText, tsvText } from "@/domain/table-text"

interface SearchResultsProps
  extends Pick<ListHeaderProps, "age" | "lastRead" | "steps" | "onStop"> {
  // Found rows. Grouped by kind.
  groups: SearchGroup[]
  // Number found.
  hitCount: number
  loading: boolean
  // Whether groups are partial results of only the kinds read so far.
  partial?: boolean
  // When stopped midway, the number of kinds finished and the number that should have been
  // searched.
  stopped?: Progress | null
  // Kinds whose list could not be read, and the reasons.
  failed: SearchFailure[]
  // Kinds whose count exceeded the limit and only the first part was searched.
  truncated: CappedKind[]
  // Search conditions. Explicitly named columns are shown during the search even if hidden.
  query?: Query
  // Whether finishing the last word (space or Enter) would allow searching beyond the limit.
  unfinished?: boolean
  // Search scope. Determines what is recommended when cut off at the limit.
  scope?: NamespaceScope
  // Notice when the searched kinds are not all of the cluster's kinds (the kind list is still
  // loading, could not be read, or some groups could not be read). null if none.
  kindsNote?: string | null
  // Hint for conditions where some kinds cannot be searched as written. null if none.
  queryNote?: string | null
  // Resource opened from the results and shown in the detail pane. When stepping to the previous or
  // next, the current row follows.
  follow?: ResourceRef | null
  picking?: ComponentProps<typeof SearchGroupTables>["picking"]
  // Not re-read automatically because there are too many requests.
  manual?: boolean
  // Items listed after the table copies under "⋯".
  more?: MenuEntry[]
  // Field that opens one namespace when reading all namespaces was rejected.
  namespacePrompt?: NamespacePromptProps
  // Opens this connection's identity (Connection Details) from below the rejection reason.
  onShowIdentity?: () => void
  rowHeight: number
  // Columns per kind saved in the settings. The key is kindKey. Shows the same columns as the list
  // in the same order (not CPU and Memory).
  savedColumns: Record<string, string[]>
  onSelect: (
    kind: ResourceKind,
    row: ResourceRow,
    tab?: DetailTab,
    work?: string,
  ) => void
  // Copying row names, references, and tables (same as copy of ResourceList; references also need
  // the kind).
  copy?: {
    write: (text: string) => Promise<void>
    referenceOf: (kind: ResourceKind, row: ResourceRow) => string
    context: string
    search: string
    readAt: number | null
  }
  // Searches all kinds for resources in that namespace.
  onShowNamespace: (namespace: string) => void
  // Re-reads the lists of all kinds, because the results are the content as of when they were read.
  onRefresh: () => void
}

// Results of searching all kinds. Shown in the right pane instead of the list. Each kind is a table
// with the same columns as that kind's list (the same presentation as kubectl get all).
export function SearchResults({
  groups: found,
  hitCount,
  loading,
  partial = false,
  steps,
  onStop,
  stopped = null,
  failed,
  truncated,
  query,
  unfinished = false,
  scope = ALL_NAMESPACES,
  kindsNote = null,
  queryNote = null,
  follow = null,
  picking,
  manual = false,
  more = [],
  age,
  lastRead,
  namespacePrompt,
  onShowIdentity,
  rowHeight,
  savedColumns,
  onSelect,
  copy,
  onShowNamespace,
  onRefresh,
}: SearchResultsProps) {
  const section = useRef<HTMLElement>(null)
  const prompt = useRef<HTMLFormElement>(null)
  useFocusFallback(prompt, namespacePrompt !== undefined, section)
  // The right-clicked row.
  const [menuHit, setMenuHit] = useState<{
    kind: ResourceKind
    row: ResourceRow
  } | null>(null)
  // Label and annotation columns add values to the table and are treated the same as other columns.
  const groups = useMemo(
    () =>
      found.map(({ kind, table }) => ({
        kind,
        table: withKeyColumns(table, savedColumns[kindKey(kind)]),
      })),
    [found, savedColumns],
  )
  const shown = groups.reduce((sum, group) => sum + group.table.rows.length, 0)
  const refusals = failed.filter(({ refused }) => refused)

  const failedNote = searchFailedNote(failed)
  const notes: Note[] = failedNote ? [failedNote] : []
  const stoppedNote =
    stopped &&
    `Stopped after ${stopped.done} of ${plural(stopped.total, "kind")}. Only those were searched.`
  if (stoppedNote) {
    notes.push({ id: "stopped", tone: "warning", text: stoppedNote })
  }
  if (manual) {
    notes.push({
      id: "manual",
      tone: "warning",
      text: "Not refreshed automatically. Use Refresh.",
    })
  }
  if (kindsNote !== null) {
    notes.push({ id: "kinds", tone: "warning", text: kindsNote })
  }
  if (queryNote !== null) {
    notes.push({ id: "query", tone: "muted", text: queryNote })
  }
  if (truncated.length > 0) {
    notes.push(searchLimitNote(truncated, scope, unfinished))
  }

  const { notice, write } = useCopyNotice(
    copy?.write ?? (() => Promise.resolve()),
  )
  // Copy as separate tables per kind. Add the names of kinds that could not be read so they are not
  // read as absent.
  const copyTables = (format: "markdown" | "tsv") => {
    if (!copy) return
    const tables = groups.map((group) => {
      const { columns, textOf } = groupShape(group, savedColumns, query)
      return {
        title: group.kind.label,
        columns,
        rows: group.table.rows.map((row) =>
          columns.map((column) => textOf(row, column)),
        ),
      }
    })
    const sources = [
      ...(truncated.length > 0
        ? [searchLimitNote(truncated, scope).source ?? ""]
        : []),
      // For kinds that keep showing previously read results, also write when they are from.
      ...(stoppedNote ? [stoppedNote] : []),
      ...(partial ? ["Not all kinds had been searched yet."] : []),
      ...(failed.length > 0
        ? [
            `Could not search: ${failed.map((failure) => `${failureName(failure)}${keptText(failure)}`).join("; ")}.`,
          ]
        : []),
    ]
    const text =
      format === "tsv"
        ? tsvText(tables)
        : markdownText(
            [
              `Context: ${copy.context}`,
              `Search: ${copy.search.trim()}`,
              matchCountText(hitCount),
              ...(copy.readAt === null
                ? []
                : [
                    `Read at ${localTime(new Date(copy.readAt).toISOString())}`,
                  ]),
              ...sources,
              ...(kindsNote === null ? [] : [kindsNote]),
            ],
            tables,
          )
    // TSV has no explanation, so add what is missing to the notice.
    write(text, [`Copied ${plural(shown, "row")}.`, ...sources].join(" "))
  }
  const copyEntries: MenuEntry[] =
    copy && shown > 0
      ? (["markdown", "tsv"] as const).map((format) => ({
          id: `copy-${format}`,
          label: `Copy table as ${format === "tsv" ? "TSV" : "Markdown"} (${plural(shown, "row")})`,
          select: () => copyTables(format),
        }))
      : []

  return (
    <section
      ref={section}
      tabIndex={-1}
      aria-label="Search results"
      className="flex min-h-0 min-w-0 flex-1 flex-col outline-none"
    >
      <ListHeader
        title="Search results"
        count={
          partial
            ? `${hitCount.toLocaleString("en-US")} so far`
            : loading
              ? null
              : matchCountText(hitCount)
        }
        loading={loading}
        // When shown alongside the count or selection, shorten it so that the kind count stays
        // visible.
        progress={
          partial || (picking && picking.items.length > 0)
            ? "Searching…"
            : "Searching all kinds…"
        }
        steps={steps}
        onStop={onStop}
        age={age}
        lastRead={lastRead}
        onRefresh={onRefresh}
        more={[...copyEntries, ...more]}
        status={notice}
        selection={
          picking && picking.items.length > 0 ? (
            <SelectionBar
              picking={picking}
              shown={() =>
                groups.flatMap(({ kind, table }) =>
                  table.rows.map((row) => picking.itemOf(kind, row)),
                )
              }
            />
          ) : null
        }
      />
      {shown > 0 && (
        <RowMenu
          className="flex min-h-0 flex-1 flex-col"
          entries={
            menuHit
              ? rowMenuEntries({
                  name: menuHit.row.name,
                  rowNamespace: menuHit.row.namespace,
                  namespace: namespaceOfRow(menuHit.kind, menuHit.row),
                  tabs: rowTabsOf(menuHit.kind),
                  works: rowWorksOf(menuHit.kind),
                  reference:
                    copy && (() => copy.referenceOf(menuHit.kind, menuHit.row)),
                  onOpen: (tab, work) =>
                    onSelect(menuHit.kind, menuHit.row, tab, work),
                  onCopy: (text) => write(text, "Copied"),
                  onShowNamespace,
                })
              : []
          }
        >
          {/* Stacks the per-kind tables in one scroll. A table renders only the rows visible
              within this scroll. The tables form one group: a single Tab stop, moving across
              tables with arrow keys and the like. Placed inside RowMenu so that the menu area
              includes the rows. */}
          <TableScrollArea className="min-h-0 flex-1">
            <SearchGroupTables
              groups={groups}
              query={query}
              rowHeight={rowHeight}
              savedColumns={savedColumns}
              follow={follow}
              picking={picking}
              onSelect={onSelect}
              onPoint={(kind, row) => setMenuHit({ kind, row })}
            />
            {/* Kinds still to come continue here. Keep the height after reading finishes, so as
                not to shift rows scrolled to the end. */}
            <p className="h-9 px-3 py-2 text-sm text-muted-foreground">
              {partial &&
                steps &&
                `Searching ${plural(steps.total - steps.done, "more kind")}…`}
            </p>
          </TableScrollArea>
        </RowMenu>
      )}
      {/* Notices increase and decrease when reading finishes or on background re-reads. Placed
          above, rows would shift, so place them below the results. */}
      <NoteLines notes={notes} below={shown > 0} />
      {refusals.length > 0 && (
        <SearchRefusals
          failures={refusals}
          onShowIdentity={onShowIdentity}
          below={shown > 0}
        />
      )}
      {namespacePrompt && (
        <div className="shrink-0 pt-3">
          <NamespacePrompt formRef={prompt} {...namespacePrompt} />
        </div>
      )}
      {/* When some kinds could not be read, we cannot say there is nothing. When some kinds were
          searched only in the first part, speak only of the searched range. */}
      {!loading && shown === 0 && failed.length === 0 && (
        <p className="p-3 text-sm text-muted-foreground">
          {truncated.length > 0 || stopped
            ? unfinished
              ? "No matches in the items searched. Press Enter or add a space to search the rest."
              : "No matches in the items searched"
            : "No matches"}
        </p>
      )}
    </section>
  )
}
