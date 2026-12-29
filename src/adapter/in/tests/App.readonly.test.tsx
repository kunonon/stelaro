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
  manifestText,
  openCluster,
  openPod,
  SETTINGS_BACKUP,
} from "@/adapter/in/tests/fake-cluster-api"
import { fakeDesktopApi } from "@/adapter/in/tests/fake-desktop-api"
import { DEFAULT_SETTINGS } from "@/domain/settings"
import type { ClusterApi } from "@/port/cluster-api"
import { SettingsFileError } from "@/port/settings-store"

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

// The button on the connection row. Its name is the visible text (Writable or Read-only).
// The pane is not modal, so the connection row and band remain available to screen readers while it
// is open.
// So when checking that they exist, do not look for things hidden from assistive technology (the
// test fails if they get hidden).
// When checking that they do not exist, search with hidden: true so that hidden leftovers are not
// missed.
const toggle = (name: "Writable" | "Read-only") =>
  screen.getByRole("button", { name })
const noToggle = () =>
  screen.queryByRole("button", { name: /^(Writable|Read-only)$/ })

// Keeps the number of arguments passed to connect. Rust decides readonly, so the UI does not pass
// it.
// The fourth is only the AWS profile and the receiver for cancellation and auth command output.
function recordConnects(api: ClusterApi) {
  const counts: number[] = []
  const connect = api.connect
  api.connect = (...args: Parameters<ClusterApi["connect"]>) => {
    counts.push(args.length)
    expect(Object.keys(args[3] ?? {}).sort()).toEqual([
      "awsProfile",
      "onOutput",
      "signal",
    ])
    return connect(...args)
  }
  return counts
}

// The text of the element that aria-describedby points to.
function description(element: HTMLElement): string | null {
  const id = element.getAttribute("aria-describedby")
  return id ? (document.getElementById(id)?.textContent ?? null) : null
}

// Presses Shell in the Pod's Terminal tab. Even while connecting, the terminal is treated as open.
async function startShell() {
  fireEvent.click(screen.getByRole("tab", { name: "Terminal" }))
  fireEvent.click(screen.getByRole("button", { name: "Shell" }))
  await act(async () => {})
}

it("new tabs start read-only and pass no readonly to the connection (Rust starts it read-only)", async () => {
  const { api, readOnlyCalls } = fakeApi()
  const connects = recordConnects(api)
  await openCluster(api, fakeSettings().store, undefined, { writable: false })

  expect(connects).toEqual([4])
  expect(readOnlyCalls).toEqual([])
  expect(toggle("Read-only")).toBeTruthy()
  expect(
    screen.getByRole("button", { name: "New" }).getAttribute("aria-disabled"),
  ).toBe("true")
})

it("even while read-only, Revert, which does not change the cluster, discards edits and re-reads", async () => {
  const { api } = fakeApi()
  await openCluster(api)
  fireEvent.click(screen.getByRole("cell", { name: "pods-1" }))
  await screen.findByText("Running")
  fireEvent.click(screen.getByRole("tab", { name: "YAML" }))
  fireEvent.change(screen.getByRole("textbox", { name: "Manifest" }), {
    target: { value: `${manifestText()}# edited\n` },
  })

  fireEvent.click(toggle("Writable"))
  await waitFor(() =>
    expect(
      screen
        .getByRole("button", { name: "Review and save" })
        .getAttribute("aria-disabled"),
    ).toBe("true"),
  )
  const revert = screen.getByRole<HTMLButtonElement>("button", {
    name: "Revert",
  })
  // Buttons locked by readonly use aria-disabled rather than the disabled attribute, so check both.
  expect(revert.disabled).toBe(false)
  expect(revert.getAttribute("aria-disabled")).not.toBe("true")
  fireEvent.click(revert)

  expect(manifestText()).not.toContain("# edited")
  expect(
    screen
      .getByRole("button", { name: "Refresh" })
      .getAttribute("aria-disabled"),
  ).not.toBe("true")
})

