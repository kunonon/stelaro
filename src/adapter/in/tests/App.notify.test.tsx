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
  chooseAction,
  fakeApi,
  MAP,
  openCluster,
} from "@/adapter/in/tests/fake-cluster-api"
import { fakeDesktopApi } from "@/adapter/in/tests/fake-desktop-api"
import type { ClusterWatchEvent } from "@/domain/failure-watch"
import type { WaitEvent } from "@/domain/waiting"

vi.mock("@/adapter/in/ui/terminal", () => import("@/adapter/in/tests/fake-ui"))
vi.mock(
  "@/adapter/in/ui/code-editor",
  () => import("@/adapter/in/tests/fake-ui"),
)

afterEach(cleanup)

const openPodPane = async () => {
  fireEvent.click(screen.getByRole("cell", { name: "pods-1" }))
  await screen.findByText("Running")
}
// Chooses from the cluster name menu.
async function chooseConnection(name: string) {
  const bar = within(screen.getByRole("group", { name: "Connection" }))
  fireEvent.click(bar.getByRole("button", { name: /^dev/ }))
  fireEvent.click(await screen.findByRole("menuitem", { name }))
  await waitFor(() => expect(screen.queryByRole("menu")).toBeNull())
  await act(async () => {})
}

it("Notify when done does not say waiting until the first response, cannot be pressed twice, notifies once", async () => {
  const { api } = fakeApi()
  const { desktop, notified } = fakeDesktopApi()
  let emit = (_event: WaitEvent) => {}
  const stop = vi.fn()
  // Hold the response of having started.
  let started = (_stop: () => void) => {}
  api.waitForDone = (_connectionId, target, uid, onEvent) => {
    expect([target.name, uid]).toEqual(["pods-1", expect.stringMatching(/./)])
    emit = onEvent
    return new Promise((resolve) => {
      started = resolve
    })
  }
  await openCluster(api, undefined, desktop)
  await openPodPane()
  await chooseAction("Notify when done")
  const pane = within(screen.getByRole("dialog"))
  expect(pane.getByText("Reading this Pod…")).toBeTruthy()
  expect(pane.queryByText(/^Waiting for this Pod/)).toBeNull()
  fireEvent.click(screen.getByRole("button", { name: "Actions" }))
  expect(
    (
      await screen.findByRole("menuitem", { name: /^Notify when done/ })
    ).getAttribute("aria-disabled"),
  ).toBe("true")
  fireEvent.keyDown(screen.getByRole("menu"), { key: "Escape" })

  await act(async () => started(stop))
  act(() => emit({ kind: "waiting", text: "Phase: Pending, not ready yet" }))
  expect(pane.getByText(/^Waiting for this Pod to finish/)).toBeTruthy()
  const end: WaitEvent = {
    kind: "end",
    outcome: "done",
    text: "Ready",
    first: false,
  }
  act(() => emit(end))
  act(() => emit(end))
  expect(notified).toEqual([
    ["Pod pods-1 is done", expect.stringMatching(/^Ready · /)],
  ])
  fireEvent.click(screen.getByRole("button", { name: "1 notification" }))
  const list = within(
    await screen.findByRole("list", { name: "Notifications" }),
  )
  expect(list.getByText("Pod pods-1 is done. Ready")).toBeTruthy()
})

it("if waiting cannot start, shows why and can retry; cancelling from the status bar stops with no notice", async () => {
  const { api } = fakeApi()
  const { desktop, notified } = fakeDesktopApi()
  const stop = vi.fn()
  let failure: string | null = "connection not found"
  api.waitForDone = async (_connectionId, _target, _uid, onEvent) => {
    if (failure) throw failure
    onEvent({ kind: "waiting", text: "Phase: Pending, not ready yet" })
    return stop
  }
  await openCluster(api, undefined, desktop)
  await openPodPane()
  await chooseAction("Notify when done")
  expect(
    within(screen.getByRole("dialog")).getByText(
      "Could not start waiting for Pod pods-1: connection not found",
    ),
  ).toBeTruthy()
  failure = null
  await chooseAction("Notify when done")
  fireEvent.click(screen.getByRole("button", { name: /^Waiting for 1/ }))
  fireEvent.click(
    await screen.findByRole("button", { name: /^Stop waiting for Pod pods-1/ }),
  )
  expect(stop).toHaveBeenCalledTimes(1)
  expect(notified).toEqual([])
})

