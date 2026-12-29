import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  within,
} from "@testing-library/react"
import { useState } from "react"
import { afterEach, beforeEach, expect, it, vi } from "vitest"
import { LogView, type LogViewProps } from "@/adapter/in/components/LogView"
import { NO_LOG_SEARCH } from "@/adapter/in/components/log-view-options"
import { readingOf } from "@/adapter/in/components/tests/log-reading"
import type { KeyedLogLine } from "@/adapter/in/hooks/log-follow"
import type { LogRange } from "@/adapter/in/hooks/useLogRange"
import type { LogSave } from "@/adapter/in/hooks/useLogSave"
import type { LogSource } from "@/domain/log-sources"
import { DEFAULT_SETTINGS } from "@/domain/settings"
import { logSource } from "@/domain/tests/log-source"

const DEFAULT_OPTIONS = {
  ...DEFAULT_SETTINGS.logView,
  autoScroll: true,
  events: false,
}

const NOW = Date.parse("2026-12-23T12:03:41Z")

const box = () => screen.getByRole("log")
// Line elements only. Excludes the trailing Read next.
const rowTexts = () =>
  [...(box().firstElementChild?.children ?? [])].map((row) => row.textContent)
const isRow = (element: HTMLElement) =>
  element.parentElement?.parentElement?.getAttribute("role") === "log" &&
  element.parentElement === box().firstElementChild

// jsdom does not compute layout, so answer that a line is 10px and the frame is 100px.
beforeEach(() => {
  vi.stubEnv("TZ", "UTC")
  vi.useFakeTimers({ toFake: ["Date"], now: NOW })
  vi.spyOn(HTMLElement.prototype, "offsetTop", "get").mockImplementation(
    function (this: HTMLElement) {
      const parent = this.parentElement
      if (!parent || !isRow(this)) return 0
      const gap = Number.parseFloat(parent.style.paddingTop) || 0
      return [...parent.children].indexOf(this) * 10 + gap
    },
  )
  vi.spyOn(HTMLElement.prototype, "offsetHeight", "get").mockReturnValue(10)
  vi.spyOn(HTMLElement.prototype, "clientHeight", "get").mockReturnValue(100)
  vi.spyOn(HTMLElement.prototype, "scrollHeight", "get").mockImplementation(
    () => rowTexts().length * 10,
  )
})
afterEach(() => {
  cleanup()
  vi.useRealTimers()
  vi.restoreAllMocks()
  vi.unstubAllEnvs()
})

const at = (second: number) =>
  `2026-12-23T10:${String(30 + Math.floor(second / 60)).padStart(2, "0")}:${String(second % 60).padStart(2, "0")}.000000000Z`
const line = (key: number, text = `line ${key}`, pod = "web-1") => ({
  source: logSource(pod),
  time: at(key),
  text,
  key,
})
const linesFrom = (from: number, count: number) =>
  Array.from({ length: count }, (_, n) => line(from + n))

const rangeOf = (overrides: Partial<LogRange> = {}): LogRange => ({
  start: at(0),
  end: null,
  readAt: NOW,
  reading: null,
  lines: overrides.lines ?? [],
  sources: [logSource("web-1")],
  error: "",
  stalled: false,
  left: [],
  oldest: [],
  gaps: [],
  empty: false,
  dropped: false,
  ...overrides,
})

const FROM = readingOf({ value: "from" })

function Harness(props: Partial<LogViewProps>) {
  const [search, setSearch] = useState(NO_LOG_SEARCH)
  const [options, setOptions] = useState(DEFAULT_OPTIONS)
  return (
    <LogView
      podChoice={null}
      containers={["app"]}
      container="app"
      reading={readingOf()}
      lines={[]}
      status="streaming"
      error=""
      reconnecting=""
      waiting=""
      dropped={false}
      options={options}
      search={search}
      onSearchChange={setSearch}
      onContainerChange={() => {}}
      onOptionsChange={(next) => setOptions(next)}
      onRetry={() => {}}
      {...props}
    />
  )
}

const showRange = (
  range: LogRange | null,
  props: Partial<LogViewProps> = {},
) => (
  <Harness
    reading={FROM}
    range={range}
    lines={range?.lines ?? []}
    status={range ? (range.reading ? "streaming" : "ended") : "idle"}
    session="from"
    {...props}
  />
)

