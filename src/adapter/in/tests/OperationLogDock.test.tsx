import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react"
import { afterEach, expect, it } from "vitest"
import { OperationLogDock, OperationsProvider } from "@/adapter/in/App"
import { fakeDesktopApi } from "@/adapter/in/tests/fake-desktop-api"

afterEach(() => {
  cleanup()
})

const renderDock = () =>
  render(
    <OperationsProvider api={{ watchOperations: async () => () => {} }}>
      <OperationLogDock desktop={fakeDesktopApi().desktop} />
    </OperationsProvider>,
  )

it("returns focus to the toggle button when the Operation Log is closed with its close button", async () => {
  renderDock()
  const toggle = screen.getByRole("button", { name: "Operation Log" })
  fireEvent.click(toggle)

  const close = screen.getByRole("button", { name: "Close Operation Log" })
  close.focus()
  fireEvent.click(close)
  expect(document.activeElement).toBe(toggle)

  // Focus does not fall to body even after it finishes disappearing.
  await waitFor(() =>
    expect(screen.queryByRole("region", { name: "Operation Log" })).toBeNull(),
  )
  expect(document.activeElement).toBe(toggle)
})

it("points the aria-controls of the toggle button at the id of the opened panel", () => {
  renderDock()
  const toggle = screen.getByRole("button", { name: "Operation Log" })
  fireEvent.click(toggle)

  const panel = screen.getByRole("region", { name: "Operation Log" })
  expect(panel.id).not.toBe("")
  expect(toggle.getAttribute("aria-controls")).toBe(panel.id)
})
