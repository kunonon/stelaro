import {
  act,
  cleanup,
  fireEvent,
  screen,
  waitFor,
  within,
} from "@testing-library/react"
import { flushSync } from "react-dom"
import { afterEach, expect, it, vi } from "vitest"
import {
  fakeApi,
  openCluster,
  openPod,
} from "@/adapter/in/tests/fake-cluster-api"
import { fakeDesktopApi } from "@/adapter/in/tests/fake-desktop-api"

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

// The pane is not modal, so the tab bar and bars remain available to screen readers while it is
// open.
// So when checking presence, do not search for things hidden from assistive technology (the test
// fails if it has become hidden).
// When checking absence, search with hidden: true so as not to miss hidden leftovers.
const button = (name: string) => screen.getByRole("button", { name })
const questionIn = (alerts: HTMLElement[]) =>
  alerts.find((alert) =>
    /^(Close the tab|Quit stelaro)/.test(alert.textContent ?? ""),
  )
const tabBarQuestion = () => questionIn(screen.queryAllByRole("alert"))
const noTabBarQuestion = () =>
  questionIn(screen.queryAllByRole("alert", { hidden: true })) === undefined

// Opens a Shell in the Pod's Terminal tab and treats it as connected.
async function openShell(terminals: ReturnType<typeof fakeApi>["terminals"]) {
  await openPod()
  fireEvent.click(screen.getByRole("tab", { name: "Terminal" }))
  fireEvent.click(screen.getByRole("button", { name: "Shell" }))
  await act(async () => {})
  act(() =>
    terminals.emit({
      kind: "connected",
      container: "app",
      input: true,
      stdinOnce: false,
    }),
  )
}

it("× on a tab with an open terminal asks; Keep open keeps it, Close Tab disconnects and removes the tab", async () => {
  const { api, terminals, disconnected } = fakeApi()
  await openCluster(api)
  await openShell(terminals)

  fireEvent.click(button("Close dev"))
  const question = tabBarQuestion()
  expect(question?.textContent).toContain(
    'Close the tab "dev"? This ends the terminal session.',
  )
  fireEvent.click(
    within(question as HTMLElement).getByRole("button", { name: "Keep open" }),
  )
  expect(noTabBarQuestion()).toBe(true)
  expect(disconnected).toEqual([])
  expect(screen.queryByRole("tab", { name: "dev" })).not.toBeNull()

  fireEvent.click(button("Close dev"))
  fireEvent.click(button("Close Tab"))
  await waitFor(() => expect(disconnected).toEqual(["c1"]))
  expect(screen.queryByRole("tab", { name: "dev", hidden: true })).toBeNull()
})

it("while asking to close a tab, marks that tab even if another is selected, and clears the mark on cancel", async () => {
  const { api, terminals } = fakeApi()
  await openCluster(api)
  await openShell(terminals)
  const dev = screen.getByRole("tab", { name: "dev" })

  fireEvent.click(button("Close dev"))
  expect(dev.hasAttribute("data-asking")).toBe(true)
  // The bar appears inside the selected tab's panel, so even when asking about a background tab,
  // the mark goes on the subject of the question.
  fireEvent.click(button("New Tab"))
  const added = screen.getByRole("tab", { name: "New Tab" })
  expect(added.getAttribute("aria-selected")).toBe("true")
  expect(tabBarQuestion()).toBeDefined()
  expect(dev.hasAttribute("data-asking")).toBe(true)
  expect(added.hasAttribute("data-asking")).toBe(false)

  fireEvent.click(button("Keep open"))
  expect(dev.hasAttribute("data-asking")).toBe(false)
})

it("the question bar appears inside a padded container, which is left empty when cancelled", async () => {
  const { api, terminals } = fakeApi()
  await openCluster(api)
  await openShell(terminals)

  fireEvent.click(button("Close dev"))
  const box = tabBarQuestion()?.parentElement as HTMLElement
  // The container is after the tab bar and before the tab contents.
  const tab = screen.getByRole("tab", { name: "dev" })
  const panel = screen.getByRole("tabpanel", { name: "dev" })
  expect(
    tab.compareDocumentPosition(box) & Node.DOCUMENT_POSITION_FOLLOWING,
  ).toBeTruthy()
  expect(
    box.compareDocumentPosition(panel) & Node.DOCUMENT_POSITION_FOLLOWING,
  ).toBeTruthy()

  fireEvent.click(button("Keep open"))
  // An empty container has height 0 with empty:p-0. A remaining child leaves a gap.
  expect(box.childNodes).toHaveLength(0)
  expect(box.isConnected).toBe(true)
})

