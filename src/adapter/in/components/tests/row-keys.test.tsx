import { cleanup, fireEvent, render, screen } from "@testing-library/react"
import { afterEach, expect, it, vi } from "vitest"
import { openRowOnKey, openTabOnKey } from "@/adapter/in/components/row-keys"

afterEach(cleanup)

it("Enter and Space on a row open it only once, not on key repeat", () => {
  const open = vi.fn()
  render(
    <button type="button" onKeyDown={(event) => openRowOnKey(event, open)}>
      Row
    </button>,
  )
  const row = screen.getByRole("button")
  for (const key of ["Enter", " "]) {
    fireEvent.keyDown(row, { key, repeat: true })
    expect(open).not.toHaveBeenCalled()
    fireEvent.keyDown(row, { key })
    expect(open).toHaveBeenCalledOnce()
    open.mockClear()
  }
  // Holding Space does not scroll the list either
  expect(fireEvent.keyDown(row, { key: " ", repeat: true })).toBe(false)
})

it("row tab keys are handled only once while the row is focused, and do nothing for unopenable tabs", () => {
  const open = vi.fn()
  render(
    <button
      type="button"
      onKeyDown={(event) => openTabOnKey(event, ["events", "yaml"], open)}
    >
      <input aria-label="Inside" />
    </button>,
  )
  const row = screen.getByRole("button")
  fireEvent.keyDown(row, { key: "y", repeat: true })
  fireEvent.keyDown(row, { key: "y", metaKey: true })
  fireEvent.keyDown(row, { key: "Y", shiftKey: true })
  fireEvent.keyDown(row, { key: "l" })
  fireEvent.keyDown(screen.getByRole("textbox"), { key: "y" })
  expect(open).not.toHaveBeenCalled()

  // Keeps the character out of the input of what is opened
  expect(fireEvent.keyDown(row, { key: "y" })).toBe(false)
  expect(open).toHaveBeenCalledExactlyOnceWith("yaml")
})
