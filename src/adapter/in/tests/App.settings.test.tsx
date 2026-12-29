import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react"
import { afterEach, expect, it, vi } from "vitest"
import { App } from "@/adapter/in/App"
import {
  fakeApi,
  fakeSettings,
  SETTINGS_BACKUP,
  SETTINGS_FILE,
} from "@/adapter/in/tests/fake-cluster-api"
import { fakeDesktopApi } from "@/adapter/in/tests/fake-desktop-api"
import { DEFAULT_SETTINGS } from "@/domain/settings"
import { SettingsFileError, type SettingsStore } from "@/port/settings-store"

// The terminal (xterm.js) and Monaco do not work in jsdom, so they are replaced with the parts in
// fake-ui.tsx.
vi.mock("@/adapter/in/ui/terminal", () => import("@/adapter/in/tests/fake-ui"))
vi.mock(
  "@/adapter/in/ui/code-editor",
  () => import("@/adapter/in/tests/fake-ui"),
)

afterEach(() => {
  cleanup()
  // Do not carry replacements such as matchMedia over to later tests.
  vi.unstubAllGlobals()
})

it("the color scheme defaults to System following the OS; choosing another in Global Settings applies and saves", async () => {
  // Replaces the OS color scheme. Light at first.
  let systemDark = false
  const listeners = new Set<() => void>()
  vi.stubGlobal("matchMedia", (query: string) => ({
    get matches() {
      return query === "(prefers-color-scheme: dark)" && systemDark
    },
    addEventListener: (_: string, listener: () => void) =>
      listeners.add(listener),
    removeEventListener: (_: string, listener: () => void) =>
      listeners.delete(listener),
  }))
  const { api } = fakeApi()
  const { desktop, windowThemeCalls, windowShown } = fakeDesktopApi()
  const settings = fakeSettings()
  render(<App api={api} desktop={desktop} settingsStore={settings.store} />)
  await screen.findByDisplayValue("dev")
  // With System, leave the window frame color scheme to the OS.
  expect(windowThemeCalls).toEqual([null])
  // After settings are read and the frame color scheme is passed, show the window created hidden
  // only once.
  await waitFor(() => expect(windowShown.count).toBe(1))
  const isDark = () => document.documentElement.classList.contains("dark")

  // System matches the OS color scheme and follows when the OS switches.
  expect(isDark()).toBe(false)
  systemDark = true
  act(() => {
    for (const listener of listeners) listener()
  })
  expect(isDark()).toBe(true)

  // The color scheme is chosen in the Global Settings tab opened by the settings icon.
  expect(screen.queryByRole("combobox", { name: "Theme" })).toBeNull()
  const settingsButton = screen.getByRole("button", { name: "Global Settings" })
  fireEvent.click(settingsButton)
  expect(
    screen
      .getByRole("tab", { name: "Global Settings" })
      .getAttribute("aria-selected"),
  ).toBe("true")
  const theme = screen.getByRole<HTMLSelectElement>("combobox", {
    name: "Theme",
  })
  expect(theme.value).toBe("system")
  expect([...theme.options].map((option) => option.textContent)).toEqual([
    "System",
    "Light",
    "Dark",
  ])

  // Choosing Light makes it light even if the OS is dark.
  fireEvent.change(theme, { target: { value: "light" } })
  expect(isDark()).toBe(false)
  expect(windowThemeCalls).toEqual([null, "light"])
  await waitFor(() =>
    expect(settings.saved).toEqual([{ ...DEFAULT_SETTINGS, theme: "light" }]),
  )

  // Changing the color scheme does not show the window again.
  expect(windowShown.count).toBe(1)

  // Pressing again selects the settings tab without adding one.
  fireEvent.click(screen.getByRole("tab", { name: /^New Tab$/ }))
  fireEvent.click(settingsButton)
  expect(screen.getAllByRole("tab", { name: "Global Settings" })).toHaveLength(
    1,
  )
  expect(
    screen
      .getByRole("tab", { name: "Global Settings" })
      .getAttribute("aria-selected"),
  ).toBe("true")
})

