import { cn } from "cn"
import type * as React from "react"
import {
  createContext,
  Fragment,
  useContext,
  useEffect,
  useId,
  useImperativeHandle,
  useLayoutEffect,
  useRef,
  useState,
} from "react"
import { ArrowDownIcon, ArrowUpIcon } from "@/adapter/in/ui/icons"
import { useOverflow } from "@/adapter/in/ui/overflow"

// The scrolling element VirtualTableBody looks at to decide the visible range.
// The outer TableScrollArea element if present, otherwise the outer div of Table.
// undefined means outside TableScrollArea, null means the element has not been rendered yet.
const ScrollerContext = createContext<HTMLElement | null | undefined>(undefined)

// Where focusable tables inside TableScrollArea report their count, key and tbody.
type GroupTable = {
  count: number
  rowKey: (index: number) => string
  body: HTMLTableSectionElement | null
}
// The current row of a group. table is the id that identifies the table.
type GroupCurrent = { table: string; key: string; index: number }
// State that makes the focusable tables inside TableScrollArea behave like one table.
// The current row is held only here (held per table, there would be as many Tab stops as tables).
type RowGroup = {
  // null until a row is selected (focused or moved by keys).
  current: GroupCurrent | null
  // The id of the table whose first row is the Tab stop while current is null.
  first: string | null
  setCurrent: (next: GroupCurrent) => void
  tables: Map<string, GroupTable>
  // The id of the table to move focus to after rendering.
  moved: { current: string | null }
}
const RowGroupContext = createContext<RowGroup | null>(null)

// Orders the tables of the group as rendered (DOM order). Tables without rows are excluded.
function orderedTables(tables: Map<string, GroupTable>) {
  return [...tables]
    .filter(([, table]) => table.count > 0 && table.body !== null)
    .sort(([, a], [, b]) =>
      a.body &&
      b.body &&
      a.body.compareDocumentPosition(b.body) & Node.DOCUMENT_POSITION_FOLLOWING
        ? -1
        : 1,
    )
}

// Converts a serial position across the ordered tables into which table and row. Out of range is
// pulled to the ends.
function locateRow(
  tables: [string, Pick<GroupTable, "count">][],
  position: number,
) {
  const total = tables.reduce((sum, [, table]) => sum + table.count, 0)
  let rest = Math.min(total - 1, Math.max(0, position))
  for (const [id, table] of tables) {
    if (rest < table.count) return { id, index: rest }
    rest -= table.count
  }
  return null
}

// The height (px) left for the overlaid horizontal scrollbar.
// The WebKitGTK bar is wider than drawn and receives presses up to 21px from the bottom edge
// (confirmed on a real screen).
const SCROLLBAR_SPACE = 22

// rowHeight can specify the row height (px) including the header. 40px if not specified.
// The outer element handles vertical and horizontal scrolling, so the parent decides the height.
// When overflowing sideways in an environment where the scrollbar overlays the content, leaves bar
// space below so the last row can be pressed.
// Passing scrollLabel makes the outer element keyboard reachable (a table without focusable
// elements in its rows can be scrolled with arrow keys).
function Table({
  className,
  rowHeight,
  scrollLabel,
  style,
  ...props
}: React.ComponentProps<"table"> & {
  rowHeight?: number
  scrollLabel?: string
}) {
  const area = useContext(ScrollerContext)
  const [container, setContainer] = useState<HTMLDivElement | null>(null)
  const { left, right } = useOverflow(container)
  // In environments where the bar takes space, the inner height is reduced by the bar.
  const barOverlaps =
    (left || right) && container?.offsetHeight === container?.clientHeight
  return (
    // If there is an outer TableScrollArea, it handles vertical scrolling, so do not pass our own
    // div.
    <ScrollerContext value={area === undefined ? container : area}>
      <div
        ref={setContainer}
        data-slot="table-container"
        className={cn(
          // When scrolling to show a row, leave the header height so the row is not hidden under
          // the header that stays at the top.
          "relative size-full scroll-pt-10 overflow-auto",
          scrollLabel &&
            "outline-none focus-visible:ring-3 focus-visible:ring-inset focus-visible:ring-ring",
        )}
        style={{
          scrollPaddingTop: rowHeight,
          paddingBottom: barOverlaps ? SCROLLBAR_SPACE : undefined,
        }}
        {...(scrollLabel && {
          role: "region",
          "aria-label": scrollLabel,
          tabIndex: 0,
        })}
      >
        <table
          data-slot="table"
          className={cn("w-full caption-bottom text-sm", className)}
          style={
            rowHeight === undefined
              ? style
              : ({
                  "--table-row-height": `${rowHeight}px`,
                  ...style,
                } as React.CSSProperties)
          }
          {...props}
        />
      </div>
    </ScrollerContext>
  )
}