it("the watcher says starting until first read, shows new failures as a tab count and says in the heading that it stopped", async () => {
  const { api } = fakeApi()
  const { desktop, notified } = fakeDesktopApi()
  let emit = (_event: ClusterWatchEvent) => {}
  const scopes: (string | null)[] = []
  api.watchCluster = async (_connectionId, namespace, onEvent) => {
    scopes.push(namespace)
    emit = onEvent
    return () => {}
  }
  await openCluster(api, undefined, desktop)
  await chooseConnection("Watch This Cluster")
  expect(screen.getByRole("button", { name: "Starting to watch" })).toBeTruthy()
  act(() => emit({ kind: "read", map: { ...MAP, pods: [] } }))
  expect(screen.getByRole("button", { name: "Watching" })).toBeTruthy()

  // While another tab is selected, a web Pod failed.
  fireEvent.click(screen.getByRole("button", { name: "New Tab" }))
  act(() => emit({ kind: "read", map: MAP }))
  const tab = () => screen.getAllByRole("tab")[0]
  const described = () =>
    document.getElementById(tab().getAttribute("aria-describedby") ?? "")
      ?.textContent
  expect(described()).toContain("1 new notification")
  expect(notified).toEqual([
    [expect.stringMatching(/^1 new failure in /), "Deployment shop/web"],
  ])
  act(() => emit({ kind: "stopped", error: "", signIn: true }))
  expect(described()).toContain("watching stopped")

  fireEvent.mouseDown(tab())
  fireEvent.click(tab())
  fireEvent.click(
    await screen.findByRole("button", { name: "Watching stopped" }),
  )
  fireEvent.click(await screen.findByRole("button", { name: "Watch again" }))
  expect(scopes).toEqual([null, null])
  expect(screen.getByRole("dialog", { name: "Watching" })).toBeTruthy()
})

it("failures marked known are counted separately, folded into one row under Problems only and restored on unmark", async () => {
  const { api } = fakeApi()
  await openCluster(api)
  fireEvent.click(screen.getByRole("button", { name: "Cluster Map" }))
  const row = () => screen.queryByTitle("Deployment web: 1/2 ready (failing)")
  await waitFor(() => expect(row()).toBeTruthy())
  const failing = screen.getAllByText("1 failing").length
  fireEvent.click(row() as HTMLElement)
  fireEvent.click(await screen.findByRole("button", { name: "Mark as known" }))
  await waitFor(() =>
    expect(screen.queryAllByText("1 failing")).toHaveLength(0),
  )
  // Above the map and on the card heading.
  expect(screen.getAllByText("1 known")).toHaveLength(failing)

  fireEvent.click(screen.getByRole("button", { name: "Problems only" }))
  await waitFor(() => expect(row()).toBeNull())
  fireEvent.click(screen.getByRole("button", { name: "Known (1)" }))
  await waitFor(() => expect(row()).toBeTruthy())
  fireEvent.click(screen.getByRole("button", { name: "Remove known mark" }))
  expect(screen.queryByRole("button", { name: /^Known/ })).toBeNull()
  expect(screen.getAllByText("1 failing")).toHaveLength(failing)
})

it("while waiting for a log word, keeps following across pane tabs and asks before closing", async () => {
  const { api, logs, stoppedLogs } = fakeApi()
  const { desktop, notified } = fakeDesktopApi()
  await openCluster(api, undefined, desktop)
  await openPodPane()
  fireEvent.click(screen.getByRole("tab", { name: "Logs" }))
  await act(async () => {})
  const choose = async () => {
    fireEvent.click(screen.getByRole("button", { name: "More log actions" }))
    fireEvent.click(
      await screen.findByRole("menuitem", { name: "Notify on text…" }),
    )
    const input = await screen.findByRole("textbox", {
      name: "Text to wait for",
    })
    fireEvent.change(input, { target: { value: "ready" } })
    fireEvent.submit(input)
  }
  await choose()
  expect(screen.getByText(/^Waiting for “ready” in new lines/)).toBeTruthy()

  fireEvent.click(screen.getByRole("tab", { name: "Overview" }))
  await act(async () => {})
  expect(stoppedLogs).toEqual([])
  fireEvent.click(screen.getByRole("button", { name: "Close" }))
  expect(
    screen.getByText(
      /These logs are waiting for text\. Leaving stops the wait/,
    ),
  ).toBeTruthy()
  fireEvent.click(screen.getByRole("button", { name: "Keep open" }))

  act(() =>
    logs.emit({
      kind: "lines",
      lines: [{ time: "2999-01-01T00:00:00.000000000Z", text: "now READY" }],
    }),
  )
  expect(notified).toEqual([
    ["“ready” appeared in the logs", expect.stringMatching(/^Pod pods-1 · /)],
  ])
  fireEvent.click(screen.getByRole("tab", { name: "Logs" }))
  expect(await screen.findByText(/now READY/)).toBeTruthy()
})

it("the terminal's Notify me reports an end while not watching by exit code only", async () => {
  const { api, terminals } = fakeApi()
  const { desktop, notified } = fakeDesktopApi()
  await openCluster(api, undefined, desktop)
  await openPodPane()
  fireEvent.click(screen.getByRole("tab", { name: "Terminal" }))
  fireEvent.click(screen.getByRole("button", { name: "Shell" }))
  await act(async () => {})
  // Cannot be pressed until connected.
  expect(screen.queryByRole("button", { name: "Notify me" })).toBeNull()
  act(() =>
    terminals.emit({
      kind: "connected",
      container: "app",
      input: true,
      stdinOnce: false,
    }),
  )
  const button = screen.getByRole("button", { name: "Notify me" })
  fireEvent.click(button)
  expect(button.getAttribute("aria-pressed")).toBe("true")
  act(() => terminals.emit({ kind: "end", error: "exit code 1", exited: true }))
  expect(notified).toEqual([
    [
      "Terminal closed (exit code 1)",
      expect.stringMatching(/^Terminal in Pod pods-1 · /),
    ],
  ])
})
