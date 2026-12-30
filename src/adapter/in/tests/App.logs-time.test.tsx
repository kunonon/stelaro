import {
  act,
  cleanup,
  fireEvent,
  screen,
  waitFor,
} from "@testing-library/react"
import { afterEach, expect, it, vi } from "vitest"
import {
  fakeApi,
  fakeSettings,
  openCluster,
} from "@/adapter/in/tests/fake-cluster-api"
import { fakeDesktopApi } from "@/adapter/in/tests/fake-desktop-api"
import type { ResourceTable } from "@/domain/resource"
import type { LogEvent, LogTarget, ReadOutcome } from "@/port/cluster-api"

vi.mock("@/adapter/in/ui/terminal", () => import("@/adapter/in/tests/fake-ui"))
vi.mock(
  "@/adapter/in/ui/code-editor",
  () => import("@/adapter/in/tests/fake-ui"),
)

afterEach(cleanup)

const at = (second: number) =>
  `2026-12-06T10:00:${String(second).padStart(2, "0")}.000000000Z`

const podRow = (name: string, previousContainers: string[] = []) => ({
  key: `${name}-uid`,
  name,
  namespace: "shop",
  cells: ["Running", "1/1"],
  previousContainers,
  object: {
    metadata: { ownerReferences: [] },
    spec: { containers: [{ name: "app" }, { name: "proxy" }] },
    status: { phase: "Running" },
  },
})
const tableOf = (
  rows: ResourceTable["rows"],
  columns = ["Status", "Ready"],
): ResourceTable => ({ columns, rows, truncated: false })

const eventRow = (key: string, pod: string, second: number) => ({
  key,
  name: key,
  namespace: "shop",
  cells: ["Warning"],
  object: {
    involvedObject: { uid: `${pod}-uid` },
    reason: "BackOff",
    message: `Back-off ${pod}`,
    lastTimestamp: at(second).replace(".000000000", ""),
  },
})

// Opens the StatefulSet web and shows Logs.
async function openLogs(
  events: () => ReadOutcome<{ table: ResourceTable }> = () => ({
    kind: "read",
    readAt: 0,
    table: tableOf([], ["Type"]),
  }),
) {
  const fake = fakeApi()
  const state = { pods: [podRow("web-0"), podRow("web-1", ["app"])] }
  const eventReads: unknown[] = []
  const baseList = fake.api.listResources
  fake.api.listResources = async (connectionId, kind, field, label, ...rest) =>
    kind.kind === "Pod" && label
      ? tableOf(state.pods)
      : baseList(connectionId, kind, field, label, ...rest)
  const baseGet = fake.api.getResource
  fake.api.getResource = async (connectionId, target) => ({
    ...((await baseGet(connectionId, target)) as object),
    spec: {
      replicas: 2,
      selector: { matchLabels: { app: "web" } },
      template: { spec: { containers: [{ name: "app" }, { name: "proxy" }] } },
    },
    status: { replicas: 2 },
  })
  fake.api.readObjects = async (_connectionId, kind, { ...options }) => {
    if (kind.kind !== "Event" || !options.fieldSelector?.endsWith("kind=Pod"))
      return { kind: "read", readAt: 0, table: tableOf([]) }
    eventReads.push(options)
    return events()
  }
  const { desktop, picked } = fakeDesktopApi()
  picked.folder = "/dl"
  const settings = fakeSettings()
  await openCluster(fake.api, settings.store, desktop)
  fireEvent.click(screen.getByRole("button", { name: "StatefulSets" }))
  fireEvent.click(await screen.findByRole("cell", { name: "statefulsets-1" }))
  fireEvent.click(await screen.findByRole("tab", { name: "Logs" }))
  await waitFor(() => expect(fake.startedLogs.length).toBeGreaterThan(0))
  return { ...fake, state, eventReads, saved: settings.saved }
}

const choose = (name: string, value: string) =>
  fireEvent.change(screen.getByRole("combobox", { name }), {
    target: { value },
  })
const logText = () => screen.getByRole("log").textContent
const isFrom = ({ read }: LogTarget) => read.kind === "from"

const answer = (emit: ((event: LogEvent) => void) | undefined, text: string) =>
  act(async () => {
    emit?.({ kind: "reading", run: "r" })
    emit?.({ kind: "lines", lines: [{ time: at(5), text }] })
    emit?.({ kind: "end", error: null })
  })
const read = async (start: string) => {
  fireEvent.change(screen.getByRole("textbox", { name: /^Start/ }), {
    target: { value: start },
  })
  await act(async () => {
    fireEvent.click(screen.getByRole("button", { name: "Read" }))
  })
}

it("From a time stops following and Read reads all Pods from the time; read lines stay when switching tabs", async () => {
  const { logTargets, stoppedLogs, logs, startedLogs } = await openLogs()
  choose("Log range", "from")
  await waitFor(() => expect(stoppedLogs).toEqual(["web-0", "web-1"]))
  const before = startedLogs.length
  await read("2026-12-06T10:00:00Z")
  expect(logTargets.slice(before)).toMatchObject([
    {
      pod: "web-0",
      uid: "web-0-uid",
      container: "app",
      read: { kind: "from", time: at(0), limit: 2500, resume: null },
    },
    { pod: "web-1", read: { kind: "from" } },
  ])
  await answer(logs.byPod.get("web-0"), "zero")
  await answer(logs.byPod.get("web-1"), "one")
  await waitFor(() => expect(logText()).toContain("zero"))
  expect(logText()).toContain("one")
  expect(screen.getByText(/^Lines from .* to the end, as of /)).toBeTruthy()

  const count = startedLogs.length
  fireEvent.click(screen.getByRole("tab", { name: "Overview" }))
  fireEvent.click(screen.getByRole("tab", { name: "Logs" }))
  expect(logText()).toContain("zero")
  expect(startedLogs).toHaveLength(count)

  // Choosing the target again re-reads from the same time.
  choose("Container", "proxy")
  await waitFor(() =>
    expect(logTargets.slice(count).filter(isFrom)).toMatchObject([
      { pod: "web-0", container: "proxy", read: { time: at(0) } },
      { pod: "web-1", container: "proxy", read: { time: at(0) } },
    ]),
  )
  // Going back to Latest returns to following.
  choose("Log range", "latest")
  await waitFor(() =>
    expect(logTargets[logTargets.length - 1].read).toEqual({ kind: "follow" }),
  )
  expect(screen.queryByText(/^Lines from /)).toBeNull()
})

