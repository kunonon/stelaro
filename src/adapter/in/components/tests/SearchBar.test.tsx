import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  within,
} from "@testing-library/react"
import { useState } from "react"
import { afterEach, expect, it, vi } from "vitest"
import { SearchBar } from "@/adapter/in/components/SearchBar"
import { POD_KIND } from "@/domain/resource"
import type { QueryHint } from "@/domain/search-query"
import type { SuggestSource } from "@/domain/search-suggest"

afterEach(() => {
  cleanup()
  vi.useRealTimers()
})

const SOURCE: SuggestSource = {
  namespaces: ["default"],
  kinds: [POD_KIND],
  columns: ["Status"],
  valuesOf: () => ["Running"],
}

// Stand-in for the parent that holds the search box text. Everything but the text is passed via
// props.
function Harness({
  initial = "kind=Pod ",
  onSubmit,
  hints,
  resultSummary,
  changed = false,
}: {
  initial?: string
  onSubmit?: () => "choose" | undefined
  hints?: QueryHint[]
  resultSummary?: string | null
  changed?: boolean
}) {
  const [text, setText] = useState(initial)
  return (
    <SearchBar
      text={text}
      changed={changed}
      source={SOURCE}
      onTextChange={setText}
      onFocus={() => {}}
      onClear={() => {}}
      tabActive
      onSubmit={onSubmit}
      hints={hints}
      resultSummary={resultSummary}
    />
  )
}

const box = () =>
  screen.getByRole<HTMLInputElement>("combobox", { name: "Search resources" })

// Enters the field and shows suggestions.
function focusBox() {
  fireEvent.focus(box())
  expect(
    screen.getByRole("listbox", { name: "Search suggestions" }),
  ).toBeTruthy()
}

it("Enter without a pointed suggestion closes the suggestions and calls onSubmit. While pointing, it inserts the suggestion and does not call onSubmit", () => {
  const onSubmit = vi.fn()
  render(<Harness onSubmit={onSubmit} />)
  focusBox()

  fireEvent.keyDown(box(), { key: "Enter" })
  expect(onSubmit).toHaveBeenCalledTimes(1)
  expect(screen.queryByRole("listbox")).toBeNull()
  expect(box().value).toBe("kind=Pod ")

  fireEvent.click(box())
  fireEvent.keyDown(box(), { key: "ArrowDown" })
  const pointed = box().getAttribute("aria-activedescendant")
  expect(pointed).toBeTruthy()
  fireEvent.keyDown(box(), { key: "Enter" })
  expect(onSubmit).toHaveBeenCalledTimes(1)
  expect(box().value).not.toBe("kind=Pod ")
})

it("does not call onSubmit on a held-down Enter", () => {
  const onSubmit = vi.fn()
  render(<Harness onSubmit={onSubmit} />)
  focusBox()

  fireEvent.keyDown(box(), { key: "Enter", repeat: true })
  expect(onSubmit).not.toHaveBeenCalled()
  fireEvent.keyDown(box(), { key: "Enter" })
  expect(onSubmit).toHaveBeenCalledTimes(1)
})

// Checks that keys during composition cause no suggestion operation or onSubmit. The key value is
// Enter and so on even during composition.
function expectComposingKeysIgnored(composing: {
  isComposing?: boolean
  keyCode?: number
}) {
  const onSubmit = vi.fn()
  render(<Harness onSubmit={onSubmit} />)
  focusBox()

  // The committing Enter while nothing is pointed at does not move to the results.
  fireEvent.keyDown(box(), { key: "Enter", ...composing })
  expect(onSubmit).not.toHaveBeenCalled()
  expect(screen.getByRole("listbox")).toBeTruthy()
  // ↓ during composition does not point at a suggestion.
  fireEvent.keyDown(box(), { key: "ArrowDown", ...composing })
  expect(box().getAttribute("aria-activedescendant")).toBeNull()

  // The committing Enter and Tab while pointing do not insert the suggestion.
  fireEvent.keyDown(box(), { key: "ArrowDown" })
  expect(box().getAttribute("aria-activedescendant")).toBeTruthy()
  fireEvent.keyDown(box(), { key: "Enter", ...composing })
  fireEvent.keyDown(box(), { key: "Tab", ...composing })
  expect(box().value).toBe("kind=Pod ")
  expect(onSubmit).not.toHaveBeenCalled()
}

