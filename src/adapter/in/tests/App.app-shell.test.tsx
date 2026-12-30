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
  openCluster,
} from "@/adapter/in/tests/fake-cluster-api"
import { fakeDesktopApi } from "@/adapter/in/tests/fake-desktop-api"
import { KEYS, type KeyId } from "@/domain/keys"
import { DEFAULT_SETTINGS } from "@/domain/settings"
import {
  type LatestRelease,
  RELEASE_PAGE,
  type StartupCheck,
} from "@/domain/update"

vi.mock("@/adapter/in/ui/terminal", () => import("@/adapter/in/tests/fake-ui"))
vi.mock(
  "@/adapter/in/ui/code-editor",
  () => import("@/adapter/in/tests/fake-ui"),
)

afterEach(() => {
  cleanup()
  document.body.replaceChildren()
})

async function openSettings(fake = fakeDesktopApi({ os: "linux" })) {
  const settings = fakeSettings()
  render(
    <App
      api={fakeApi().api}
      desktop={fake.desktop}
      settingsStore={settings.store}
    />,
  )
  await screen.findByDisplayValue("dev")
  fireEvent.click(screen.getByRole("button", { name: "Global Settings" }))
  await screen.findByText("Test OS 1.0 (x86_64)")
  return { ...fake, settings }
}

const zoomSelect = () =>
  screen.getByRole<HTMLSelectElement>("combobox", { name: "Zoom" })
const list = () => screen.queryByRole("dialog", { name: "Keyboard Shortcuts" })
const checkButton = () =>
  screen.getByRole("button", { name: "Check for updates" })

it("global zoom changes by Global Settings, keys and menu, and the changed value is shown and saved", async () => {
  const { zooms, settings, menu } = await openSettings()
  expect(zooms).toEqual([100])
  fireEvent.change(zoomSelect(), { target: { value: "125" } })
  await waitFor(() => expect(zooms).toEqual([100, 125]))
  // When changed with the select, the select shows the current value, so no additional notice is
  // shown.
  expect(screen.queryByText("Zoom 125%")).toBeNull()

  fireEvent.keyDown(document.body, { key: "=", ctrlKey: true })
  expect(screen.getByText("Zoom 150%")).toBeTruthy()
  // Does not go past the ends.
  fireEvent.keyDown(document.body, { key: "+", ctrlKey: true, shiftKey: true })
  expect(zoomSelect().value).toBe("150")
  fireEvent.keyDown(document.body, { key: "0", metaKey: true })
  expect(screen.getByText("Zoom 100%")).toBeTruthy()
  act(() => menu.emit("zoomOut"))
  expect(zoomSelect().value).toBe("90")
  await waitFor(() =>
    expect(settings.saved[settings.saved.length - 1]?.zoom).toBe(90),
  )
})

it("starts with the saved zoom, keeping a value that does not fit the window at the limit and showing it selected", async () => {
  const fake = fakeDesktopApi({ os: "linux" })
  render(
    <App
      api={fakeApi().api}
      desktop={fake.desktop}
      settingsStore={
        fakeSettings(async () => ({ ...DEFAULT_SETTINGS, zoom: 500 })).store
      }
    />,
  )
  await waitFor(() => expect(fake.zooms[fake.zooms.length - 1]).toBe(150))
})

it("when it cannot be changed, gives the reason instead of saying it changed", async () => {
  const fake = fakeDesktopApi({ os: "linux" })
  fake.desktop.setZoom = async () => {
    throw new Error("not allowed")
  }
  await openSettings(fake)
  fireEvent.keyDown(document.body, { key: "=", ctrlKey: true })
  expect(
    await screen.findAllByText("Could not change the zoom: not allowed"),
  ).toHaveLength(2)
  expect(screen.queryByText("Zoom 110%")).toBeNull()
})

