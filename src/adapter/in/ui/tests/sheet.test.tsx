import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react"
import { useRef } from "react"
import { afterEach, expect, it, vi } from "vitest"
import { Sheet, SheetContent, SheetTitle } from "@/adapter/in/ui/sheet"
import { useSheetEscape } from "@/adapter/in/ui/sheet-escape"

afterEach(cleanup)

type PaneProps = {
  name: string
  open: boolean
  active?: boolean
  onClose: () => void
}

// As in App, the pane covers only the tab's range (container), not the status bar.
function Area({
  panes,
  container = true,
}: {
  panes: PaneProps[]
  container?: boolean
}) {
  const area = useRef<HTMLDivElement>(null)
  return (
    <>
      <div ref={area} data-testid="area">
        <div data-testid="content">
          <button type="button">Row</button>
        </div>
        {panes.map((pane) => (
          <Sheet
            key={pane.name}
            open={pane.open}
            active={pane.active ?? true}
            onClose={pane.onClose}
          >
            <SheetContent container={container ? area : undefined}>
              <SheetTitle>{pane.name}</SheetTitle>
              <button type="button">Inside {pane.name}</button>
              <div data-captures-escape="">
                <textarea aria-label={`Terminal ${pane.name}`} />
              </div>
            </SheetContent>
          </Sheet>
        ))}
      </div>
      <footer>
        <button type="button">Operation Log</button>
      </footer>
    </>
  )
}

// Content that passes something to cancel while drawn.
function Question({ onCancel }: { onCancel: () => void }) {
  const element = useRef<HTMLParagraphElement>(null)
  useSheetEscape(element, onCancel)
  return <p ref={element}>Continue?</p>
}

// inert is applied after the rendering of the opening action finishes (microtask).
const settle = () => act(async () => {})

// A press sends from pointer down to release (Base UI decides an outside press when the press
// ends).
function press(element: Element) {
  fireEvent.pointerDown(element)
  fireEvent.mouseDown(element)
  fireEvent.pointerUp(element)
  fireEvent.mouseUp(element)
  fireEvent.click(element)
}

const content = () => screen.getByTestId("content")
const isCovered = (element: Element) =>
  element.hasAttribute("inert") &&
  element.getAttribute("aria-hidden") === "true"

it("issues no close request when focus leaves the pane or when pressing outside other than the backdrop", async () => {
  const onClose = vi.fn()
  render(<Area panes={[{ name: "Pane", open: true, onClose }]} />)
  await screen.findByRole("dialog")
  await settle()

  const outside = screen.getByRole("button", { name: "Operation Log" })
  act(() => outside.focus())
  await settle()
  press(outside)
  await settle()
  expect(onClose).not.toHaveBeenCalled()
  expect(screen.getByRole("dialog")).toBeTruthy()
})

it("issues a close request when the backdrop is pressed", async () => {
  const onClose = vi.fn()
  render(<Area panes={[{ name: "Pane", open: true, onClose }]} />)
  await screen.findByRole("dialog")
  const backdrop = document.querySelector('[data-slot="sheet-overlay"]')
  expect(backdrop).not.toBeNull()
  // Pressing does not move focus. If it moved to a surrounding element, focus would not return to
  // the element before opening after closing.
  expect(fireEvent.mouseDown(backdrop as Element)).toBe(false)
  press(backdrop as Element)
  expect(onClose).toHaveBeenCalledTimes(1)
})

it("Escape requests close only inside the pane or with focus nowhere, not inside a terminal or outside the pane", async () => {
  const onClose = vi.fn()
  render(<Area panes={[{ name: "Pane", open: true, onClose }]} />)
  await screen.findByRole("dialog")

  fireEvent.keyDown(screen.getByRole("textbox", { name: "Terminal Pane" }), {
    key: "Escape",
  })
  fireEvent.keyDown(screen.getByRole("button", { name: "Operation Log" }), {
    key: "Escape",
  })
  expect(onClose).not.toHaveBeenCalled()

  fireEvent.keyDown(screen.getByRole("button", { name: "Inside Pane" }), {
    key: "Escape",
  })
  expect(onClose).toHaveBeenCalledTimes(1)

  fireEvent.keyDown(document.body, { key: "Escape" })
  expect(onClose).toHaveBeenCalledTimes(2)
})