it("nothing happens on Enter, ↓, or Tab during Japanese input composition (isComposing)", () => {
  expectComposingKeysIgnored({ isComposing: true })
})

it("nothing happens on Enter, ↓, or Tab when the committing keydown has keyCode 229 (WebKit)", () => {
  expectComposingKeysIgnored({ keyCode: 229 })
})

it("when there are no suggestions, shows a hint-only frame without a listbox and links the hint to the field's description", () => {
  // No suggestions inside an unclosed quote.
  render(<Harness initial={'name="web'} hints={[{ type: "unclosed-quote" }]} />)
  const text = "The quote is not closed, so the rest of the line is one word."
  // Not shown until the field is entered.
  expect(screen.queryByText(text)).toBeNull()
  expect(box().getAttribute("aria-describedby")).toBeNull()

  fireEvent.focus(box())
  expect(screen.queryByRole("listbox")).toBeNull()
  expect(box().getAttribute("aria-expanded")).toBe("false")
  const hint = screen.getByText(text)
  expect(box().getAttribute("aria-describedby")).toBe(hint.id)

  fireEvent.keyDown(box(), { key: "Escape" })
  expect(screen.queryByText(text)).toBeNull()
  expect(box().getAttribute("aria-describedby")).toBeNull()
})

it("when there are suggestions, shows the hint instead of the syntax sentence at the bottom of the suggestion frame, outside the listbox", () => {
  render(
    <Harness
      hints={[
        { type: "unknown-field", field: "stauts", word: "stauts=Running" },
        { type: "lowercase-operator", word: "or" },
      ]}
    />,
  )
  focusBox()
  // Only the first one is shown.
  const hint = screen.getByText(
    '"stauts" is not a field here, so "stauts=Running" is searched as text. To match a label, type label:stauts=Running.',
  )
  expect(screen.queryByText(/"or" is searched as text/)).toBeNull()
  expect(screen.queryByText(/Combine with AND/)).toBeNull()
  expect(screen.getByRole("listbox").contains(hint)).toBe(false)
  expect(box().getAttribute("aria-describedby")).toBe(hint.id)
})

it("shows the syntax sentence at the bottom of the suggestion frame when there is no hint", () => {
  render(<Harness />)
  focusBox()
  expect(screen.getByText(/Combine with AND/)).toBeTruthy()
  expect(box().getAttribute("aria-describedby")).toBeNull()
})

it("writes the result count only once, 500ms after the last text change, and does not rewrite it when the summary changes later", () => {
  vi.useFakeTimers()
  const { rerender } = render(<Harness resultSummary="2 of 3 items" />)
  const status = screen.getByRole("status")
  // Right after opening, nothing is announced until the text changes.
  act(() => vi.advanceTimersByTime(1000))
  expect(status.textContent).toBe("")

  fireEvent.change(box(), { target: { value: "kind=Pod w" } })
  act(() => vi.advanceTimersByTime(300))
  fireEvent.change(box(), { target: { value: "kind=Pod we" } })
  // Wait again on each keystroke.
  act(() => vi.advanceTimersByTime(499))
  expect(status.textContent).toBe("")
  act(() => vi.advanceTimersByTime(1))
  expect(status.textContent).toBe("2 of 3 items")

  // Not rewritten even if the count changes on a background re-read.
  rerender(<Harness resultSummary="1 of 3 items" />)
  act(() => vi.advanceTimersByTime(1000))
  expect(status.textContent).toBe("2 of 3 items")

  // Empty immediately when the text changes.
  fireEvent.change(box(), { target: { value: "kind=Pod web" } })
  expect(status.textContent).toBe("")
  act(() => vi.advanceTimersByTime(500))
  expect(status.textContent).toBe("1 of 3 items")
})

