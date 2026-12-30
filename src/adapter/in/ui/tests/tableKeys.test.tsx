import { act, cleanup, fireEvent, render, screen } from "@testing-library/react"
import { afterEach, beforeEach, expect, it, vi } from "vitest"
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
const originalScrollIntoView = Element.prototype.scrollIntoView

const rect = (top: number, height = 0) =>
  ({
    top,
    bottom: top + height,
    left: 0,
    right: 0,
    width: 0,
    height,
    x: 0,
    y: top,
    toJSON: () => ({}),
  }) as DOMRect

// jsdom does not compute layout, so the scrolling element's height, the header height and the row
// tops are replaced.
// The tbody top is written in data-top and scrollTop is subtracted from it. Rows go down from the
// tbody top by ROW each.
function stubLayout() {
  Object.defineProperty(HTMLElement.prototype, "clientHeight", {
    configurable: true,
    get(this: HTMLElement) {
      return this.matches(
        '[data-slot="table-container"], [data-slot="table-scroll-area"]',
      )
        ? VIEW
        : 0
    },
  })
  Element.prototype.getBoundingClientRect = function (this: Element) {
    if (this.tagName === "THEAD") return rect(0, ROW)
    const body = this.closest("tbody")
    if (!body) return rect(0)
    const scroller =
      this.closest('[data-slot="table-scroll-area"]') ??
      this.closest('[data-slot="table-container"]')
    const top =
      Number(body.getAttribute("data-top")) - (scroller?.scrollTop ?? 0)
    const index = this.getAttribute("data-row-index")
    return rect(index === null ? top : top + Number(index) * ROW, ROW)
  }
}

beforeEach(() => {
  stubLayout()
  Element.prototype.scrollIntoView = vi.fn()
})

afterEach(() => {
  cleanup()
  if (originalClientHeight)
    Object.defineProperty(
      HTMLElement.prototype,
      "clientHeight",
      originalClientHeight,
    )
  Element.prototype.getBoundingClientRect = originalRect
  Element.prototype.scrollIntoView = originalScrollIntoView
})