it("Escape cancels instead of closing while something to cancel is passed; ignores composing and held Escape", async () => {
  const onClose = vi.fn()
  const onCancel = vi.fn()
  const pane = (asking: boolean) => (
    <Sheet open active onClose={onClose}>
      <SheetContent>
        <SheetTitle>Pane</SheetTitle>
        <input aria-label="Replicas" />
        {asking && <Question onCancel={onCancel} />}
      </SheetContent>
    </Sheet>
  )
  const { rerender } = render(pane(true))
  await screen.findByRole("dialog")
  const pressEscape = (init = {}) =>
    fireEvent.keyDown(screen.getByRole("textbox"), { key: "Escape", ...init })

  pressEscape({ isComposing: true })
  pressEscape({ keyCode: 229 })
  pressEscape({ repeat: true })
  expect(onCancel).not.toHaveBeenCalled()
  pressEscape()
  expect(onCancel).toHaveBeenCalledTimes(1)
  // When the backdrop is pressed, issue a close request as before.
  expect(onClose).not.toHaveBeenCalled()
  press(document.querySelector('[data-slot="sheet-overlay"]') as Element)
  expect(onClose).toHaveBeenCalledTimes(1)

  rerender(pane(false))
  pressEscape({ isComposing: true })
  pressEscape({ keyCode: 229 })
  expect(onClose).toHaveBeenCalledTimes(1)
  pressEscape()
  expect(onCancel).toHaveBeenCalledTimes(1)
  expect(onClose).toHaveBeenCalledTimes(2)
})

it("with two things to cancel, Escape cancels from the latest one at a time and does not cancel hidden ones", async () => {
  const onClose = vi.fn()
  const onHeader = vi.fn()
  const onFiles = vi.fn()
  const pane = (header: boolean, files: boolean, filesHidden = false) => (
    <Sheet open active onClose={onClose}>
      <SheetContent>
        <SheetTitle>Pane</SheetTitle>
        {/* Passing a different function on each re-render does not change the order. */}
        {header && <Question onCancel={() => onHeader()} />}
        <div hidden={filesHidden}>
          {files && <Question onCancel={() => onFiles()} />}
        </div>
      </SheetContent>
    </Sheet>
  )
  const { rerender } = render(pane(false, true))
  await screen.findByRole("dialog")
  const calls = () =>
    [onHeader, onFiles, onClose].map((f) => f.mock.calls.length)
  const pressEscape = () => fireEvent.keyDown(document.body, { key: "Escape" })

  // Cancel the heading question shown later before the question lined up behind it.
  rerender(pane(true, true))
  rerender(pane(true, true))
  pressEscape()
  expect(calls()).toEqual([1, 0, 0])
  rerender(pane(false, true))
  pressEscape()
  expect(calls()).toEqual([1, 1, 0])
  rerender(pane(false, true, true))
  pressEscape()
  expect(calls()).toEqual([1, 1, 1])
})

it("while open, makes container contents other than the pane and Base UI elements inert, and undoes it on close", async () => {
  const onClose = vi.fn()
  const { rerender } = render(
    <Area panes={[{ name: "Pane", open: true, onClose }]} />,
  )
  await screen.findByRole("dialog")
  await settle()

  expect(isCovered(content())).toBe(true)
  const area = screen.getByTestId("area")
  for (const child of area.children) {
    if (child === content()) continue
    // Portals, guards for moving in and out of the pane with Tab, and the span that ties Portals
    // are not made inert.
    expect(child.hasAttribute("inert")).toBe(false)
  }
  expect(area.querySelector("[data-base-ui-focus-guard][inert]")).toBeNull()
  expect(screen.getByRole("button", { name: "Operation Log" })).toBeTruthy()
  // The covered row is hidden from assistive technology.
  expect(screen.queryByRole("button", { name: "Row" })).toBeNull()

  rerender(<Area panes={[{ name: "Pane", open: false, onClose }]} />)
  expect(content().hasAttribute("inert")).toBe(false)
  expect(content().hasAttribute("aria-hidden")).toBe(false)
})

