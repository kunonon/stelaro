import { cleanup, fireEvent, render, screen } from "@testing-library/react"
import { useState } from "react"
import { afterEach, expect, it } from "vitest"
import { ColumnPicker } from "@/adapter/in/components/ColumnPicker"

afterEach(cleanup)

it("keeps focus even when a column is moved to the top and Move up can no longer be pressed", () => {
  const { rerender } = render(
    <ColumnPicker
      shown={["B", "A"]}
      available={["A", "B"]}
      onChange={() => {}}
    />,
  )
  const up = screen.getByRole("button", { name: "Move A up" })
  up.focus()
  rerender(
    <ColumnPicker
      shown={["A", "B"]}
      available={["A", "B"]}
      onChange={() => {}}
    />,
  )
  expect(up.getAttribute("aria-disabled")).toBe("true")
  expect(document.activeElement).toBe(up)
})

function Picker() {
  const [shown, setShown] = useState(["Name", "label:app", "Age"])
  return (
    <ColumnPicker
      shown={shown}
      // As in the list, a label column is a table column only while shown.
      available={[
        "Name",
        "Age",
        ...shown.filter((name) => name.startsWith("label:")),
      ]}
      onChange={(names) => setShown(names ?? ["Name", "Age"])}
    />
  )
}

it("keeps a removed label column as a hidden column, without losing focus, and can add it back", () => {
  render(<Picker />)
  const box = () =>
    screen.getByRole<HTMLInputElement>("checkbox", { name: "label:app" })
  box().focus()
  fireEvent.click(box())
  expect(box().getAttribute("aria-checked") ?? String(box().checked)).toBe(
    "false",
  )
  expect(document.activeElement).toBe(box())
  fireEvent.click(box())
  expect(screen.getByRole("button", { name: "Move label:app up" })).toBeTruthy()
})