function List({ names, top = ROW }: { names: string[]; top?: number }) {
  return (
    <Table role="grid" rowHeight={ROW} aria-rowcount={names.length + 1}>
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
        focusable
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

// Tables per kind laid out in one scroll (the same as the search results of all kinds). The tables
// are stacked vertically with gaps.
function Groups({ groups }: { groups: [string, number][] }) {
  let top = ROW
  return (
    <TableScrollArea>
      {groups.map(([prefix, count]) => {
        const at = top
        top += count * ROW + 2 * ROW
        return (
          <section key={prefix} aria-label={prefix}>
            <List names={namesOf(count, prefix)} top={at} />
          </section>
        )
      })}
    </TableScrollArea>
  )
}

const namesOf = (count: number, prefix = "row") =>
  Array.from({ length: count }, (_, index) => `${prefix}-${index}`)

const rowNamed = (name: string) =>
  screen.getByText(name).closest("tr") as HTMLElement

// The name of the Tab stop row.
const stops = () =>
  [...document.querySelectorAll("tbody tr[tabindex='0']")].map(
    (row) => row.textContent,
  )

it("Page Down and Page Up move by the visible rows below the header and stop default scrolling. Stops at ends", () => {
  render(<List names={namesOf(20)} />)
  act(() => rowNamed("row-0").focus())

  // fireEvent returns false when preventDefault was called.
  expect(fireEvent.keyDown(rowNamed("row-0"), { key: "PageDown" })).toBe(false)
  expect(document.activeElement).toBe(rowNamed("row-9"))
  fireEvent.keyDown(rowNamed("row-9"), { key: "PageDown" })
  expect(document.activeElement).toBe(rowNamed("row-18"))
  // If less than one screen remains, it stops at the end.
  fireEvent.keyDown(rowNamed("row-18"), { key: "PageDown" })
  expect(document.activeElement).toBe(rowNamed("row-19"))
  expect(fireEvent.keyDown(rowNamed("row-19"), { key: "PageDown" })).toBe(false)
  expect(document.activeElement).toBe(rowNamed("row-19"))

  fireEvent.keyDown(rowNamed("row-19"), { key: "PageUp" })
  expect(document.activeElement).toBe(rowNamed("row-10"))
  fireEvent.keyDown(rowNamed("row-10"), { key: "PageUp" })
  fireEvent.keyDown(rowNamed("row-1"), { key: "PageUp" })
  expect(document.activeElement).toBe(rowNamed("row-0"))
})

it("End draws, scrolls to and focuses the undrawn last row, and Home returns to the first row", () => {
  render(<List names={namesOf(5000)} />)
  act(() => rowNamed("row-0").focus())
  expect(screen.queryByText("row-4999")).toBeNull()

  expect(fireEvent.keyDown(rowNamed("row-0"), { key: "End" })).toBe(false)
  expect(document.activeElement).toBe(rowNamed("row-4999"))
  expect(rowNamed("row-4999").getAttribute("aria-rowindex")).toBe("5001")
  expect(Element.prototype.scrollIntoView).toHaveBeenLastCalledWith({
    block: "nearest",
  })

  expect(fireEvent.keyDown(rowNamed("row-4999"), { key: "Home" })).toBe(false)
  expect(document.activeElement).toBe(rowNamed("row-0"))
})

it("does not handle Home, End, Page Down or ↓ with modifiers (leaves them to OS and app shortcuts)", () => {
  render(<List names={namesOf(30)} />)
  act(() => rowNamed("row-0").focus())
  for (const [key, modifier] of [
    ["End", "ctrlKey"],
    ["Home", "metaKey"],
    ["PageDown", "altKey"],
    ["ArrowDown", "shiftKey"],
  ]) {
    expect(
      fireEvent.keyDown(rowNamed("row-0"), { key, [modifier]: true }),
    ).toBe(true)
    expect(document.activeElement).toBe(rowNamed("row-0"))
  }
})

it("aria-selected is true only on the current row and false on other drawn rows, moving with the current row", () => {
  render(<List names={namesOf(3)} />)
  const selected = () =>
    screen.getAllByRole("row", { selected: true }).map((row) => row.textContent)
  expect(selected()).toEqual(["row-0"])
  expect(rowNamed("row-1").getAttribute("aria-selected")).toBe("false")

  act(() => rowNamed("row-0").focus())
  fireEvent.keyDown(rowNamed("row-0"), { key: "ArrowDown" })
  expect(selected()).toEqual(["row-1"])
  expect(rowNamed("row-0").getAttribute("aria-selected")).toBe("false")
})

it("two tables in TableScrollArea have one Tab stop overall, and ↑ ↓ cross tables", () => {
  render(
    <Groups
      groups={[
        ["a", 3],
        ["b", 3],
      ]}
    />,
  )
  expect(stops()).toEqual(["a-0"])
  expect(screen.getAllByRole("row", { selected: true })).toHaveLength(1)

  act(() => rowNamed("a-2").focus())
  expect(stops()).toEqual(["a-2"])
  // Pressing ↓ on the last row of a table goes to the first row of the next.
  expect(fireEvent.keyDown(rowNamed("a-2"), { key: "ArrowDown" })).toBe(false)
  expect(document.activeElement).toBe(rowNamed("b-0"))
  expect(stops()).toEqual(["b-0"])
  expect(
    screen
      .getAllByRole("row", { selected: true })
      .map((row) => row.textContent),
  ).toEqual(["b-0"])

  // Pressing ↑ on the first row of a table goes to the last row of the previous.
  fireEvent.keyDown(rowNamed("b-0"), { key: "ArrowUp" })
  expect(document.activeElement).toBe(rowNamed("a-2"))
  expect(stops()).toEqual(["a-2"])
})

it("in TableScrollArea, Page Up and Down count across tables, Home and End go to the group's first and last", () => {
  render(
    <Groups
      groups={[
        ["a", 5],
        ["b", 5],
        ["c", 5],
      ]}
    />,
  )
  act(() => rowNamed("a-0").focus())
  // Visible are 7 rows: a's 5 rows and 2 rows below b's header.
  // The height taken by the kind heading between them and b's table header is not counted as rows
  // (counting would skip b-2 to b-4, which are not visible).
  fireEvent.keyDown(rowNamed("a-0"), { key: "PageDown" })
  expect(document.activeElement).toBe(rowNamed("b-2"))
  fireEvent.keyDown(rowNamed("b-2"), { key: "PageUp" })
  expect(document.activeElement).toBe(rowNamed("a-0"))

  fireEvent.keyDown(rowNamed("a-0"), { key: "End" })
  expect(document.activeElement).toBe(rowNamed("c-4"))
  expect(stops()).toEqual(["c-4"])
  fireEvent.keyDown(rowNamed("c-4"), { key: "Home" })
  expect(document.activeElement).toBe(rowNamed("a-0"))
  expect(stops()).toEqual(["a-0"])
})

it("when the current row's table goes away, the row at the same serial position becomes current with focus", () => {
  const { rerender } = render(
    <Groups
      groups={[
        ["a", 3],
        ["b", 3],
        ["c", 3],
      ]}
    />,
  )
  // b-1 is the 5th row overall (position 4).
  act(() => rowNamed("b-1").focus())
  rerender(
    <Groups
      groups={[
        ["a", 3],
        ["c", 3],
      ]}
    />,
  )
  expect(stops()).toEqual(["c-1"])
  expect(document.activeElement).toBe(rowNamed("c-1"))

  // Past the end, use the last row of the group.
  rerender(<Groups groups={[["a", 3]]} />)
  expect(stops()).toEqual(["a-2"])
  expect(document.activeElement).toBe(rowNamed("a-2"))
})

it("does not move focus when the current row's table goes away while focus is outside the group", () => {
  const { rerender } = render(
    <>
      <input aria-label="Outside" />
      <Groups
        groups={[
          ["a", 3],
          ["b", 3],
        ]}
      />
    </>,
  )
  act(() => rowNamed("b-1").focus())
  const outside = screen.getByRole("textbox", { name: "Outside" })
  act(() => outside.focus())
  rerender(
    <>
      <input aria-label="Outside" />
      <Groups groups={[["a", 3]]} />
    </>,
  )
  expect(stops()).toEqual(["a-2"])
  expect(document.activeElement).toBe(outside)
})

it("before a row is selected in TableScrollArea, the Tab stop is the first table's first row", () => {
  const { rerender } = render(<Groups groups={[["b", 3]]} />)
  expect(stops()).toEqual(["b-0"])
  rerender(
    <Groups
      groups={[
        ["a", 3],
        ["b", 3],
      ]}
    />,
  )
  expect(stops()).toEqual(["a-0"])
})
