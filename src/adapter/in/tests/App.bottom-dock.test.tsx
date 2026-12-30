import {
  act,
  cleanup,
  fireEvent,
  screen,
  waitFor,
  within,
} from "@testing-library/react"
import { afterEach, expect, it, vi } from "vitest"
import {
  fakeApi,
  nextFrame,
  openCluster,
  openPod,
} from "@/adapter/in/tests/fake-cluster-api"
import { fakeDesktopApi } from "@/adapter/in/tests/fake-desktop-api"
import type { ResourceTable } from "@/domain/resource"

// The terminal (xterm.js) and Monaco do not work in jsdom, so they are replaced with the parts in
// fake-ui.tsx.
// Buttons are added to the terminal to check that the handlers it receives change with where it is
// shown.
vi.mock("@/adapter/in/ui/terminal", async () => {
  const { createElement, Fragment } = await import("react")
  const fake = await import("@/adapter/in/tests/fake-ui")
  return {
    Terminal: (
      props: Parameters<typeof fake.Terminal>[0] & { colorScheme: string },
    ) =>
      createElement(
        Fragment,
        null,
        createElement(fake.Terminal, props),
        createElement(
          "button",
          { type: "button", onClick: () => props.onLeave?.() },
          "Press Ctrl+Shift+X",
        ),
        createElement(
          "button",
          {
            type: "button",
            onClick: () => props.onLink?.("https://example.com/a"),
          },
          "Click terminal link",
        ),
        createElement(
          "button",
          {
            type: "button",
            onClick: () => props.clipboard?.onCopy("selected text"),
          },
          `Copy with ${props.clipboard?.keys} keys`,
        ),
        createElement("p", null, `scheme ${props.colorScheme}`),
      ),
  }
})
vi.mock(
  "@/adapter/in/ui/code-editor",
  () => import("@/adapter/in/tests/fake-ui"),
)

afterEach(cleanup)

const button = (name: string | RegExp, at: HTMLElement = document.body) =>
  within(at).getByRole("button", { name })
const press = (name: string | RegExp, at?: HTMLElement) =>
  fireEvent.click(button(name, at))
const tab = (name: string) => fireEvent.click(screen.getByRole("tab", { name }))
const dock = () => {
  const element = document.querySelector<HTMLElement>("[data-bottom-dock]")
  if (!element) throw new Error("no bottom panel")
  return element
}
const settle = () => act(async () => {})

// Opens a Shell in the Pod's Terminal and moves it to the bottom panel.
async function dockShell(fake: ReturnType<typeof fakeApi>) {
  tab("Terminal")
  press("Shell")
  await settle()
  const { terminals } = fake
  act(() =>
    terminals.emit({
      kind: "connected",
      container: "app",
      input: true,
      stdinOnce: false,
    }),
  )
  act(() =>
    terminals.emit({
      kind: "output",
      data: new TextEncoder().encode("before\r\n"),
    }),
  )
  press("Move to bottom panel")
  await settle()
}

