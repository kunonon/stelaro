import { cleanup, fireEvent, render, screen } from "@testing-library/react"
import { afterEach, expect, it } from "vitest"
import {
  Table,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
  VirtualTableBody,
} from "@/adapter/in/ui/table"
import { focusCurrentRow } from "@/adapter/in/ui/table-focus"

afterEach(cleanup)

function Rows({
  count,
  focusable,
  scrollLabel,
}: {
  count: number
  focusable: boolean
  scrollLabel?: string
}) {
  return (
    <Table scrollLabel={scrollLabel}>
      <TableHeader>
        <TableRow>
          <TableHead>Name</TableHead>
        </TableRow>
      </TableHeader>
      <VirtualTableBody
        count={count}
        rowHeight={20}
        rowKey={(index) => `r${index}`}
        focusable={focusable}
      >
        {(index, rowProps) => (
          <TableRow {...rowProps}>
            <TableCell>{`row-${index}`}</TableCell>
          </TableRow>
        )}
      </VirtualTableBody>
    </Table>
  )
}

it("focusCurrentRow moves focus to the current row of the table (the Tab stop) and returns true if it moved", () => {
  const { container } = render(<Rows count={3} focusable />)
  // Move the current row to the second row, then move focus outside the table.
  const first = screen.getByText("row-0").closest("tr") as HTMLElement
  first.focus()
  fireEvent.keyDown(first, { key: "ArrowDown" })
  expect(document.activeElement?.textContent).toBe("row-1")
  ;(document.activeElement as HTMLElement).blur()
  expect(document.activeElement).toBe(document.body)

  expect(focusCurrentRow(container)).toBe(true)
  expect(document.activeElement?.textContent).toBe("row-1")
})

it("focusCurrentRow returns false without moving focus when there is no current row, not to key-scroll areas", () => {
  const empty = render(<Rows count={0} focusable />)
  expect(focusCurrentRow(empty.container)).toBe(false)
  expect(document.activeElement).toBe(document.body)
  cleanup()

  // For a table whose rows cannot be selected, the outer div has tabIndex 0.
  const { container } = render(
    <Rows count={3} focusable={false} scrollLabel="Rows" />,
  )
  expect(container.querySelector('[tabindex="0"]')?.getAttribute("role")).toBe(
    "region",
  )
  expect(focusCurrentRow(container)).toBe(false)
  expect(document.activeElement).toBe(document.body)
})