it("on Windows, Global Settings chooses whether to hide the console window, tells Rust and saves", async () => {
  const { api } = fakeApi()
  const { desktop, consoleWindowCalls } = fakeDesktopApi({ os: "windows" })
  const settings = fakeSettings()
  render(<App api={api} desktop={desktop} settingsStore={settings.store} />)
  await screen.findByDisplayValue("dev")

  fireEvent.click(screen.getByRole("button", { name: "Global Settings" }))
  const checkbox = screen.getByRole<HTMLInputElement>("checkbox", {
    name: "Hide console windows of credential plugins",
  })
  await waitFor(() => expect(checkbox.disabled).toBe(false))
  expect(checkbox.checked).toBe(false)

  fireEvent.click(checkbox)
  expect(checkbox.checked).toBe(true)
  await waitFor(() =>
    expect(settings.saved).toEqual([
      { ...DEFAULT_SETTINGS, hideConsoleWindows: true },
    ]),
  )
  expect(consoleWindowCalls[consoleWindowCalls.length - 1]).toBe(true)
})

it("off Windows, shows the console window item but disabled, with a reason", async () => {
  const { api } = fakeApi()
  const { desktop } = fakeDesktopApi({ os: "linux" })
  render(
    <App api={api} desktop={desktop} settingsStore={fakeSettings().store} />,
  )
  await screen.findByDisplayValue("dev")

  fireEvent.click(screen.getByRole("button", { name: "Global Settings" }))
  expect(await screen.findByText("Only available on Windows.")).toBeTruthy()
  expect(
    screen.getByRole<HTMLInputElement>("checkbox", {
      name: "Hide console windows of credential plugins",
    }).disabled,
  ).toBe(true)
})

it("reports an unreadable settings file, not rewriting until Reset settings, which moves it aside and says where", async () => {
  const { api } = fakeApi()
  const { desktop, revealed, windowShown } = fakeDesktopApi()
  const settings = fakeSettings(async () => {
    throw new SettingsFileError({ reason: "invalid-json" })
  })
  render(<App api={api} desktop={desktop} settingsStore={settings.store} />)

  const notice = await screen.findByRole("alert")
  expect(notice.textContent).toContain("The settings file is not valid JSON")
  expect(notice.textContent).toContain(
    "Reset settings keeps a copy of the current file.",
  )
  // Even with the notice shown, the UI is usable with default settings.
  await screen.findByDisplayValue("dev")
  expect(settings.saved).toEqual([])
  // Show the window even if it cannot be read.
  await waitFor(() => expect(windowShown.count).toBe(1))

  fireEvent.click(screen.getByRole("button", { name: "Reset settings" }))

  await waitFor(() => expect(screen.queryByRole("alert")).toBeNull())
  expect(settings.resets).toEqual([DEFAULT_SETTINGS])
  expect(settings.saved).toEqual([])
  // It is not a failure, so report with status rather than alert.
  const status = screen
    .getByText(
      `Settings were reset. The previous file was saved as ${SETTINGS_BACKUP}.`,
    )
    .closest<HTMLElement>('[role="status"]')
  if (!status) throw new Error("the moved-aside notice is not a status")

  // The moved-aside file can be opened in the file manager.
  fireEvent.click(
    within(status).getByRole("button", { name: "Show in folder" }),
  )
  await waitFor(() => expect(revealed).toEqual([SETTINGS_BACKUP]))

  fireEvent.click(within(status).getByRole("button", { name: "Dismiss" }))
  expect(screen.queryByText(/Settings were reset/)).toBeNull()
})

it("when settings file contents are rejected, shows the location and Show in folder opens it", async () => {
  const { api } = fakeApi()
  const { desktop, revealed } = fakeDesktopApi()
  const settings = fakeSettings(async () => {
    throw new SettingsFileError({ reason: "invalid-json" })
  })
  render(<App api={api} desktop={desktop} settingsStore={settings.store} />)

  const notice = await screen.findByRole("alert")
  await waitFor(() =>
    expect(notice.textContent).toContain(`File: ${SETTINGS_FILE}.`),
  )
  expect(screen.getByRole("button", { name: "Reset settings" })).toBeTruthy()

  fireEvent.click(screen.getByRole("button", { name: "Show in folder" }))
  await waitFor(() => expect(revealed).toEqual([SETTINGS_FILE]))
})

