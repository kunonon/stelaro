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
import { SheetEscapeContext } from "@/adapter/in/ui/sheet-escape"
import { DEFAULT_SETTINGS } from "@/domain/settings"
import { logSource } from "@/domain/tests/log-source"

const DEFAULT_OPTIONS = {
  ...DEFAULT_SETTINGS.logView,
  autoScroll: true,
  events: false,
}

// jsdom does not compute layout, so answer that a line is 10px and the frame is 100px.
const ROW = 10
const VIEW = 100
const box = () => screen.getByRole("log")
const list = () => box().firstElementChild
const rowsOf = () => [...(list()?.children ?? [])] as HTMLElement[]
const picked = () =>
  rowsOf()
    .filter((row) => row.dataset.picked === "true")
    .map((row) => row.textContent)
const margin = () =>
  document.querySelector('[data-slot="log-margin"]') as HTMLElement

beforeEach(() => {
  vi.stubEnv("TZ", "UTC")
  const define = (name: string, get: (this: HTMLElement) => number) =>
    vi
      .spyOn(HTMLElement.prototype, name as "offsetTop", "get")
      .mockImplementation(get)
  define("offsetTop", function () {
    const at = rowsOf().indexOf(this)
    return at < 0 ? 0 : at * ROW
  })
  define("offsetHeight", () => ROW)
  let scrollTop = 0
  vi.spyOn(Element.prototype, "scrollTop", "get").mockImplementation(
    () => scrollTop,
  )
  vi.spyOn(Element.prototype, "scrollTop", "set").mockImplementation((top) => {
    scrollTop = Math.max(0, Math.min(top, rowsOf().length * ROW - VIEW || top))
  })
  vi.spyOn(Element.prototype, "clientHeight", "get").mockReturnValue(VIEW)
  vi.spyOn(Element.prototype, "scrollHeight", "get").mockImplementation(() =>
    Math.max(VIEW, rowsOf().length * ROW),
  )
})
afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
  vi.unstubAllEnvs()
})

const time = (second: number) =>
  `2026-12-06T10:00:${String(second).padStart(2, "0")}.000000000Z`
const line = (key: number, text = `line ${key}`): KeyedLogLine => ({
  source: logSource("web-1"),
  time: time(key),
  text,
  key,
})
const linesFrom = (from: number, count: number) =>
  Array.from({ length: count }, (_, at) => line(from + at))
const restart = (key: number): KeyedLogLine => ({
  ...line(key, ""),
  divider: { kind: "restart", missed: false, ended: null },
})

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
      contextName="kind-dev"
      onContainerChange={() => {}}
      onOptionsChange={setOptions}
      onRetry={() => {}}
      {...props}
    />
  )
}

const openActions = async () => {
  fireEvent.click(screen.getByRole("button", { name: "More log actions" }))
  return screen.findByRole("menu")
}
const copy = async (onCopy: ReturnType<typeof vi.fn>) => {
  await openActions()
  await act(async () => {
    fireEvent.click(screen.getByRole("menuitem", { name: /^Copy with source/ }))
  })
  await vi.waitFor(() => expect(onCopy).toHaveBeenCalled())
  return onCopy.mock.calls[0][0] as string
}

it("sets the start by pressing the margin and the end by Shift-pressing. The first press selects the pressed line even without line elements", () => {
  render(<Harness lines={linesFrom(0, 8)} />)
  // By default there are no per-line elements; the body is rendered as blocks.
  expect(rowsOf()).toHaveLength(1)
  fireEvent.click(margin(), { clientY: 25 })
  expect(picked()).toEqual(["line 2"])
  fireEvent.click(margin(), { clientY: 55, shiftKey: true })
  expect(picked()).toEqual(["line 2", "line 3", "line 4", "line 5"])
  expect(screen.getByText("4 lines selected, new lines on hold")).toBeTruthy()
  // Pressing without Shift selects anew.
  fireEvent.click(margin(), { clientY: 5 })
  expect(picked()).toEqual(["line 0"])
})