it("asks to read from the time when a time is entered in From a time and Read is pressed, and shows the reason for unreadable text", () => {
  const onRead = vi.fn()
  render(showRange(null, { reading: readingOf({ value: "from", onRead }) }))
  expect(box().textContent).toBe("Enter a start time, then select Read")
  const input = screen.getByRole("textbox", { name: "Start" })
  fireEvent.change(input, { target: { value: "later" } })
  fireEvent.click(screen.getByRole("button", { name: "Read" }))
  expect(onRead).not.toHaveBeenCalled()
  expect(screen.getByRole("alert").textContent).toMatch(/^Enter a time such as/)
  expect(input.getAttribute("aria-invalid")).toBe("true")
  fireEvent.change(input, { target: { value: "10:30" } })
  expect(screen.queryByRole("alert")).toBeNull()
  fireEvent.click(screen.getByRole("button", { name: "Read" }))
  expect(onRead).toHaveBeenCalledWith("2026-12-23T10:30:00.000Z")
})

it("shows the read range on the notice line and Read next at the end of the lines, neither in other reading modes", () => {
  const onReadNext = vi.fn()
  const lines = linesFrom(0, 3)
  const { rerender } = render(
    showRange(rangeOf({ lines, end: at(72) }), { onReadNext }),
  )
  expect(screen.getByText("Lines from 10:30:00 to 10:31:12.")).toBeTruthy()
  const next = within(box()).getByRole("button", { name: "Read next" })
  expect(box().lastElementChild?.contains(next)).toBe(true)
  fireEvent.click(next)
  expect(onReadNext).toHaveBeenCalledTimes(1)
  // It does not scroll to the end, so the toggle cannot be pressed either. Do not show it as on,
  // and give the reason.
  const scroll = screen.getByRole("button", { name: "Auto-scroll" })
  expect(scroll.getAttribute("aria-disabled")).toBe("true")
  expect(scroll.getAttribute("aria-pressed")).toBe("false")
  expect(scroll.title).toBe("Logs read from a time do not follow new lines")

  // While reading the continuation, show that it is reading, and do not send again.
  rerender(showRange(rangeOf({ lines, reading: "next" }), { onReadNext }))
  expect(screen.getByText("Reading the next lines…")).toBeTruthy()
  fireEvent.click(screen.getByRole("button", { name: "Read next" }))
  expect(onReadNext).toHaveBeenCalledTimes(1)

  rerender(showRange(rangeOf({ lines, empty: true }), { onReadNext }))
  expect(
    screen.getByText("Lines from 10:30:00 to the end, as of 12:03:41."),
  ).toBeTruthy()
  expect(screen.getByText("No newer lines as of 12:03:41")).toBeTruthy()

  rerender(<Harness lines={lines} session="latest" />)
  expect(screen.queryByRole("button", { name: "Read next" })).toBeNull()
})

it("reports only the time when the oldest line is after the requested one, and after discarding starts from the remaining lines, reporting a gap if something is left unread", () => {
  const { rerender } = render(
    showRange(
      rangeOf({
        lines: linesFrom(260, 2),
        oldest: [{ name: "web-1", time: at(260) }],
      }),
    ),
  )
  // The range also starts from the remaining lines.
  expect(
    screen.getByText(
      "Lines from 10:34:20 to the end, as of 12:03:41. The oldest available line is 10:34:20.",
    ),
  ).toBeTruthy()
  rerender(
    showRange(
      rangeOf({
        lines: linesFrom(70, 2),
        end: at(80),
        dropped: true,
        sources: [logSource("web-1"), logSource("web-2")],
        gaps: ["web-2"],
      }),
    ),
  )
  expect(screen.getByText("Lines from 10:31:10 to 10:31:20.")).toBeTruthy()
  expect(
    screen.getByText(
      "Some lines after the earlier read could not be read from web-2.",
    ),
  ).toBeTruthy()
  rerender(showRange(rangeOf()))
  expect(
    screen.getByText("No lines from 10:30:00 to the end, as of 12:03:41."),
  ).toBeTruthy()
})

it("shows only the reason when nothing could be read, saying neither that there are no lines nor that there is more", () => {
  render(
    showRange(rangeOf({ readAt: null, error: "Forbidden" }), {
      error: "Forbidden",
    }),
  )
  expect(screen.getByRole("alert").textContent).toBe("Forbidden")
  expect(box().textContent).toBe("")
  expect(screen.queryByText(/^(No )?[Ll]ines from/)).toBeNull()
  expect(screen.queryByRole("button", { name: "Read next" })).toBeNull()
  expect(screen.getByRole("button", { name: "Retry" })).toBeTruthy()
})

