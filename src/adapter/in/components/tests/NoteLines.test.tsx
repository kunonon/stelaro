import { cleanup, fireEvent, render, screen } from "@testing-library/react"
import { afterEach, expect, it, vi } from "vitest"
import { type Note, NoteLines } from "@/adapter/in/components/NoteLines"

afterEach(cleanup)

const notes: Note[] = [
  { id: "a", tone: "failed", text: "Could not refresh Pods: timed out" },
  { id: "b", tone: "warning", text: "Only the first items were read." },
  { id: "c", tone: "muted", text: "Usage is unavailable." },
  { id: "d", tone: "muted", text: "The quota is nearly used up." },
]
const shown = () =>
  notes.filter(({ text }) => screen.queryByText(text)).map(({ id }) => id)

it("shows notices in up to 2 lines in the order passed, with no collapse button up to 2", () => {
  const { rerender } = render(<NoteLines notes={[]} />)
  expect(document.body.textContent).toBe("")

  rerender(<NoteLines notes={notes.slice(0, 2)} />)
  expect(shown()).toEqual(["a", "b"])
  expect(screen.queryByRole("button")).toBeNull()
  // Announce only what could not be read, immediately.
  expect(screen.getAllByRole("alert").map((line) => line.textContent)).toEqual([
    "Could not refresh Pods: timed out",
  ])
})

it("collapses from the third into a count button, which stays the same button while opening and closing", () => {
  render(<NoteLines notes={notes} />)
  expect(shown()).toEqual(["a", "b"])
  const more = screen.getByRole("button", { name: "2 more notes" })
  expect(more.getAttribute("aria-expanded")).toBe("false")

  more.focus()
  fireEvent.click(more)
  expect(shown()).toEqual(["a", "b", "c", "d"])
  expect(more.getAttribute("aria-expanded")).toBe("true")
  expect(document.activeElement).toBe(more)

  fireEvent.click(more)
  expect(shown()).toEqual(["a", "b"])
})

it("keeps focus on the button when notices are replaced", () => {
  const { rerender } = render(<NoteLines notes={notes.slice(1)} />)
  const more = screen.getByRole("button", { name: "1 more note" })
  more.focus()

  // 4 items after adding at the head, then 3 after removing the head.
  rerender(<NoteLines notes={notes} />)
  expect(document.activeElement).toBe(more)
  expect(more.textContent).toBe("2 more notes")
  rerender(<NoteLines notes={notes.slice(1)} />)
  expect(document.activeElement).toBe(more)
})

it.each([2, 0])(
  "moves focus to the notice container when notices drop to %i and the button is removed",
  (count) => {
    const { container, rerender } = render(
      <NoteLines notes={notes.slice(0, 3)} />,
    )
    screen.getByRole("button", { name: "1 more note" }).focus()
    rerender(<NoteLines notes={notes.slice(0, count)} />)
    expect(screen.queryByRole("button")).toBeNull()
    expect(document.activeElement).toBe(container.firstElementChild)
  },
)

it("does not move focus when the button is removed while focus is elsewhere", () => {
  const { rerender } = render(<NoteLines notes={notes} />)
  rerender(<NoteLines notes={[]} />)
  expect(document.activeElement).toBe(document.body)
})

it("closes when nothing is left to collapse, and starts from 2 lines the next time they increase", () => {
  const { rerender } = render(<NoteLines notes={notes} />)
  fireEvent.click(screen.getByRole("button", { name: "2 more notes" }))
  rerender(<NoteLines notes={notes.slice(0, 2)} />)
  rerender(<NoteLines notes={notes} />)
  expect(shown()).toEqual(["a", "b"])
})

it("caps the height of long text and scrolls inside, and can be entered with Tab only while overflowing", () => {
  const text = "Could not search 24 kinds: Deployments, …"
  const long = { id: "e", tone: "failed", text } as const
  const { unmount } = render(<NoteLines notes={[long]} />)
  expect(screen.getByRole("alert").className).toContain("max-h-14")
  expect(screen.getByRole("alert").hasAttribute("tabindex")).toBe(false)
  unmount()

  const height = vi
    .spyOn(HTMLElement.prototype, "scrollHeight", "get")
    .mockReturnValue(200)
  try {
    render(<NoteLines notes={[long]} />)
    expect(screen.getByRole("alert").tabIndex).toBe(0)
  } finally {
    height.mockRestore()
  }
})

it("moves focus to the notice container when a notice with a button is replaced by one without", () => {
  const reading: Note = {
    id: "limit",
    tone: "warning",
    text: "Searching all Pods",
    action: { label: "Stop", onSelect: () => {} },
  }
  const { container, rerender } = render(<NoteLines notes={[reading]} />)
  screen.getByRole("button", { name: "Stop" }).focus()
  rerender(
    <NoteLines
      notes={[{ id: "limit", tone: "muted", text: "Searched all 3 Pods" }]}
    />,
  )
  expect(screen.queryByRole("button")).toBeNull()
  expect(document.activeElement).toBe(container.firstElementChild)
})
