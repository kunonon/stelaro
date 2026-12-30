import { cleanup, fireEvent, render, screen } from "@testing-library/react"
import type { ComponentProps } from "react"
import { afterEach, expect, it, vi } from "vitest"
import { ClusterMarkEditor } from "@/adapter/in/components/ClusterMarkEditor"
import { emptyCluster } from "@/domain/saved-cluster"

afterEach(cleanup)

const editor = (props: Partial<ComponentProps<typeof ClusterMarkEditor>>) => (
  <ClusterMarkEditor
    mark={null}
    others={[]}
    temporary={false}
    onChange={() => {}}
    {...props}
  />
)
const button = (name: string) =>
  screen.getByRole<HTMLButtonElement>("button", { name })
const name = () => screen.getByRole<HTMLInputElement>("textbox")

it("cannot be saved until a name is entered, and saves it trimmed, together with the chosen color", () => {
  const onChange = vi.fn()
  render(editor({ onChange }))
  expect(name().value).toBe("")
  fireEvent.change(name(), { target: { value: "  " } })
  fireEvent.click(button("Save mark"))
  expect(onChange).not.toHaveBeenCalled()

  fireEvent.change(name(), { target: { value: " PROD " } })
  fireEvent.click(button("Pink"))
  expect(button("Pink").ariaPressed).toBe("true")
  fireEvent.click(button("Save mark"))
  expect(onChange).toHaveBeenCalledWith({ name: "PROD", color: "pink" })
  expect(screen.getByRole("status").textContent).toBe("Mark saved")
})

it("moves focus from the disappearing button to the name field on removal", () => {
  const onChange = vi.fn()
  const mark = { name: "PROD", color: "pink" } as const
  const { rerender } = render(editor({ mark, onChange }))
  fireEvent.click(button("Remove mark"))
  expect(onChange).toHaveBeenCalledWith(null)
  rerender(editor({}))
  expect(screen.queryByText("Remove mark")).toBeNull()
  expect(document.activeElement).toBe(name())
  expect(name().value).toBe("")
})

it("states only the facts without applying the mark of a same-named connection with a different API server, and makes the user confirm when copying it", () => {
  const onChange = vi.fn()
  const other = {
    ...emptyCluster({ context: "default", server: "https://a:6443" }),
    mark: { name: "PROD", color: "pink" },
  } as const
  const { rerender } = render(editor({ others: [other], onChange }))
  expect(
    screen.getByText(
      "The mark PROD is saved for another API server with the same context name (https://a:6443), so it is not used here.",
    ),
  ).toBeTruthy()
  // No action to remove the original mark is offered.
  expect(screen.queryByText(/Forget|Remove/)).toBeNull()
  fireEvent.click(button("Use it here"))
  expect(onChange).toHaveBeenCalledWith(other.mark)
  rerender(editor({ others: [other], mark: other.mark }))
  expect(screen.queryByText(/is saved for another/)).toBeNull()
  expect(name().value).toBe("PROD")
})