it("the question to quit the app marks no tab", async () => {
  const { api, terminals } = fakeApi()
  const { desktop, quit } = fakeDesktopApi()
  await openCluster(api, undefined, desktop)
  await openShell(terminals)

  act(() => quit.request())
  expect(tabBarQuestion()).toBeDefined()
  for (const tab of screen.getAllByRole("tab", { hidden: true }))
    expect(tab.hasAttribute("data-asking")).toBe(false)
})

it("after closing with Close Tab in the confirmation bar, focus goes to the tab in the same position, not body", async () => {
  const { api, terminals } = fakeApi()
  await openCluster(api)
  await openShell(terminals)
  fireEvent.click(screen.getByRole("button", { name: "New Tab" }))
  await screen.findByRole("heading", { name: "Select a cluster" })
  fireEvent.click(screen.getByRole("tab", { name: "dev" }))

  fireEvent.click(button("Close dev"))
  const close = within(tabBarQuestion() as HTMLElement).getByRole("button", {
    name: "Close Tab",
  })
  close.focus()
  fireEvent.click(close)

  await waitFor(() =>
    expect(screen.queryByRole("tab", { name: "dev", hidden: true })).toBeNull(),
  )
  expect(document.activeElement).toBe(
    screen.getByRole("tab", { name: "New Tab" }),
  )
})

it("asking via the context menu Close Tab with a tab focused and choosing Keep open returns focus to the tab", async () => {
  const { api, terminals } = fakeApi()
  await openCluster(api)
  await openShell(terminals)
  const dev = screen.getByRole("tab", { name: "dev" })
  dev.focus()

  fireEvent.contextMenu(dev)
  fireEvent.click(await screen.findByRole("menuitem", { name: "Close Tab" }))
  const question = tabBarQuestion()
  expect(question?.textContent).toContain('Close the tab "dev"?')
  fireEvent.click(
    within(question as HTMLElement).getByRole("button", { name: "Keep open" }),
  )

  await waitFor(() => expect(screen.queryByRole("menu")).toBeNull())
  await waitFor(() =>
    expect(document.activeElement).toBe(
      screen.getByRole("tab", { name: "dev" }),
    ),
  )
})

// Finish only the render that started connecting the terminal (flushSync) and send the close
// operation in the same act.
// The re-render requested from a passive effect does not flush until leaving act, so if what would
// be lost had not arrived during rendering, the decision uses the old value.
async function closeRightAfterShell(close: () => void) {
  await openPod()
  fireEvent.click(screen.getByRole("tab", { name: "Terminal" }))
  await act(async () => {
    flushSync(() => fireEvent.click(button("Shell")))
    close()
  })
}

it("pressing × right after the render that starts connecting a terminal asks instead of closing", async () => {
  const { api, disconnected } = fakeApi()
  await openCluster(api)

  await closeRightAfterShell(() => fireEvent.click(button("Close dev")))

  expect(tabBarQuestion()?.textContent).toContain(
    'Close the tab "dev"? This ends the terminal session.',
  )
  expect(disconnected).toEqual([])
  expect(screen.queryByRole("tab", { name: "dev" })).not.toBeNull()
})

it("a menu Close Tab arriving right after the render that starts connecting a terminal asks instead of closing", async () => {
  const { api, disconnected } = fakeApi()
  const { desktop, menu } = fakeDesktopApi()
  await openCluster(api, undefined, desktop)

  await closeRightAfterShell(() => menu.emit("closeTab"))

  expect(tabBarQuestion()?.textContent).toContain(
    'Close the tab "dev"? This ends the terminal session.',
  )
  expect(disconnected).toEqual([])
})

it("a close request arriving right after the render that starts connecting a terminal asks instead of quitting", async () => {
  const { api } = fakeApi()
  const { desktop, quit } = fakeDesktopApi()
  await openCluster(api, undefined, desktop)

  await closeRightAfterShell(() => quit.request())

  expect(tabBarQuestion()?.textContent).toContain(
    "Quit stelaro? This ends terminal sessions in dev.",
  )
  expect(quit.finished).toBe(0)
})

it("a tab with nothing to lose closes immediately without asking", async () => {
  const { api, disconnected } = fakeApi()
  await openCluster(api)

  fireEvent.click(screen.getByRole("button", { name: "Close dev" }))

  await waitFor(() => expect(disconnected).toEqual(["c1"]))
  expect(noTabBarQuestion()).toBe(true)
})