it("on the map, the same keys apply only to the map zoom", async () => {
  const fake = fakeDesktopApi({ os: "linux" })
  const { api } = fakeApi()
  await openCluster(api, undefined, fake.desktop)
  fireEvent.click(screen.getByRole("button", { name: "Cluster Map" }))
  const map = await screen.findByRole("region", { name: "Cluster Map" })
  await screen.findByRole("group", { name: "Namespace shop" })
  for (const key of ["-", "-", "=", "0"])
    fireEvent.keyDown(document.body, { key, ctrlKey: true })
  fireEvent.keyDown(document.body, { key: "-", ctrlKey: true })
  expect(within(map).getByText("90%")).toBeTruthy()
  expect(new Set(fake.zooms)).toEqual(new Set([100]))
})

it("the key list opens by F1, button and menu and lists every binding in the tables", async () => {
  const { menu } = await openSettings()
  expect(list()).toBeNull()
  fireEvent.keyDown(document.body, { key: "F1" })
  const shown = await screen.findByRole("dialog", {
    name: "Keyboard Shortcuts",
  })
  // There are as many rows as operations with a binding on Linux.
  const linux = (Object.keys(KEYS) as KeyId[]).filter((id) => {
    const { presses } = KEYS[id]
    return ("linux" in presses ? presses.linux : presses).length > 0
  })
  expect(shown.querySelectorAll("dt")).toHaveLength(linux.length)
  const goTo = within(shown).getByText("Go To…").closest("div")
  expect(goTo?.querySelector("kbd")?.textContent).toBe("Ctrl+Shift+P")

  fireEvent.keyDown(shown, { key: "Escape" })
  await waitFor(() => expect(list()).toBeNull())
  fireEvent.click(screen.getByRole("button", { name: "Keyboard Shortcuts" }))
  await waitFor(() => expect(list()).not.toBeNull())
  fireEvent.keyDown(document.activeElement ?? document.body, { key: "Escape" })
  await waitFor(() => expect(list()).toBeNull())
  act(() => menu.emit("shortcuts"))
  await waitFor(() => expect(list()).not.toBeNull())
})

it("pressing the Go To key while the list is open closes the list and then opens Go To", async () => {
  await openSettings()
  fireEvent.keyDown(document.body, { key: "F1" })
  const shown = await screen.findByRole("dialog", {
    name: "Keyboard Shortcuts",
  })
  fireEvent.keyDown(shown, {
    key: "P",
    code: "KeyP",
    ctrlKey: true,
    shiftKey: true,
  })
  const box = await screen.findByRole("dialog", { name: "Go To" })
  expect(list()).toBeNull()
  const input = within(box).getByRole("combobox")
  expect(document.activeElement).toBe(input)

  // Next time only the list is closed, Go To is not opened.
  fireEvent.keyDown(input, { key: "Escape" })
  fireEvent.keyDown(document.body, { key: "F1" })
  await waitFor(() => expect(list()).not.toBeNull())
  fireEvent.keyDown(document.activeElement ?? document.body, { key: "Escape" })
  await waitFor(() => expect(list()).toBeNull())
  await act(async () => {})
  expect(screen.queryByRole("dialog", { name: "Go To" })).toBeNull()
})

it("F1 is not handled in the terminal and editor, and zoom does not change if something else handled it first", async () => {
  const { zooms } = await openSettings()
  const inside = (className: string) => {
    const place = document.createElement("div")
    place.className = className
    document.body.append(place)
    return place
  }
  for (const className of ["xterm", "monaco-editor"])
    fireEvent.keyDown(inside(className), { key: "F1" })
  await act(async () => {})
  expect(list()).toBeNull()

  // The terminal receives Ctrl+_ and sends it to the shell.
  const terminal = inside("xterm")
  terminal.addEventListener("keydown", (event) => event.preventDefault(), {
    once: true,
  })
  fireEvent.keyDown(terminal, { key: "_", ctrlKey: true, shiftKey: true })
  await act(async () => {})
  expect(zooms).toEqual([100])
  // Keys the shell does not use apply to the global zoom even inside the terminal.
  fireEvent.keyDown(terminal, { key: "-", ctrlKey: true })
  await waitFor(() => expect(zooms).toEqual([100, 90]))
})