it("writes nothing while the summary is null. If it is decided after 500ms, writes the sentence of that moment once, followed by the hint if any", () => {
  vi.useFakeTimers()
  const hints: QueryHint[] = [{ type: "lowercase-operator", word: "or" }]
  const { rerender } = render(<Harness resultSummary={null} hints={hints} />)
  const status = screen.getByRole("status")

  fireEvent.change(box(), { target: { value: "web or db" } })
  act(() => vi.advanceTimersByTime(1000))
  expect(status.textContent).toBe("")

  // Announced even when results catch up later than 500ms, as in a search of all kinds.
  rerender(<Harness resultSummary="3 matches" hints={hints} />)
  expect(status.textContent).toBe(
    '3 matches. "or" is searched as text. Type OR to combine.',
  )
  rerender(<Harness resultSummary="4 matches" hints={hints} />)
  expect(status.textContent).toBe(
    '3 matches. "or" is searched as text. Type OR to combine.',
  )
})

it("opens the syntax cheat sheet with the ? button", async () => {
  render(<Harness />)
  fireEvent.click(screen.getByRole("button", { name: "Search syntax" }))
  const dialog = await screen.findByRole("dialog", { name: "Search syntax" })
  expect(within(dialog).getByText("namespace=kube-system")).toBeTruthy()
  expect(
    within(dialog).getByText("AND, OR and NOT must be uppercase."),
  ).toBeTruthy()
})

it("does not remove focus from the field when the hint-only frame is pressed (same as the suggestion frame)", () => {
  render(<Harness initial={'name="web'} hints={[{ type: "unclosed-quote" }]} />)
  fireEvent.focus(box())
  const hint = screen.getByText(
    "The quote is not closed, so the rest of the line is one word.",
  )
  // fireEvent returns false when preventDefault was called.
  expect(fireEvent.mouseDown(hint.parentElement as HTMLElement)).toBe(false)
})

it("the box overlaid on the right of the field passes presses through, and only × can be pressed", () => {
  // jsdom does not hit-test overlaps, so check that the pass-through class is present.
  render(<Harness changed />)
  const clear = screen.getByRole("button", { name: "Clear search" })
  const overlay = clear.closest("div")
  expect(overlay?.contains(box())).toBe(false)
  expect(overlay?.className).toContain("pointer-events-none")
  expect(clear.className).toContain("pointer-events-auto")
})

it("during Japanese input composition, passes the text saying it is composing, and tells again once committed", () => {
  const onTextChange = vi.fn()
  render(
    <SearchBar
      text=""
      changed={false}
      source={SOURCE}
      onTextChange={onTextChange}
      onFocus={() => {}}
      onClear={() => {}}
      tabActive
    />,
  )
  fireEvent.compositionStart(box())
  fireEvent.change(box(), { target: { value: "か" } })
  expect(onTextChange).toHaveBeenLastCalledWith("か", true, false)
  fireEvent.compositionEnd(box())
  expect(onTextChange.mock.lastCall?.[1]).toBe(false)
  fireEvent.change(box(), { target: { value: "a" } })
  expect(onTextChange).toHaveBeenLastCalledWith("a", false, false)
})

it("choosing a suggestion added at the head inserts the text and then reports what to do", () => {
  const onCommand = vi.fn()
  const command = { type: "ip-owner", ip: "10.0.0.1" } as const
  render(
    <SearchBar
      text="10.0.0.1"
      changed
      source={SOURCE}
      onTextChange={() => {}}
      onFocus={() => {}}
      onClear={() => {}}
      tabActive
      lead={[
        {
          heading: { type: "owner" },
          items: [
            {
              label: "Find owner of 10.0.0.1",
              text: "10.0.0.1",
              cursor: 8,
              command,
            },
          ],
          more: 0,
        },
      ]}
      onCommand={onCommand}
    />,
  )
  focusBox()
  fireEvent.keyDown(box(), { key: "ArrowDown" })
  fireEvent.keyDown(box(), { key: "Enter" })
  expect(onCommand).toHaveBeenCalledWith(command)
})