it("keeps the range read so far when the continuation cannot be read, and shows that it can be re-read from the same position", () => {
  render(
    showRange(
      rangeOf({
        lines: linesFrom(0, 3),
        end: at(2),
        error: "reset",
        stalled: true,
        sources: [logSource("web-1"), logSource("web-2")],
        left: [{ name: "web-2", error: "gone" }],
      }),
      { error: "reset" },
    ),
  )
  expect(
    screen.getByText(
      "Lines from 10:30:00 to 10:30:02. Some lines of web-2 are missing because they could not be read.",
    ),
  ).toBeTruthy()
  expect(screen.queryByText(/No newer lines/)).toBeNull()
  expect(screen.getByRole("button", { name: "Retry" }).title).toBe(
    "Read again from where the logs stopped",
  )
  expect(screen.getByRole("button", { name: "Read next" })).toBeTruthy()
})

it("shows lines read from a time from the start, and keeps the reading position when more is added or old lines are discarded", () => {
  const { rerender } = render(
    <Harness lines={linesFrom(500, 30)} session="a" />,
  )
  const element = box()
  rerender(showRange(rangeOf({ reading: "first", readAt: null })))
  rerender(showRange(rangeOf({ lines: linesFrom(0, 30), end: at(29) })))
  expect(element.scrollTop).toBe(0)
  element.scrollTop = 150
  fireEvent.scroll(element)
  rerender(showRange(rangeOf({ lines: linesFrom(0, 60), end: at(59) })))
  expect(element.scrollTop).toBe(150)
  // The first 10 lines were discarded. Line 15 stays at the top.
  rerender(
    showRange(
      rangeOf({ lines: linesFrom(10, 60), end: at(69), dropped: true }),
    ),
  )
  const top = [...(box().firstElementChild?.children ?? [])].find(
    (row) => row.textContent === "line 15",
  ) as HTMLElement
  expect(top.offsetTop - element.scrollTop).toBe(0)
})

const event = (
  key: number,
  second: number,
  overrides: Partial<Extract<KeyedLogLine["divider"], { kind: "event" }>> = {},
): KeyedLogLine => ({
  source: { ...logSource("web-1"), container: "" },
  time: at(second),
  text: "",
  key,
  divider: {
    kind: "event",
    type: "Warning",
    reason: "BackOff",
    message: "Back-off restarting failed container",
    count: 1,
    ...overrides,
  },
})
const NAMES = { label: "Pod names", of: ({ pod }: LogSource) => pod }

it("shows an event as one line saying which Pod it is about even with names off, excluding it from search and counts", () => {
  vi.setSystemTime(NOW)
  render(
    <Harness
      lines={[line(1), event(-1, 2, { count: 12 }), line(3)]}
      names={NAMES}
      search={{ text: "line", onlyMatching: true }}
    />,
  )
  expect(rowTexts()).toEqual([
    "[web-1] line 1",
    "── Warning BackOff (x12) for web-1, last at 2026-12-23 10:30:02.000 +00:00 · Back-off restarting failed container ──",
    "[web-1] line 3",
  ])
  expect(screen.getByText(/2 matches/).textContent).toContain(
    "2\u00a0lines\u00a0searched",
  )
  // It is not a restart, so no previous or next buttons are shown.
  expect(screen.queryByRole("button", { name: "Next restart" })).toBeNull()
})

it("does not move the reading position when an event recurs and its line moves to the end while reading back", () => {
  const logs = linesFrom(0, 40)
  const props = { options: { ...DEFAULT_OPTIONS, separators: true } }
  const { rerender } = render(
    <Harness
      {...props}
      lines={[...logs.slice(0, 10), event(-1, 9), ...logs.slice(10)]}
    />,
  )
  const element = box()
  element.scrollTop = 100
  fireEvent.scroll(element)
  // The top is the event on the 10th line. When the count increases and it moves to the end, the
  // next line becomes the anchor instead.
  act(() => {
    rerender(
      <Harness {...props} lines={[...logs, event(-2, 39, { count: 2 })]} />,
    )
  })
  const next = [...(box().firstElementChild?.children ?? [])].find(
    (row) => row.textContent === "line 10",
  ) as HTMLElement
  expect(Math.abs(next.offsetTop - element.scrollTop)).toBeLessThanOrEqual(10)
  expect(element.scrollTop).toBeLessThan(150)
})