// The element that handles vertical scrolling. Placed outside the tables when several tables are
// laid out in one scroll.
// The VirtualTableBody inside decides the visible range relative to this element.
// The focusable tables inside behave as one group. There is one Tab stop for the whole group, and.
// keys such as arrows move across tables (so that a search result of tables per kind can be exited
// with one Tab).
function TableScrollArea({
  className,
  ...props
}: Omit<React.ComponentProps<"div">, "ref">) {
  const [element, setElement] = useState<HTMLDivElement | null>(null)
  const [current, setCurrent] = useState<GroupCurrent | null>(null)
  // The id of the table (the first table) that holds the Tab stop before a row is selected.
  const [first, setFirst] = useState<string | null>(null)
  const tables = useRef(new Map<string, GroupTable>()).current
  const moved = useRef<string | null>(null)
  // The serial position of the current row within the group. Used to make the row at the same
  // position current when the current row's table disappears.
  const position = useRef(0)
  // Whether focus was inside the group before the re-render. When the current row's table is
  // removed, focus falls to body.
  const hadFocus = element?.contains(document.activeElement) ?? false

  // Runs after the layout effects (registration) of the inner tables.
  useLayoutEffect(() => {
    const order = orderedTables(tables)
    if (order.length === 0) return
    let offset = 0
    for (const [id, table] of order) {
      if (id === current?.table) {
        // The position of the current row may be from before the table remembered it anew after
        // sorting, so read it from the Tab stop row.
        const row = table.body?.querySelector(":scope > [tabindex='0']")
        position.current =
          offset +
          (row ? Number(row.getAttribute("data-row-index")) : current.index)
        return
      }
      offset += table.count
    }
    // Before a row is selected, the first row of the first table. It is not held as the current
    // row, so that it follows the top even if a table later appears above.
    if (!current) {
      if (first !== order[0][0]) setFirst(order[0][0])
      return
    }
    // If the current row's table disappears (no more matches of that kind), use the row at the same
    // serial position.
    const found = locateRow(order, position.current)
    const table = found && tables.get(found.id)
    if (!found || !table) return
    setCurrent({
      table: found.id,
      key: table.rowKey(found.index),
      index: found.index,
    })
    // When another component (such as a detail pane that opened a row) took focus, do not take it
    // back.
    if (
      hadFocus &&
      (document.activeElement === null ||
        document.activeElement === document.body)
    )
      moved.current = found.id
  })

  return (
    <ScrollerContext value={element}>
      <RowGroupContext value={{ current, first, setCurrent, tables, moved }}>
        <div
          ref={setElement}
          data-slot="table-scroll-area"
          className={cn("overflow-auto", className)}
          {...props}
        />
      </RowGroupContext>
    </ScrollerContext>
  )
}

function TableHeader({ className, ...props }: React.ComponentProps<"thead">) {
  return (
    <thead
      data-slot="table-header"
      className={cn("[&_tr]:border-b", className)}
      {...props}
    />
  )
}

function TableBody({ className, ...props }: React.ComponentProps<"tbody">) {
  return (
    <tbody
      data-slot="table-body"
      className={cn("[&_tr:last-child]:border-0", className)}
      {...props}
    />
  )
}