it("moving a terminal to the bottom panel keeps output without reconnecting and survives closing the pane", async () => {
  const fake = fakeApi()
  const { terminals } = fake
  const desktop = fakeDesktopApi()
  await openCluster(fake.api, undefined, desktop.desktop)
  await openPod()
  await dockShell(fake)

  expect(terminals.opened).toHaveLength(1)
  expect(terminals.closed).toBe(0)
  expect(
    screen
      .getByRole("tab", { name: "Terminal: pods-1" })
      .getAttribute("aria-selected"),
  ).toBe("true")
  expect(within(dock()).getByLabelText("Terminal output").textContent).toBe(
    "before\r\n",
  )
  // The original place says it was moved and shows a button to open it there, and a new terminal
  // can be started too.
  const pane = screen.getByRole("dialog")
  expect(pane.textContent).toContain(
    "A terminal of this resource is in the bottom panel.",
  )
  expect(button("Shell", pane)).toBeTruthy()

  // There is nothing to lose, so close without asking.
  press("Close", pane)
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull())
  expect(terminals.closed).toBe(0)
  act(() =>
    terminals.emit({
      kind: "output",
      data: new TextEncoder().encode("after"),
    }),
  )
  expect(within(dock()).getByLabelText("Terminal output").textContent).toBe(
    "before\r\nafter",
  )
  fireEvent.change(within(dock()).getByLabelText("Terminal input"), {
    target: { value: "ls" },
  })
  press("Resize terminal", dock())
  expect(terminals.sent).toEqual(["ls"])
  expect(terminals.resized).toEqual([{ cols: 120, rows: 40 }])

  // It continues when hidden and can be brought back from the status bar.
  press("Hide the bottom panel")
  const toggle = button("1 terminal")
  expect(document.activeElement).toBe(toggle)
  await waitFor(() => expect(dock().closest("[hidden]")).not.toBeNull())
  expect(terminals.closed).toBe(0)
  fireEvent.click(toggle)
  expect(dock().closest("[hidden]")).toBeNull()

  // Switching with the Operation Log, only one shows at a time. × hides the terminals together, so
  // the name stays that of the area.
  press("Operation Log")
  expect(dock().hidden).toBe(true)
  expect(button("Hide the bottom panel")).toBeTruthy()
  tab("Terminal: pods-1")
  expect(dock().hidden).toBe(false)

  press("Open the pod", dock())
  expect(await screen.findByRole("dialog")).toBeTruthy()

  press("Disconnect", dock())
  expect(terminals.closed).toBe(1)
  expect(dock().textContent).toContain("Session ended")
  press("Close terminal", dock())
  await waitFor(() => expect(screen.queryByText("1 terminal")).toBeNull())
  expect(document.querySelector("[data-bottom-dock]")).toBeNull()
})

it("links, copy, leaving keys and colors work in the bottom panel terminal, and link prompts appear there", async () => {
  const fake = fakeApi()
  const { desktop, clipboard, opened } = fakeDesktopApi({ os: "linux" })
  await openCluster(fake.api, undefined, desktop)
  await openPod()
  await dockShell(fake)
  press("Close", screen.getByRole("dialog"))
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull())

  press("Click terminal link", dock())
  const question = within(dock()).getByRole("alert")
  expect(question.textContent).toContain(
    "Open this link in your browser? https://example.com/a",
  )
  press("Open link", question)
  await waitFor(() => expect(opened).toEqual(["https://example.com/a"]))
  expect(within(dock()).queryByRole("alert")).toBeNull()

  press("Copy with linux keys", dock())
  await waitFor(() => expect(clipboard.text).toBe("selected text"))
  press("Press Ctrl+Shift+X", dock())
  expect(document.activeElement).toBe(button("Disconnect", dock()))
  expect(dock().textContent).toContain("scheme dark")
})

it("transfers continue in the background and count with bottom panel terminals in tab close and Read-only confirmations", async () => {
  const fake = fakeApi()
  const { terminals, transfers } = fake
  const { desktop, picked } = fakeDesktopApi()
  await openCluster(fake.api, undefined, desktop)
  await openPod()
  await dockShell(fake)
  tab("Files")
  picked.files = ["/Users/me/a.txt"]
  press("Choose files…")
  await waitFor(() => expect(transfers.uploads).toHaveLength(1))
  await settle()
  act(() => transfers.emit({ kind: "progress", bytes: 512, total: 1024 }))

  press("Close", screen.getByRole("dialog"))
  press("Keep running in background")
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull())
  expect(transfers.cancelled).toBe(0)

  press("1 file transfer running")
  const list = await screen.findByRole("list", { name: "File transfers" })
  expect(list.textContent).toContain("kube-system/pods-1")
  expect(list.textContent).toContain("Upload to /tmp")
  expect(list.textContent).toContain("Uploading… 0.5 of 1.0 KiB")

  // Read-only stops terminals and uploads in progress.
  press("Writable")
  const asking = screen.getByRole("alert")
  expect(asking.textContent).toContain(
    "This ends the terminal session and cancels the upload.",
  )
  press("Keep writable", asking)
  press("Close dev")
  const closing = screen.getByRole("alert")
  expect(closing.textContent).toContain(
    "This ends the terminal session and cancels the file upload.",
  )
  press("Close Tab", closing)
  await waitFor(() => expect(terminals.closed).toBe(1))
  // Rust cancels the transfers of the disconnected connection and reports it. The result remains
  // until dismissed.
  act(() => transfers.emit({ kind: "cancelled" }))
  press("1 file transfer cancelled")
  const left = await screen.findByRole("list", { name: "File transfers" })
  expect(left.textContent).toContain("Upload cancelled")
  press("Dismiss the upload to /tmp", left)
  await waitFor(() =>
    expect(screen.queryByText("1 file transfer cancelled")).toBeNull(),
  )
})

