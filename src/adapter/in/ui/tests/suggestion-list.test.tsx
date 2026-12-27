import { cleanup, render, screen, within } from "@testing-library/react"
import { afterEach, expect, it } from "vitest"
import { SuggestionList } from "@/adapter/in/ui/suggestion-list"

afterEach(cleanup)

const groups = [
  {
    label: "Namespace",
    options: [
      { id: "o-0", label: "default" },
      { id: "o-1", label: "kube-system" },
    ],
    more: 3,
  },
]

it("only groups are directly under the listbox, and the count note and footer are outside it", () => {
  render(
    <SuggestionList
      id="list"
      aria-label="Suggestions"
      groups={groups}
      activeId={null}
      onPick={() => {}}
      footer="Footer text"
    />,
  )
  const list = screen.getByRole("listbox", { name: "Suggestions" })
  expect(list.id).toBe("list")
  expect(
    Array.from(list.children).map((child) => child.getAttribute("role")),
  ).toEqual(["group"])
  const more = screen.getByText(/\+3 more/)
  const footer = screen.getByText("Footer text")
  expect(list.contains(more)).toBe(false)
  expect(list.contains(footer)).toBe(false)
  expect(more.textContent).toContain("Namespace")
})

it("holds the full text of a suggestion in title", () => {
  render(
    <SuggestionList
      aria-label="Suggestions"
      groups={groups}
      activeId={null}
      onPick={() => {}}
    />,
  )
  const option = within(screen.getByRole("listbox")).getByRole("option", {
    name: "kube-system",
  })
  expect(option.getAttribute("title")).toBe("kube-system")
})

it("scrolls the pointed suggestion into view when it changes", () => {
  const scrolled: (string | null)[] = []
  const original = Element.prototype.scrollIntoView
  Element.prototype.scrollIntoView = function (this: Element, arg) {
    scrolled.push(this.textContent)
    expect(arg).toEqual({ block: "nearest" })
  }
  try {
    const { rerender } = render(
      <SuggestionList
        aria-label="Suggestions"
        groups={groups}
        activeId={null}
        onPick={() => {}}
      />,
    )
    expect(scrolled).toEqual([])
    rerender(
      <SuggestionList
        aria-label="Suggestions"
        groups={groups}
        activeId="o-1"
        onPick={() => {}}
      />,
    )
    expect(scrolled).toEqual(["kube-system"])
  } finally {
    Element.prototype.scrollIntoView = original
  }
})