it("opening two panes and closing one does not remove inert until both are closed", async () => {
  const onClose = vi.fn()
  const both = (detail: boolean, create: boolean) => [
    { name: "Detail", open: detail, onClose },
    { name: "Create", open: create, onClose },
  ]
  const { rerender } = render(<Area panes={both(true, true)} />)
  await waitFor(() => expect(screen.getAllByRole("dialog")).toHaveLength(2))
  await settle()
  expect(isCovered(content())).toBe(true)

  rerender(<Area panes={both(false, true)} />)
  await settle()
  expect(isCovered(content())).toBe(true)

  rerender(<Area panes={both(false, false)} />)
  expect(content().hasAttribute("inert")).toBe(false)
})

it("elements inert before it was applied stay inert after closing", async () => {
  const onClose = vi.fn()
  const { rerender } = render(
    <Area panes={[{ name: "Pane", open: false, onClose }]} />,
  )
  content().setAttribute("inert", "")
  rerender(<Area panes={[{ name: "Pane", open: true, onClose }]} />)
  await screen.findByRole("dialog")
  await settle()
  rerender(<Area panes={[{ name: "Pane", open: false, onClose }]} />)
  expect(content().hasAttribute("inert")).toBe(true)
})

it("a pane in a hidden tab ignores close requests and leaves the back non-inert, reapplying when shown", async () => {
  const onClose = vi.fn()
  const pane = (active: boolean) => [
    { name: "Pane", open: true, active, onClose },
  ]
  const { rerender } = render(<Area panes={pane(true)} />)
  await screen.findByRole("dialog")
  await settle()
  expect(isCovered(content())).toBe(true)

  rerender(<Area panes={pane(false)} />)
  expect(content().hasAttribute("inert")).toBe(false)
  fireEvent.keyDown(document.body, { key: "Escape" })
  expect(onClose).not.toHaveBeenCalled()

  rerender(<Area panes={pane(true)} />)
  await settle()
  expect(isCovered(content())).toBe(true)
})

it("makes nothing inert when no container is passed", async () => {
  render(
    <Area
      container={false}
      panes={[{ name: "Pane", open: true, onClose: vi.fn() }]}
    />,
  )
  await screen.findByRole("dialog")
  await settle()
  expect(document.querySelector("[inert]")).toBeNull()
})

it("closing the pane returns focus to the element focused before opening, even after Tabbing out and back", async () => {
  const onClose = vi.fn()
  const pane = (open: boolean) => [{ name: "Pane", open, onClose }]
  const { rerender } = render(<Area panes={pane(false)} />)
  const row = screen.getByRole("button", { name: "Row" })
  act(() => row.focus())
  rerender(<Area panes={pane(true)} />)
  const dialog = await screen.findByRole("dialog")
  // Wait until the opened pane has finished moving focus into itself (moving later would steal the
  // focus moved below).
  await waitFor(() =>
    expect(dialog.contains(document.activeElement)).toBe(true),
  )
  await settle()

  const outside = screen.getByRole("button", { name: "Operation Log" })
  // Tab out of the pane. jsdom's Tab does not move focus, so move directly to the guard Tab passes
  // through (the guard after the pane).
  // Base UI issues a focus-out close request at this point and moves focus to the next element.
  const inside = screen.getByRole("button", { name: "Inside Pane" })
  act(() => inside.focus())
  const guards = [
    ...screen
      .getByTestId("area")
      .querySelectorAll(":scope > [data-base-ui-focus-guard]"),
  ]
  expect(guards.length).toBeGreaterThan(0)
  act(() => (guards[guards.length - 1] as HTMLElement).focus())
  await settle()
  expect(onClose).not.toHaveBeenCalled()
  expect(screen.getByRole("dialog")).toBeTruthy()
  // Skips the covered rows and moves to the status bar behind the pane.
  expect(document.activeElement).toBe(outside)
  // Entering with Tab from the guard before the pane (covered content is skipped by inert) moves
  // inside the pane.
  act(() => (guards[0] as HTMLElement).focus())
  await settle()
  expect(screen.getByRole("dialog").contains(document.activeElement)).toBe(true)
  // Returns to the pane.
  act(() => inside.focus())
  await settle()

  rerender(<Area panes={pane(false)} />)
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull())
  await settle()
  expect(document.activeElement).toBe(row)
})