it("while on, Pod events reads the namespace list once and interleaves followed Pods' events by time, not saved", async () => {
  const { logs, eventReads, saved } = await openLogs(() => ({
    kind: "read",
    readAt: 0,
    table: tableOf(
      [
        eventRow("e1", "web-0", 3),
        eventRow("e2", "unrelated", 4),
        eventRow("e3", "web-1", 9),
      ],
      ["Type"],
    ),
  }))
  expect(eventReads).toHaveLength(0)
  fireEvent.click(screen.getByRole("button", { name: "Display" }))
  fireEvent.click(await screen.findByRole("checkbox", { name: "Pod events" }))
  await waitFor(() => expect(logText()).toContain("Back-off web-0"))
  // No lines have arrived yet, so it is unknown how far back the logs go.
  const expired = /^The cluster keeps events for a limited time only/
  expect(screen.queryByText(expired)).toBeNull()
  expect(eventReads).toMatchObject([
    { namespace: "shop", fieldSelector: "involvedObject.kind=Pod" },
  ])
  act(() =>
    logs.byPod.get("web-0")?.({
      kind: "lines",
      lines: [{ time: at(5), text: "between" }],
    }),
  )
  await waitFor(() => expect(logText()).toContain("between"))
  // The arrived lines are older than 1 hour.
  expect(await screen.findByText(expired)).toBeTruthy()
  const text = logText() ?? ""
  expect(text.indexOf("Back-off web-0")).toBeLessThan(text.indexOf("between"))
  expect(text.indexOf("between")).toBeLessThan(text.indexOf("Back-off web-1"))
  expect(text).not.toContain("unrelated")
  fireEvent.click(screen.getByRole("checkbox", { name: "Pod events" }))
  await waitFor(() => expect(logText()).not.toContain("Back-off"))
  // Changing the display choices saved together does not write the event choice.
  fireEvent.click(screen.getByRole("checkbox", { name: "Pod events" }))
  fireEvent.click(screen.getByRole("checkbox", { name: "Wrap lines" }))
  await waitFor(() => expect(saved.length).toBeGreaterThan(0))
  expect(JSON.stringify(saved)).not.toContain("events")
})

it("without permission to read events, shows the reason, keeps following and does not resend until Refresh", async () => {
  const { logs, eventReads, stoppedLogs } = await openLogs(() => ({
    kind: "refused",
    code: 403,
    error: "events is forbidden",
    retryable: false,
  }))
  fireEvent.click(screen.getByRole("button", { name: "Display" }))
  fireEvent.click(await screen.findByRole("checkbox", { name: "Pod events" }))
  await screen.findByText("Could not read the pod events: events is forbidden")
  expect(stoppedLogs).toHaveLength(0)
  act(() =>
    logs.byPod.get("web-0")?.({
      kind: "lines",
      lines: [{ time: at(5), text: "still here" }],
    }),
  )
  await waitFor(() => expect(logText()).toContain("still here"))
  fireEvent.click(screen.getByRole("checkbox", { name: "Pod events" }))
  fireEvent.click(screen.getByRole("checkbox", { name: "Pod events" }))
  await screen.findByText(/^Could not read the pod events/)
  expect(eventReads).toHaveLength(1)
})

const save = async () => {
  fireEvent.click(screen.getByRole("button", { name: "More log actions" }))
  await act(async () => {
    fireEvent.click(
      await screen.findByRole("menuitem", { name: /^Save to file…/ }),
    )
  })
}

it("Save to file requests all targets without the follow limit, and for Previous run only those with one", async () => {
  const { transfers, state } = await openLogs()
  await save()
  expect(transfers.saves).toMatchObject([
    {
      previous: false,
      sources: [
        { pod: "web-0", uid: "web-0-uid", file: "web-0_app.log" },
        { pod: "web-1", label: "web-1 app" },
      ],
    },
  ])
  expect(transfers.saves[0].name).toMatch(/^statefulsets-1-logs-\d{8}-\d{6}$/)
  act(() =>
    transfers.emit({
      kind: "end",
      error: null,
      path: "/dl/x",
      warning: "web-1 app: Forbidden",
    }),
  )
  expect(await screen.findByText(/Saved 1 log file to \/dl\/x\./)).toBeTruthy()

  choose("Log range", "previous")
  await save()
  expect(transfers.saves[1]).toMatchObject({
    previous: true,
    sources: [{ pod: "web-1", container: "app", label: "" }],
  })
  expect(transfers.saves[1].name).toMatch(
    /^web-1_app_previous-\d{8}-\d{6}\.log$/,
  )
  // While writing out, ask before closing.
  fireEvent.click(screen.getByRole("button", { name: "Close" }))
  expect(
    await screen.findByText("Close the pane and cancel the file transfer?"),
  ).toBeTruthy()
  expect(state.pods).toHaveLength(2)
})
