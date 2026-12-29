import { cleanup, fireEvent, render, screen } from "@testing-library/react"
import { useLayoutEffect, useRef } from "react"
import { afterEach, beforeEach, expect, it } from "vitest"
import {
  Table,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
  TableScrollArea,
  VirtualTableBody,
} from "@/adapter/in/ui/table"

// Row height. The header height is the same.
const ROW = 20
// The height of the scrolling element. 9 rows are visible below the header.
const VIEW = 200

const originalClientHeight = Object.getOwnPropertyDescriptor(
  HTMLElement.prototype,
  "clientHeight",
)
const originalRect = Element.prototype.getBoundingClientRect

const rect = (top: number) =>
  ({
    top,
    bottom: top,
    left: 0,
    right: 0,
    width: 0,
    height: 0,
    x: 0,
    y: top,
    toJSON: () => ({}),
  }) as DOMRect

// jsdom does not compute layout, so the scrolling element's height and element tops are replaced.
// The tbody top is written in data-top as the position from the start of the table content and
// scrollTop is subtracted from it. Rows go down from the tbody top by ROW each.
function stubLayout(height: number, pitch = ROW) {
  Object.defineProperty(HTMLElement.prototype, "clientHeight", {
    configurable: true,
    get(this: HTMLElement) {
      return this.matches(
        '[data-slot="table-container"], [data-slot="table-scroll-area"]',
      )
        ? height
        : 0
    },
  })
  Element.prototype.getBoundingClientRect = function (this: Element) {
    const body = this.closest("tbody")
    if (!body) return rect(0)
    const scroller =
      this.closest('[data-slot="table-scroll-area"]') ??
      this.closest('[data-slot="table-container"]')
    const top =
      Number(body.getAttribute("data-top")) - (scroller?.scrollTop ?? 0)
    const index = this.getAttribute("data-row-index")
    return rect(index === null ? top : top + Number(index) * pitch)
  }
}

beforeEach(() => stubLayout(VIEW))

afterEach(() => {
  cleanup()
  if (originalClientHeight)
    Object.defineProperty(
      HTMLElement.prototype,
      "clientHeight",
      originalClientHeight,
    )
  Element.prototype.getBoundingClientRect = originalRect
})

function List({
  names,
  focusable = false,
  keepScrollOnInsert = false,
  top = ROW,
}: {
  names: string[]
  focusable?: boolean
  keepScrollOnInsert?: boolean
  top?: number
}) {
  return (
    <Table rowHeight={ROW} aria-rowcount={names.length + 1}>
      <TableHeader>
        <TableRow aria-rowindex={1}>
          <TableHead>Name</TableHead>
        </TableRow>
      </TableHeader>
      <VirtualTableBody
        data-top={top}
        count={names.length}
        rowHeight={ROW}
        rowKey={(index) => names[index]}
        focusable={focusable}
        keepScrollOnInsert={keepScrollOnInsert}
      >
        {(index, rowProps) => (
          <TableRow {...rowProps}>
            <TableCell>{names[index]}</TableCell>
          </TableRow>
        )}
      </VirtualTableBody>
    </Table>
  )
}

const namesOf = (count: number, prefix = "row") =>
  Array.from({ length: count }, (_, index) => `${prefix}-${index}`)

// The names of drawn data rows (excluding blank rows and headers).
const shownNames = (root: ParentNode = document) =>
  [...root.querySelectorAll("tbody tr[data-row-index]")].map(
    (row) => row.textContent,
  )

const spacerHeights = (root: ParentNode = document) =>
  [...root.querySelectorAll('[data-slot="table-spacer"] td')].map(
    (cell) => (cell as HTMLElement).style.height,
  )

const scrollTo = (element: Element, top: number) => {
  Object.defineProperty(element, "scrollTop", {
    configurable: true,
    value: top,
  })
  fireEvent.scroll(element)
}

const container = () =>
  document.querySelector('[data-slot="table-container"]') as HTMLElement

const rowNamed = (name: string) =>
  screen.getByText(name).closest("tr") as HTMLElement

it("draws only the visible range plus 10 rows each side, filling undrawn rows with blank rows of matching height", () => {
  render(<List names={namesOf(1000)} />)
  // Top: the visible rows 0 to 8 and the trailing margin.
  expect(shownNames()).toEqual(namesOf(19))
  expect(spacerHeights()).toEqual([`${(1000 - 19) * ROW}px`])

  // Scroll until row 500 comes below the header.
  scrollTo(container(), 500 * ROW)
  expect(shownNames()).toEqual(namesOf(1000).slice(489, 519))
  expect(spacerHeights()).toEqual([`${489 * ROW}px`, `${(1000 - 519) * ROW}px`])
  // Blank rows are not counted as rows.
  expect(screen.getAllByRole("row")).toHaveLength(1 + 30)
})

