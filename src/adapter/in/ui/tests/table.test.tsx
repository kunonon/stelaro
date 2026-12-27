import { cleanup, render, screen } from "@testing-library/react"
import { afterEach, expect, it, vi } from "vitest"
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/adapter/in/ui/table"

afterEach(cleanup)

const body = (
  <TableBody>
    <TableRow>
      <TableCell>a</TableCell>
    </TableRow>
  </TableBody>
)

it("when scrollLabel is passed, the outer scrolling element is keyboard reachable and named", () => {
  render(<Table scrollLabel="Operations">{body}</Table>)
  const region = screen.getByRole("region", { name: "Operations" })
  expect(region.getAttribute("tabindex")).toBe("0")
  expect(region.contains(screen.getByRole("table"))).toBe(true)
})

it("a table without scrollLabel adds no Tab stops", () => {
  render(<Table>{body}</Table>)
  expect(screen.queryByRole("region")).toBeNull()
  expect(
    document
      .querySelector('[data-slot="table-container"]')
      ?.hasAttribute("tabindex"),
  ).toBe(false)
})

// jsdom does not compute glyph widths, so check which glyph ch is decided by (where the font size
// and weight classes are placed).
it("the header th keeps the cell font, with the small bold font on an inner element (ch measures the cell font)", () => {
  render(
    <Table>
      <TableHeader>
        <TableRow>
          <TableHead style={{ minWidth: "calc(12ch + 1rem)" }}>Name</TableHead>
          <TableHead onSort={() => {}}>Age</TableHead>
        </TableRow>
      </TableHeader>
      {body}
    </Table>,
  )
  for (const header of screen.getAllByRole("columnheader")) {
    expect(header.className).not.toMatch(/\btext-(xs|sm)\b|\bfont-semibold\b/)
    // th is bold by browser default, so return it to the same weight as cells.
    expect(header.className).toContain("font-normal")
    const label = header.querySelector('[data-slot="table-head-label"]')
    expect(label?.className).toContain("text-xs")
    expect(label?.className).toContain("font-semibold")
  }
  expect(screen.getByRole("columnheader", { name: "Name" }).textContent).toBe(
    "Name",
  )
  expect(screen.getByRole("button", { name: "Age" })).toBeTruthy()
})

// Re-renders with a different flashOn. The same row component remains.
function flashRow(flashOn: string | undefined) {
  return (
    <Table>
      <TableBody>
        <TableRow flashOn={flashOn} data-testid="row">
          <TableCell>a</TableCell>
        </TableRow>
      </TableBody>
    </Table>
  )
}

it("flashes only rows whose flashOn changed since the last render, renaming the animation on repeat changes", () => {
  const view = render(flashRow("Pending|pending"))
  const row = () => screen.getByTestId("row")
  // Does not flash on the first render.
  expect(row().hasAttribute("data-flash")).toBe(false)
  // Does not flash on a re-render with the same value.
  view.rerender(flashRow("Pending|pending"))
  expect(row().hasAttribute("data-flash")).toBe(false)
  view.rerender(flashRow("ContainerCreating|pending"))
  expect(row().getAttribute("data-flash")).toBe("odd")
  view.rerender(flashRow("Running|"))
  expect(row().getAttribute("data-flash")).toBe("even")
  // Does not flash when reduced motion is set.
  expect(row().className).toContain("motion-safe:data-[flash=even]:")
})

it("does not flash rows without flashOn or rows that just got a value", () => {
  const view = render(flashRow(undefined))
  const row = () => screen.getByTestId("row")
  view.rerender(flashRow(undefined))
  expect(row().hasAttribute("data-flash")).toBe(false)
  // The value appeared after the table columns were read (the state did not change).
  view.rerender(flashRow("Running|"))
  expect(row().hasAttribute("data-flash")).toBe(false)
})

it("leaves bar space under the last row only while overflowing sideways with an overlay scrollbar", () => {
  const table = () => (
    <Table>
      <TableBody>
        <TableRow>
          <TableCell>web</TableCell>
        </TableRow>
      </TableBody>
    </Table>
  )
  const space = () =>
    document.querySelector<HTMLElement>('[data-slot="table-container"]')?.style
      .paddingBottom
  const { unmount } = render(table())
  expect(space()).toBe("")
  unmount()

  const width = vi
    .spyOn(HTMLElement.prototype, "scrollWidth", "get")
    .mockReturnValue(500)
  const height = vi.spyOn(HTMLElement.prototype, "offsetHeight", "get")
  try {
    const overlay = render(table())
    expect(space()).toBe("22px")
    overlay.unmount()
    // In environments where the bar takes space, the inner height is already reduced by the bar, so
    // no space is left.
    height.mockReturnValue(15)
    render(table())
    expect(space()).toBe("")
  } finally {
    width.mockRestore()
    height.mockRestore()
  }
})