it("reflects neither arrived nor discarded lines while selecting, and shows them all at once on stopping", async () => {
  const onCopy = vi.fn(async () => {})
  const { rerender } = render(
    <Harness lines={linesFrom(0, 5)} onCopy={onCopy} />,
  )
  fireEvent.click(margin(), { clientY: 5 })
  fireEvent.click(margin(), { clientY: 25, shiftKey: true })
  rerender(<Harness lines={linesFrom(2, 6)} onCopy={onCopy} />)
  expect(rowsOf().map((row) => row.textContent)).toEqual(
    linesFrom(0, 5).map((line) => line.text),
  )
  const text = await copy(onCopy)
  expect(text).toContain("Context: kind-dev\nNamespace: shop\nPod: web-1")
  expect(text).toContain("Container: app\nPrevious run: no")
  expect(text).toContain(`Time (UTC): ${time(0)} to ${time(2)}`)
  expect(text).toContain("```\nline 0\nline 1\nline 2\n```")
  await vi.waitFor(() =>
    expect(screen.getByText("Copied 3 lines")).toBeTruthy(),
  )

  fireEvent.click(screen.getByRole("button", { name: "Clear" }))
  expect(rowsOf().map((row) => row.textContent)).toEqual(
    linesFrom(2, 6).map((line) => line.text),
  )
  expect(picked()).toEqual([])
})

it("counts and copies only the on-screen lines in the range when filtered to matching lines after selecting", async () => {
  const onCopy = vi.fn(async () => {})
  const lines = [line(0, "hit a"), line(1, "other"), line(2, "hit b")]
  const { rerender } = render(<Harness lines={lines} onCopy={onCopy} />)
  fireEvent.click(margin(), { clientY: 5 })
  fireEvent.click(margin(), { clientY: 25, shiftKey: true })
  rerender(
    <Harness
      lines={lines}
      onCopy={onCopy}
      search={{ text: "hit", onlyMatching: true }}
    />,
  )
  await vi.waitFor(() =>
    expect(
      screen.getByText("2 lines selected, new lines on hold"),
    ).toBeTruthy(),
  )
  const text = await copy(onCopy)
  expect(text).toContain("Filter: only lines matching hit")
  expect(text).toContain("```\nhit a\nhit b\n```")
})

it("selects with Shift and up/down arrows, and leaves it to the browser while body text is selected", () => {
  render(<Harness lines={linesFrom(0, 30)} />)
  box().scrollTop = 0
  fireEvent.keyDown(box(), { key: "ArrowDown", shiftKey: true })
  // If nothing is selected, start from the first visible line.
  expect(picked()).toHaveLength(1)
  const first = picked()[0]
  fireEvent.keyDown(box(), { key: "ArrowDown", shiftKey: true })
  fireEvent.keyDown(box(), { key: "ArrowDown", shiftKey: true })
  expect(picked()).toHaveLength(3)
  expect(picked()[0]).toBe(first)
  fireEvent.keyDown(box(), { key: "ArrowUp", shiftKey: true })
  expect(picked()).toHaveLength(2)

  vi.spyOn(window, "getSelection").mockReturnValue({
    isCollapsed: false,
  } as Selection)
  fireEvent.keyDown(box(), { key: "ArrowDown", shiftKey: true })
  expect(picked()).toHaveLength(2)
})

it("clears the selection on Escape while selecting, without asking to close the pane", () => {
  const escapes: { current: { cancel: () => void }[] } = { current: [] }
  render(
    <SheetEscapeContext value={escapes as never}>
      <Harness lines={linesFrom(0, 3)} />
    </SheetEscapeContext>,
  )
  expect(escapes.current).toHaveLength(0)
  fireEvent.click(margin(), { clientY: 5 })
  expect(escapes.current).toHaveLength(1)
  act(() => escapes.current[0].cancel())
  expect(picked()).toEqual([])
  expect(escapes.current).toHaveLength(0)
})

it("disables Copy with source when nothing is selected, and shows why copying failed on the notice line", async () => {
  const onCopy = vi.fn(async () => {
    throw new Error("no clipboard")
  })
  render(<Harness lines={linesFrom(0, 3)} onCopy={onCopy} />)
  await openActions()
  const item = screen.getByRole("menuitem", { name: /^Copy with source/ })
  expect(item.getAttribute("aria-disabled")).toBe("true")
  expect(item.textContent).toContain("Click the left margin")
  fireEvent.keyDown(item, { key: "Escape" })

  fireEvent.click(margin(), { clientY: 5 })
  await copy(onCopy)
  await vi.waitFor(() =>
    expect(screen.getByRole("alert").textContent).toBe(
      "Could not copy to the clipboard: No clipboard",
    ),
  )
})

