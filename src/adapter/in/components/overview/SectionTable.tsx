import { Fragment, type ReactNode, useId, useRef, useState } from "react"
import { useFocusPanelOnRemoval } from "@/adapter/in/components/overview/focus-panel"
import { JumpButton } from "@/adapter/in/components/overview/JumpButton"
import { ChevronDownIcon } from "@/adapter/in/ui/icons"
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/adapter/in/ui/table"
import { nextSort, type Sort, sortRows } from "@/domain/columns"

// Number of rows shown at first. The rest appear with "Show all".
const ROW_LIMIT = 40

const ROW_HEIGHT = 28

export interface SectionColumn<Row> {
  name: string
  cell: (row: Row) => ReactNode
  // The value used for sorting. Without it the column cannot be sorted.
  sortValue?: (row: Row) => number | string | null
  // Cells do not wrap by default. Columns holding long text or URLs wrap so that they are readable
  // within the detail pane width.
  // A wrapping column shrinks to its heading's width when next to a non-wrapping one, so wide gets
  // a minimum width.
  wrap?: "narrow" | "wide"
}

// The button that opens and closes a row. When a background re-read replaces the rows, only this
// button can be removed while the section stays.
function RowToggle({
  open,
  contentId,
  onClick,
  children,
}: {
  open: boolean
  contentId: string
  onClick: () => void
  children: ReactNode
}) {
  const button = useRef<HTMLButtonElement>(null)
  useFocusPanelOnRemoval(button)
  return (
    <button
      ref={button}
      type="button"
      aria-expanded={open}
      aria-controls={open ? contentId : undefined}
      className="-ml-1 inline-flex items-center gap-1 rounded-sm pr-1 text-left outline-none focus-visible:ring-2 focus-visible:ring-ring"
      onClick={onClick}
    >
      <ChevronDownIcon
        className={`size-3.5 shrink-0 text-muted-foreground transition-transform motion-reduce:transition-none ${open ? "" : "-rotate-90"}`}
      />
      {children}
    </button>
  )
}

// A table inside an overview section. At most 7 columns (more do not fit the pane width).
export function SectionTable<Row>({
  label,
  columns,
  rows,
  rowKey,
  detail,
  onRowClick,
}: {
  // The table name used for screen readers
  label: string
  columns: SectionColumn<Row>[]
  rows: readonly Row[]
  rowKey: (row: Row, index: number) => string
  // The content shown below when a row is opened. A row returning null cannot be opened.
  detail?: (row: Row) => ReactNode | null
  // When a non-openable row is pressed. For the keyboard, make the same thing possible with a link
  // or button inside the row.
  onRowClick?: (row: Row) => void
}) {
  const detailId = useId()
  const [sort, setSort] = useState<Sort | null>(null)
  const [all, setAll] = useState(false)
  const [opened, setOpened] = useState<readonly string[]>([])
  // A key from the original order is bound to each row, so that sorting does not mix up rows.
  // Element IDs are built from the original order number, not from the key, which can contain
  // spaces (aria-controls is a space-separated list of IDs).
  const keyed = rows.map((row, index) => ({
    row,
    key: rowKey(row, index),
    contentId: `${detailId}-${index}`,
  }))
  const keyOf = columns.find(({ name }) => name === sort?.column)?.sortValue
  const sorted =
    sort && keyOf
      ? sortRows(keyed, ({ row }) => keyOf(row), sort.descending)
      : keyed
  const shown = all ? sorted : sorted.slice(0, ROW_LIMIT)
  return (
    <>
      <Table rowHeight={ROW_HEIGHT} scrollLabel={label}>
        <TableHeader>
          <TableRow>
            {columns.map(({ name, sortValue }) => (
              <TableHead
                key={name}
                sort={
                  sort?.column !== name
                    ? null
                    : sort.descending
                      ? "descending"
                      : "ascending"
                }
                onSort={
                  sortValue && (() => setSort((now) => nextSort(now, name)))
                }
              >
                {name}
              </TableHead>
            ))}
          </TableRow>
        </TableHeader>
        <TableBody>
          {shown.map(({ row, key, contentId }) => {
            const content = detail?.(row) ?? null
            const open = content !== null && opened.includes(key)
            const toggle = () =>
              setOpened((now) =>
                now.includes(key)
                  ? now.filter((entry) => entry !== key)
                  : [...now, key],
              )
            return (
              <Fragment key={key}>
                {/* An arrow indicates that it is open. The "background while open" added by the
                    table component is removed, because it makes subdued text such as times hard
                    to read. */}
                <TableRow
                  className={`has-aria-expanded:[background-image:none] ${content === null && !onRowClick ? "" : "cursor-pointer"}`}
                  // Pressing anywhere on the row toggles it. Buttons and links inside do their own
                  // job, and selecting text does nothing.
                  onClick={
                    content === null && !onRowClick
                      ? undefined
                      : ({ target }) => {
                          if (
                            target instanceof Element &&
                            !target.closest("a, button") &&
                            !window.getSelection()?.toString()
                          )
                            content === null ? onRowClick?.(row) : toggle()
                        }
                  }
                >
                  {columns.map(({ name, cell, wrap }, at) => {
                    const value =
                      at === 0 && content !== null ? (
                        <RowToggle
                          open={open}
                          contentId={contentId}
                          onClick={toggle}
                        >
                          {cell(row)}
                        </RowToggle>
                      ) : (
                        cell(row)
                      )
                    return (
                      <TableCell
                        key={name}
                        className={
                          wrap
                            ? "py-1 whitespace-normal wrap-anywhere"
                            : // Link buttons wrap on their own, so stop that here in non-wrapping columns
                              "py-1 [&_[data-slot=button]]:whitespace-nowrap"
                        }
                      >
                        {wrap === "wide" ? (
                          <div className="min-w-48">{value}</div>
                        ) : (
                          value
                        )}
                      </TableCell>
                    )
                  })}
                </TableRow>
                {open && (
                  <TableRow
                    id={contentId}
                    className="hover:[background-image:none] has-aria-expanded:[background-image:none]"
                  >
                    <TableCell
                      colSpan={columns.length}
                      className="py-2 pl-7 whitespace-normal wrap-anywhere"
                    >
                      {content}
                    </TableCell>
                  </TableRow>
                )}
              </Fragment>
            )
          })}
        </TableBody>
      </Table>
      {rows.length > ROW_LIMIT && (
        // Replaced by the reverse operation on the same button, so that pressing it does not remove
        // it (focus is not lost)
        <div className="mt-1.5">
          <JumpButton onClick={() => setAll(!all)}>
            {all
              ? `Show first ${ROW_LIMIT}`
              : `Show all ${rows.length.toLocaleString("en-US")}`}
          </JumpButton>
        </div>
      )}
    </>
  )
}