it("if the folder cannot be opened, adds the reason to the band", async () => {
  const { api } = fakeApi()
  const { desktop } = fakeDesktopApi()
  desktop.revealPath = async () => {
    throw "no file manager"
  }
  const settings = fakeSettings(async () => {
    throw new SettingsFileError({ reason: "invalid-json" })
  })
  render(<App api={api} desktop={desktop} settingsStore={settings.store} />)

  fireEvent.click(await screen.findByRole("button", { name: "Show in folder" }))

  await waitFor(() =>
    expect(screen.getByRole("alert").textContent).toContain(
      "Could not open the folder: no file manager",
    ),
  )
})

it("if reading the settings file itself fails, offers Retry instead of Reset settings and does not rewrite", async () => {
  const { api } = fakeApi()
  let calls = 0
  const settings = fakeSettings(async () => {
    if (calls++ === 0) throw "failed to read /config/settings.json: busy"
    return DEFAULT_SETTINGS
  })
  render(
    <App
      api={api}
      desktop={fakeDesktopApi().desktop}
      settingsStore={settings.store}
    />,
  )

  const notice = await screen.findByRole("alert")
  // Rust-side text starts lowercase, but the band capitalizes the start of the sentence.
  expect(notice.textContent).toContain(
    "Could not load settings. Failed to read /config/settings.json: busy.",
  )
  expect(screen.queryByRole("button", { name: "Reset settings" })).toBeNull()

  fireEvent.click(screen.getByRole("button", { name: "Retry" }))

  await waitFor(() => expect(screen.queryByRole("alert")).toBeNull())
  expect(calls).toBe(2)
  expect(settings.saved).toEqual([])
})

it("if the file vanished before Reset settings, reports nothing was moved aside; Dismiss closes it", async () => {
  const { api } = fakeApi()
  const store: SettingsStore = {
    ...fakeSettings(async () => {
      throw new SettingsFileError({ reason: "invalid-json" })
    }).store,
    reset: async () => null,
  }
  render(
    <App api={api} desktop={fakeDesktopApi().desktop} settingsStore={store} />,
  )
  await screen.findByRole("alert")

  fireEvent.click(screen.getByRole("button", { name: "Reset settings" }))

  await waitFor(() => expect(screen.queryByRole("alert")).toBeNull())
  const status = screen
    .getByText(
      "Settings were reset. The settings file was already gone, so there was nothing to keep a copy of.",
    )
    .closest<HTMLElement>('[role="status"]')
  if (!status) throw new Error("the not-moved-aside notice is not a status")
  expect(
    within(status).queryByRole("button", { name: "Show in folder" }),
  ).toBeNull()

  fireEvent.click(within(status).getByRole("button", { name: "Dismiss" }))
  expect(screen.queryByText(/Settings were reset/)).toBeNull()
})

it("if Reset settings fails to write, shows the failure reason in addition to why it could not be read", async () => {
  const { api } = fakeApi()
  const store: SettingsStore = {
    ...fakeSettings(async () => {
      throw new SettingsFileError({ reason: "invalid-json" })
    }).store,
    reset: async () => {
      throw "disk full"
    },
  }
  render(
    <App api={api} desktop={fakeDesktopApi().desktop} settingsStore={store} />,
  )
  await screen.findByRole("alert")

  fireEvent.click(screen.getByRole("button", { name: "Reset settings" }))

  await waitFor(() =>
    expect(screen.getByRole("alert").textContent).toContain(
      "Could not save settings: disk full",
    ),
  )
  expect(screen.getByRole("alert").textContent).toContain(
    "The settings file is not valid JSON",
  )
  // It was not rewritten, so it can be pressed again.
  expect(screen.getByRole("button", { name: "Reset settings" })).toBeTruthy()
})