// The number of extra rows drawn before and after the visible range, to make blank space before
// drawing less visible on fast scrolls.
const OVERSCAN = 10
// The number of rows drawn from the top when the height of the scrolling element cannot be measured
// (test environment, hidden tab, first render).
// Falling back to drawing all rows would draw the maximum number of rows in a hidden tab.
const FALLBACK_ROWS = 50

// The attributes VirtualTableBody passes per row. The caller spreads them into TableRow as is.
// In a focusable table, the current row is conveyed as the selected row with aria-selected (a
// single selection that follows focus).
type VirtualRowProps = {
  "aria-rowindex": number
  "aria-selected"?: boolean
  tabIndex?: 0 | -1
  "data-row-index": number
}

// The drawn range [start, end) and the measured row spacing (px). null if the spacing is not
// measured yet.
type VirtualView = { start: number; end: number; pitch: number | null }

const rowIndexOf = (target: EventTarget | null) => {
  const row = target instanceof Element && target.closest("[data-row-index]")
  return row ? Number(row.getAttribute("data-row-index")) : null
}

export interface TableControls {
  focusRow: (pick: (current: number | null) => number | null) => void
}

// A tbody that draws only visible rows. Used for tables whose row count grows up to the limit
// (lists, search results, events).
// Row height is constant (cells do not wrap). Rows not drawn are filled with blank rows that have
// only height.
// count is the total number of rows, rowHeight the expected height of one row (px), rowKey the key
// identifying a row, and children draws the row at index.
// controls' focusRow moves the current row and focus from the current row (null if none yet) to the
// chosen row, including rows not drawn.
// A focusable table has one Tab stop row (the current row) and moves it by ↑ ↓ one row, Page Up and
// Page Down by the number of visible rows,
// and Home and End to the first and last. Inside TableScrollArea, the focusable tables inside move
// together like one table.
// The current row stays drawn even when scrolled outside the drawn range (removing it would drop
// focus to body and Tab could not enter the table).
// A keepScrollOnInsert table does not move the first visible row when rows are inserted above while
// not at the top,
// so that in a table that adds new rows at the top (Operation Log), the row being read does not
// move away while reading old rows.
function VirtualTableBody({
  count,
  rowHeight,
  rowKey,
  focusable = false,
  keepScrollOnInsert = false,
  controls,
  follow = null,
  onExtend,
  children,
  onFocus,
  onKeyDown,
  ...props
}: Omit<React.ComponentProps<"tbody">, "children"> & {
  // Used only by focusable tables outside TableScrollArea.
  controls?: React.Ref<TableControls>
  // In a focusable table, the key of the row to make current without moving focus. Applied once
  // when it changes, and does nothing for a missing row.
  follow?: string | null
  // In a focusable table, when the current row is moved with Shift and ↑ or ↓. Passes the row keys
  // before and after the move (for range selection).
  // Tables that do not pass it do not move with Shift arrows.
  onExtend?: (from: string, to: string) => void
  count: number
  rowHeight: number
  rowKey: (index: number) => string
  focusable?: boolean
  keepScrollOnInsert?: boolean
  children: (index: number, row: VirtualRowProps) => React.ReactNode
}) {
  const scroller = useContext(ScrollerContext) ?? null
  const bodyRef = useRef<HTMLTableSectionElement>(null)
  // Focusable tables inside TableScrollArea let the group hold the current row.
  const rowGroup = useContext(RowGroupContext)
  const group = focusable ? rowGroup : null
  const tableId = useId()
  // Scroll state is held only here, so that the parent (sorting thousands of rows) is not
  // re-rendered on every scroll.
  const [view, setView] = useState<VirtualView>({
    start: 0,
    end: FALLBACK_ROWS,
    pitch: null,
  })
  // The current row. Held by key so that it stays the same row after sorting and reloading. index
  // is the last seen position,
  // used to make the row at the same position current when that row disappears. null is the first
  // row.
  const [ownCurrent, setOwnCurrent] = useState<{
    key: string
    index: number
  } | null>(null)
  // Inside a group, this table has the current row only when the group's current row points to this
  // table.
  const holdsCurrent =
    group === null ||
    (group.current === null
      ? group.first === tableId
      : group.current.table === tableId)
  const current =
    group === null ? ownCurrent : holdsCurrent ? group.current : null
  const setCurrent = (next: { key: string; index: number }) => {
    if (group === null) setOwnCurrent(next)
    else group.setCurrent({ table: tableId, ...next })
  }
  // The current row was moved with keys. After rendering, move focus to that row (inside a group,
  // use group.moved).
  const moved = useRef(false)
  // In a keepScrollOnInsert table, the first visible row at the last measurement. null when at the
  // top.
  // key is read with the rowKey at measurement time (rowKey after re-rendering refers to the new
  // order).
  const anchor = useRef<{ key: string; index: number } | null>(null)

  const currentIndex = (() => {
    if (!focusable || count === 0 || !holdsCurrent) return -1
    if (!current) return 0
    if (current.index < count && rowKey(current.index) === current.key)
      return current.index
    for (let index = 0; index < count; index++) {
      if (rowKey(index) === current.key) return index
    }
    return Math.min(current.index, count - 1)
  })()
  // The row moved to by controls. Moving by pressing a button with the mouse does not show the
  // focus ring, so the ring is added until leaving.
  const jumped = useRef(false)
  useImperativeHandle(controls, () => ({
    focusRow: (pick) => {
      const index = pick(current === null ? null : currentIndex)
      if (index === null || index < 0 || index >= count) return
      moved.current = true
      jumped.current = true
      setOwnCurrent({ key: rowKey(index), index })
    },
  }))
  // Whether focus was inside the table before the re-render. When sorting or reloading removes the
  // row, focus falls to body.
  // Decided by the state before drawing, without relying on the focusout at removal.
  const hadFocus =
    focusable && (bodyRef.current?.contains(document.activeElement) ?? false)

  const pitch = view.pitch ?? rowHeight
  const start = Math.min(view.start, count)
  const end = Math.min(view.end, count)
  const indexes: number[] = []
  if (currentIndex >= 0 && currentIndex < start) indexes.push(currentIndex)
  for (let index = start; index < end; index++) indexes.push(index)
  if (currentIndex >= end) indexes.push(currentIndex)

  const rows: React.ReactNode[] = []
  let next = 0
  // Blank space for rows not drawn. Not counted as rows by screen readers.
  // The height is given to a cell (it is not confirmed that every browser honors the height of a
  // row with no cells).
  const fill = (to: number) => {
    if (to > next) {
      rows.push(
        // biome-ignore lint/a11y/noAriaHiddenOnFocusable: blank rows have no tabIndex and do not receive focus
        <tr
          key={`spacer:${rows.length}`}
          aria-hidden="true"
          data-slot="table-spacer"
        >
          <td style={{ height: (to - next) * pitch, padding: 0 }} />
        </tr>,
      )
    }
  }
  for (const index of indexes) {
    fill(index)
    rows.push(
      <Fragment key={rowKey(index)}>
        {children(index, {
          // The header row is 1, so data rows count from 2.
          "aria-rowindex": index + 2,
          "data-row-index": index,
          ...(focusable && {
            tabIndex: index === currentIndex ? 0 : -1,
            "aria-selected": index === currentIndex,
          }),
        })}
      </Fragment>,
    )
    next = index + 1
  }
  fill(count)

  // Measure the visible range and re-render only when it changes.
  const measure = () => {
    const body = bodyRef.current
    if (!body || !scroller) return
    const height = scroller.clientHeight
    let found: VirtualView
    if (height === 0) {
      found = { start: 0, end: FALLBACK_ROWS, pitch: view.pitch }
      anchor.current = null
    } else {
      // The row spacing is measured from the difference of the top edges of the first and last rows
      // of a consecutively drawn range (including borders),
      // so that the range does not drift in rows far down even if it differs from the expected
      // height.
      let measured = view.pitch
      const first = body.querySelector(`:scope > [data-row-index="${start}"]`)
      const last = body.querySelector(`:scope > [data-row-index="${end - 1}"]`)
      if (first && last && end - 1 > start) {
        const gap =
          (last.getBoundingClientRect().top -
            first.getBoundingClientRect().top) /
          (end - 1 - start)
        // To avoid repeated re-renders from fraction jitter, ignore differences under 0.5px.
        if (gap > 0 && (measured === null || Math.abs(gap - measured) >= 0.5))
          measured = gap
      }
      const step = measured ?? rowHeight
      const offset =
        body.getBoundingClientRect().top -
        scroller.getBoundingClientRect().top +
        scroller.scrollTop
      const from = Math.floor((scroller.scrollTop - offset) / step) - OVERSCAN
      const to =
        Math.ceil((scroller.scrollTop + height - offset) / step) + OVERSCAN
      const stop = Math.min(count, Math.max(0, to))
      found = {
        start: Math.min(Math.max(0, from), stop),
        end: stop,
        pitch: measured,
      }
      if (keepScrollOnInsert) {
        const first = Math.min(
          count - 1,
          Math.max(0, Math.floor((scroller.scrollTop - offset) / step)),
        )
        anchor.current =
          scroller.scrollTop > 0 && first >= 0
            ? { key: rowKey(first), index: first }
            : null
      }
    }
    if (
      found.start !== view.start ||
      found.end !== view.end ||
      found.pitch !== view.pitch
    )
      setView(found)
  }
  const latestMeasure = useRef(measure)

  useLayoutEffect(() => {
    latestMeasure.current = measure
    // If the first visible row moved to another position (rows were inserted above), scroll so that
    // the row appears in the same place.
    // If it disappeared (pushed out by the limit), leave it as is.
    const kept = anchor.current
    if (
      keepScrollOnInsert &&
      scroller &&
      kept &&
      (kept.index >= count || rowKey(kept.index) !== kept.key)
    ) {
      for (let index = 0; index < count; index++) {
        if (rowKey(index) === kept.key) {
          scroller.scrollTop += (index - kept.index) * pitch
          break
        }
      }
    }
    const body = bodyRef.current
    if (body && currentIndex >= 0) {
      // Re-remember the position and key after sorting or reloading. When the row disappears, the
      // row at the same position becomes current.
      const key = rowKey(currentIndex)
      if (current && (current.key !== key || current.index !== currentIndex))
        setCurrent({ key, index: currentIndex })
      const row = body.querySelector(
        `:scope > [data-row-index="${currentIndex}"]`,
      )
      const wasMoved =
        group === null ? moved.current : group.moved.current === tableId
      if (group === null) moved.current = false
      else if (wasMoved) group.moved.current = null
      if (row instanceof HTMLElement && wasMoved) {
        row.focus({ preventScroll: true })
        // jsdom has no scrollIntoView. When moving to a distant row, show it centered so it is not
        // hidden under the sticky header.
        row.scrollIntoView?.({ block: jumped.current ? "center" : "nearest" })
        if (jumped.current) {
          jumped.current = false
          row.dataset.jumped = ""
          row.addEventListener("blur", () => delete row.dataset.jumped, {
            once: true,
          })
        }
      } else if (
        row instanceof HTMLElement &&
        hadFocus &&
        (document.activeElement === null ||
          document.activeElement === document.body)
      ) {
        // Focus fell to body along with the removed row, so move it to the current row.
        // When another component (such as a detail pane that opened a row) took focus, do not take
        // it back.
        // This can happen mid-scroll, so do not move the scroll position.
        row.focus({ preventScroll: true })
      }
    }
    measure()
  })

  // Make the follow row current and bring it into view. The current row is always drawn, so it can
  // be brought into view in the pass after drawing.
  const followed = useRef<string | null>(null)
  useLayoutEffect(() => {
    if (!focusable || follow === followed.current) return
    if (follow === null) {
      followed.current = null
      return
    }
    let index = 0
    while (index < count && rowKey(index) !== follow) index++
    if (index === count) return
    if (current?.key !== follow || currentIndex !== index)
      return setCurrent({ key: follow, index })
    followed.current = follow
    // jsdom has no scrollIntoView.
    bodyRef.current
      ?.querySelector(`:scope > [data-row-index="${index}"]`)
      ?.scrollIntoView?.({ block: "nearest" })
  })

  // Report the current count, key and tbody to the group. rowKey changes on every render, so it is
  // written to the group's Map, not to state.
  useLayoutEffect(() => {
    group?.tables.set(tableId, { count, rowKey, body: bodyRef.current })
  })
  const tables = group?.tables
  useLayoutEffect(() => {
    if (!tables) return
    return () => {
      tables.delete(tableId)
    }
  }, [tables, tableId])

  useEffect(() => {
    if (!scroller) return
    const update = () => latestMeasure.current()
    scroller.addEventListener("scroll", update, { passive: true })
    // The test environment (jsdom) has no ResizeObserver. In that case size changes are not
    // received.
    const observer =
      typeof ResizeObserver === "undefined" ? null : new ResizeObserver(update)
    observer?.observe(scroller)
    return () => {
      scroller.removeEventListener("scroll", update)
      observer?.disconnect()
    }
  }, [scroller])

  return (
    <TableBody
      ref={bodyRef}
      onFocus={(event) => {
        onFocus?.(event)
        if (!focusable) return
        // When a row is pressed or focus enters a row, make it the current row.
        const index = rowIndexOf(event.target)
        if (index === null || index >= count) return
        const key = rowKey(index)
        if (current?.key !== key || current.index !== index)
          setCurrent({ key, index })
      }}
      onKeyDown={(event) => {
        onKeyDown?.(event)
        const extending =
          onExtend !== undefined &&
          event.shiftKey &&
          (event.key === "ArrowUp" || event.key === "ArrowDown")
        // Leave ones with modifier keys to the OS and app shortcuts.
        if (
          !focusable ||
          event.defaultPrevented ||
          event.altKey ||
          event.ctrlKey ||
          event.metaKey ||
          (event.shiftKey && !extending)
        )
          return
        // The number of visible rows. Instead of dividing the height by the row spacing, count the
        // drawn rows fully inside the visible range.
        // Inside a group, kind headings between tables and the next table's header also take screen
        // space, so dividing would skip rows not visible.
        // The visible range is from the bottom of the row table's header (where it sticks at the
        // top if it remains) to the bottom of the scrolling element.
        // Visible rows are always drawn, so counting drawn rows is enough.
        const page = () => {
          if (!scroller) return 1
          const scrollerTop = scroller.getBoundingClientRect().top
          const bottom = scrollerTop + scroller.clientHeight
          const bodies =
            group === null
              ? [bodyRef.current]
              : orderedTables(group.tables).map(([, table]) => table.body)
          let visible = 0
          for (const body of bodies) {
            if (!body) continue
            const head = body.parentElement?.querySelector(":scope > thead")
            const top = Math.max(
              scrollerTop,
              head?.getBoundingClientRect().bottom ?? scrollerTop,
            )
            for (const row of body.querySelectorAll(
              ":scope > [data-row-index]",
            )) {
              const rect = row.getBoundingClientRect()
              // A fraction may make it look overlapped with the adjacent row, so intrusion up to
              // 0.5px is considered inside.
              if (rect.top >= top - 0.5 && rect.bottom <= bottom + 0.5)
                visible += 1
            }
          }
          return Math.max(1, visible)
        }
        const steps: Record<string, (() => number) | undefined> = {
          ArrowDown: () => 1,
          ArrowUp: () => -1,
          PageDown: page,
          PageUp: () => -page(),
          End: () => Number.POSITIVE_INFINITY,
          Home: () => Number.NEGATIVE_INFINITY,
        }
        const step = steps[event.key]
        if (step === undefined) return
        // When a component in the row (such as a button) has focus, do not steal that component's
        // keys.
        const target = event.target
        if (
          !(target instanceof HTMLElement) ||
          target.parentElement !== event.currentTarget ||
          !target.hasAttribute("data-row-index")
        )
          return
        // Stop the default scrolling. It stops at the ends.
        // Inside a group, moves by the serial position across the tables ordered as rendered,
        // crossing tables.
        event.preventDefault()
        const scope: [string, Pick<GroupTable, "count" | "rowKey">][] =
          group === null
            ? [[tableId, { count, rowKey }]]
            : orderedTables(group.tables)
        let offset = 0
        for (const [id, table] of scope) {
          if (id === tableId) break
          offset += table.count
        }
        const from = offset + Number(target.getAttribute("data-row-index"))
        const found = locateRow(scope, from + step())
        const table = found && scope.find(([id]) => id === found.id)?.[1]
        if (
          !found ||
          !table ||
          (found.id === tableId && found.index === from - offset)
        )
          return
        const next = { key: table.rowKey(found.index), index: found.index }
        if (group === null) {
          moved.current = true
          setOwnCurrent(next)
        } else {
          group.moved.current = found.id
          group.setCurrent({ table: found.id, ...next })
        }
        if (extending) onExtend?.(rowKey(from - offset), next.key)
      }}
      {...props}
    >
      {rows}
    </TableBody>
  )
}