it("Go To can also be opened from the cluster name menu, which shows the key", async () => {
  const fake = fakeDesktopApi({ os: "linux" })
  await openCluster(fakeApi().api, undefined, fake.desktop)
  fireEvent.click(screen.getByRole("button", { name: "dev" }))
  const item = await screen.findByRole("menuitem", { name: /^Go To…/ })
  expect(item.textContent).toBe("Go To…Ctrl+Shift+P")
  fireEvent.click(item)
  const box = await screen.findByRole("dialog", { name: "Go To" })
  expect(document.activeElement).toBe(within(box).getByRole("combobox"))
})

it("the environment report copies only the visible rows and leaves out the crash record location", async () => {
  const fake = fakeDesktopApi({ os: "linux" })
  const path = "/home/alice/logs/panic.log"
  fake.about.report = async () => ({
    version: "0.6.0",
    os: "Test OS 1.0 (x86_64)",
    webview: null,
    crash: { state: "recorded", at: "2026-12-02 03:04:05 UTC", path },
  })
  const { clipboard, revealed } = await openSettings(fake)
  fireEvent.click(screen.getByRole("button", { name: "Copy versions" }))
  await waitFor(() =>
    expect(clipboard.text).toBe(
      [
        "stelaro: 0.6.0",
        "OS: Test OS 1.0 (x86_64)",
        "WebView: Could not be read",
        "Last recorded crash: 2026-12-02 03:04:05 UTC",
      ].join("\n"),
    ),
  )
  expect(document.body.textContent).not.toContain("alice")
  fireEvent.click(screen.getByRole("button", { name: "Show in folder" }))
  expect(revealed).toEqual([path])
})

it("when the version cannot be read, shows the reason and allows retrying", async () => {
  const fake = fakeDesktopApi({ os: "linux" })
  const { report } = fake.about
  fake.about.report = async () => {
    throw new Error("ipc down")
  }
  render(
    <App
      api={fakeApi().api}
      desktop={fake.desktop}
      settingsStore={fakeSettings().store}
    />,
  )
  await screen.findByDisplayValue("dev")
  fireEvent.click(screen.getByRole("button", { name: "Global Settings" }))
  expect(
    await screen.findByText("Could not read the versions: ipc down"),
  ).toBeTruthy()
  fake.about.report = report
  fireEvent.click(screen.getByRole("button", { name: "Retry" }))
  // No record is not described as there having been no crash.
  expect(await screen.findByText("None recorded")).toBeTruthy()
  expect(screen.getByText(/^Only crashes in the native part/)).toBeTruthy()
})

const RELEASE: LatestRelease = {
  tag: "v0.7.0",
  publishedAt: "2026-12-20T00:00:00Z",
  notes: "<b>Faster</b> lists",
  order: "newer",
}

it("the update check sends nothing until pressed, shows the destination first and does not send twice before the answer", async () => {
  const fake = fakeDesktopApi({ os: "linux" })
  let asked = 0
  let finish = (_release: LatestRelease) => {}
  fake.about.release = () => {
    asked += 1
    return new Promise((resolve) => {
      finish = resolve
    })
  }
  const { opened } = await openSettings(fake)
  expect(asked).toBe(0)
  expect(
    screen.getByText(
      /^Checking sends one request to api\.github\.com for the latest release of kunonon\/stelaro\./,
    ),
  ).toBeTruthy()

  fireEvent.click(checkButton())
  expect(screen.getByText("Asking GitHub for the latest release…")).toBeTruthy()
  expect(checkButton().getAttribute("aria-disabled")).toBe("true")
  fireEvent.click(checkButton())
  expect(asked).toBe(1)
  expect(screen.queryByText(/is available|latest published/)).toBeNull()

  await act(async () => finish(RELEASE))
  expect(
    screen.getByText("v0.7.0 is available. Published 2026-12-20."),
  ).toBeTruthy()
  // Changes stay as text.
  expect(
    screen.getByRole("region", { name: "Release notes" }).textContent,
  ).toBe("<b>Faster</b> lists")
  fireEvent.click(
    screen.getByRole("button", { name: "Open the releases page" }),
  )
  expect(opened).toEqual([RELEASE_PAGE])
})

