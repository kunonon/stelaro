import { cleanup, fireEvent, render, screen } from "@testing-library/react"
import { afterEach, expect, it, vi } from "vitest"
import { PodTroubleSection } from "@/adapter/in/components/PodTroubleSection"
import type { LastLinesRead } from "@/adapter/in/hooks/useLastLines"
import type { PodTrouble } from "@/domain/pod-trouble"

afterEach(cleanup)

const TROUBLE: PodTrouble = {
  reason: {
    summary: "Running, container app is not ready",
    detail: "",
    source: "container status",
    health: "progressing",
  },
  facts: [],
  node: "",
  containers: [],
  waitingForInit: [],
  warnings: [],
  moreWarnings: 0,
  noReason: false,
}

function show(
  trouble: Partial<PodTrouble>,
  eventsError = "",
  eventsRead = true,
  reads: Record<string, LastLinesRead> = {},
) {
  const onOpenLogs = vi.fn()
  const onOpenEvents = vi.fn()
  const openNode = vi.fn()
  const lastLines = {
    of: (container: string) => reads[container],
    read: vi.fn(),
    hide: vi.fn(),
  }
  // Placed inside the overview panel, which is the focus destination.
  const view = (trouble: Partial<PodTrouble>) => (
    <div role="tabpanel" tabIndex={-1}>
      <PodTroubleSection
        trouble={{ ...TROUBLE, ...trouble }}
        eventsRead={eventsRead}
        eventsError={eventsError}
        openRelated={() => openNode}
        lastLines={lastLines}
        onOpenLogs={onOpenLogs}
        onOpenEvents={onOpenEvents}
      />
    </div>
  )
  const { rerender } = render(view(trouble))
  return {
    onOpenLogs,
    onOpenEvents,
    openNode,
    lastLines,
    update: (trouble: Partial<PodTrouble>) => rerender(view(trouble)),
  }
}

const WARNING = {
  key: "w",
  lastSeen: "5m",
  reason: "Failed",
  container: "app",
  message: "Failed to pull image",
}

it("shows Loading events… until events have been read", () => {
  show({}, "", false)
  expect(screen.getByText("Loading events…")).toBeTruthy()
})

it("shows the reason when events cannot be read, keeping the table read before", () => {
  show({ warnings: [WARNING] }, "events is forbidden")
  expect(screen.getByRole("alert").textContent).toBe(
    "Events could not be read: events is forbidden",
  )
  expect(
    screen.getByRole("cell", { name: "Failed to pull image" }),
  ).toBeTruthy()
  expect(screen.queryByText("Loading events…")).toBeNull()
})

it("says so plainly when there is no reason, without repeating the summary sentence or using the failure color", () => {
  show({
    reason: {
      summary: "Ready is False. No reason was given.",
      detail: "",
      source: "Pod condition",
      health: "progressing",
    },
    noReason: true,
    facts: [
      {
        text: "Ready is False. No reason was given.",
        message: "",
        source: "Pod condition",
        unexplained: true,
      },
    ],
    node: "n1",
  })
  expect(screen.getByText("No reason was reported")).toBeTruthy()
  expect(screen.getAllByText(/No reason was given/)).toHaveLength(1)
  expect(screen.getAllByText("from Pod condition")).toHaveLength(1)
  expect(screen.getByRole("button", { name: "Open Node/n1" })).toBeTruthy()
  expect(document.querySelector(".text-destructive")).toBeNull()
  expect(document.querySelector('[data-tone="failing"]')).toBeNull()
})

it("combines a fact identical to the summary into one line with a failure-colored dot and source, with the text below", () => {
  show({
    reason: {
      summary: "Evicted",
      detail: "low on memory",
      source: "Pod status",
      health: "failing",
    },
    facts: [
      {
        text: "Evicted",
        message: "low on memory",
        source: "Pod status",
        unexplained: false,
      },
      {
        text: "Ready is False (Other)",
        message: "other message",
        source: "Pod condition",
        unexplained: false,
      },
    ],
  })
  expect(screen.getAllByText(/Evicted/)).toHaveLength(1)
  expect(screen.getAllByText("from Pod status")).toHaveLength(1)
  expect(screen.getAllByText("low on memory")).toHaveLength(1)
  expect(screen.getByText(/Ready is False \(Other\)/)).toBeTruthy()
  expect(screen.getByText("other message")).toBeTruthy()
  expect(document.querySelectorAll('[data-tone="failing"]')).toHaveLength(1)
})