it("does not keep the earlier selection or held lines when the target changes with events remaining", () => {
  const { rerender } = render(
    <Harness lines={[line(1), event(-1, 2)]} session="a" />,
  )
  fireEvent.keyDown(box(), { key: "ArrowDown", shiftKey: true })
  expect(screen.getByRole("button", { name: "Clear" })).toBeTruthy()
  rerender(<Harness lines={[event(-1, 2), line(5)]} session="b" />)
  expect(screen.queryByRole("button", { name: "Clear" })).toBeNull()
  expect(box().textContent).toContain("line 5")
})

const PATTERNED = [
  line(1, "took 1234 ms"),
  line(2, "took 5678 ms"),
  line(3, "GET / 200"),
  line(4, "GET / 500", "web-2"),
  line(5, "took 9999 ms", "web-2"),
]

it("shows counts and ranges per shape in Patterns, sortable ascending, filters to a shape when pressed, and returns with ×", () => {
  render(<Harness lines={PATTERNED} names={NAMES} />)
  fireEvent.click(screen.getByRole("button", { name: "Patterns" }))
  const panel = screen.getByRole("region", { name: "Patterns" })
  expect(
    within(panel)
      .getAllByRole("listitem")
      .map((item) => item.textContent),
  ).toEqual([
    "web-1: 3 lines, 10:30:01 to 10:30:03",
    "web-2: 2 lines, 10:30:04 to 10:30:05",
  ])
  const rows = () =>
    within(panel)
      .getAllByRole("row")
      .slice(1)
      .map((row) =>
        [...row.querySelectorAll("td")].map((cell) => cell.textContent),
      )
  expect(rows()).toEqual([
    ["3", "took <number> ms", "2", "10:30:01", "10:30:05"],
    ["1", "GET / 200", "1", "10:30:03", "10:30:03"],
    ["1", "GET / 500", "1", "10:30:04", "10:30:04"],
  ])
  const count = within(panel).getByRole("button", { name: "Count" })
  fireEvent.click(count)
  if (rows()[0][0] !== "1") fireEvent.click(count)
  expect(rows().map(([value]) => value)).toEqual(["1", "1", "3"])

  fireEvent.click(
    within(panel).getByRole("button", { name: "took <number> ms" }),
  )
  expect(screen.queryByRole("region", { name: "Patterns" })).toBeNull()
  expect(rowTexts()).toEqual([
    "[web-1] took 1234 ms",
    "[web-1] took 5678 ms",
    "[web-2] took 9999 ms",
  ])
  expect(document.activeElement).toBe(box())
  const clear = screen.getByRole("button", {
    name: "Clear the pattern filter: took <number> ms",
  })
  clear.focus()
  fireEvent.click(clear)
  expect(rowTexts()).toHaveLength(5)
  expect(document.activeElement).toBe(box())
})

it("recounts the table with the unfiltered lines while filtering by shape, returns with Lines, and states the filtering when copying and on the bars", async () => {
  const onCopy = vi.fn(async (_text: string) => {})
  render(<Harness lines={PATTERNED} onCopy={onCopy} />)
  const button = (name: string) => screen.getByRole("button", { name })
  fireEvent.click(button("Patterns"))
  fireEvent.click(button("took <number> ms"))
  expect(rowTexts()).toHaveLength(3)
  expect(screen.queryByLabelText("Lines over time")).toBeNull()
  expect(screen.getByLabelText("Matching lines over time")).toBeTruthy()

  fireEvent.keyDown(box(), { key: "ArrowDown", shiftKey: true })
  fireEvent.click(button("More log actions"))
  await act(async () => {
    fireEvent.click(
      await screen.findByRole("menuitem", { name: /^Copy with source/ }),
    )
  })
  expect(onCopy.mock.calls[0][0]).toContain(
    "Filter: only lines of the pattern took <number> ms",
  )

  fireEvent.click(button("Patterns"))
  expect(screen.getByText(/^Counted 5 lines from 2 pods\./)).toBeTruthy()
  expect(button("Lines").getAttribute("aria-pressed")).toBe("false")
  fireEvent.click(button("Lines"))
  expect(screen.queryByRole("region", { name: "Patterns" })).toBeNull()
  expect(rowTexts()).toHaveLength(3)
})