// Colors a row by tone. muted uses a subdued text color, terminating colors the text purple.
// danger (red), pending (orange) and starting (yellow) color both text and background.
// flashOn is a value representing the row's state. When it changes since the last render, the row
// background is tinted once with the new color and returns.
// When there is no tone (changed to an uncolored state), it is tinted with the text color (white in
// dark).
// The first render (a newly appeared row, or one scrolled back) is not tinted. Nothing is tinted
// when reduced motion is set.
// picked is a row selected for bulk operations. So as not to lower the text contrast on colored
// rows, the background is not changed and a line at the left edge shows it.
function TableRow({
  className,
  tone,
  flashOn,
  picked = false,
  ...props
}: React.ComponentProps<"tr"> & {
  tone?: "muted" | "danger" | "pending" | "starting" | "terminating" | null
  flashOn?: string
  picked?: boolean
}) {
  // The flashOn at the previous render and the number of changes. The animation name alternates
  // with odd and even counts, so it restarts on consecutive changes too.
  const [seen, setSeen] = useState(flashOn)
  const [flashes, setFlashes] = useState(0)
  if (seen !== flashOn) {
    setSeen(flashOn)
    if (seen !== undefined && flashOn !== undefined) setFlashes(flashes + 1)
  }
  return (
    <tr
      data-slot="table-row"
      data-tone={tone ?? undefined}
      data-picked={picked ? "" : undefined}
      data-flash={
        flashes === 0 ? undefined : flashes % 2 === 1 ? "odd" : "even"
      }
      className={cn(
        // The hover background is overlaid rather than replacing the row's background (keeping the
        // row background color given by the caller).
        "border-b transition-colors data-jumped:outline-2 data-jumped:-outline-offset-2 data-jumped:outline-ring focus-visible:outline-2 focus-visible:-outline-offset-2 hover:[background-image:linear-gradient(var(--hover),var(--hover))] has-aria-expanded:[background-image:linear-gradient(var(--hover),var(--hover))] data-[tone=muted]:text-muted-foreground",
        // Overlaying on a tinted row would break the 4.5 to 1 text ratio, so it deepens its own
        // color instead.
        "data-[tone=danger]:bg-destructive/15 data-[tone=danger]:text-destructive data-[tone=danger]:hover:bg-destructive/25 data-[tone=danger]:bg-none",
        "data-[tone=pending]:bg-pending/15 data-[tone=pending]:text-pending data-[tone=pending]:hover:bg-pending/25 data-[tone=pending]:bg-none",
        "data-[tone=starting]:bg-starting/15 data-[tone=starting]:text-starting data-[tone=starting]:hover:bg-starting/25 data-[tone=starting]:bg-none",
        "data-[tone=terminating]:text-terminating",
        "data-picked:[&>td:first-child]:shadow-[inset_3px_0_0_var(--foreground)]",
        // The tint color. A deeper shade of the tone color after the change.
        "[--row-flash:color-mix(in_oklab,var(--foreground)_20%,transparent)] data-[tone=danger]:[--row-flash:color-mix(in_oklab,var(--destructive)_45%,transparent)] data-[tone=muted]:[--row-flash:color-mix(in_oklab,var(--muted-foreground)_35%,transparent)] data-[tone=pending]:[--row-flash:color-mix(in_oklab,var(--pending)_45%,transparent)] data-[tone=starting]:[--row-flash:color-mix(in_oklab,var(--starting)_45%,transparent)] data-[tone=terminating]:[--row-flash:color-mix(in_oklab,var(--terminating)_45%,transparent)]",
        "motion-safe:data-[flash=odd]:animate-row-flash-odd motion-safe:data-[flash=even]:animate-row-flash-even",
        className,
      )}
      {...props}
    />
  )
}

