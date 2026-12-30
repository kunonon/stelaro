import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react"
import { StrictMode } from "react"
import { afterEach, expect, it, vi } from "vitest"
import { App } from "@/adapter/in/App"
import {
  fakeApi,
  fakeSettings,
  MAP,
  openCluster,
} from "@/adapter/in/tests/fake-cluster-api"
import { fakeDesktopApi } from "@/adapter/in/tests/fake-desktop-api"
import type { ClusterMapData, MapStep } from "@/domain/cluster-map"
import type { Operation } from "@/domain/operation"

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

const operation = (id: number, extra: Partial<Operation> = {}): Operation => ({
  id,
  kind: "api",
  context: "dev",
  action: "GET",
  target: `https://k3s:6443/api/v1/pods?labelSelector=app%3Dweb&limit=${id}`,
  startedAt: new Date(2026, 11, 6, 13, 45, 2, 120).getTime(),
  durationMs: null,
  status: null,
  bytes: null,
  error: null,
  cancelled: false,
  expected: null,
  warnings: [],
  stream: false,
  connectionId: "c1",
  purpose: null,
  request: null,
  batch: null,
  auditId: null,
  answeredAt: null,
  unsent: false,
  ...extra,
})

it("rendering in StrictMode leaves only one subscription and discards records from the stopped one", async () => {
  const { api, portForwards } = fakeApi()
  const subscribed: ((operations: Operation[]) => void)[] = []
  const unsubscribed: ((operations: Operation[]) => void)[] = []
  api.watchOperations = async (onOperations) => {
    subscribed.push(onOperations)
    return () => {
      unsubscribed.push(onOperations)
    }
  }
  render(
    <StrictMode>
      <App
        api={api}
        desktop={fakeDesktopApi().desktop}
        settingsStore={fakeSettings().store}
      />
    </StrictMode>,
  )
  await screen.findByDisplayValue("dev")
  fireEvent.click(screen.getByRole("button", { name: "Connect" }))
  await screen.findByRole("cell", { name: "pods-1" })

  // Runs subscribe, unsubscribe, resubscribe in order, and only the first subscription is removed.
  await waitFor(() => expect(unsubscribed).toEqual([subscribed[0]]))
  expect(subscribed).toHaveLength(2)
  expect(portForwards.watches).toBe(2)
  expect(portForwards.listeners.size).toBe(1)

  act(() => subscribed[0]([operation(1)]))
  expect(screen.queryByText("1 operation in progress")).toBeNull()
  act(() => subscribed[1]([operation(1)]))
  expect(screen.getByText("1 operation in progress")).toBeTruthy()
})

it("the status bar Operation Log opens and closes the backend's operation records", async () => {
  const { api, operations } = fakeApi()
  render(
    <App
      api={api}
      desktop={fakeDesktopApi().desktop}
      settingsStore={fakeSettings().store}
    />,
  )
  const toggle = await screen.findByRole("button", { name: "Operation Log" })
  expect(toggle.getAttribute("aria-expanded")).toBe("false")
  expect(screen.queryByRole("region", { name: "Operation Log" })).toBeNull()

  // The remaining records arrive together. The number of running requests is shown in the status
  // bar (follows are not counted).
  act(() =>
    operations.emit([
      operation(1, { status: 200, durationMs: 1530, bytes: 2048 }),
      operation(2),
      operation(3, { status: 200, stream: true }),
      operation(4, {
        kind: "file",
        context: null,
        action: "read",
        target: "/root/.config/settings.json",
        durationMs: 1,
      }),
    ]),
  )
  expect(screen.getByText("1 operation in progress")).toBeTruthy()

  fireEvent.click(toggle)
  expect(toggle.getAttribute("aria-expanded")).toBe("true")
  const pane = screen.getByRole("region", { name: "Operation Log" })
  const rows = within(pane).getAllByRole("row").slice(1)
  // Newer ones on top. URLs are turned back into readable form.
  expect(rows.map((row) => row.textContent)).toEqual([
    "13:45:02.120read/root/.config/settings.jsonok1 ms",
    "13:45:02.120devGEThttps://k3s:6443/api/v1/pods?labelSelector=app=web&limit=3200, streaming",
    "13:45:02.120devGEThttps://k3s:6443/api/v1/pods?labelSelector=app=web&limit=2running",
    "13:45:02.120devGEThttps://k3s:6443/api/v1/pods?labelSelector=app=web&limit=12001.5 s2.0 KiB",
  ])

  // A continuation of the same request rewrites the row. A failed request is shown by the row mark.
  act(() =>
    operations.emit([
      operation(2, { status: 403, durationMs: 12, bytes: 300 }),
    ]),
  )
  expect(screen.queryByText("1 operation in progress")).toBeNull()
  const failed = within(pane).getAllByRole("row")[3]
  expect(failed.getAttribute("data-state")).toBe("failed")
  expect(within(failed).getByText("403")).toBeTruthy()

  fireEvent.click(
    within(pane).getByRole("button", { name: "Close Operation Log" }),
  )
  // Removed after it has slid down and finished disappearing.
  await waitFor(() =>
    expect(screen.queryByRole("region", { name: "Operation Log" })).toBeNull(),
  )
})