it("does not reorder with arriving lines while the table is hovered or entered by keyboard", () => {
  const { rerender } = render(<Harness lines={PATTERNED} />)
  fireEvent.click(screen.getByRole("button", { name: "Patterns" }))
  const panel = screen.getByRole("region", { name: "Patterns" })
  const table = within(panel).getByRole("table")
  fireEvent.mouseEnter(table.closest('[aria-label="Patterns"] > div') ?? table)
  rerender(<Harness lines={[...PATTERNED, line(6, "new")]} />)
  expect(within(panel).queryByText("new")).toBeNull()
  fireEvent.mouseLeave(table.closest('[aria-label="Patterns"] > div') ?? table)
  expect(within(panel).getByText("new")).toBeTruthy()

  const picked = within(panel).getByRole("button", { name: "GET / 200" })
  picked.focus()
  fireEvent.focusIn(picked)
  rerender(<Harness lines={[...PATTERNED, line(6, "new"), line(7, "later")]} />)
  expect(within(panel).queryByText("later")).toBeNull()
  // Keep it stopped while moving within the same table and when the mouse leaves.
  fireEvent.focusOut(picked, {
    relatedTarget: within(panel).getByRole("button", { name: "Count" }),
  })
  fireEvent.mouseLeave(table.closest('[aria-label="Patterns"] > div') ?? table)
  expect(within(panel).queryByText("later")).toBeNull()
  fireEvent.focusOut(picked, { relatedTarget: box() })
  expect(within(panel).getByText("later")).toBeTruthy()
})

const saveOf = (overrides: Partial<LogSave>): LogSave => ({
  status: "idle",
  bytes: 0,
  path: null,
  error: "",
  failures: [],
  files: 0,
  done: 0,
  truncated: false,
  cancel: () => {},
  reveal: () => {},
  save: () => {},
  ...overrides,
})

it("requests Save to file from ⋯, and shows progress, result, and what could not be read on the notice line", async () => {
  const onSave = vi.fn()
  const cancel = vi.fn()
  const reveal = vi.fn()
  const show = (save: LogSave) => (
    <Harness lines={[line(1)]} save={save} canSave onSave={onSave} />
  )
  const { rerender } = render(show(saveOf({})))
  fireEvent.click(screen.getByRole("button", { name: "More log actions" }))
  fireEvent.click(
    await screen.findByRole("menuitem", { name: /^Save to file…/ }),
  )
  expect(onSave).toHaveBeenCalledTimes(1)

  rerender(
    show(saveOf({ status: "running", files: 3, done: 1, bytes: 2048, cancel })),
  )
  expect(screen.getByText("Saving 3 log files… 1 of 3, 2.0 KiB")).toBeTruthy()
  fireEvent.click(screen.getByRole("button", { name: "Cancel" }))
  expect(cancel).toHaveBeenCalledTimes(1)

  rerender(
    show(
      saveOf({
        status: "done",
        files: 3,
        failures: ["web-2 app: Forbidden"],
        path: "/dl/web-logs",
        reveal,
      }),
    ),
  )
  // Merged into one item. As two, the reasons for follow failure or waiting would be collapsed.
  expect(screen.getByRole("alert").textContent).toBe(
    "Could not save the logs of 1 container:\nweb-2 app: Forbidden\nSaved 2 log files to /dl/web-logs. Older logs that the node has rotated out are not included.",
  )
  fireEvent.click(screen.getByRole("button", { name: "Show in folder" }))
  expect(reveal).toHaveBeenCalledTimes(1)

  // The reason a folder could not be opened is shown apart from what could not be read.
  rerender(
    show(
      saveOf({
        status: "done",
        files: 3,
        failures: ["web-2 app: Forbidden"],
        error: "no file manager",
      }),
    ),
  )
  expect(
    screen.getAllByRole("alert").map(({ textContent }) => textContent),
  ).toEqual([
    "Could not show the folder: no file manager",
    "Could not save the logs of 1 container:\nweb-2 app: Forbidden\nSaved 2 log files. Older logs that the node has rotated out are not included.",
  ])

  rerender(show(saveOf({ status: "cancelled", files: 3 })))
  expect(
    screen.getByText("Cancelled saving the logs. No files were saved."),
  ).toBeTruthy()
})

