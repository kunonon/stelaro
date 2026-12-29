import { cleanup, render, screen } from "@testing-library/react"
import { afterEach, expect, it } from "vitest"
import { ReadOnlyHint } from "@/adapter/in/components/ReadOnlyHint"

afterEach(cleanup)

function described(button: HTMLElement) {
  const id = button.getAttribute("aria-describedby")
  return id ? document.getElementById(id)?.textContent : undefined
}

it("links the description as the button's description while readonly", () => {
  render(
    <ReadOnlyHint readOnly>
      <button type="button">Save</button>
    </ReadOnlyHint>,
  )
  expect(described(screen.getByRole("button", { name: "Save" }))).toBe(
    "This tab is read-only. Switch it to Writable to make changes.",
  )
})

it("does not link the description while not readonly", () => {
  render(
    <ReadOnlyHint readOnly={false}>
      <button type="button">Save</button>
    </ReadOnlyHint>,
  )
  const button = screen.getByRole("button", { name: "Save" })
  expect(button.getAttribute("aria-describedby")).toBeNull()
  expect(
    screen.queryByText(
      "This tab is read-only. Switch it to Writable to make changes.",
    ),
  ).toBeNull()
})