it("when the check fails, gives the reason without saying it is up to date, and the same button retries", async () => {
  const fake = fakeDesktopApi({ os: "linux" })
  fake.about.release = async () => {
    throw new Error("GitHub shows no published release (HTTP 404).")
  }
  await openSettings(fake)
  fireEvent.click(checkButton())
  expect((await screen.findByRole("alert")).textContent).toBe(
    "Could not check for updates. GitHub shows no published release (HTTP 404).",
  )
  expect(screen.queryByText(/latest published/)).toBeNull()

  fake.about.release = async () => ({ ...RELEASE, order: "equal" })
  fireEvent.click(checkButton())
  expect(
    await screen.findByText(/^This is the latest published release/),
  ).toBeTruthy()
  expect(screen.queryByRole("alert")).toBeNull()
  expect(screen.queryByRole("region", { name: "Release notes" })).toBeNull()
})

const startupCheckbox = () =>
  screen.getByRole<HTMLInputElement>("checkbox", {
    name: "Check for updates when the app starts",
  })
const settingsButton = () =>
  screen.getByRole("button", { name: /^Global Settings/ })

async function start(
  startup: () => Promise<StartupCheck>,
  checkForUpdates = true,
) {
  const fake = fakeDesktopApi({ os: "linux" })
  const asked = vi.fn(startup)
  fake.about.startup = asked
  const settings = fakeSettings(async () => ({
    ...DEFAULT_SETTINGS,
    checkForUpdates,
  }))
  render(
    <App
      api={fakeApi().api}
      desktop={fake.desktop}
      settingsStore={settings.store}
    />,
  )
  await screen.findByDisplayValue("dev")
  return { asked, settings }
}

it("startup check is off by default, is enabled after reading the destination and what it sees, and applies next start", async () => {
  const { asked, settings } = await start(
    async () => ({ checkedAt: 0, release: null, error: "x" }),
    false,
  )
  fireEvent.click(settingsButton())
  expect(startupCheckbox().checked).toBe(false)
  const hint = document.getElementById(
    startupCheckbox().getAttribute("aria-describedby") ?? "",
  )
  expect(hint?.textContent).toMatch(/api\.github\.com.*IP address/)
  fireEvent.click(startupCheckbox())
  await waitFor(() =>
    expect(settings.saved[settings.saved.length - 1]?.checkForUpdates).toBe(
      true,
    ),
  )
  expect(asked).not.toHaveBeenCalled()
})

it("when enabled, checks once at each start and marks and names the settings button when there is a new version", async () => {
  const checkedAt = Date.parse("2026-12-23T00:00:00Z")
  const { asked } = await start(async () => ({
    checkedAt,
    release: RELEASE,
    error: null,
  }))
  const button = await screen.findByRole("button", {
    name: "Global Settings, v0.7.0 is available",
  })
  expect(asked).toHaveBeenCalledTimes(1)
  // Shown not only by color but also by the arrow shape.
  expect(button.querySelector('[data-slot="update-mark"] svg')).not.toBeNull()
  fireEvent.click(button)
  expect(
    screen.getByText("v0.7.0 is available. Published 2026-12-20."),
  ).toBeTruthy()
  expect(screen.getByText(/^Last checked 2026-12-2/)).toBeTruthy()
  expect(asked).toHaveBeenCalledTimes(1)
})

it("a failed startup check shows no notice or mark, with the reason in About, and nothing newer means no mark", async () => {
  await start(async () => ({
    checkedAt: 0,
    release: null,
    error: "Could not connect to api.github.com: refused",
  }))
  await act(async () => {})
  expect(screen.queryByRole("alert")).toBeNull()
  expect(settingsButton().getAttribute("aria-label")).toBe("Global Settings")
  fireEvent.click(settingsButton())
  expect(
    screen.getByText(
      "Could not check for updates. Could not connect to api.github.com: refused",
    ),
  ).toBeTruthy()
  cleanup()

  await start(async () => ({
    checkedAt: 0,
    release: { ...RELEASE, order: "equal" },
    error: null,
  }))
  await act(async () => {})
  expect(settingsButton().getAttribute("aria-label")).toBe("Global Settings")
})