it("does not collapse the export progress and result even with sentences for range, oldest line, and target count", () => {
  const range = rangeOf({
    lines: linesFrom(260, 2),
    oldest: [{ name: "web-1", time: at(260) }],
  })
  const props = { followNote: "Reading 20 of 36 containers", canSave: true }
  const { rerender } = render(
    showRange(range, {
      ...props,
      save: saveOf({ status: "running", files: 1 }),
    }),
  )
  expect(screen.getByRole("button", { name: "Cancel" })).toBeTruthy()
  rerender(
    showRange(range, { ...props, save: saveOf({ status: "done", files: 1 }) }),
  )
  expect(screen.getByRole("button", { name: "Show in folder" })).toBeTruthy()
  expect(screen.getByText(/Reading 20 of 36 containers$/)).toBeTruthy()
  // The same while following.
  rerender(
    <Harness
      {...props}
      lines={[line(1)]}
      defaultContainer="gone"
      defaultMissing
      save={saveOf({ status: "done", files: 1 })}
    />,
  )
  expect(screen.getByRole("button", { name: "Show in folder" })).toBeTruthy()
})

it("shows the export result first without collapsing it even with 3 or more other notices", () => {
  const workload = (label: string, overrides = {}) => ({
    key: label,
    label,
    namespace: null,
    lines: 1,
    oldest: null,
    dropped: false,
    error: "",
    covered: false,
    ...overrides,
  })
  render(
    <Harness
      lines={[line(1)]}
      search={{ text: "nothing", onlyMatching: true }}
      workloads={[workload("web"), workload("api", { error: "denied" })]}
      error="web-2: reset"
      eventsError="Could not read events"
      save={saveOf({ status: "done", files: 3, path: "/dl/web-logs" })}
    />,
  )
  const saved = screen.getByText(/^Saved 3 log files to/)
  const failed = screen.getByText("Could not read the pods of api: denied")
  expect(
    saved.compareDocumentPosition(failed) & Node.DOCUMENT_POSITION_FOLLOWING,
  ).toBeTruthy()
  expect(screen.getByRole("button", { name: "Show in folder" })).toBeTruthy()
  expect(screen.getByRole("button", { name: /more notes$/ })).toBeTruthy()
})

it("shows that Retry re-reads from where it stopped if lines had been read", () => {
  const left = [{ name: "web-2", error: "gone" }]
  const { rerender } = render(
    showRange(rangeOf({ lines: linesFrom(0, 3), left, error: "gone" }), {
      error: "gone",
    }),
  )
  const retry = () => screen.getByRole("button", { name: "Retry" }).title
  expect(retry()).toBe("Read again from where the logs stopped")
  rerender(
    showRange(rangeOf({ readAt: null, error: "gone" }), { error: "gone" }),
  )
  expect(retry()).toBe("Read again from the start time")
})

it("does not count a target gone after reading in the time of the oldest line", () => {
  const sources = [logSource("web-1"), logSource("web-2")]
  const text = (left: { name: string; error: string }[]) => {
    render(
      showRange(
        rangeOf({
          lines: linesFrom(200, 100),
          sources,
          oldest: [{ name: "web-2", time: at(260) }],
          left,
        }),
      ),
    )
    const found = screen.getByText(/^Lines from/).textContent
    cleanup()
    return found
  }
  expect(text([{ name: "web-2", error: "gone" }])).toContain(
    "Lines from 10:30:00",
  )
})

it("shows why the leader could not be read on one line", () => {
  render(
    <Harness
      lines={[line(1)]}
      podChoice={{
        pods: ["web-1", "web-2"],
        pod: "",
        error: "",
        onChange: () => {},
        leaderError: "Could not read the leader: boom",
      }}
    />,
  )
  expect(screen.getByText(/Could not read the leader: boom/)).toBeTruthy()
})

it("keeps following the end when a frame height change shifts the position, and stops when moved up at the same height", () => {
  const { rerender } = render(<Harness lines={linesFrom(0, 40)} />)
  vi.spyOn(HTMLElement.prototype, "scrollHeight", "get").mockReturnValue(400)
  const height = vi
    .spyOn(HTMLElement.prototype, "clientHeight", "get")
    .mockReturnValue(60)
  const element = box()
  // Notice lines increased, the frame shrank, and the browser moved it up.
  element.scrollTop = 200
  fireEvent.scroll(element)
  expect(element.scrollTop).toBe(400)
  height.mockReturnValue(60)
  element.scrollTop = 200
  fireEvent.scroll(element)
  rerender(<Harness lines={linesFrom(0, 41)} />)
  expect(element.scrollTop).toBe(200)
})