it("moves only what can go to the background and asks again about the rest that would be lost", async () => {
  const fake = fakeApi()
  const { terminals, transfers } = fake
  const { desktop, picked } = fakeDesktopApi()
  await openCluster(fake.api, undefined, desktop)
  await openPod()
  tab("Terminal")
  press("Shell")
  await settle()
  tab("Files")
  picked.files = ["/Users/me/a.txt"]
  press("Choose files…")
  await waitFor(() => expect(transfers.uploads).toHaveLength(1))
  await settle()
  press("Close", screen.getByRole("dialog"))
  expect(screen.getByRole("alert").textContent).toContain(
    "Close the terminal session and cancel the file transfer?",
  )
  press("Keep running in background")
  const rest = screen.getByRole("alert")
  expect(rest.textContent).toContain("Close the terminal session?")
  expect(document.activeElement).toBe(button("Keep open", rest))
  expect(
    screen.queryByRole("button", { name: "Keep running in background" }),
  ).toBeNull()
  press("Close", rest)
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull())
  expect(terminals.closed).toBe(1)
  expect(transfers.cancelled).toBe(0)
})

const at = (second: number) =>
  `2026-12-23T10:00:${String(second).padStart(2, "0")}.000000000Z`
const tableOf = (names: readonly string[]): ResourceTable => ({
  columns: ["Status", "Ready"],
  truncated: false,
  rows: names.map((name) => ({
    key: `${name}-uid`,
    name,
    namespace: "shop",
    cells: ["Running", "1/1"],
    object: {
      spec: { containers: [{ name: "app" }] },
      status: { phase: "Running" },
    },
  })),
})

// Shows the Logs of a StatefulSet and moves it to the bottom panel.
async function dockLogs() {
  const fake = fakeApi()
  const state = { pods: ["web-0"] }
  const listed = fake.api.listResources
  fake.api.listResources = async (id, kind, field, label, ...rest) =>
    kind.kind === "Pod" && label
      ? tableOf(state.pods)
      : listed(id, kind, field, label, ...rest)
  const got = fake.api.getResource
  fake.api.getResource = async (id, target) => ({
    ...((await got(id, target)) as object),
    spec: {
      selector: { matchLabels: { app: "web" } },
      template: { spec: { containers: [{ name: "app" }] } },
    },
  })
  const reads: string[] = []
  fake.api.readObjects = async (_id, kind) => {
    reads.push(kind.kind)
    return {
      kind: "read",
      readAt: 0,
      table: tableOf(kind.kind === "Pod" ? state.pods : []),
    }
  }
  const { desktop, picked } = fakeDesktopApi()
  picked.folder = "/Users/me"
  await openCluster(fake.api, undefined, desktop)
  press("StatefulSets")
  fireEvent.click(await screen.findByRole("cell", { name: "statefulsets-1" }))
  fireEvent.click(await screen.findByRole("tab", { name: "Logs" }))
  await waitFor(() => expect(fake.startedLogs).toHaveLength(1))
  const say = (pod: string, second: number, text: string) =>
    act(() =>
      fake.logs.byPod.get(pod)?.({
        kind: "lines",
        lines: [{ time: at(second), text }],
      }),
    )
  await say("web-0", 1, "before")
  await nextFrame()
  press("More log actions")
  fireEvent.click(
    await screen.findByRole("menuitem", { name: "Move to bottom panel" }),
  )
  await settle()
  return { ...fake, state, reads, say }
}