it("thousands separators are shown in English form regardless of the runtime locale", async () => {
  // Makes calls without a locale use German formatting.
  const original = Number.prototype.toLocaleString
  const spy = vi
    .spyOn(Number.prototype, "toLocaleString")
    .mockImplementation(function (
      this: number,
      locales?: Intl.LocalesArgument,
      options?: Intl.NumberFormatOptions,
    ) {
      return original.call(this, locales ?? "de-DE", options)
    })
  try {
    const { api } = fakeApi()
    await openCluster(api)
    fireEvent.click(screen.getByRole("button", { name: "Operation Log" }))
    expect(screen.getByText(/The latest 1,000 are/)).toBeTruthy()
  } finally {
    spy.mockRestore()
  }
})

it("while first reading the map, shows a skeleton map and the number of kinds read, filling in as they arrive", async () => {
  const { api } = fakeApi()
  let report: (steps: MapStep[]) => void = () => {}
  let part: (data: ClusterMapData) => void = () => {}
  let finish: (data: ClusterMapData) => void = () => {}
  api.clusterMap = (_connectionId, onProgress, onPart) => {
    report = onProgress ?? (() => {})
    part = onPart ?? (() => {})
    return new Promise((resolve) => {
      finish = resolve
    })
  }
  await openCluster(api)
  fireEvent.click(screen.getByRole("button", { name: "Cluster Map" }))
  await screen.findByText("Reading the cluster…")
  // Not a loading screen: the map frame (a zoomable map) is there from the start.
  expect(screen.getByRole("region", { name: "Map canvas" })).toBeTruthy()

  act(() =>
    report([
      { name: "Namespace", items: 2, state: "done" },
      { name: "Pod", items: 1500, state: "reading" },
      { name: "NetworkPolicy", items: 0, state: "failed" },
    ]),
  )
  expect(screen.getByText("Reading the cluster: 2 of 3")).toBeTruthy()
  const bar = screen.getByRole("progressbar", { name: "Cluster Map loading" })
  expect(bar.getAttribute("aria-valuenow")).toBe("2")

  // The stage where only Namespaces arrived. Cards are shown but not yet operable.
  act(() =>
    part({
      ...MAP,
      workloads: [],
      pods: [],
      services: [],
      ingresses: [],
      networkPolicies: [],
      pending: [
        "Deployment",
        "StatefulSet",
        "DaemonSet",
        "ReplicaSet",
        "Job",
        "CronJob",
        "Service",
        "Ingress",
        "NetworkPolicy",
        "Pod",
        "API groups",
      ],
    }),
  )
  const shop = await screen.findByRole("group", { name: "Namespace shop" })
  expect(shop.hasAttribute("inert")).toBe(true)
  // Status is not decided until Pods arrive, so filtering to problems only is not allowed.
  expect(
    screen
      .getByRole("button", { name: "Problems only" })
      .getAttribute("aria-disabled"),
  ).toBe("true")

  await act(async () => finish(MAP))
  const done = await screen.findByRole("group", { name: "Namespace shop" })
  expect(done.hasAttribute("inert")).toBe(false)
  expect(screen.queryByRole("progressbar")).toBeNull()
  expect(screen.queryByText(/Reading the cluster/)).toBeNull()
})

