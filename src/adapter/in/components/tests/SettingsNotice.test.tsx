import { cleanup, fireEvent, render, screen } from "@testing-library/react"
import { afterEach, expect, it, vi } from "vitest"
import { SettingsNotice } from "@/adapter/in/components/SettingsNotice"

afterEach(cleanup)

// Props in the problem-free state. Each test changes only what it needs.
const quiet = {
  loadError: "",
  filePath: "",
  unreadable: false,
  saveError: "",
  backupPath: undefined as string | null | undefined,
  revealError: "",
  onReset: () => {},
  onRetry: () => {},
  onShowInFolder: () => {},
  onDismissBackup: () => {},
}

it("shows nothing when there is no problem and nothing was backed up", () => {
  const { container } = render(<SettingsNotice {...quiet} />)
  expect(container.textContent).toBe("")
})

it("when the content is rejected, shows the location and Show in folder, and says that Reset settings keeps a copy", () => {
  const onShowInFolder = vi.fn()
  render(
    <SettingsNotice
      {...quiet}
      loadError="The settings file is not valid JSON"
      filePath="/config/settings.json"
      onShowInFolder={onShowInFolder}
    />,
  )

  const alert = screen.getByRole("alert")
  expect(alert.textContent).toContain("File: /config/settings.json.")
  expect(alert.textContent).toContain(
    "Reset settings keeps a copy of the current file.",
  )
  expect(screen.getByRole("button", { name: "Reset settings" })).toBeTruthy()
  fireEvent.click(screen.getByRole("button", { name: "Show in folder" }))
  expect(onShowInFolder).toHaveBeenCalledWith("/config/settings.json")
})

it("does not show Show in folder when the location is unknown", () => {
  render(
    <SettingsNotice
      {...quiet}
      loadError="The settings file is not valid JSON"
    />,
  )

  expect(screen.queryByRole("button", { name: "Show in folder" })).toBeNull()
  expect(screen.getByRole("alert").textContent).not.toContain("File:")
})

it("when reading itself fails, does not repeat the location in the text and shows Retry and Show in folder", () => {
  render(
    <SettingsNotice
      {...quiet}
      loadError="failed to read /config/settings.json: busy"
      filePath="/config/settings.json"
      unreadable
    />,
  )

  const alert = screen.getByRole("alert")
  expect(alert.textContent).not.toContain("File:")
  expect(alert.textContent).not.toContain("keeps a copy")
  expect(screen.getByRole("button", { name: "Retry" })).toBeTruthy()
  expect(screen.getByRole("button", { name: "Show in folder" })).toBeTruthy()
  expect(screen.queryByRole("button", { name: "Reset settings" })).toBeNull()
})

it("adds after the band text why the folder could not be opened", () => {
  render(
    <SettingsNotice
      {...quiet}
      loadError="The settings file is not valid JSON"
      filePath="/config/settings.json"
      revealError="no file manager"
    />,
  )

  expect(screen.getByRole("alert").textContent).toContain(
    "Could not open the folder: no file manager",
  )
})

it("when the file disappeared before rewriting and nothing was backed up, shows only that and Dismiss", () => {
  const onDismissBackup = vi.fn()
  render(
    <SettingsNotice
      {...quiet}
      backupPath={null}
      onDismissBackup={onDismissBackup}
    />,
  )

  expect(screen.queryByRole("alert")).toBeNull()
  expect(screen.getByRole("status").textContent).toBe(
    "Settings were reset. The settings file was already gone, so there was nothing to keep a copy of.Dismiss",
  )
  fireEvent.click(screen.getByRole("button", { name: "Dismiss" }))
  expect(onDismissBackup).toHaveBeenCalled()
})

it("when backed up, shows the backup location and 2 buttons in a notice band, not a failure band", () => {
  const onShowInFolder = vi.fn()
  const onDismissBackup = vi.fn()
  render(
    <SettingsNotice
      {...quiet}
      backupPath="/config/settings.json.unreadable-20261212T010203Z"
      onShowInFolder={onShowInFolder}
      onDismissBackup={onDismissBackup}
    />,
  )

  expect(screen.queryByRole("alert")).toBeNull()
  expect(screen.getByRole("status").textContent).toBe(
    "Settings were reset. The previous file was saved as /config/settings.json.unreadable-20261212T010203Z.Show in folderDismiss",
  )
  fireEvent.click(screen.getByRole("button", { name: "Show in folder" }))
  expect(onShowInFolder).toHaveBeenCalledWith(
    "/config/settings.json.unreadable-20261212T010203Z",
  )
  fireEvent.click(screen.getByRole("button", { name: "Dismiss" }))
  expect(onDismissBackup).toHaveBeenCalledTimes(1)
})