// The header stays at the top when scrolling vertically. Row borders do not move with the header,
// so the bottom line is drawn with a shadow.
// It has a background color and small, subdued text to tell it apart from data rows.
// Font size and weight go on the inner element, and th itself keeps the cell font (also canceling
// th's default bold with font-normal),
// so that widths the caller passes to style minWidth in ch (cell characters) are measured with the
// cell font, not the small bold header font.
// When onSort is passed, the header becomes a sort button. sort is the current direction, null if
// not sorted.
// note is decoration beside the header (loading mark). It is included in neither the button nor the
// header name.
// menu is a small button to the right of the header (choosing the sort basis). It mixes into the
// header name, so the caller passes aria-label.
function TableHead({
  className,
  sort = null,
  onSort,
  note,
  menu,
  children,
  ...props
}: React.ComponentProps<"th"> & {
  sort?: "ascending" | "descending" | null
  onSort?: () => void
  note?: React.ReactNode
  menu?: React.ReactNode
}) {
  return (
    <th
      data-slot="table-head"
      aria-sort={onSort ? (sort ?? "none") : undefined}
      className={cn(
        "sticky top-0 z-10 h-(--table-row-height,2.5rem) bg-muted px-2 shadow-[inset_0_-1px_0_var(--border)] text-left align-middle font-normal whitespace-nowrap text-muted-foreground [&:has([role=checkbox])]:pr-0",
        className,
      )}
      {...props}
    >
      {/* Make it block so that the line height of th's font does not affect the layout of the
          small header text. */}
      <span
        data-slot="table-head-label"
        className={cn(
          "text-xs font-semibold",
          note || menu ? "flex items-center" : "block",
        )}
      >
        {onSort ? (
          <button
            type="button"
            className="inline-flex items-center gap-1 rounded-sm outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring"
            onClick={onSort}
          >
            {children}
            {sort === "ascending" && <ArrowUpIcon className="size-3" />}
            {sort === "descending" && <ArrowDownIcon className="size-3" />}
          </button>
        ) : (
          children
        )}
        {note && (
          <span aria-hidden="true" className="ml-2 font-normal">
            {note}
          </span>
        )}
        {menu && <span className="ml-1 font-normal">{menu}</span>}
      </span>
    </th>
  )
}

function TableCell({ className, ...props }: React.ComponentProps<"td">) {
  return (
    <td
      data-slot="table-cell"
      className={cn(
        "h-(--table-row-height,2.5rem) px-2 py-0 align-middle whitespace-nowrap [&:has([role=checkbox])]:pr-0",
        className,
      )}
      {...props}
    />
  )
}

export {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
  TableScrollArea,
  VirtualTableBody,
}