it("in a read-only tab, disables add and save operations and shows the reason", async () => {
  const { api, applied } = fakeApi()
  await openCluster(api, undefined, undefined, { writable: false })

  // Kept but made unpressable, and hovering shows that it is read-only.
  const create = screen.getByRole("button", { name: "New" })
  expect(create.getAttribute("aria-disabled")).toBe("true")
  // An unpressable button shows a lock icon.
  expect(create.querySelector('svg[data-icon="lock"]')).not.toBeNull()
  fireEvent.click(create)
  expect(screen.queryByRole("dialog")).toBeNull()
  act(() => create.focus())
  // The same text is also placed for screen readers, so check the contents of the Tooltip that
  // appeared.
  await waitFor(() =>
    expect(
      document.querySelector('[data-slot="tooltip-content"]')?.textContent,
    ).toBe("This tab is read-only. Switch it to Writable to make changes."),
  )

  fireEvent.click(screen.getByRole("cell", { name: "pods-1" }))
  await screen.findByText("Running")
  fireEvent.click(screen.getByRole("tab", { name: "YAML" }))
  expect(
    screen.getByRole<HTMLTextAreaElement>("textbox", { name: "Manifest" })
      .readOnly,
  ).toBe(true)
  // The save button is replaced by Draft a change until a draft is started.
  expect(screen.queryByRole("button", { name: "Review and save" })).toBeNull()
  fireEvent.click(screen.getByRole("button", { name: "Draft a change" }))
  const save = screen.getByRole("button", { name: "Review and save" })
  expect(save.getAttribute("aria-disabled")).toBe("true")
  expect(save.querySelector('svg[data-icon="lock"]')).not.toBeNull()
  fireEvent.click(save)
  expect(applied).toEqual([])
})

it("the tab button saves no settings, asks the implementation, and disables adding using the value received", async () => {
  const { api, readOnlyCalls } = fakeApi()
  const settings = fakeSettings()
  await openCluster(api, settings.store)
  expect(readOnlyCalls).toEqual([["c1", false]])
  expect(
    screen.getByRole("button", { name: "New" }).getAttribute("aria-disabled"),
  ).not.toBe("true")

  fireEvent.click(toggle("Writable"))

  await waitFor(() => expect(toggle("Read-only")).toBeTruthy())
  expect(readOnlyCalls).toEqual([
    ["c1", false],
    ["c1", true],
  ])
  expect(
    screen.getByRole("button", { name: "New" }).getAttribute("aria-disabled"),
  ).toBe("true")
  // Only the recent connection from connecting was saved.
  expect(settings.saved).toHaveLength(1)
})

it("read-only with the add pane open keeps the pane and draft and locks Create; Writable lets creation resume", async () => {
  const { api, applied } = fakeApi()
  await openCluster(api)
  fireEvent.click(screen.getByRole("button", { name: "New" }))
  await screen.findByRole("dialog")
  const draft = manifestText().replace('name: ""', "name: web")
  fireEvent.change(screen.getByRole("textbox", { name: "Manifest" }), {
    target: { value: draft },
  })

  // Half-written content is not lost by going read-only, so do not ask.
  fireEvent.click(toggle("Writable"))
  await waitFor(() => expect(toggle("Read-only")).toBeTruthy())

  expect(screen.getByRole("dialog")).toBeTruthy()
  const manifest = screen.getByRole<HTMLTextAreaElement>("textbox", {
    name: "Manifest",
  })
  expect(manifest.value).toBe(draft)
  expect(manifest.readOnly).toBe(true)
  const create = screen.getByRole("button", { name: "Create" })
  expect(create.getAttribute("aria-disabled")).toBe("true")
  expect(create.querySelector('svg[data-icon="lock"]')).not.toBeNull()
  fireEvent.click(create)
  expect(applied).toEqual([])

  fireEvent.click(toggle("Read-only"))
  await waitFor(() => expect(toggle("Writable")).toBeTruthy())
  expect(manifestText()).toBe(draft)
  fireEvent.click(screen.getByRole("button", { name: "Create" }))
  await waitFor(() => expect(applied).toHaveLength(1))
})