it("moves focus that was inside to the panel when the Warnings table or Node link is removed while the section remains", () => {
  const { update } = show({ warnings: [WARNING], node: "n1" })
  const panel = screen.getByRole("tabpanel")
  const table = screen.getByRole("region", { name: "Warnings" })
  table.focus()
  expect(document.activeElement).toBe(table)
  update({ node: "n1" })
  expect(document.activeElement).toBe(panel)

  const node = screen.getByRole("button", { name: "Open Node/n1" })
  node.focus()
  expect(document.activeElement).toBe(node)
  update({})
  expect(document.activeElement).toBe(panel)
})

it("lists the full container reason, finished runs, and probe settings with sources, and places Open logs on containers that are running or have finished runs", () => {
  const base = {
    role: "container" as const,
    message: "",
    running: false,
    startedAt: "",
    run: null,
    lastRun: null,
    probes: [],
  }
  const run = {
    exit: "Exit code 1 (Error)",
    times: { startedAt: "", finishedAt: "" },
    message: "cannot open\ndatabase",
  }
  const { onOpenLogs } = show({
    containers: [
      {
        ...base,
        name: "setup",
        role: "init",
        state: "Terminated",
        health: "failing",
        run,
      },
      {
        ...base,
        name: "app",
        state: "Waiting (CrashLoopBackOff)",
        health: "failing",
        message: "back-off 5m0s",
        lastRun: run,
        probes: [{ label: "Liveness probe", settings: "periodSeconds 5" }],
      },
      {
        ...base,
        name: "slow",
        state: "Running, not ready",
        health: "progressing",
        running: true,
      },
      {
        ...base,
        name: "again",
        state: "Running, not ready",
        health: "progressing",
        running: true,
        lastRun: run,
      },
      {
        ...base,
        name: "pulling",
        state: "Waiting (ImagePullBackOff)",
        health: "failing",
      },
    ],
    waitingForInit: ["proxy", "web"],
  })
  const items = screen.getAllByRole("listitem").map((item) => item.textContent)
  expect(items).toEqual([
    "setup (init)Terminatedfrom container statusOpen logsShow last linesEndedExit code 1 (Error)cannot open\ndatabase",
    "appWaiting (CrashLoopBackOff)from container statusOpen logsShow last linesMessageback-off 5m0sLast exitExit code 1 (Error)cannot open\ndatabaseLiveness probeperiodSeconds 5from Pod spec",
    "slowRunning, not readyfrom container statusOpen logs",
    "againRunning, not readyfrom container statusOpen logsOpen previous run logsShow last linesLast exitExit code 1 (Error)cannot open\ndatabase",
    "pullingWaiting (ImagePullBackOff)from container status",
  ])
  expect(
    screen.getByText(/Waiting for init containers: proxy, web/),
  ).toBeTruthy()
  // Use the failure color only on the state of the failing container.
  expect(
    [...document.querySelectorAll(".text-destructive")].map(
      (state) => state.textContent,
    ),
  ).toEqual([
    "Terminated",
    "Waiting (CrashLoopBackOff)",
    "Waiting (ImagePullBackOff)",
  ])
  fireEvent.click(screen.getByRole("button", { name: "Open logs of setup" }))
  fireEvent.click(screen.getByRole("button", { name: "Open logs of app" }))
  fireEvent.click(screen.getByRole("button", { name: "Open logs of slow" }))
  fireEvent.click(screen.getByRole("button", { name: "Open logs of again" }))
  fireEvent.click(
    screen.getByRole("button", {
      name: "Open logs of the previous run of again",
    }),
  )
  // A running container opens the current run.
  expect(onOpenLogs.mock.calls).toEqual([
    ["setup", false],
    ["app", true],
    ["slow", false],
    ["again", false],
    ["again", true],
  ])
  // A container that has never run has no log to open.
  expect(
    screen.queryByRole("button", { name: "Open logs of pulling" }),
  ).toBeNull()
})