it("asking to close a tab mid-download says the download will be cancelled and that forwards will stop", async () => {
  const { api, portForwards } = fakeApi()
  const { desktop, picked } = fakeDesktopApi()
  await openCluster(api, undefined, desktop)
  act(() =>
    portForwards.set([
      {
        id: 1,
        connectionId: "c1",
        namespace: "kube-system",
        target: { kind: "/Pod", name: "pods-1" },
        pod: "pods-1",
        port: 80,
        localPort: 8080,
        tcpConnections: 0,
        error: null,
        failures: 0,
        lastFailure: null,
      },
    ]),
  )
  await openPod()
  fireEvent.click(screen.getByRole("tab", { name: "Files" }))
  picked.folder = "/Users/me/Downloads"
  fireEvent.change(
    screen.getByRole("textbox", { name: "Path in the container" }),
    { target: { value: "/var/log/app.log" } },
  )
  fireEvent.click(screen.getByRole("button", { name: "Download…" }))
  await waitFor(() => expect(screen.getByText(/^Downloading/)).toBeTruthy())

  fireEvent.click(button("Close dev"))

  expect(tabBarQuestion()?.textContent).toContain(
    'Close the tab "dev"? This cancels the file download. Its port forwards stop too.',
  )
})

it("if the terminal ends while asking, withdraws the question and does not close the tab", async () => {
  const { api, terminals, disconnected } = fakeApi()
  await openCluster(api)
  await openShell(terminals)
  fireEvent.click(button("Close dev"))
  expect(tabBarQuestion()).toBeDefined()

  act(() => terminals.emit({ kind: "end", error: null }))

  expect(noTabBarQuestion()).toBe(true)
  expect(disconnected).toEqual([])
  expect(screen.queryByRole("tab", { name: "dev" })).not.toBeNull()
})

it("a half-written add pane also counts in the tab close question", async () => {
  const { api } = fakeApi()
  await openCluster(api)
  fireEvent.click(screen.getByRole("button", { name: "New" }))
  await screen.findByRole("dialog")
  fireEvent.change(screen.getByRole("textbox", { name: "Manifest" }), {
    target: { value: "kind: Pod\nmetadata:\n  name: draft\n" },
  })

  fireEvent.click(button("Close dev"))

  expect(tabBarQuestion()?.textContent).toBe(
    'Close the tab "dev"? This discards unsaved changes.Keep openClose Tab',
  )
})

it("a close request quits at once if nothing is lost, else asks and quits on Quit but not on Keep open", async () => {
  const { api, terminals } = fakeApi()
  const { desktop, quit } = fakeDesktopApi()
  await openCluster(api, undefined, desktop)

  act(() => quit.request())
  await waitFor(() => expect(quit.finished).toBe(1))

  await openShell(terminals)
  act(() => quit.request())
  const question = tabBarQuestion()
  expect(question?.textContent).toContain(
    "Quit stelaro? This ends terminal sessions in dev.",
  )
  fireEvent.click(button("Keep open"))
  expect(noTabBarQuestion()).toBe(true)
  expect(quit.finished).toBe(1)

  act(() => quit.request())
  fireEvent.click(button("Quit"))
  await waitFor(() => expect(quit.finished).toBe(2))
})

it("if the closed tab's connection cannot be cut, a bar reports it and Dismiss removes it", async () => {
  const { api } = fakeApi()
  api.disconnect = () => Promise.reject(new Error("ipc down"))
  await openCluster(api)

  fireEvent.click(screen.getByRole("button", { name: "Close dev" }))

  const notice = await screen.findByText(/^Could not disconnect/)
  expect(notice.textContent).toBe(
    "Could not disconnect from dev: ipc down. Its port forwards may still be running. Stop them from Port forwards in the status bar.",
  )
  fireEvent.click(screen.getByRole("button", { name: "Dismiss" }))
  expect(screen.queryByText(/^Could not disconnect/)).toBeNull()
})

it("Ctrl+Shift+W on Linux is received even with a terminal focused and asks if something would be lost", async () => {
  const { api, terminals, disconnected } = fakeApi()
  const { desktop } = fakeDesktopApi({ os: "linux" })
  await openCluster(api, undefined, desktop)
  await openShell(terminals)

  const event = new KeyboardEvent("keydown", {
    key: "W",
    code: "KeyW",
    ctrlKey: true,
    shiftKey: true,
    bubbles: true,
    cancelable: true,
  })
  act(() => {
    screen.getByLabelText("Terminal input").dispatchEvent(event)
  })

  expect(event.defaultPrevented).toBe(true)
  expect(tabBarQuestion()?.textContent).toContain('Close the tab "dev"?')
  expect(disconnected).toEqual([])
})
