import { cleanup, fireEvent, render, screen } from "@testing-library/react"
import { afterEach, expect, it, vi } from "vitest"
import { GlobalSettings } from "@/adapter/in/components/GlobalSettings"
import type { ConsoleWindowCapability } from "@/adapter/in/hooks/useConsoleWindowSync"

afterEach(cleanup)

const LABEL = "Hide console windows of credential plugins"

function renderSettings(
  capability: ConsoleWindowCapability,
  { syncError = "", hide = false } = {},
) {
  const onChange = vi.fn()
  render(
    <GlobalSettings
      theme="system"
      onThemeChange={() => {}}
      zoom={{ zoom: 100, error: "", os: "linux", onChange: () => {} }}
      hideConsoleWindows={hide}
      consoleWindowCapability={capability}
      consoleWindowSyncError={syncError}
      terminal={{ apps: [], error: "", chosen: null, onChange: () => {} }}
      debugImages={[]}
      onDebugImagesChange={() => {}}
      links={[]}
      onLinksChange={() => {}}
      about={null}
      onHideConsoleWindowsChange={onChange}
    />,
  )
  return {
    onChange,
    checkbox: screen.getByRole("checkbox", { name: LABEL }) as HTMLInputElement,
  }
}

it("can choose with a checkbox whether to hide it on an OS that can switch", () => {
  const { onChange, checkbox } = renderSettings({ status: "available" })

  expect(screen.getByRole("heading", { name: "Connections" })).toBeTruthy()
  expect(checkbox.disabled).toBe(false)
  expect(checkbox.checked).toBe(false)
  fireEvent.click(checkbox)
  expect(onChange).toHaveBeenCalledWith(true)
})

it("keeps the item shown but disabled on non-Windows, with the reason in visible text", () => {
  const { checkbox } = renderSettings({ status: "unavailable" })

  expect(checkbox.disabled).toBe(true)
  expect(screen.getByText("Only available on Windows.")).toBeTruthy()
  expect(checkbox.getAttribute("aria-describedby")).toBeTruthy()
  const description = document.getElementById(
    checkbox.getAttribute("aria-describedby") ?? "",
  )
  expect(description?.textContent).toContain("Only available on Windows.")
})

it("is disabled while asking, and shows the reason if asking fails", () => {
  const checking = renderSettings({ status: "checking" })
  expect(checking.checkbox.disabled).toBe(true)
  expect(screen.queryByText("Only available on Windows.")).toBeNull()
  cleanup()

  const failed = renderSettings({ status: "failed", error: "ipc down" })
  expect(failed.checkbox.disabled).toBe(true)
  expect(
    screen.getByText("Could not check whether this can be changed: ipc down"),
  ).toBeTruthy()
})

it("shows that it is being resent while it has not been delivered", () => {
  renderSettings({ status: "available" }, { syncError: "ipc down", hide: true })

  expect(
    screen.getByText("Could not apply this setting: ipc down. Retrying."),
  ).toBeTruthy()
})

it("shows only sections that have content, in the set order", () => {
  renderSettings({ status: "available" })
  expect(
    screen.getAllByRole("heading", { level: 2 }).map((h) => h.textContent),
  ).toEqual(["Appearance", "Connections", "Debug", "Links"])
})