it("draws 50 rows from the top when the scrolling element's height is 0", () => {
  stubLayout(0)
  render(<List names={namesOf(1000)} />)
  expect(shownNames()).toEqual(namesOf(50))
  expect(spacerHeights()).toEqual([`${(1000 - 50) * ROW}px`])
})

it("aria-rowindex is a serial number with the header as 1, and the table holds the total in aria-rowcount", () => {
  render(<List names={namesOf(1000)} />)
  scrollTo(container(), 500 * ROW)
  expect(rowNamed("row-489").getAttribute("aria-rowindex")).toBe("491")
  expect(rowNamed("row-518").getAttribute("aria-rowindex")).toBe("520")
  expect(screen.getByRole("table").getAttribute("aria-rowcount")).toBe("1001")
})

it("a focusable table has only the first row as its Tab stop", () => {
  render(<List names={namesOf(30)} focusable />)
  // Only the top of the 19 drawn rows.
  const rows = [...document.querySelectorAll("tbody tr[data-row-index]")]
  expect(rows.map((row) => row.getAttribute("tabindex"))).toEqual([
    "0",
    ...Array(18).fill("-1"),
  ])
})

it("↓ moves focus and the Tab stop to the next row and stops default scrolling. Stops at the ends", () => {
  render(<List names={namesOf(3)} focusable />)
  rowNamed("row-0").focus()

  // fireEvent returns false when preventDefault was called.
  expect(fireEvent.keyDown(rowNamed("row-0"), { key: "ArrowDown" })).toBe(false)
  expect(document.activeElement).toBe(rowNamed("row-1"))
  expect(rowNamed("row-1").getAttribute("tabindex")).toBe("0")
  expect(rowNamed("row-0").getAttribute("tabindex")).toBe("-1")

  fireEvent.keyDown(rowNamed("row-1"), { key: "ArrowDown" })
  fireEvent.keyDown(rowNamed("row-2"), { key: "ArrowDown" })
  expect(document.activeElement).toBe(rowNamed("row-2"))
  fireEvent.keyDown(rowNamed("row-2"), { key: "ArrowUp" })
  expect(document.activeElement).toBe(rowNamed("row-1"))
})

it("even when ↓ moves to an undrawn row, draws it and moves focus", () => {
  render(<List names={namesOf(1000)} focusable />)
  // Row 18 is at the edge of the drawn range. Row 19 is not drawn.
  rowNamed("row-18").focus()
  expect(screen.queryByText("row-19")).toBeNull()
  fireEvent.keyDown(rowNamed("row-18"), { key: "ArrowDown" })
  expect(document.activeElement).toBe(rowNamed("row-19"))
})

it("keeps drawing the current row and keeps focus even when scrolled out of range", () => {
  render(<List names={namesOf(1000)} focusable />)
  rowNamed("row-3").focus()
  scrollTo(container(), 500 * ROW)

  expect(document.activeElement).toBe(rowNamed("row-3"))
  expect(rowNamed("row-3").getAttribute("tabindex")).toBe("0")
  // Blank rows are also placed before and after the current row, keeping row order and total
  // height.
  expect(shownNames()).toEqual(["row-3", ...namesOf(1000).slice(489, 519)])
  expect(spacerHeights()).toEqual([
    `${3 * ROW}px`,
    `${(489 - 4) * ROW}px`,
    `${(1000 - 519) * ROW}px`,
  ])
})

it("after sorting the current row stays on the same key, and when removed focus goes to the same position", () => {
  const { rerender } = render(<List names={["a", "b", "c", "d"]} focusable />)
  rowNamed("b").focus()

  rerender(<List names={["d", "c", "b", "a"]} focusable />)
  expect(document.activeElement).toBe(rowNamed("b"))
  expect(rowNamed("b").getAttribute("tabindex")).toBe("0")

  // b was third (position 2). When it disappears, a at the same position becomes current.
  rerender(<List names={["d", "c", "a"]} focusable />)
  expect(document.activeElement).toBe(rowNamed("a"))
  expect(rowNamed("a").getAttribute("tabindex")).toBe("0")

  // Past the end, use the last row.
  rerender(<List names={["d"]} focusable />)
  expect(document.activeElement).toBe(rowNamed("d"))
})

it("a table that is not focusable gives rows no tabIndex and does not stop ↓", () => {
  render(<List names={namesOf(3)} />)
  expect(
    [...document.querySelectorAll("tbody tr[data-row-index]")].some((row) =>
      row.hasAttribute("tabindex"),
    ),
  ).toBe(false)
  expect(fireEvent.keyDown(rowNamed("row-0"), { key: "ArrowDown" })).toBe(true)
})