it("the right overlay pane does not cover the status bar or Operation Log, which can be toggled with it open", async () => {
  const { api, operations } = fakeApi()
  await openCluster(api)
  fireEvent.click(screen.getByRole("cell", { name: "pods-1" }))
  const pane = await screen.findByRole("dialog")

  // The pane is drawn within the tab's range (before the status bar), not at the end of body
  // covering the whole screen.
  const statusBar = document.querySelector("footer")
  expect(statusBar).not.toBeNull()
  expect(
    pane.compareDocumentPosition(statusBar as Node) &
      Node.DOCUMENT_POSITION_FOLLOWING,
  ).toBeTruthy()
  expect(pane.closest("[data-slot=tabs]")).not.toBeNull()

  // The Operation Log can be opened with the pane open (the pane does not close).
  // The pane is not modal, so the status bar and Operation Log are not hidden from assistive
  // technology.
  act(() => operations.emit([operation(1, { status: 200, durationMs: 3 })]))
  const toggle = screen.getByRole("button", { name: "Operation Log" })
  // Moving focus from the pane to the status bar does not close it. jsdom's Tab does not move
  // focus, so move it directly
  // (the path of the focus guards that Tab passes through is verified in sheet.test.tsx).
  // Wait for the opened pane to finish moving focus into itself before moving it.
  await waitFor(() => expect(pane.contains(document.activeElement)).toBe(true))
  act(() => toggle.focus())
  // Send the press from pointer down (it arrives as a press outside the pane).
  fireEvent.pointerDown(toggle)
  fireEvent.mouseDown(toggle)
  fireEvent.pointerUp(toggle)
  fireEvent.mouseUp(toggle)
  fireEvent.click(toggle)
  await act(async () => {})
  expect(screen.getByRole("region", { name: "Operation Log" })).toBeTruthy()
  expect(screen.getByRole("dialog")).toBe(pane)
  expect(document.activeElement).toBe(toggle)
})

it("the Operation Log height and right pane width can be changed with arrow keys and survive reopening", async () => {
  const { api } = fakeApi()
  await openCluster(api)
  // jsdom cannot measure sizes, so fix the current size.
  const sized = (element: HTMLElement, width: number, height: number) =>
    vi
      .spyOn(element, "getBoundingClientRect")
      .mockReturnValue({ width, height } as DOMRect)

  // The Operation Log gets taller when moved up.
  const toggle = screen.getByRole("button", { name: "Operation Log" })
  fireEvent.click(toggle)
  // The size is decided by the frame around the Operation Log.
  const log = screen.getByRole("region", { name: "Operation Log" })
    .parentElement as HTMLElement
  sized(log, 800, 200)
  fireEvent.keyDown(
    screen.getByRole("separator", { name: "Resize Operation Log" }),
    { key: "ArrowUp" },
  )
  expect(log.style.height).toBe("216px")
  fireEvent.click(toggle)
  await waitFor(() =>
    expect(screen.queryByRole("region", { name: "Operation Log" })).toBeNull(),
  )
  fireEvent.click(toggle)
  expect(
    screen.getByRole("region", { name: "Operation Log" }).parentElement?.style
      .height,
  ).toBe("216px")

  // The right pane gets wider when moved left. It does not get narrower than the minimum width.
  fireEvent.click(screen.getByRole("cell", { name: "pods-1" }))
  const pane = await screen.findByRole("dialog")
  sized(pane, 600, 700)
  const handle = screen.getByRole("separator", { name: "Resize pane" })
  fireEvent.keyDown(handle, { key: "ArrowLeft" })
  expect(pane.style.width).toBe("616px")
  sized(pane, 390, 700)
  fireEvent.keyDown(handle, { key: "ArrowRight" })
  expect(pane.style.width).toBe("384px")

  fireEvent.keyDown(pane, { key: "Escape" })
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull())
  fireEvent.click(screen.getByRole("cell", { name: "pods-1" }))
  expect((await screen.findByRole("dialog")).style.width).toBe("384px")
})