it("going read-only while editing YAML makes Save unpressable", async () => {
  const { api, applied } = fakeApi()
  await openCluster(api)
  fireEvent.click(screen.getByRole("cell", { name: "pods-1" }))
  await screen.findByText("Running")
  fireEvent.click(screen.getByRole("tab", { name: "YAML" }))
  fireEvent.change(screen.getByRole("textbox", { name: "Manifest" }), {
    target: {
      value: manifestText().replace("image: nginx:latest", "image: nginx:1.0"),
    },
  })
  const save = screen.getByRole("button", { name: "Review and save" })
  expect(save.getAttribute("aria-disabled")).not.toBe("true")

  fireEvent.click(toggle("Writable"))

  await waitFor(() => expect(save.getAttribute("aria-disabled")).toBe("true"))
  fireEvent.click(save)
  expect(applied).toEqual([])
})

it("tabs opened while settings are unreadable start read-only and can switch; Reset settings leaves that alone", async () => {
  const { api, readOnlyCalls } = fakeApi()
  const connects = recordConnects(api)
  const settings = fakeSettings(async () => {
    throw new SettingsFileError({ reason: "invalid-json" })
  })
  await openCluster(api, settings.store, undefined, { writable: false })

  expect(connects).toEqual([4])
  const readOnly = toggle("Read-only")
  expect(readOnly.getAttribute("aria-disabled")).not.toBe("true")
  expect(description(readOnly)).toBe(
    "This tab is read-only. Kubernetes objects cannot be changed from this tab. Port forwards and downloads still work. Click to allow changes in this tab.",
  )
  fireEvent.click(readOnly)
  await waitFor(() => expect(toggle("Writable")).toBeTruthy())
  expect(readOnlyCalls).toEqual([["c1", false]])

  // Reset settings only moves the original file aside and rewrites defaults; it does not touch the
  // tab's readonly.
  fireEvent.click(screen.getByRole("button", { name: "Reset settings" }))
  await screen.findByText(
    `Settings were reset. The previous file was saved as ${SETTINGS_BACKUP}.`,
  )
  expect(settings.resets).toEqual([DEFAULT_SETTINGS])
  expect(readOnlyCalls).toEqual([["c1", false]])
  expect(toggle("Writable")).toBeTruthy()
})

it("tabs opened after Reset settings also start read-only", async () => {
  const { api, readOnlyCalls } = fakeApi()
  const connects = recordConnects(api)
  const settings = fakeSettings(async () => {
    throw new SettingsFileError({ reason: "invalid-json" })
  })
  render(
    <App
      api={api}
      desktop={fakeDesktopApi().desktop}
      settingsStore={settings.store}
    />,
  )
  fireEvent.click(await screen.findByRole("button", { name: "Reset settings" }))
  await screen.findByText(/^Settings were reset/)

  await screen.findByDisplayValue("dev")
  fireEvent.click(screen.getByRole("button", { name: "Connect" }))
  await screen.findByRole("cell", { name: "pods-1" })

  expect(connects).toEqual([4])
  expect(readOnlyCalls).toEqual([])
  expect(toggle("Read-only").getAttribute("aria-disabled")).not.toBe("true")
})

it("readonly is per tab, shown by a lock and description on each heading; no button on picker or Global Settings", async () => {
  const { api, readOnlyCalls } = fakeApi()
  await openCluster(api)

  fireEvent.click(screen.getByRole("button", { name: "New Tab" }))
  // No button is shown on the cluster picker tab.
  await screen.findByDisplayValue("dev")
  expect(noToggle()).toBeNull()
  fireEvent.click(screen.getByRole("button", { name: "Connect" }))
  await waitFor(() => expect(toggle("Read-only")).toBeTruthy())

  // The new tab is read-only; the earlier tab stays Writable.
  const [first, second] = screen.getAllByRole("tab", { name: /^dev/ })
  expect(description(first)).toBe("Writable")
  expect(description(second)).toBe("Read-only")
  expect(second.querySelector('svg[data-icon="lock"]')).not.toBeNull()
  expect(first.querySelector('svg[data-icon="lock"]')).toBeNull()
  expect(first.querySelector("svg")).not.toBeNull()

  fireEvent.click(first)
  const writable = await screen.findByRole("button", { name: "Writable" })
  expect(writable.getAttribute("aria-disabled")).not.toBe("true")
  expect(readOnlyCalls).toEqual([["c1", false]])

  fireEvent.click(screen.getByRole("button", { name: "Global Settings" }))
  await waitFor(() => expect(noToggle()).toBeNull())
})

