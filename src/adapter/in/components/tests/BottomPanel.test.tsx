import { cleanup, fireEvent, render, screen } from "@testing-library/react"
import { afterEach, expect, it, vi } from "vitest"
import { BottomPanel } from "@/adapter/in/components/BottomPanel"
import {
  KEPT_ABOVE,
  MIN_PANEL_HEIGHT,
  maxPanelHeight,
} from "@/adapter/in/components/bottom-panel-size"

afterEach(cleanup)

const LOG = { id: "log", label: "Operation Log", body: <p>rows</p> }
const SHELL = { id: "shell", label: "Shell web", body: <p>prompt</p> }

const panel = (tabs: (typeof LOG)[], selected: string, onSelect = vi.fn()) => (
  <BottomPanel
    id="bottom"
    tabs={tabs}
    selected={selected}
    onSelect={onSelect}
    height={300}
    onHeightChange={() => {}}
    open
    onClosed={() => {}}
    onClose={() => {}}
  />
)

it("shows only a heading for one item, switches by tabs for two or more, and shows only one at a time at the same height", () => {
  const onSelect = vi.fn()
  const { rerender } = render(panel([LOG], "log"))
  expect(screen.getByRole("heading", { name: "Operation Log" })).toBeTruthy()
  expect(screen.queryByRole("tab")).toBeNull()
  expect(screen.queryByRole("tabpanel")).toBeNull()

  rerender(panel([LOG, SHELL], "log", onSelect))
  expect(screen.getByText("rows")).toBeTruthy()
  expect(screen.queryByText("prompt")).toBeNull()
  const frame = screen.getByRole("region").parentElement as HTMLElement
  expect(frame.style.height).toBe("300px")
  fireEvent.click(screen.getByRole("tab", { name: "Shell web" }))
  expect(onSelect).toHaveBeenCalledWith("shell")

  rerender(panel([LOG, SHELL], "shell", onSelect))
  expect(screen.getByRole("tabpanel", { name: "Shell web" }).textContent).toBe(
    "prompt",
  )
  expect(screen.queryByText("rows")).toBeNull()
  // The handle is named after what is shown. × also hides the other tabs, so it is named after the
  // area.
  expect(screen.getByRole("separator", { name: "Resize Shell web" })).toBe(
    frame.firstElementChild,
  )
  expect(
    screen.getByRole("button", { name: "Hide the bottom panel" }),
  ).toBeTruthy()
  expect(frame.style.height).toBe("300px")

  // When what was shown is gone, go back to the first.
  rerender(panel([LOG], "shell"))
  expect(screen.getByText("rows")).toBeTruthy()
})

it("keeps the same frame for a tab whose content the owner renders, both while unselected and while closed", () => {
  const dockRef = vi.fn()
  const docked = { id: "terminal-1", label: "Terminal: web" }
  const at = (selected: string, hidden = false) => (
    <BottomPanel
      id="bottom"
      tabs={[LOG, docked]}
      selected={selected}
      onSelect={() => {}}
      height={300}
      onHeightChange={() => {}}
      open={!hidden}
      hidden={hidden}
      onClosed={() => {}}
      onClose={() => {}}
      dockRef={dockRef}
    />
  )
  const { rerender } = render(at("log"))
  const host = dockRef.mock.calls[0][0] as HTMLElement
  expect(host.hidden).toBe(true)
  rerender(at("terminal-1"))
  expect(screen.getByRole("tabpanel", { name: "Terminal: web" })).toBe(host)
  expect(screen.queryByText("rows")).toBeNull()
  // Closing does not end them, so × calls itself hide.
  expect(
    screen.getByRole("button", { name: "Hide the bottom panel" }),
  ).toBeTruthy()
  rerender(at("terminal-1", true))
  expect(screen.queryByRole("tabpanel")).toBeNull()
  rerender(at("terminal-1"))
  expect(dockRef).toHaveBeenCalledTimes(1)
})

it("uses the same height left above for the CSS limit and the handle limit", () => {
  render(panel([LOG], "log"))
  const frame = screen.getByRole("region").parentElement as HTMLElement
  expect(frame.style.maxHeight).toBe(`calc(100% - ${KEPT_ABOVE}px)`)
  expect(maxPanelHeight(1000)).toBe(1000 - KEPT_ABOVE)
  expect(maxPanelHeight(300)).toBe(MIN_PANEL_HEIGHT)
  fireEvent.focus(screen.getByRole("separator"))
  expect(screen.getByRole("separator").getAttribute("aria-valuemax")).toBe(
    String(maxPanelHeight(window.innerHeight)),
  )
})
