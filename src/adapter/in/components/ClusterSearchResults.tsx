import {
  type ComponentProps,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react"
import { useCopyNotice } from "@/adapter/in/components/copy-notice"
import { clockTime } from "@/adapter/in/components/date-time"
import { rowTabsOf, rowWorksOf } from "@/adapter/in/components/detail-tabs"
import { useFocusFallback } from "@/adapter/in/components/focus-fallback"
import { ListHeader } from "@/adapter/in/components/ListHeader"
import { Loading } from "@/adapter/in/components/Loading"
import { type Note, NoteLines } from "@/adapter/in/components/NoteLines"
import { RowMenu } from "@/adapter/in/components/RowMenu"
import { matchCountText } from "@/adapter/in/components/result-count"
import { rowMenuEntries } from "@/adapter/in/components/row-menu-entries"
import { SearchGroupTables } from "@/adapter/in/components/SearchGroupTables"
import { SearchRefusals } from "@/adapter/in/components/SearchRefusals"
import {
  searchFailedNote,
  searchLimitNote,
} from "@/adapter/in/components/scope-notes"
import type {
  ClusterResult,
  ClusterSearch,
} from "@/adapter/in/hooks/useClusterSearch"
import type { DetailTab } from "@/adapter/in/hooks/useDetailSections"
import { Button } from "@/adapter/in/ui/button"
import { TableScrollArea } from "@/adapter/in/ui/table"
import { withKeyColumns } from "@/domain/key-columns"
import { plural } from "@/domain/plural"
import {
  kindKey,
  type ResourceKind,
  type ResourceRef,
  type ResourceRow,
} from "@/domain/resource"

interface ClusterSearchResultsProps {
  search: ClusterSearch
  rowHeight: number
  savedColumns: Record<string, string[]>
  // Opens a row. For a row of another tab, moves to that tab. order is the row order of that tab's
  // section.
  onOpen: (
    tabId: string,
    target: ResourceRef,
    tab: DetailTab | undefined,
    order: readonly ResourceRef[],
    work?: string,
  ) => void
  onCopy: (text: string) => Promise<void>
  onClose: () => void
}

const hits = ({ groups }: ClusterResult) =>
  groups.reduce((sum, { table }) => sum + table.rows.length, 0)

const refOf = (kind: ResourceKind, row: ResourceRow): ResourceRef => ({
  kind,
  namespace: row.namespace,
  name: row.name,
})

// Whether something could not be read, so that absence cannot be claimed.
const isPartial = (result: ClusterResult) =>
  result.failed.length > 0 ||
  result.truncated.length > 0 ||
  result.kindsNote !== null ||
  result.namespaceNotes.length > 0

// Count in the heading. Adds the number of clusters that could not be searched and that were only
// partly searched.
function totalText(results: readonly ClusterResult[]) {
  const blocked = results.filter(({ state }) => state === "blocked").length
  const partial = results.filter(
    (result) =>
      result.state === "stopped" ||
      (result.state === "done" && isPartial(result)),
  ).length
  return [
    matchCountText(results.reduce((sum, result) => sum + hits(result), 0)),
    ...(blocked > 0 ? [`${plural(blocked, "cluster")} not searched`] : []),
    ...(partial > 0 ? [`${plural(partial, "cluster")} partly searched`] : []),
  ].join(", ")
}

// Result of running one search on all connected tabs. Split into a section per tab, showing
// failures to search separately from "not found".
export function ClusterSearchResults({
  search,
  rowHeight,
  savedColumns,
  onOpen,
  onCopy,
  onClose,
}: ClusterSearchResultsProps) {
  const { results, reading, estimate } = search
  const section = useRef<HTMLElement>(null)
  // The "⋯" holding the item that opened this view is removed along with the list heading.
  useEffect(() => section.current?.focus(), [])
  // When reading finishes while Stop still has focus.
  const stop = useRef<HTMLButtonElement>(null)
  useFocusFallback(stop, reading, section)
  const { notice, write } = useCopyNotice(onCopy)
  // Right-clicked row.
  const [menuHit, setMenuHit] = useState<{
    result: ClusterResult
    kind: ResourceKind
    row: ResourceRow
  } | null>(null)
  const open = (
    { id, groups }: ClusterResult,
    kind: ResourceKind,
    row: ResourceRow,
    tab?: DetailTab,
    work?: string,
  ) =>
    onOpen(
      id,
      refOf(kind, row),
      tab,
      groups.flatMap((group) =>
        group.table.rows.map((row) => refOf(group.kind, row)),
      ),
      ...(work ? [work] : []),
    )
  // The whole button is removed when pressed, so move first.
  const act = (go: () => void) => () => {
    section.current?.focus()
    go()
  }
  return (
    <section
      ref={section}
      tabIndex={-1}
      aria-label="Search results in all open clusters"
      className="flex min-h-0 min-w-0 flex-1 flex-col outline-none"
    >
      {results && (
        <ListHeader
          title="All open clusters"
          count={reading ? null : totalText(results)}
          loading={reading}
          progress="Searching…"
          onRefresh={search.start}
          status={notice}
        />
      )}
      <div className="flex flex-wrap items-center gap-2 border-b px-3 py-1.5 text-sm">
        <p className="min-w-0 flex-1 basis-60 wrap-anywhere">
          Search:{" "}
          <span className="font-mono text-xs">{search.text.trim()}</span>
          {search.readAt !== null && (
            <span className="text-muted-foreground">
              {` Read at ${clockTime(search.readAt)}. Not refreshed automatically.`}
            </span>
          )}
        </p>
        {reading && (
          <Button
            ref={stop}
            variant="outline"
            size="xs"
            onClick={act(search.stop)}
          >
            Stop
          </Button>
        )}
        {results && search.widen && (
          <Button variant="outline" size="xs" onClick={act(search.widen)}>
            Search all namespaces
          </Button>
        )}
        <Button variant="outline" size="xs" onClick={onClose}>
          Back to this cluster
        </Button>
      </div>
      {results === null ? (
        <div className="flex flex-col items-start gap-3 p-3 text-sm">
          <h2 className="font-heading text-base font-semibold">
            Search all open clusters
          </h2>
          <p>
            {`This search has no kind, so it reads every kind. It sends at least ${plural(estimate.requests, "list request")} to ${plural(estimate.clusters, "cluster")}. Add kind=… to the search to send fewer.`}
          </p>
          <Button size="sm" onClick={act(search.start)}>
            Search
          </Button>
        </div>
      ) : (
        // Each kind's table renders only the rows visible within this scroll.
        <RowMenu
          className="flex min-h-0 flex-1 flex-col"
          entries={
            menuHit
              ? rowMenuEntries({
                  name: menuHit.row.name,
                  rowNamespace: menuHit.row.namespace,
                  // Moving to a namespace and copying references assume this tab's connection, so
                  // they are not offered here, where rows of other clusters are also listed.
                  namespace: null,
                  onShowNamespace: () => {},
                  tabs: rowTabsOf(menuHit.kind),
                  works: rowWorksOf(menuHit.kind),
                  onOpen: (tab, work) =>
                    open(menuHit.result, menuHit.kind, menuHit.row, tab, work),
                  onCopy: (text) => write(text, "Copied"),
                })
              : []
          }
        >
          <TableScrollArea className="min-h-0 flex-1 scroll-pt-9">
            {results.map((result) => (
              <Cluster
                key={result.id}
                result={result}
                rowHeight={rowHeight}
                savedColumns={savedColumns}
                onSelect={(kind, row, tab) => open(result, kind, row, tab)}
                onPoint={(kind, row) => setMenuHit({ result, kind, row })}
              />
            ))}
          </TableScrollArea>
        </RowMenu>
      )}
    </section>
  )
}

function Cluster({
  result,
  rowHeight,
  savedColumns,
  onSelect,
  onPoint,
}: { result: ClusterResult } & Pick<
  ComponentProps<typeof SearchGroupTables>,
  "rowHeight" | "savedColumns" | "onSelect" | "onPoint"
>) {
  const { name, state, truncated, failed, total, done } = result
  const groups = useMemo(
    () =>
      result.groups.map(({ kind, table }) => ({
        kind,
        table: withKeyColumns(table, savedColumns[kindKey(kind)]),
      })),
    [result.groups, savedColumns],
  )
  const failedNote = searchFailedNote(failed)
  const notes: Note[] = [
    ...result.namespaceNotes.map((text) => ({
      id: text,
      tone: "warning" as const,
      text,
    })),
    ...(failedNote ? [failedNote] : []),
    ...(result.kindsNote
      ? [{ id: "kinds", tone: "warning" as const, text: result.kindsNote }]
      : []),
    ...(truncated.length > 0 ? [searchLimitNote(truncated, result.scope)] : []),
  ]
  const refusals = failed.filter(({ refused }) => refused)
  return (
    <section className="border-b pb-2">
      {/* Keep it at the top edge so that it is clear which cluster a table belongs to even after
          scrolling. The height matches scroll-pt of TableScrollArea. */}
      <h3 className="sticky top-0 z-20 flex h-9 items-baseline gap-2 bg-background px-3 pt-3 pb-1 text-sm font-semibold">
        <span className="min-w-0 truncate" title={name}>
          {name}
        </span>
        {(state === "done" || state === "stopped") && (
          <span className="shrink-0 text-xs font-normal text-muted-foreground">
            {matchCountText(hits(result))}
          </span>
        )}
      </h3>
      {/* Always render the container so that finishing reading is announced. */}
      <div role="status" className="px-3 text-sm">
        {state === "reading" && (
          <>
            <Loading label="Searching…" />
            {/* Do not announce the number that changes each time a kind finishes reading. */}
            <span aria-hidden="true" className="text-muted-foreground">
              {` ${done} of ${plural(total, "kind")}`}
            </span>
          </>
        )}
        {state === "done" && groups.length > 0 && (
          <span className="sr-only">{matchCountText(hits(result))}</span>
        )}
        {state === "blocked" && <p className="text-warning">{result.reason}</p>}
        {state === "stopped" && (
          <p className="text-warning">
            {`Stopped after ${done} of ${plural(total, "kind")}. Only those were searched.`}
          </p>
        )}
        {state === "done" && groups.length === 0 && (
          <p className="text-muted-foreground">
            {isPartial(result)
              ? "No matches in what could be searched"
              : "No matches"}
          </p>
        )}
      </div>
      <NoteLines notes={notes} />
      {refusals.length > 0 && <SearchRefusals failures={refusals} />}
      <SearchGroupTables
        groups={groups}
        query={result.query ?? undefined}
        rowHeight={rowHeight}
        savedColumns={savedColumns}
        cluster={name}
        onSelect={onSelect}
        onPoint={onPoint}
      />
    </section>
  )
}