it("Reconnect and the read-only toggle are on the connection row below the tab bar, beside the name", async () => {
  const { api } = fakeApi()
  await openCluster(api)

  const row = screen.getByRole("group", { name: "Connection" })
  expect(within(row).getByText("dev")).toBeTruthy()
  expect(within(row).getByRole("button", { name: "Reconnect" })).toBeTruthy()
  expect(within(row).getByRole("button", { name: "Writable" })).toBeTruthy()
  // Settings buttons that affect the whole app stay in the tab bar.
  expect(
    within(row).queryByRole("button", { name: "Global Settings" }),
  ).toBeNull()
  expect(screen.getByRole("button", { name: "Global Settings" })).toBeTruthy()
  // The row is after the selected tab and before the tab contents.
  const tab = screen.getByRole("tab", { name: "dev" })
  const panel = screen.getByRole("tabpanel", { name: "dev" })
  expect(
    tab.compareDocumentPosition(row) & Node.DOCUMENT_POSITION_FOLLOWING,
  ).toBeTruthy()
  expect(
    row.compareDocumentPosition(panel) & Node.DOCUMENT_POSITION_FOLLOWING,
  ).toBeTruthy()
})

it("no connection row on the cluster picker and Global Settings tabs", async () => {
  const { api } = fakeApi()
  await openCluster(api)
  // First check that the row exists in a connected tab, so that the absence check is not vacuous.
  expect(screen.getByRole("group", { name: "Connection" })).toBeTruthy()
  const noRow = () =>
    screen.queryByRole("group", { name: "Connection", hidden: true })

  fireEvent.click(screen.getByRole("button", { name: "New Tab" }))
  await screen.findByDisplayValue("dev")
  expect(noRow()).toBeNull()

  // Returning to the connected tab shows the row, and it disappears again on the Global Settings
  // tab.
  fireEvent.click(screen.getByRole("tab", { name: "dev" }))
  await screen.findByRole("group", { name: "Connection" })
  fireEvent.click(screen.getByRole("button", { name: "Global Settings" }))
  expect(
    screen.getByRole("tab", { name: "Global Settings", selected: true }),
  ).toBeTruthy()
  expect(noRow()).toBeNull()
})

it("Read-only on a tab with a terminal asks in a band: Keep writable requests nothing, Turn on read-only does", async () => {
  const { api, readOnlyCalls } = fakeApi()
  await openCluster(api)
  await openPod()
  await startShell()

  fireEvent.click(toggle("Writable"))
  const question = screen.getByRole("alert")
  expect(question.textContent).toContain(
    "Turn on read-only for this tab? This ends the terminal session.",
  )
  // While asking, mark that tab.
  const dev = screen.getByRole("tab", { name: "dev" })
  expect(dev.hasAttribute("data-asking")).toBe(true)
  fireEvent.click(
    within(question).getByRole("button", { name: "Keep writable" }),
  )
  expect(screen.queryByRole("alert", { hidden: true })).toBeNull()
  expect(dev.hasAttribute("data-asking")).toBe(false)
  expect(readOnlyCalls).toEqual([["c1", false]])
  expect(toggle("Writable")).toBeTruthy()

  fireEvent.click(toggle("Writable"))
  fireEvent.click(screen.getByRole("button", { name: "Turn on read-only" }))
  await waitFor(() => expect(toggle("Read-only")).toBeTruthy())
  expect(readOnlyCalls).toEqual([
    ["c1", false],
    ["c1", true],
  ])
  expect(screen.queryByRole("alert", { hidden: true })).toBeNull()
})

it("the question about going Read-only withdraws its band and mark when another tab is selected", async () => {
  const { api } = fakeApi()
  await openCluster(api)
  await openPod()
  await startShell()

  fireEvent.click(toggle("Writable"))
  const dev = screen.getByRole("tab", { name: "dev" })
  expect(dev.hasAttribute("data-asking")).toBe(true)

  fireEvent.click(screen.getByRole("button", { name: "New Tab" }))
  expect(screen.queryByRole("alert", { hidden: true })).toBeNull()
  expect(dev.hasAttribute("data-asking")).toBe(false)
})