it("moving a log follow to the bottom panel keeps the lines and continues, following replaced Pods too", async () => {
  const { startedLogs, stoppedLogs, state, say } = await dockLogs()
  const log = () => within(dock()).getByRole("log")
  expect(log().textContent).toContain("before")
  expect(document.activeElement).toBe(log())
  const pane = screen.getByRole("dialog")
  expect(pane.textContent).toContain("These logs are in the bottom panel.")
  expect(within(pane).queryByRole("log")).toBeNull()

  state.pods = ["web-0", "web-1"]
  press("Close", pane)
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull())
  // What was moved is neither restarted nor stopped.
  expect(startedLogs).toHaveLength(1)
  expect(stoppedLogs).toEqual([])
  await say("web-0", 2, "after")
  await nextFrame()
  expect(log().textContent).toContain("before")
  expect(log().textContent).toContain("after")
  expect(button("1 log")).toBeTruthy()

  button("Stop following", dock()).focus()
  press("Stop following", dock())
  expect(stoppedLogs).toHaveLength(1)
  await waitFor(() =>
    expect(document.querySelector("[data-bottom-dock]")).toBeNull(),
  )
  expect(document.activeElement).toBe(button("Operation Log"))
})

it("Escape pressed in the bottom panel does not close the detail pane, only cancels the panel's confirmation", async () => {
  const fake = fakeApi()
  await openCluster(fake.api)
  await openPod()
  await dockShell(fake)
  press("Click terminal link", dock())
  const keep = button("Cancel", within(dock()).getByRole("alert"))
  fireEvent.keyDown(keep, { key: "Escape" })
  await settle()
  expect(within(dock()).queryByRole("alert")).toBeNull()
  fireEvent.keyDown(button("Disconnect", dock()), { key: "Escape" })
  await settle()
  expect(screen.queryByRole("dialog")).not.toBeNull()
})

it("a moved log restarts a follow that ended in failure after reconnecting or pressing Retry", async () => {
  const { startedLogs, logs, unauthorized } = await dockLogs()
  const fail = async () => {
    act(() => logs.byPod.get("web-0")?.({ kind: "end", error: "Forbidden" }))
    await settle()
    expect(dock().textContent).toContain("Forbidden")
  }
  await fail()
  expect(startedLogs).toHaveLength(1)
  act(() =>
    unauthorized.set([
      { connectionId: "c1", kind: "signInRequired", reason: "expired" },
    ]),
  )
  press("Reconnect")
  await act(async () => unauthorized.set([]))
  await waitFor(() => expect(startedLogs).toHaveLength(2))

  await fail()
  press("Retry", dock())
  await waitFor(() => expect(startedLogs).toHaveLength(3))
})

it("with logs in both the pane and bottom panel, the search key goes to the search box of the side pressed", async () => {
  await dockLogs()
  const pane = screen.getByRole("dialog")
  press("Follow here too", pane)
  await waitFor(() => expect(within(pane).queryByRole("log")).not.toBeNull())
  // The pressed button disappears, so focus moves to the log shown in its place.
  expect(document.activeElement).toBe(within(pane).getByRole("log"))
  const find = (root: HTMLElement) =>
    within(root).getByRole("textbox", { name: "Find in logs" })
  const inDock = within(dock()).getByRole("log")
  inDock.focus()
  fireEvent.keyDown(inDock, { key: "f", code: "KeyF", metaKey: true })
  expect(document.activeElement).toBe(find(dock()))
  const inPane = within(pane).getByRole("log")
  inPane.focus()
  fireEvent.keyDown(inPane, { key: "f", code: "KeyF", metaKey: true })
  expect(document.activeElement).toBe(find(pane))
})

