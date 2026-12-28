import { cleanup, fireEvent, render, screen } from "@testing-library/react"
import { afterEach, expect, it, vi } from "vitest"
import { LogWaitForm } from "@/adapter/in/components/LogWaitForm"

afterEach(cleanup)

it("Escape that cancels an IME conversion does not close the form", () => {
  const onClose = vi.fn()
  render(<LogWaitForm disabled={null} onStart={() => {}} onClose={onClose} />)
  const input = screen.getByRole("textbox", { name: "Text to wait for" })
  fireEvent.change(input, { target: { value: "エラー" } })
  fireEvent.keyDown(input, { key: "Escape", isComposing: true })
  // WebKit ends the conversion with isComposing false and keyCode 229.
  fireEvent.keyDown(input, { key: "Escape", keyCode: 229 })
  expect(onClose).not.toHaveBeenCalled()
  fireEvent.keyDown(input, { key: "Escape" })
  expect(onClose).toHaveBeenCalledTimes(1)
})