it("if the terminal ends while asking, withdraws the band", async () => {
  const { api, terminals, readOnlyCalls } = fakeApi()
  await openCluster(api)
  await openPod()
  await startShell()

  fireEvent.click(toggle("Writable"))
  expect(screen.getByRole("alert")).toBeTruthy()
  act(() => terminals.emit({ kind: "end", error: null }))

  await waitFor(() =>
    expect(screen.queryByRole("alert", { hidden: true })).toBeNull(),
  )
  expect(readOnlyCalls).toEqual([["c1", false]])
})

it("with nothing to close, goes read-only without asking; receive-only does not ask", async () => {
  const { api, readOnlyCalls } = fakeApi()
  const { desktop, picked } = fakeDesktopApi()
  await openCluster(api, undefined, desktop)
  await openPod()
  fireEvent.click(screen.getByRole("tab", { name: "Files" }))
  picked.folder = "/Users/me/Downloads"
  fireEvent.change(
    screen.getByRole("textbox", { name: "Path in the container" }),
    { target: { value: "/var/log/app.log" } },
  )
  fireEvent.click(screen.getByRole("button", { name: "Download…" }))
  await screen.findByRole("button", { name: "Cancel" })

  fireEvent.click(toggle("Writable"))

  await waitFor(() => expect(toggle("Read-only")).toBeTruthy())
  expect(screen.queryByRole("alert", { hidden: true })).toBeNull()
  expect(readOnlyCalls).toEqual([
    ["c1", false],
    ["c1", true],
  ])
})

it("a file being sent is listed in the question", async () => {
  const { api, transfers } = fakeApi()
  const { desktop, picked } = fakeDesktopApi()
  await openCluster(api, undefined, desktop)
  await openPod()
  fireEvent.click(screen.getByRole("tab", { name: "Files" }))
  picked.files = ["/Users/me/a.txt"]
  fireEvent.click(screen.getByRole("button", { name: "Choose files…" }))
  await waitFor(() => expect(transfers.uploads).toHaveLength(1))
  await startShell()

  fireEvent.click(toggle("Writable"))

  expect(screen.getByRole("alert").textContent).toContain(
    "Turn on read-only for this tab? This ends the terminal session and cancels the upload.",
  )
})

it("if switching fails, shows the reason only while that tab is selected and keeps the value", async () => {
  const { api } = fakeApi()
  await openCluster(api, undefined, undefined, { writable: false })
  api.setWriteAccess = async () => {
    throw "backend gone"
  }

  fireEvent.click(toggle("Read-only"))

  const alert = await screen.findByRole("alert")
  expect(alert.textContent).toBe(
    "Could not change the read-only state of this tab: backend gone",
  )
  // The band comes after the connection row that has the toggle (without the tab bar in between).
  expect(
    screen
      .getByRole("group", { name: "Connection" })
      .compareDocumentPosition(alert) & Node.DOCUMENT_POSITION_FOLLOWING,
  ).toBeTruthy()
  expect(toggle("Read-only").getAttribute("aria-disabled")).not.toBe("true")

  fireEvent.click(screen.getByRole("button", { name: "New Tab" }))
  await waitFor(() => expect(screen.queryByRole("alert")).toBeNull())
})

it("if the readonly value cannot be read, shows why and draws all tabs read-only with buttons disabled", async () => {
  const { api, readOnlyCalls } = fakeApi()
  api.watchWriteAccess = async () => {
    throw "channel closed"
  }
  render(
    <App
      api={api}
      desktop={fakeDesktopApi().desktop}
      settingsStore={fakeSettings().store}
    />,
  )
  await screen.findByDisplayValue("dev")
  fireEvent.click(screen.getByRole("button", { name: "Connect" }))
  await screen.findByRole("cell", { name: "pods-1" })

  expect(screen.getByRole("alert").textContent).toBe(
    "Could not read the read-only state: channel closed",
  )
  const locked = toggle("Read-only")
  expect(locked.getAttribute("aria-disabled")).toBe("true")
  fireEvent.click(locked)
  expect(readOnlyCalls).toEqual([])
})