it("shows the number of restart dividers, moves between them with announcement, and stops following. Search Enter still works afterward", async () => {
  const lines = [
    ...linesFrom(0, 10),
    restart(10),
    ...linesFrom(11, 20),
    restart(31),
    ...linesFrom(32, 20),
  ]
  render(<Harness lines={lines} />)
  expect(screen.getByText("2 restarts")).toBeTruthy()
  fireEvent.click(screen.getByRole("button", { name: "Previous restart" }))
  const current = () =>
    rowsOf().findIndex((row) => row.getAttribute("aria-current") === "true")
  expect(current()).toBe(31)
  expect(
    screen.getByText(/^Restart 2 of 2: ── Container restarted/),
  ).toBeTruthy()
  fireEvent.click(screen.getByRole("button", { name: "Previous restart" }))
  expect(current()).toBe(10)
  fireEvent.click(screen.getByRole("button", { name: "Next restart" }))
  expect(current()).toBe(31)

  const input = screen.getByRole("textbox", { name: "Find in logs" })
  fireEvent.change(input, { target: { value: "line 4" } })
  fireEvent.keyDown(input, { key: "Enter" })
  // It is an AND of words, so move to the nearest line above the visible bottom among those
  // containing 4.
  await vi.waitFor(() =>
    expect(rowsOf()[current()].textContent).toBe("line 34"),
  )
})

it("shows time bars only when there are 2 or more time slots with lines, and moves to the first line when pressed", () => {
  const { rerender } = render(<Harness lines={[line(1)]} />)
  expect(screen.queryByRole("toolbar")).toBeNull()

  const lines = [line(1), line(2), line(3, "c"), { ...line(4), time: time(3) }]
  rerender(<Harness lines={lines} dropped />)
  const bars = screen.getByRole("toolbar", { name: "Lines over time" })
  const buttons = [...bars.querySelectorAll("button")]
  expect(buttons.map((button) => button.getAttribute("aria-label"))).toEqual([
    "10:00:01 to 10:00:02, 1 line",
    "10:00:02 to 10:00:03, 1 line",
    "10:00:03 to 10:00:04, 2 lines",
  ])
  // Show the discarding to the left of the bars, and do not repeat it in the range-read sentence.
  expect(screen.getByText("Older lines were dropped")).toBeTruthy()
  expect(screen.getByText("Showing the newest 5,000 lines.")).toBeTruthy()
  // Only one is a Tab stop; move with arrows.
  expect(buttons.map((button) => button.tabIndex)).toEqual([-1, -1, 0])
  act(() => buttons[2].focus())
  fireEvent.keyDown(buttons[2], { key: "Home" })
  expect(document.activeElement).toBe(buttons[0])
  fireEvent.keyDown(buttons[0], { key: "ArrowRight" })
  expect(document.activeElement).toBe(buttons[1])

  fireEvent.click(buttons[2])
  expect(rowsOf()[2].getAttribute("aria-current")).toBe("true")
  expect(screen.getByText("First line of 10:00:03: c")).toBeTruthy()
})

it("shows Local times with milliseconds and offset, and leaves UTC as the original text", () => {
  const lines = [{ ...line(0, "x"), time: "2026-12-22T10:00:00.123456789Z" }]
  for (const [zone, local] of [
    ["Asia/Tokyo", "2026-12-22 19:00:00.123 +09:00"],
    ["America/New_York", "2026-12-22 05:00:00.123 -05:00"],
    ["Asia/Kolkata", "2026-12-22 15:30:00.123 +05:30"],
  ]) {
    vi.stubEnv("TZ", zone)
    render(
      <Harness
        lines={[...lines]}
        options={{ ...DEFAULT_OPTIONS, timestamps: "local" }}
      />,
    )
    expect(box().textContent).toBe(`${local} x`)
    cleanup()
  }
  render(
    <Harness
      lines={lines}
      options={{ ...DEFAULT_OPTIONS, timestamps: "utc" }}
    />,
  )
  expect(box().textContent).toBe("2026-12-22T10:00:00.123456789Z x")
})

