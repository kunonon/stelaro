import {
  act,
  cleanup,
  createEvent,
  fireEvent,
  render,
  screen,
} from "@testing-library/react"
import { afterEach, beforeEach, expect, it, vi } from "vitest"
import { LogSearchBar } from "@/adapter/in/components/LogSearchBar"

beforeEach(() => vi.useFakeTimers())
afterEach(() => {
  cleanup()
  vi.useRealTimers()
})

type Props = React.ComponentProps<typeof LogSearchBar>

const props = (overrides: Partial<Props> = {}): Props => ({
  text: "",
  hints: [],
  count: null,
  settled: true,
  moved: "",
  onlyMatching: false,
  active: true,
  os: "linux",
  onTextChange: () => {},
  onMove: () => {},
  onOnlyMatchingChange: () => {},
  onFocus: () => {},
  ...overrides,
})
const field = () =>
  screen.getByRole("textbox", { name: "Find in logs" }) as HTMLInputElement

// Press a modifier key and F. Returns whether the search box took it (stopped the browser's find in
// page).
function pressF(init: KeyboardEventInit) {
  const event = createEvent.keyDown(document.body, {
    key: "f",
    code: "KeyF",
    ...init,
  })
  fireEvent(document.body, event)
  return event.defaultPrevented
}

it("Ctrl+F enters the search box and selects its text. On macOS only Cmd+F is accepted", () => {
  const { rerender } = render(<LogSearchBar {...props({ text: "timeout" })} />)
  expect(pressF({ metaKey: true })).toBe(false)
  expect(pressF({ ctrlKey: true, shiftKey: true })).toBe(false)
  expect(pressF({ ctrlKey: true })).toBe(true)
  expect(document.activeElement).toBe(field())
  expect(field().selectionStart).toBe(0)
  expect(field().selectionEnd).toBe("timeout".length)

  field().blur()
  rerender(<LogSearchBar {...props({ os: "macos" })} />)
  expect(pressF({ ctrlKey: true })).toBe(false)
  expect(pressF({ metaKey: true })).toBe(true)
  expect(document.activeElement).toBe(field())
})

it("does not accept Ctrl+F on a hidden tab, while something overlaps it, or until the OS has been read", () => {
  const { rerender } = render(<LogSearchBar {...props({ active: false })} />)
  expect(pressF({ ctrlKey: true })).toBe(false)
  rerender(<LogSearchBar {...props({ os: null })} />)
  expect(pressF({ ctrlKey: true })).toBe(false)
  for (const [name, value] of [
    ["inert", ""],
    ["aria-hidden", "true"],
  ]) {
    cleanup()
    const { container } = render(<LogSearchBar {...props()} />)
    container.setAttribute(name, value)
    expect(pressF({ ctrlKey: true })).toBe(false)
  }
})

it("shows the key that enters the search box according to the OS, and not until the OS has been read", () => {
  const { container, rerender } = render(<LogSearchBar {...props()} />)
  const key = () => container.querySelector("kbd")?.textContent
  expect(key()).toBe("Ctrl+F")
  rerender(<LogSearchBar {...props({ os: "macos" })} />)
  expect(key()).toBe("⌘F")
  rerender(<LogSearchBar {...props({ os: null })} />)
  expect(key()).toBeUndefined()
})

it("Enter moves to the next and Shift+Enter to the previous. Enter and Escape during conversion are not used", () => {
  const onMove = vi.fn()
  const onTextChange = vi.fn()
  render(<LogSearchBar {...props({ text: "a", onMove, onTextChange })} />)
  fireEvent.keyDown(field(), { key: "Enter", isComposing: true })
  fireEvent.keyDown(field(), { key: "Enter", keyCode: 229 })
  fireEvent.keyDown(field(), { key: "Escape", isComposing: true })
  fireEvent.keyDown(field(), { key: "Escape", keyCode: 229 })
  expect(onMove).not.toHaveBeenCalled()
  expect(onTextChange).not.toHaveBeenCalled()

  fireEvent.keyDown(field(), { key: "Enter" })
  fireEvent.keyDown(field(), { key: "Enter", shiftKey: true })
  expect(onMove.mock.calls).toEqual([[1], [-1]])
})

it("Escape clears only when there is text and does not propagate. × moves focus to the search box after clearing", () => {
  const onTextChange = vi.fn()
  const outside = vi.fn()
  document.addEventListener("keydown", outside)
  const { rerender } = render(
    <LogSearchBar {...props({ text: "a", onTextChange })} />,
  )
  fireEvent.keyDown(field(), { key: "Escape" })
  expect(onTextChange).toHaveBeenCalledWith("")
  expect(outside).not.toHaveBeenCalled()

  fireEvent.click(screen.getByRole("button", { name: "Clear search" }))
  expect(onTextChange).toHaveBeenCalledTimes(2)
  expect(document.activeElement).toBe(field())

  rerender(<LogSearchBar {...props({ onTextChange })} />)
  fireEvent.keyDown(field(), { key: "Escape" })
  expect(onTextChange).toHaveBeenCalledTimes(2)
  expect(outside).toHaveBeenCalledTimes(1)
  document.removeEventListener("keydown", outside)
})

it("shows the count along with the number of lines searched", () => {
  const texts = (
    [
      [null, 87, 5000, "87 matches · 5,000 lines searched"],
      [12, 87, 5000, "12 of 87 · 5,000 lines searched"],
      [null, 0, 5000, "No matches · 5,000 lines searched"],
      [null, 1, 1, "1 match · 1 line searched"],
    ] as const
  ).map(([position, matches, searched, text]) => {
    cleanup()
    render(
      <LogSearchBar
        {...props({ text: "a", count: { position, matches, searched } })}
      />,
    )
    return [screen.queryByText(text) !== null, text]
  })
  expect(texts.filter(([shown]) => !shown)).toEqual([])
})

it("writes the count for announcement only once, 0.5 seconds after typing stops and the result has caught up", () => {
  const count = (matches: number) => ({ position: null, matches, searched: 9 })
  const { container, rerender } = render(<LogSearchBar {...props()} />)
  const live = () => container.querySelector("[aria-live]")?.textContent
  rerender(
    <LogSearchBar {...props({ text: "a", count: count(5), settled: false })} />,
  )
  act(() => vi.advanceTimersByTime(600))
  expect(live()).toBe("")
  rerender(<LogSearchBar {...props({ text: "a", count: count(2) })} />)
  expect(live()).toBe("2 matches · 9 lines searched")
  // No announcement even when new lines arrive and the count increases.
  rerender(<LogSearchBar {...props({ text: "a", count: count(3) })} />)
  act(() => vi.advanceTimersByTime(600))
  expect(live()).toBe("2 matches · 9 lines searched")
})

it("shows the guidance that it may not be read as written only while in the search box", () => {
  render(
    <LogSearchBar
      {...props({
        text: "a or b",
        hints: [{ type: "lowercase-operator", word: "or" }],
      })}
    />,
  )
  const hint = '"or" is searched as text. Type OR to combine.'
  expect(screen.queryByText(hint)).toBeNull()
  fireEvent.focusIn(field())
  expect(screen.getByText(hint)).toBeTruthy()
  fireEvent.focusOut(field())
  expect(screen.queryByText(hint)).toBeNull()
})
