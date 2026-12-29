import { useMemo, useRef } from "react"
import { columnHeading } from "@/adapter/in/components/column-heading"
import { rowTabsOf } from "@/adapter/in/components/detail-tabs"
import { RowNote } from "@/adapter/in/components/RowNote"
import {
  holdTextSelection,
  openRowOnKey,
  openTabOnKey,
  pickOnClick,
  pickOnKey,
} from "@/adapter/in/components/row-keys"
import { PickedMark } from "@/adapter/in/components/SelectionBar"
import { groupShape } from "@/adapter/in/components/search-group-shape"
import type { DetailTab } from "@/adapter/in/hooks/useDetailSections"
import type { RowPicking } from "@/adapter/in/hooks/useRowSelection"
import {
  Table,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
  VirtualTableBody,
} from "@/adapter/in/ui/table"
import type { BulkItem } from "@/domain/bulk-change"
import { availableColumns, columnWidths } from "@/domain/columns"
import { isKeyColumn } from "@/domain/key-columns"
import {
  kindKey,
  type ResourceKind,
  type ResourceRef,
  type ResourceRow,
  type ResourceTable,
  type SearchGroup,
} from "@/domain/resource"
import { rowNote, rowStatus, rowTone } from "@/domain/row-tone"
import type { Query } from "@/domain/search-query"

// Sequence of per-kind tables of rows found by search. Placed inside TableScrollArea.
export function SearchGroupTables({
  groups,
  query,
  rowHeight,
  savedColumns,
  cluster,
  follow = null,
  picking,
  onSelect,
  onPoint,
}: {
  // Values of label and annotation columns are added before passing (withKeyColumns).
  groups: readonly SearchGroup[]
  query?: Query
  rowHeight: number
  savedColumns: Record<string, string[]>
  // Name of this cluster when results of several clusters are listed. Lowers the heading by one
  // level and adds it to the table name.
  cluster?: string
  // Resource opened from the results and shown in the detail pane. When stepping to the previous or
  // next, the current row follows.
  follow?: ResourceRef | null
  // Selection of rows for bulk operations (same as ResourceList). A range can span the kind tables.
  picking?: RowPicking & {
    itemOf: (kind: ResourceKind, row: ResourceRow) => BulkItem | null
  }
  onSelect: (kind: ResourceKind, row: ResourceRow, tab?: DetailTab) => void
  // Row that was right-clicked or long-pressed.
  onPoint?: (kind: ResourceKind, row: ResourceRow) => void
}) {
  const Heading = cluster ? "h4" : "h3"
  // Minimum width per kind and column (in characters). Matched to the longest cell across all rows
  // so that column widths do not wobble when the rendered rows change. Cached per table so that
  // earlier tables are not recounted while kinds arrive one by one.
  const measured = useRef(new WeakMap<ResourceTable, Map<string, number>>())
  const widths = useMemo(
    () =>
      new Map(
        groups.map(({ kind, table }) => {
          let found = measured.current.get(table)
          if (!found) {
            const names = availableColumns(table)
            const longest = columnWidths(table, names)
            found = new Map(names.map((name, at) => [name, longest[at]]))
            measured.current.set(table, found)
          }
          return [kindKey(kind), found]
        }),
      ),
    [groups],
  )
  const pickOrder = () =>
    picking
      ? groups.flatMap(({ kind, table }) =>
          table.rows.map((row) => picking.itemOf(kind, row)),
        )
      : []
  return groups.map((group) => {
    const { kind, table } = group
    const { columns, textOf } = groupShape(group, savedColumns, query)
    const rowTabs = rowTabsOf(kind)
    return (
      // Give the name only to the table (grid). Giving it to the section too would read a named
      // region and a grid twice under the same name, and add as many landmarks as there are kinds.
      <section key={kindKey(kind)}>
        <Heading className="flex items-baseline gap-2 px-3 pt-3 pb-1 text-sm font-semibold">
          {kind.label}
          <span className="text-xs font-normal text-muted-foreground">
            {table.rows.length}
          </span>
        </Heading>
        {/* It is a table whose rows are navigated by key, so expose it as a grid, with the kind
            name as the grid's name. */}
        <Table
          role="grid"
          aria-label={cluster ? `${kind.label} in ${cluster}` : kind.label}
          rowHeight={rowHeight}
          aria-rowcount={table.rows.length + 1}
          aria-multiselectable={picking?.items.length ? true : undefined}
        >
          <TableHeader>
            <TableRow aria-rowindex={1}>
              {columns.map((column) => (
                <TableHead
                  key={column}
                  title={isKeyColumn(column) ? column : undefined}
                  // Add the left and right padding (px-2).
                  style={{
                    minWidth: `calc(${widths.get(kindKey(kind))?.get(column) ?? column.length}ch + 1rem)`,
                  }}
                >
                  {columnHeading(column, columns)}
                </TableHead>
              ))}
            </TableRow>
          </TableHeader>
          <VirtualTableBody
            count={table.rows.length}
            rowHeight={rowHeight}
            rowKey={(index) => table.rows[index].key}
            focusable
            onExtend={
              picking && ((from, to) => picking.extend(pickOrder(), to, from))
            }
            follow={
              follow && kindKey(follow.kind) === kindKey(kind)
                ? (table.rows.find(
                    (row) =>
                      row.name === follow.name &&
                      row.namespace === follow.namespace,
                  )?.key ?? null)
                : null
            }
          >
            {(index, rowProps) => {
              const row = table.rows[index]
              const tone = rowTone(kind, table.columns, row)
              const status = rowStatus(kind, table.columns, row)
              const note = rowNote(kind, row)
              const noted = columns.includes("Name") ? "Name" : columns[0]
              const item = picking?.itemOf(kind, row) ?? null
              const picked = item !== null && picking?.has(item.uid) === true
              return (
                <TableRow
                  {...rowProps}
                  {...(picking?.items.length && { "aria-selected": picked })}
                  picked={picked}
                  tone={tone}
                  // Flash when Status or color changes on re-read (same as the list).
                  flashOn={
                    status === null ? undefined : `${status}|${tone ?? ""}`
                  }
                  className="cursor-pointer"
                  onMouseDown={(event) => holdTextSelection(event, picking)}
                  onClick={(event) => {
                    if (!pickOnClick(event, picking, item, pickOrder))
                      onSelect(kind, row)
                  }}
                  onContextMenu={() => onPoint?.(kind, row)}
                  // A long press opens the menu without going through contextmenu.
                  onTouchStart={() => onPoint?.(kind, row)}
                  onKeyDown={(event) => {
                    pickOnKey(event, picking, item)
                    openRowOnKey(event, () => onSelect(kind, row))
                    openTabOnKey(event, rowTabs, (tab) =>
                      onSelect(kind, row, tab),
                    )
                  }}
                >
                  {columns.map((column, at) => (
                    <TableCell key={column}>
                      {picked && at === 0 && <PickedMark />}
                      {textOf(row, column)}
                      {note && column === noted && <RowNote>{note}</RowNote>}
                    </TableCell>
                  ))}
                </TableRow>
              )
            }}
          </VirtualTableBody>
        </Table>
      </section>
    )
  })
}