it("shows notices in up to 2 lines in the order unreadable, current state, narrowed target, range read", () => {
  render(
    <Harness
      lines={[line(1)]}
      reconnecting="connection reset"
      defaultContainer="gone"
      defaultMissing
    />,
  )
  expect(screen.getByText("connection reset")).toBeTruthy()
  expect(
    screen.getByText(/default-container annotation names "gone"/),
  ).toBeTruthy()
  expect(screen.queryByText(/^Read up to the last/)).toBeNull()
  fireEvent.click(screen.getByRole("button", { name: "1 more note" }))
  expect(screen.getByText(/^Read up to the last/)).toBeTruthy()
})

it("does not count the trailing divider of the previous run as a restart", () => {
  const exit: KeyedLogLine = {
    ...line(2, ""),
    divider: {
      kind: "exit",
      ended: {
        reason: "Error",
        exitCode: 1,
        startedAt: null,
        finishedAt: null,
      },
    },
  }
  render(<Harness lines={[line(1), exit]} />)
  expect(box().textContent).toContain(
    "── This run ended at 2026-12-06 10:00:02.000 +00:00 · Error, exit code 1 ──",
  )
  expect(screen.queryByRole("button", { name: "Next restart" })).toBeNull()
})

const clear = () => screen.queryByRole("button", { name: "Clear" })

it("keeps the start and extends to the next line in the direction of travel when extending after the end was hidden by the filter", async () => {
  const lines = ["hit 0", "hit 1", "x", "hit 3", "x", "hit 5"].map((text, at) =>
    line(at, text),
  )
  render(<Harness lines={lines} />)
  const press = (key: string) =>
    fireEvent.keyDown(box(), { key, shiftKey: true })
  // The start is hit 1, and the end is line 4, which the filter hides.
  fireEvent.click(margin(), { clientY: 15 })
  fireEvent.click(margin(), { clientY: 45, shiftKey: true })
  fireEvent.change(screen.getByRole("textbox", { name: "Find in logs" }), {
    target: { value: "hit" },
  })
  fireEvent.click(screen.getByRole("button", { name: "Only matching lines" }))
  await vi.waitFor(() => expect(picked()).toEqual(["hit 1", "hit 3"]))
  press("ArrowDown")
  expect(picked()).toEqual(["hit 1", "hit 3", "hit 5"])
  // It stays at the edge.
  press("ArrowDown")
  expect(picked()).toEqual(["hit 1", "hit 3", "hit 5"])

  fireEvent.click(margin(), { clientY: 5 })
  fireEvent.click(screen.getByRole("button", { name: "Only matching lines" }))
  fireEvent.click(margin(), { clientY: 45, shiftKey: true })
  fireEvent.click(screen.getByRole("button", { name: "Only matching lines" }))
  expect(picked()).toEqual(["hit 0", "hit 1", "hit 3"])
  press("ArrowUp")
  expect(picked()).toEqual(["hit 0", "hit 1", "hit 3"])
  press("ArrowUp")
  expect(picked()).toEqual(["hit 0", "hit 1"])
})

it("shows that it is stopped, and Clear, both when only dividers are selected and when all selected lines are hidden", async () => {
  const hold = "0 lines selected, new lines on hold"
  render(<Harness lines={[line(0), restart(1), line(2)]} />)
  // The announcement region is placed before selecting.
  const status = [...document.querySelectorAll('[aria-live="polite"]')].find(
    (element) => element.nextElementSibling?.textContent === "Streaming…",
  )
  expect(status).toBeTruthy()
  fireEvent.click(margin(), { clientY: 15 })
  expect(status?.textContent).toBe(hold)
  expect(clear()).toBeTruthy()
  await openActions()
  const item = screen.getByRole("menuitem", { name: /^Copy with source/ })
  expect(item.getAttribute("aria-disabled")).toBe("true")
  expect(item.textContent).toContain("no visible log lines")
  fireEvent.keyDown(item, { key: "Escape" })

  fireEvent.click(margin(), { clientY: 5 })
  expect(status?.textContent).toBe("1 line selected, new lines on hold")
  fireEvent.change(screen.getByRole("textbox", { name: "Find in logs" }), {
    target: { value: "2" },
  })
  fireEvent.click(screen.getByRole("button", { name: "Only matching lines" }))
  await vi.waitFor(() => expect(status?.textContent).toBe(hold))
  expect(clear()).toBeTruthy()
})