it("shows Warnings with the age at read time, and turns the overflow into a button to the Events tab", () => {
  const { onOpenEvents } = show({ warnings: [WARNING], moreWarnings: 3 })
  expect(
    screen.getAllByRole("columnheader").map((head) => head.textContent),
  ).toEqual(["Last seen (when read)", "Reason", "Container", "Message"])
  expect(screen.getAllByRole("cell").map((cell) => cell.textContent)).toEqual([
    "5m",
    "Failed",
    "app",
    "Failed to pull image",
  ])
  fireEvent.click(screen.getByRole("button", { name: "3 more in Events" }))
  expect(onOpenEvents).toHaveBeenCalledOnce()
})

const RUN = {
  exit: "Exit code 1 (Error)",
  times: {
    startedAt: "2026-12-22T10:03:00Z",
    finishedAt: "2026-12-22T10:03:12Z",
  },
  message: "",
}
const CONTAINER = {
  name: "app",
  role: "container" as const,
  state: "Waiting (CrashLoopBackOff)",
  health: "failing" as const,
  message: "",
  running: false,
  startedAt: "",
  run: null,
  lastRun: RUN,
  probes: [],
}
const lineAt = (time: string) => ({ time, text: "panic: no database" })

it("places Show last lines only on containers with a finished run, requesting the current run if finished now and the previous run otherwise", () => {
  const { lastLines } = show({
    containers: [
      CONTAINER,
      { ...CONTAINER, name: "ended", run: RUN, lastRun: null },
      { ...CONTAINER, name: "pulling", lastRun: null },
    ],
  })
  // Opening alone does not read.
  expect(lastLines.read).not.toHaveBeenCalled()
  for (const button of screen.getAllByRole("button", {
    name: /^Show last lines of/,
  }))
    fireEvent.click(button)
  expect(lastLines.read.mock.calls).toEqual([
    ["app", true],
    ["ended", false],
  ])
})

it("disables it and shows waiting while reading the tail, and keeps the reason and the same button when it cannot be read", () => {
  const { lastLines } = show({ containers: [CONTAINER] }, "", true, {
    app: { state: "reading" },
  })
  const button = screen.getByRole("button", { name: "Show last lines of app" })
  expect(button.getAttribute("aria-disabled")).toBe("true")
  fireEvent.click(button)
  expect(lastLines.read).not.toHaveBeenCalled()
  expect(screen.getByText("Reading the last lines…")).toBeTruthy()
  cleanup()

  const failed = show({ containers: [CONTAINER] }, "", true, {
    app: { state: "failed", reason: "previous terminated container not found" },
  })
  expect(screen.getByRole("alert").textContent).toBe(
    "Could not read the last lines: previous terminated container not found",
  )
  fireEvent.click(
    screen.getByRole("button", { name: "Show last lines of app" }),
  )
  expect(failed.lastLines.read).toHaveBeenCalledTimes(1)
})

it("shows the read lines, says so if they are from a run after the one shown above, and can be closed", () => {
  const { lastLines } = show({ containers: [CONTAINER] }, "", true, {
    app: { state: "read", lines: [lineAt("2026-12-22T10:03:05Z")] },
  })
  expect(
    screen.getByText("Last 1 log line of the run that ended."),
  ).toBeTruthy()
  expect(
    screen.getByRole("region", { name: "Last log lines of app" }).textContent,
  ).toContain("panic: no database")
  fireEvent.click(
    screen.getByRole("button", { name: "Hide last lines of app" }),
  )
  expect(lastLines.hide).toHaveBeenCalledWith("app")
  cleanup()

  show({ containers: [CONTAINER] }, "", true, {
    app: { state: "read", lines: [lineAt("2026-12-22T10:09:05Z")] },
  })
  expect(screen.getByText(/from a later run than the one above/)).toBeTruthy()
  cleanup()

  // Do not say that the absence of lines means nothing was written.
  show({ containers: [CONTAINER] }, "", true, {
    app: { state: "read", lines: [] },
  })
  expect(
    screen.getByText("No log lines were returned for the run that ended."),
  ).toBeTruthy()
})

it("shows the end when the read lines do not fit the frame", () => {
  vi.spyOn(Element.prototype, "scrollHeight", "get").mockReturnValue(500)
  show({ containers: [CONTAINER] }, "", true, {
    app: { state: "read", lines: [lineAt("2026-12-22T10:03:05Z")] },
  })
  expect(
    screen.getByRole("region", { name: "Last log lines of app" }).scrollTop,
  ).toBe(500)
  vi.restoreAllMocks()
})
