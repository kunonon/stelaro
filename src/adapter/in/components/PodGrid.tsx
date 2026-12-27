import type { ReactNode } from "react"
import { Loading } from "@/adapter/in/components/Loading"
import type { PodColumn } from "@/adapter/in/components/pod-column"
import { openRowOnKey } from "@/adapter/in/components/row-keys"
import { Button } from "@/adapter/in/ui/button"
import {
  Table,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
  VirtualTableBody,
} from "@/adapter/in/ui/table"
import { nextSort, type Sort, sortRows } from "@/domain/columns"
import { cappedNote } from "@/domain/read-note"
import {
  POD_KIND,
  type ResourceRow,
  type ResourceTable,
} from "@/domain/resource"
import { rowStatus, rowTone } from "@/domain/row-tone"

// Up to this many rows, always draw them all (they fit within the table height limit). The width is
// determined by content alone and does not wobble, so no estimated width is set. The estimate from
// character count is wider than the actual text and would scroll horizontally even with few rows.
const ALWAYS_DRAWN = 7
// Table height limit (px). Up to 7 Workload rows fit, and from the 8th the row is cut midway,
// showing that there is more.
const MAX_HEIGHT = 360
// Rows with two-tier cells. In a table that renders only visible rows, every row has the same
// height.
const ROW_HEIGHT = 44

// Two-tier cell. So that it is readable over row colors (failed, starting) and hover backgrounds,
// the lower tier is distinguished by size, not color.
export function TwoLines({
  first,
  second,
}: {
  first: ReactNode
  second: ReactNode
}) {
  return (
    <>
      <div className="leading-5">{first}</div>
      <div className="text-xs leading-4">{second}</div>
    </>
  )
}

// Sentences for why the Pod list could not be read, loading, and cut off at the limit.
export function PodsStatus({
  table,
  error,
  onRetry,
}: {
  table: ResourceTable | null
  error: string
  onRetry: () => void
}) {
  return (
    <>
      {error && (
        <div className="mb-1.5 flex items-center gap-3">
          <p role="alert" className="min-w-0 break-words text-destructive">
            {table ? "Could not refresh pods" : "Cannot list pods"}: {error}
          </p>
          {/* Once read successfully, it is re-read automatically, so not shown. */}
          {!table && (
            <Button
              variant="outline"
              size="sm"
              onClick={(event) => {
                // On re-read this button is removed along with the reason, so move focus to the
                // heading. In the Pods tab without a heading, move to the tab content.
                const button = event.currentTarget
                const next =
                  button
                    .closest("section")
                    ?.querySelector<HTMLElement>("h3 button") ??
                  button.closest<HTMLElement>('[role="tabpanel"]')
                next?.focus()
                onRetry()
              }}
            >
              Retry
            </Button>
          )}
        </div>
      )}
      {!table && !error && <Loading label="Loading pods…" />}
      {table?.truncated && (
        <p className="mb-1.5 text-muted-foreground">{cappedNote("pods")}</p>
      )}
    </>
  )
}

// So that the rest of the overview is not pushed far away even with many items, cap the height,
// scroll inside, and render only visible rows.
export function PodGrid<Row>({
  title,
  table,
  rows,
  columns,
  rowOf,
  keyOf = (row) => rowOf(row)?.key ?? "",
  sort,
  onSort,
  fill = false,
  onOpen,
}: {
  title: string
  table: ResourceTable
  rows: readonly Row[]
  columns: PodColumn<Row>[]
  // null for a row without a Pod (a StatefulSet ordinal that has no Pod yet). Such a row cannot be
  // opened.
  rowOf: (row: Row) => ResourceRow | null
  // Row key. Needed only when there are rows without a Pod.
  keyOf?: (row: Row) => string
  // Sort chosen by heading. While null, the passed order.
  sort: Sort | null
  onSort: (sort: Sort | null) => void
  // No height limit; use the remaining height of the container.
  fill?: boolean
  onOpen: (row: ResourceRow) => void
}) {
  const orderBy = columns.find(({ name }) => name === sort?.column)?.sortValue
  const sorted =
    sort && orderBy ? sortRows(rows, orderBy, sort.descending) : rows
  if (rows.length === 0) return null
  return (
    <div
      className={fill ? "flex min-h-40 flex-1 flex-col" : "flex flex-col"}
      style={fill ? undefined : { maxHeight: MAX_HEIGHT }}
    >
      <Table
        role="grid"
        aria-label={title}
        rowHeight={ROW_HEIGHT}
        aria-rowcount={rows.length + 1}
      >
        <TableHeader>
          <TableRow aria-rowindex={1}>
            {columns.map(({ name, width }) => (
              <TableHead
                key={name}
                className="h-7"
                // Add the left and right margins (px-2).
                style={
                  rows.length > ALWAYS_DRAWN
                    ? {
                        minWidth: `calc(${Math.ceil(rows.reduce((widest, row) => Math.max(widest, width(row)), 0))}ch + 1rem)`,
                      }
                    : undefined
                }
                sort={
                  sort?.column !== name
                    ? null
                    : sort.descending
                      ? "descending"
                      : "ascending"
                }
                onSort={() => onSort(nextSort(sort, name))}
              >
                {name}
              </TableHead>
            ))}
          </TableRow>
        </TableHeader>
        <VirtualTableBody
          count={sorted.length}
          rowHeight={ROW_HEIGHT}
          rowKey={(index) => keyOf(sorted[index])}
          focusable
        >
          {(index, rowProps) => {
            const line = sorted[index]
            const row = rowOf(line)
            const cells = columns.map(({ name, cell }) => (
              <TableCell key={name}>{cell(line)}</TableCell>
            ))
            if (!row) return <TableRow {...rowProps}>{cells}</TableRow>
            const tone = rowTone(POD_KIND, table.columns, row)
            const status = rowStatus(POD_KIND, table.columns, row)
            return (
              <TableRow
                {...rowProps}
                tone={tone}
                // Flash when a re-read changes Status or color (same as the list).
                flashOn={
                  status === null ? undefined : `${status}|${tone ?? ""}`
                }
                className="cursor-pointer"
                onClick={() => onOpen(row)}
                onKeyDown={(event) => openRowOnKey(event, () => onOpen(row))}
              >
                {cells}
              </TableRow>
            )
          }}
        </VirtualTableBody>
      </Table>
    </div>
  )
}