it("moves focus to the log frame when Clear or Retry disappears while focused", () => {
  const { rerender } = render(<Harness lines={linesFrom(0, 5)} />)
  fireEvent.keyDown(box(), { key: "ArrowDown", shiftKey: true })
  act(() => clear()?.focus())
  fireEvent.click(clear() as HTMLElement)
  expect(clear()).toBeNull()
  expect(document.activeElement).toBe(box())

  rerender(<Harness lines={linesFrom(0, 5)} error="forbidden" />)
  act(() => screen.getByRole("button", { name: "Retry" }).focus())
  rerender(<Harness lines={linesFrom(0, 5)} />)
  expect(document.activeElement).toBe(box())
})

it("removes the could-not-copy notice on reselection, by margin or keys", async () => {
  const onCopy = vi.fn(async () => {
    throw new Error("denied")
  })
  render(<Harness lines={linesFrom(0, 5)} onCopy={onCopy} />)
  fireEvent.click(margin(), { clientY: 5 })
  for (const again of [
    () => fireEvent.click(margin(), { clientY: 25 }),
    () => fireEvent.keyDown(box(), { key: "ArrowDown", shiftKey: true }),
  ]) {
    await copy(onCopy)
    await screen.findByText(/^Could not copy to the clipboard: Denied/)
    again()
    expect(screen.queryByText(/^Could not copy/)).toBeNull()
  }
})

it("renders line by line as soon as Display is opened, measuring the line being read before changing wrapping and the like", async () => {
  render(<Harness lines={linesFrom(0, 30)} />)
  expect(rowsOf()).toHaveLength(1)
  fireEvent.click(screen.getByRole("button", { name: "Display" }))
  await screen.findByRole("dialog", { name: "Log display" })
  expect(rowsOf()).toHaveLength(30)
})

it("Enter after moving by a bar proceeds to a match after that line", () => {
  render(<Harness lines={linesFrom(0, 30)} />)
  const input = screen.getByRole("textbox", { name: "Find in logs" })
  fireEvent.change(input, { target: { value: "line 5" } })
  fireEvent.click(within(screen.getByRole("toolbar")).getAllByRole("button")[3])
  const at = () =>
    rowsOf().findIndex((row) => row.getAttribute("aria-current") === "true")
  const moved = at()
  expect(moved).toBeGreaterThanOrEqual(0)
  fireEvent.change(input, { target: { value: "line" } })
  fireEvent.keyDown(input, { key: "Enter" })
  expect(at()).toBe(moved + 1)
})

it("filters to lines containing the text selected in the body. Disabled with a reason while nothing is selected or the selection spans lines", async () => {
  render(<Harness lines={[line(0, "alpha one"), line(1, "beta two")]} />)
  const item = async (name: RegExp) => {
    await openActions()
    return screen.getByRole("menuitem", { name })
  }
  const close = async () => {
    fireEvent.keyDown(screen.getByRole("menu"), { key: "Escape" })
    await vi.waitFor(() => expect(screen.queryByRole("menu")).toBeNull())
  }
  // By default the whole text is rendered as one string.
  const select = (from: number, to: number) => {
    const text = document
      .createTreeWalker(box(), NodeFilter.SHOW_TEXT)
      .nextNode() as Text
    window.getSelection()?.setBaseAndExtent(text, from, text, to)
    fireEvent(document, new Event("selectionchange"))
  }
  expect((await item(/^Only lines with selected text/)).textContent).toContain(
    "Select text in a log line first.",
  )
  await close()
  const whole = box().textContent ?? ""
  act(() => select(0, whole.length))
  expect((await item(/^Only lines with selected text/)).textContent).toContain(
    "Select text within one line.",
  )
  await close()
  const at = whole.indexOf("beta")
  act(() => select(at, at + 4))
  fireEvent.click(await item(/^Only lines with "beta"/))
  await vi.waitFor(() => {
    expect(box().textContent).toContain("beta two")
    expect(box().textContent).not.toContain("alpha")
  })
})
