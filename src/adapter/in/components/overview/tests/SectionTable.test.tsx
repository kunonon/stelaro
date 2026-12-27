import { cleanup, fireEvent, render, screen } from "@testing-library/react"
import { afterEach, expect, it } from "vitest"
import { SectionTable } from "@/adapter/in/components/overview/SectionTable"

afterEach(cleanup)

const names = () =>
  [...document.querySelectorAll("tbody tr > td:first-child")].map(
    (cell) => cell.textContent,
  )
const button = (name: string) => screen.getByRole("button", { name })
const NAME = {
  name: "Name",
  cell: (row: number) => `row-${row}`,
  sortValue: (row: number) => row,
}
const numbers = (count: number) => Array.from({ length: count }, (_, at) => at)

it("shows up to 40 rows, shows the rest with Show all, and collapses with the same button", () => {
  render(
    <SectionTable
      label="Rows"
      columns={[NAME]}
      rows={numbers(120)}
      rowKey={String}
    />,
  )
  expect(names()).toHaveLength(40)
  const all = button("Show all 120")
  fireEvent.click(all)
  expect(names()).toHaveLength(120)
  expect(button("Show first 40")).toBe(all)
})

it("does not show Show all at exactly 40 rows", () => {
  render(
    <SectionTable
      label="Rows"
      columns={[NAME]}
      rows={numbers(40)}
      rowKey={String}
    />,
  )
  expect(names()).toHaveLength(40)
  expect(screen.queryByRole("button", { name: /^Show/ })).toBeNull()
})

it("sorting applies to all rows, and columns without sortValue cannot be sorted", () => {
  render(
    <SectionTable
      label="Rows"
      columns={[NAME, { name: "Note", cell: () => "x" }]}
      rows={numbers(50)}
      rowKey={String}
    />,
  )
  fireEvent.click(button("Name"))
  fireEvent.click(button("Name"))
  expect(names()[0]).toBe("row-49")
  expect(screen.queryByRole("button", { name: "Note" })).toBeNull()
})

it("only rows with content open via the first cell's button, which follows the opened row on sort", () => {
  render(
    <SectionTable
      label="Rows"
      columns={[NAME, { name: "Note", cell: () => "x" }]}
      rows={[0, 1]}
      rowKey={String}
      detail={(row) => (row === 1 ? "more about 1" : null)}
    />,
  )
  expect(screen.queryByRole("button", { name: "row-0" })).toBeNull()
  fireEvent.click(button("row-1"))
  expect(button("row-1").getAttribute("aria-expanded")).toBe("true")
  expect(names()).toEqual(["row-0", "row-1", "more about 1"])
  fireEvent.click(button("Name"))
  fireEvent.click(button("Name"))
  expect(names()).toEqual(["row-1", "more about 1", "row-0"])
})

it("the button of an opened row points to its content even when the row key contains spaces", () => {
  render(
    <SectionTable
      label="Rows"
      columns={[NAME]}
      rows={[0]}
      rowKey={() => "debugger-abc (ephemeral)"}
      detail={() => "more"}
    />,
  )
  fireEvent.click(button("row-0"))
  const id = button("row-0").getAttribute("aria-controls") ?? ""
  expect(id).not.toContain(" ")
  expect(document.getElementById(id)?.textContent).toBe("more")
})

it("an openable row toggles wherever pressed, and buttons inside do only their own job", () => {
  render(
    <SectionTable
      label="Rows"
      columns={[
        NAME,
        { name: "Note", cell: () => "x" },
        {
          name: "Link",
          cell: (row) => <button type="button">{`open-${row}`}</button>,
        },
      ]}
      rows={[0, 1]}
      rowKey={String}
      detail={(row) => (row === 1 ? "more about 1" : null)}
    />,
  )
  const [closed, opening] = screen.getAllByRole("cell", { name: "x" })
  fireEvent.click(closed)
  fireEvent.click(button("open-1"))
  expect(screen.queryByText("more about 1")).toBeNull()
  fireEvent.click(opening)
  expect(screen.getByText("more about 1")).toBeTruthy()
  fireEvent.click(opening)
  expect(screen.queryByText("more about 1")).toBeNull()
})
