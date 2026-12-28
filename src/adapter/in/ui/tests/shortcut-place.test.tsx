import { cleanup, render, screen } from "@testing-library/react"
import { afterEach, expect, it } from "vitest"
import { keyPlaceOf, reachesLayer } from "@/adapter/in/ui/shortcut"

afterEach(cleanup)

const pressedOn = (target: EventTarget | null) => ({ target }) as KeyboardEvent

it("decides from the pressed element where modifier-key shortcuts are not received", () => {
  render(
    <div>
      <div className="monaco-editor">
        <textarea aria-label="editor" />
      </div>
      <div className="xterm">
        <textarea aria-label="terminal" />
      </div>
      <select aria-label="select">
        <option>a</option>
      </select>
      <button type="button" aria-haspopup="menu" aria-expanded="true">
        open menu
      </button>
      <button type="button" role="combobox" aria-expanded="false">
        picker
      </button>
      <button type="button" aria-expanded="true">
        disclosure
      </button>
    </div>,
  )
  const placeOf = (element: Element) => keyPlaceOf(pressedOn(element))
  expect(placeOf(screen.getByLabelText("editor"))).toBe("editor")
  expect(placeOf(screen.getByLabelText("terminal"))).toBe("terminal")
  expect(placeOf(screen.getByLabelText("select"))).toBe("field")
  expect(placeOf(screen.getByText("picker"))).toBe("field")
  expect(placeOf(screen.getByText("open menu"))).toBe("menu")
  expect(placeOf(screen.getByText("disclosure"))).toBeNull()
})

it("a layer receives neither keys pressed in another pane on top nor any key while hidden behind", () => {
  render(
    <>
      <div role="dialog" aria-label="detail">
        <span data-testid="nav" />
        <button type="button">inside</button>
      </div>
      <div role="dialog" aria-label="tool">
        <button type="button">above</button>
      </div>
      <div aria-hidden="true">
        <span data-testid="hidden" />
      </div>
    </>,
  )
  const nav = screen.getByTestId("nav")
  expect(reachesLayer(nav, pressedOn(screen.getByText("inside")))).toBe(true)
  expect(reachesLayer(nav, pressedOn(document.body))).toBe(true)
  expect(reachesLayer(nav, pressedOn(screen.getByText("above")))).toBe(false)
  expect(
    reachesLayer(screen.getByTestId("hidden"), pressedOn(document.body)),
  ).toBe(false)
})