it("reports a paste. Newlines become spaces so that surrounding words are not joined", () => {
  const onTextChange = vi.fn()
  render(
    <SearchBar
      text=""
      changed={false}
      source={SOURCE}
      onTextChange={onTextChange}
      onFocus={() => {}}
      onClear={() => {}}
      tabActive
    />,
  )
  const clipboardData = (text: string) => ({ getData: () => text })

  fireEvent.paste(box(), { clipboardData: clipboardData("shop/web-0") })
  fireEvent.change(box(), { target: { value: "shop/web-0" } })
  expect(onTextChange).toHaveBeenLastCalledWith("shop/web-0", false, true)
  // The next typed character is not treated as pasted.
  fireEvent.change(box(), { target: { value: "a" } })
  expect(onTextChange).toHaveBeenLastCalledWith("a", false, false)

  expect(
    fireEvent.paste(box(), {
      clipboardData: clipboardData("kubectl get pod\r\n  web-0\n"),
    }),
  ).toBe(false)
  expect(onTextChange).toHaveBeenLastCalledWith(
    "kubectl get pod web-0",
    false,
    true,
  )
})

it("moves focus to the search box if the scope button is removed while focused", () => {
  const bar = (scope?: { label: string; onSwitch: () => void }) => (
    <SearchBar
      text="web"
      changed={false}
      source={SOURCE}
      onTextChange={() => {}}
      onFocus={() => {}}
      onClear={() => {}}
      tabActive
      scope={scope}
    />
  )
  const { rerender } = render(
    bar({ label: "Search all kinds", onSwitch: () => {} }),
  )
  const button = screen.getByRole("button", { name: "Search all kinds" })
  button.focus()
  fireEvent.focusIn(button)
  rerender(bar())
  expect(document.activeElement).toBe(box())
})

it("does not close the suggestions when onSubmit returns choose", () => {
  render(<Harness onSubmit={() => "choose"} />)
  const input = screen.getByRole("combobox")
  fireEvent.focus(input)
  fireEvent.keyDown(input, { key: "Enter" })
  expect(screen.getByRole("listbox")).toBeTruthy()
})

function Saved() {
  const [text, setText] = useState("kind=Pod ")
  const item = (label: string, type: "save-search" | "manage-searches") => ({
    label,
    text,
    cursor: text.length,
    command: { type } as const,
  })
  return (
    <SearchBar
      text={text}
      changed={false}
      source={SOURCE}
      onTextChange={setText}
      onFocus={() => {}}
      onClear={() => {}}
      tabActive
      lead={[
        {
          heading: { type: "saved" },
          items: [
            { label: "same", text: "kind=Pod ", cursor: 9 },
            item("Save", "save-search"),
            item("Manage", "manage-searches"),
          ],
          more: 0,
        },
      ]}
    />
  )
}

it("the cursor does not return before the typed characters when typing after choosing a suggestion that does not change the search text", () => {
  for (const name of ["Save", "Manage", "same"]) {
    render(<Saved />)
    focusBox()
    fireEvent.click(screen.getByRole("option", { name }))
    fireEvent.change(box(), { target: { value: "kind=Pod X" } })
    expect(box().selectionStart).toBe(10)
    cleanup()
  }
})

it("the cursor does not move back when typing after pasting the same text over a selection", () => {
  render(<Harness initial="a b" />)
  fireEvent.focus(box())
  box().setSelectionRange(0, 3)
  fireEvent.paste(box(), { clipboardData: { getData: () => "a\nb" } })
  expect(box().selectionStart).toBe(3)
  fireEvent.change(box(), { target: { value: "a bX" } })
  expect(box().selectionStart).toBe(4)
})