it("two tables in TableScrollArea each draw only what is visible within that scroll", () => {
  // The first table's tbody is below the header (20px), and the second is after the first table's
  // 100 rows and the heading in between.
  const second = ROW + 100 * ROW + 40
  render(
    <TableScrollArea>
      <section aria-label="first">
        <List names={namesOf(100, "a")} />
      </section>
      <section aria-label="second">
        <List names={namesOf(100, "b")} top={second} />
      </section>
    </TableScrollArea>,
  )
  const [first, last] = screen.getAllByRole("region")
  expect(shownNames(first)).toEqual(namesOf(19, "a"))
  expect(shownNames(last)).toEqual([])
  expect(spacerHeights(last)).toEqual([`${100 * ROW}px`])

  scrollTo(
    document.querySelector('[data-slot="table-scroll-area"]') as Element,
    2000,
  )
  expect(shownNames(first)).toEqual(namesOf(100, "a").slice(89))
  expect(shownNames(last)).toEqual(namesOf(17, "b"))
})

it("decides range and blank height by the measured spacing even if it differs from the expected height", () => {
  // Borders and the like make the row top spacing 1px wider than the expected 20px.
  stubLayout(VIEW, 21)
  render(<List names={namesOf(1000)} />)
  expect(shownNames()).toEqual(namesOf(19))
  expect(spacerHeights()).toEqual([`${(1000 - 19) * 21}px`])

  scrollTo(container(), 500 * 21)
  expect(shownNames()).toEqual(namesOf(1000).slice(489, 519))
  expect(spacerHeights()).toEqual([`${489 * 21}px`, `${(1000 - 519) * 21}px`])
})

// At the same time as a re-render, another component takes focus (such as a detail pane that opened
// a row focusing an input).
function Pane({ focus }: { focus: boolean }) {
  const ref = useRef<HTMLInputElement>(null)
  useLayoutEffect(() => {
    if (focus) ref.current?.focus()
  }, [focus])
  return <input aria-label="Pane" ref={ref} />
}

it("does not take focus back to the current row when another component takes it during a re-render", () => {
  const { rerender } = render(
    <>
      <Pane focus={false} />
      <List names={["a", "b", "c"]} focusable />
    </>,
  )
  rowNamed("b").focus()
  rerender(
    <>
      <Pane focus />
      <List names={["c", "b", "a"]} focusable />
    </>,
  )
  expect(document.activeElement).toBe(
    screen.getByRole("textbox", { name: "Pane" }),
  )
})

// Inserts a writable scrollTop and reports the scroll (used in tests where the table rewrites
// scrollTop).
function scrollWritable(element: Element, top: number) {
  let current = top
  Object.defineProperty(element, "scrollTop", {
    configurable: true,
    get: () => current,
    set: (value: number) => {
      current = value
    },
  })
  fireEvent.scroll(element)
}

it("a keepScrollOnInsert table scrolls to keep the first visible row in place when rows are inserted above", () => {
  const names = namesOf(1000)
  const { rerender } = render(<List names={names} keepScrollOnInsert />)
  scrollWritable(container(), 500 * ROW)
  rerender(<List names={[...namesOf(3, "new"), ...names]} keepScrollOnInsert />)
  expect(container().scrollTop).toBe(503 * ROW)
  expect(shownNames()).toContain("row-500")
})

it("even with keepScrollOnInsert, at the top the rows inserted above are visible (no scrolling)", () => {
  const names = namesOf(1000)
  const { rerender } = render(<List names={names} keepScrollOnInsert />)
  scrollWritable(container(), 0)
  rerender(<List names={[...namesOf(3, "new"), ...names]} keepScrollOnInsert />)
  expect(container().scrollTop).toBe(0)
  expect(shownNames().slice(0, 4)).toEqual(["new-0", "new-1", "new-2", "row-0"])
})

it("with keepScrollOnInsert, does not adjust the scroll position when the first visible row disappears", () => {
  const names = namesOf(1000)
  const { rerender } = render(<List names={names} keepScrollOnInsert />)
  scrollWritable(container(), 500 * ROW)
  // What is remembered as first is the row at the top of the scroll (row-499 behind the header that
  // stays at the top).
  rerender(
    <List
      names={[
        ...namesOf(3, "new"),
        ...names.filter((name) => name !== "row-499"),
      ]}
      keepScrollOnInsert
    />,
  )
  expect(container().scrollTop).toBe(500 * ROW)
})

it("a table without keepScrollOnInsert does not change the scroll position when rows are inserted above", () => {
  const names = namesOf(1000)
  const { rerender } = render(<List names={names} />)
  scrollWritable(container(), 500 * ROW)
  rerender(<List names={[...namesOf(3, "new"), ...names]} />)
  expect(container().scrollTop).toBe(500 * ROW)
})
