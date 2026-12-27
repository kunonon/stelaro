import { cleanup, fireEvent, render, screen } from "@testing-library/react"
import { useState } from "react"
import { afterEach, expect, it, vi } from "vitest"
import { ConfirmationBar } from "@/adapter/in/components/ConfirmationBar"

afterEach(cleanup)

const QUESTION = {
  question: "Turn on read-only for this tab? This ends the terminal session.",
  cancel: "Keep writable",
  confirm: "Turn on read-only",
}

it("shows the question and two buttons, and calls according to the button pressed", () => {
  const onConfirm = vi.fn()
  const onCancel = vi.fn()
  render(
    <ConfirmationBar
      confirmation={QUESTION}
      onConfirm={onConfirm}
      onCancel={onCancel}
    />,
  )
  const bar = screen.getByRole("alert")
  expect(bar.textContent).toContain(QUESTION.question)
  // Question, cancel, and confirm, in that order.
  expect(
    Array.from(bar.querySelectorAll("button")).map(
      (button) => button.textContent,
    ),
  ).toEqual(["Keep writable", "Turn on read-only"])

  fireEvent.click(screen.getByRole("button", { name: "Keep writable" }))
  expect(onCancel).toHaveBeenCalledTimes(1)
  fireEvent.click(screen.getByRole("button", { name: "Turn on read-only" }))
  expect(onConfirm).toHaveBeenCalledTimes(1)
})

// Puts a button that shows and hides the bar next to the bar.
function Asking() {
  const [asking, setAsking] = useState(false)
  return (
    <>
      <button type="button" onClick={() => setAsking(true)}>
        Ask
      </button>
      {asking && (
        <ConfirmationBar
          confirmation={QUESTION}
          onConfirm={() => setAsking(false)}
          onCancel={() => setAsking(false)}
        />
      )}
    </>
  )
}

it("moves focus to the cancel button when shown, and back to the previous element when removed", () => {
  render(<Asking />)
  const ask = screen.getByRole("button", { name: "Ask" })
  ask.focus()
  fireEvent.click(ask)
  const cancel = screen.getByRole("button", { name: "Keep writable" })
  expect(document.activeElement).toBe(cancel)

  fireEvent.click(cancel)
  expect(screen.queryByRole("alert")).toBeNull()
  expect(document.activeElement).toBe(ask)
})

it("does not steal focus moved outside the bar when it is removed", () => {
  render(
    <>
      <input aria-label="Elsewhere" />
      <Asking />
    </>,
  )
  const ask = screen.getByRole("button", { name: "Ask" })
  ask.focus()
  fireEvent.click(ask)
  const elsewhere = screen.getByRole("textbox", { name: "Elsewhere" })
  elsewhere.focus()

  fireEvent.click(screen.getByRole("button", { name: "Turn on read-only" }))
  expect(document.activeElement).toBe(elsewhere)
})

const SCALE = {
  question: "Scale deployment web in namespace shop on dev?",
  cancel: "Cancel",
  confirm: "Scale",
  notes: ["An autoscaler manages this workload.", "It may change it back."],
}

it("shows warning lines and a text input, focuses the input, and confirms with Enter, but not on an Enter during conversion or while disabled", () => {
  const onConfirm = vi.fn()
  const onChange = vi.fn()
  const bar = (blocked: string | null) => (
    <ConfirmationBar
      confirmation={{
        ...SCALE,
        input: { kind: "text", label: "Name", value: "web", onChange },
        blocked,
      }}
      onConfirm={onConfirm}
      onCancel={() => {}}
    />
  )
  const { rerender } = render(bar(null))
  for (const note of SCALE.notes) expect(screen.getByText(note)).toBeTruthy()
  const input = screen.getByRole("textbox", { name: "Name" })
  expect(document.activeElement).toBe(input)
  fireEvent.change(input, { target: { value: "5" } })
  expect(onChange).toHaveBeenCalledExactlyOnceWith("5")

  fireEvent.keyDown(input, { key: "Enter", isComposing: true })
  fireEvent.keyDown(input, { key: "Enter", keyCode: 229 })
  expect(onConfirm).not.toHaveBeenCalled()
  fireEvent.keyDown(input, { key: "Enter" })
  expect(onConfirm).toHaveBeenCalledTimes(1)

  rerender(bar("Enter a number from 0."))
  expect(screen.getByText("Enter a number from 0.")).toBeTruthy()
  fireEvent.keyDown(input, { key: "Enter" })
  fireEvent.click(screen.getByRole("button", { name: "Scale" }))
  expect(onConfirm).toHaveBeenCalledTimes(1)
})

it("does not confirm a number input with Enter, and keeps warnings that change per keystroke out of the alert", () => {
  const onConfirm = vi.fn()
  render(
    <ConfirmationBar
      confirmation={{
        ...SCALE,
        input: {
          kind: "number",
          label: "Replicas",
          value: "3",
          onChange: () => {},
        },
      }}
      onConfirm={onConfirm}
      onCancel={() => {}}
    />,
  )
  fireEvent.keyDown(screen.getByRole("spinbutton", { name: "Replicas" }), {
    key: "Enter",
  })
  expect(onConfirm).not.toHaveBeenCalled()
  expect(screen.getByRole("alert").textContent).toBe(SCALE.question)
  const status = screen.getByRole("status")
  expect(status.textContent).toBe(SCALE.notes.join(""))
  // Place it after the input so that the field being typed in does not move as warnings come and
  // go.
  expect(
    screen.getByRole("spinbutton").compareDocumentPosition(status) &
      Node.DOCUMENT_POSITION_FOLLOWING,
  ).toBeTruthy()
  fireEvent.click(screen.getByRole("button", { name: "Scale" }))
  expect(onConfirm).toHaveBeenCalledTimes(1)
})

it("moves focus to the pane title if the pressed button disappeared while asking", () => {
  const pane = (button: boolean, asking: boolean) => (
    <div role="dialog">
      <h2 tabIndex={-1}>web</h2>
      {button && <button type="button">Ask</button>}
      {asking && (
        <ConfirmationBar
          confirmation={{ question: "Sure?", cancel: "Cancel", confirm: "Go" }}
          onConfirm={() => {}}
          onCancel={() => {}}
        />
      )}
    </div>
  )
  const { rerender } = render(pane(true, false))
  screen.getByRole("button", { name: "Ask" }).focus()
  rerender(pane(true, true))
  rerender(pane(false, true))
  rerender(pane(false, false))
  expect(document.activeElement).toBe(screen.getByRole("heading"))
})

it("takes a quantity in a text field, does not confirm with Enter (even during conversion), and makes only the question an alert", () => {
  const onConfirm = vi.fn()
  render(
    <ConfirmationBar
      confirmation={{
        ...SCALE,
        input: {
          kind: "quantity",
          label: "New size",
          value: "20Gi",
          onChange: () => {},
        },
      }}
      onConfirm={onConfirm}
      onCancel={() => {}}
    />,
  )
  const input = screen.getByRole<HTMLInputElement>("textbox", {
    name: "New size",
  })
  expect(input.type).toBe("text")
  expect(input.hasAttribute("min")).toBe(false)
  fireEvent.keyDown(input, { key: "Enter" })
  fireEvent.keyDown(input, { key: "Enter", isComposing: true })
  expect(onConfirm).not.toHaveBeenCalled()
  expect(screen.getByRole("alert").textContent).toBe(SCALE.question)
})