it("a moved log re-reads its Pods only while shown and starts following added Pods", async () => {
  // jsdom's requestAnimationFrame uses setInterval inside. Replacing both means the next frame
  // never comes in tests after restoring.
  vi.useFakeTimers({
    shouldAdvanceTime: true,
    toFake: ["setTimeout", "clearTimeout", "Date"],
  })
  try {
    const { startedLogs, reads, state } = await dockLogs()
    const podReads = () => reads.filter((kind) => kind === "Pod").length
    const wait = () => act(() => vi.advanceTimersByTimeAsync(31_000))
    press("Hide the bottom panel")
    await settle()
    const before = podReads()
    await wait()
    expect(podReads()).toBe(before)

    state.pods = ["web-0", "web-1"]
    press("1 log")
    await wait()
    expect(podReads()).toBeGreaterThan(before)
    expect(startedLogs).toHaveLength(2)
  } finally {
    cleanup()
    vi.useRealTimers()
  }
})

it("the bottom panel holds up to 3 logs, numbers equal headings and gives a reason why a 4th cannot move", async () => {
  await dockLogs()
  const pane = screen.getByRole("dialog")
  const move = async () => {
    press("Follow here too", pane)
    await settle()
    press("More log actions", pane)
    return screen.findByRole("menuitem", { name: /^Move to bottom panel/ })
  }
  for (const count of [2, 3]) {
    fireEvent.click(await move())
    await settle()
    expect(
      screen.getByRole("tab", { name: `Logs: statefulsets-1 (${count})` }),
    ).toBeTruthy()
  }
  const full = await move()
  expect(full.getAttribute("aria-disabled")).toBe("true")
  expect(document.body.textContent).toContain(
    "The bottom panel already has 3 logs. Stop one of them first.",
  )
})

it("moving two terminals of the same resource tells them apart by number, with a button to show the last one", async () => {
  const fake = fakeApi()
  await openCluster(fake.api)
  await openPod()
  await dockShell(fake)
  await dockShell(fake)
  expect(screen.getByRole("tab", { name: "Terminal: pods-1 (2)" })).toBeTruthy()
  expect(
    screen.getByText("2 terminals of this resource are in the bottom panel."),
  ).toBeTruthy()
  tab("Terminal: pods-1")
  press("Show the latest")
  expect(
    screen
      .getByRole("tab", { name: "Terminal: pods-1 (2)" })
      .getAttribute("aria-selected"),
  ).toBe("true")
})

it("bottom panel logs can be saved to a file, which cannot be stopped midway and counts when closing the tab", async () => {
  const { transfers } = await dockLogs()
  press("More log actions", dock())
  fireEvent.click(
    await screen.findByRole("menuitem", { name: "Save to file…" }),
  )
  await waitFor(() => expect(transfers.saves).toHaveLength(1))
  expect(transfers.saves[0].sources.map(({ pod }) => pod)).toEqual(["web-0"])
  await settle()
  const stop = button("Stop following", dock())
  expect(stop.getAttribute("aria-disabled")).toBe("true")
  press("Close", screen.getByRole("dialog"))
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull())
  press("Close dev")
  expect(screen.getByRole("alert").textContent).toContain("download")
})

it("investigating a Forbidden message from a bottom panel log opens the screen over the original resource", async () => {
  await dockLogs()
  press("Close", screen.getByRole("dialog"))
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull())
  press("More log actions", dock())
  fireEvent.click(
    await screen.findByRole("menuitem", {
      name: "Explain a Forbidden message…",
    }),
  )
  const pane = await screen.findByRole("dialog")
  expect(
    await within(pane).findByRole("textbox", { name: /message/i }),
  ).toBeTruthy()
  expect(within(dock()).getByRole("log")).toBeTruthy()
})
