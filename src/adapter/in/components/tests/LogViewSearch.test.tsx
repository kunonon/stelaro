import { act, cleanup, fireEvent, render, screen } from "@testing-library/react"
import { useState } from "react"
import { afterEach, beforeEach, expect, it, vi } from "vitest"
import { LogView, type LogViewProps } from "@/adapter/in/components/LogView"
import { NO_LOG_SEARCH } from "@/adapter/in/components/log-view-options"
import { readingOf } from "@/adapter/in/components/tests/log-reading"
import type { KeyedLogLine } from "@/adapter/in/hooks/log-follow"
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
// Height left blank at the start of the list.
const gap = () =>
  Number.parseFloat((list() as HTMLElement | null)?.style.paddingTop ?? "") || 0
const contentHeight = () => gap() + rowsOf().length * ROW
let scrollWrites = 0

beforeEach(() => {
  vi.useFakeTimers()
  const define = (name: string, get: (this: HTMLElement) => number) =>
    vi
      .spyOn(HTMLElement.prototype, name as "offsetTop", "get")
      .mockImplementation(get)
  define("offsetTop", function () {
    const at = rowsOf().indexOf(this)
    return at < 0 ? 0 : gap() + at * ROW
  })
  define("offsetHeight", () => ROW)
  // As in a browser, it stops at the edge when the content shrinks.
  let scrollTop = 0
  const clamped = () => Math.max(0, Math.min(scrollTop, contentHeight() - VIEW))
  vi.spyOn(Element.prototype, "scrollTop", "get").mockImplementation(() => {
    scrollTop = clamped()
    return scrollTop
  })
  vi.spyOn(Element.prototype, "scrollTop", "set").mockImplementation((top) => {
    scrollWrites += 1
    scrollTop = top
    scrollTop = clamped()
  })
  vi.spyOn(Element.prototype, "clientHeight", "get").mockReturnValue(VIEW)
  vi.spyOn(Element.prototype, "scrollHeight", "get").mockImplementation(() =>
    Math.max(VIEW, contentHeight()),
  )
})
afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
  vi.useRealTimers()
})

const line = (key: number, text: string): KeyedLogLine => ({
  source: logSource("web-1"),
  time: null,
  text,
  key,
})
// count lines from from. Every 10th line contains hit.
const linesFrom = (from: number, count: number) =>
  Array.from({ length: count }, (_, at) =>
    line(from + at, (from + at) % 10 === 0 ? `hit ${from + at}` : "other"),
  )

function Harness(props: Partial<LogViewProps>) {
  const [search, setSearch] = useState(NO_LOG_SEARCH)
  return (
    <LogView
      podChoice={null}
      containers={[]}
      container=""
      lines={[]}
      status="streaming"
      error=""
      reconnecting=""
      waiting=""
      reading={readingOf()}
      onRetry={() => {}}
      dropped={false}
      options={DEFAULT_OPTIONS}
      onContainerChange={() => {}}
      onOptionsChange={() => {}}
      search={search}
      onSearchChange={setSearch}
      {...props}
    />
  )
}

const field = () => screen.getByRole("textbox", { name: "Find in logs" })
const type = (text: string) => {
  fireEvent.focusIn(field())
  fireEvent.change(field(), { target: { value: text } })
}
// Wait for typing to stop.
const settle = () => act(() => vi.advanceTimersByTime(200))
const find = (text: string) => {
  type(text)
  settle()
}
const enter = (shiftKey = false) =>
  fireEvent.keyDown(field(), { key: "Enter", shiftKey })
const onlyMatching = () =>
  fireEvent.click(screen.getByRole("button", { name: "Only matching lines" }))
const scrollTo = (top: number) => {
  box().scrollTop = top
  fireEvent.scroll(box())
  // Wait for scrolling to stop.
  settle()
}
const marks = () =>
  [...box().querySelectorAll("mark")].map((mark) => mark.textContent)
const currentRow = () => box().querySelector('[aria-current="true"]')
// Body of the current line. Excludes the text of the button placed after the line.
const current = () => {
  const row = currentRow()?.cloneNode(true) as HTMLElement | undefined
  for (const button of row?.querySelectorAll("button") ?? []) button.remove()
  return row?.textContent ?? null
}
// Position of a line from the top of the frame.
const screenTop = (text: string) => {
  const at = rowsOf().findIndex((row) => row.textContent === text)
  return gap() + at * ROW - box().scrollTop
}

it("shows matching and searched line counts and highlights matching words as you type, and keeps following just from typing", () => {
  const { rerender } = render(<Harness lines={linesFrom(0, 50)} />)
  find("HIT")
  expect(screen.getByText("5 matches · 50 lines searched")).toBeTruthy()
  expect(marks()).toEqual(["hit", "hit", "hit", "hit", "hit"])
  expect(current()).toBeNull()
  expect(box().scrollTop).toBe(400)
  rerender(<Harness lines={linesFrom(0, 60)} />)
  expect(box().scrollTop).toBe(500)
})

it("highlights across color boundaries without changing the other colors", () => {
  render(
    <Harness lines={[line(0, "\x1b[31mERR\x1b[33mOR x\x1b[0m refused")]} />,
  )
  find("error")
  expect(marks()).toEqual(["ERR", "OR"])
  expect(box().textContent).toBe("ERROR x refused")
  expect(box().querySelector(".text-ansi-3")?.textContent).toBe("OR x")
  expect(box().querySelector("mark")?.className).toContain("bg-match")
})

it("does not search the time and Pod name at the start of a line", () => {
  render(
    <Harness
      lines={[{ ...line(0, "a"), time: "2026-01-01T00:00:00Z" }]}
      options={{ ...DEFAULT_OPTIONS, timestamps: "utc" }}
    />,
  )
  find("2026")
  expect(screen.getByText("No matches · 1 line searched")).toBeTruthy()
})

it("moves with Enter to the match nearest the visible bottom and then cycles, without scrolling to the end when lines arrive after moving", () => {
  const { rerender } = render(<Harness lines={linesFrom(0, 50)} />)
  find("hit")
  enter()
  expect(current()).toBe("hit 40")
  expect(screen.getByText("5 of 5 · 50 lines searched")).toBeTruthy()
  // The notification of a scroll it made itself does not return to following.
  fireEvent.scroll(box())
  const top = box().scrollTop
  rerender(<Harness lines={linesFrom(0, 60)} />)
  expect(box().scrollTop).toBe(top)

  enter(true)
  expect(current()).toBe("hit 30")
  // Moving to a match outside the frame centers it.
  enter(true)
  enter(true)
  expect(current()).toBe("hit 10")
  expect(screenTop("hit 10")).toBe((VIEW - ROW) / 2)
  enter(true)
  enter(true)
  expect(current()).toBe("hit 50")

  // Scrolling to the end by yourself returns to following. The current line remains.
  scrollTo(600)
  rerender(<Harness lines={linesFrom(0, 65)} />)
  expect(box().scrollTop).toBe(550)
  expect(current()).toBe("hit 50")
})

it("moves only once, after the text is applied to the log, on an Enter right after typing", () => {
  render(<Harness lines={linesFrom(0, 50)} />)
  type("hit")
  enter()
  expect(current()).toBe("hit 40")
  settle()
  expect(current()).toBe("hit 40")
})

it("does not stop following on Enter with no matches or no text", () => {
  const { rerender } = render(<Harness lines={linesFrom(0, 50)} />)
  enter()
  find("nothing")
  enter()
  rerender(<Harness lines={linesFrom(0, 60)} />)
  expect(box().scrollTop).toBe(500)
})

it("makes a pressed matching line current without stopping following, and does nothing for non-matching lines or a text selection", () => {
  const { rerender } = render(<Harness lines={linesFrom(0, 50)} />)
  find("hit")
  fireEvent.click(rowsOf()[41])
  expect(current()).toBeNull()
  fireEvent.click(box().querySelectorAll("mark")[4])
  expect(current()).toBe("hit 40")
  rerender(<Harness lines={linesFrom(0, 60)} />)
  expect(box().scrollTop).toBe(500)

  vi.spyOn(window, "getSelection").mockReturnValue({
    isCollapsed: false,
  } as Selection)
  fireEvent.click(rowsOf()[50])
  expect(current()).toBe("hit 40")
})

it("keeps only matching lines and restart dividers with Only matching lines, and centers the current line when removed", () => {
  const restart: KeyedLogLine = {
    ...line(100, ""),
    divider: { kind: "restart", missed: false, ended: null },
  }
  const lines = [...linesFrom(0, 50), restart, ...linesFrom(50, 50)]
  const { rerender } = render(<Harness lines={lines} />)
  find("hit")
  // Dividers count neither as matches nor as searched lines.
  expect(screen.getByText("10 matches · 100 lines searched")).toBeTruthy()
  onlyMatching()
  expect(rowsOf()).toHaveLength(11)
  expect(rowsOf()[5].textContent).toBe(
    "── Container restarted · previous run: reason unknown ──",
  )

  fireEvent.click(rowsOf()[4])
  onlyMatching()
  expect(rowsOf()).toHaveLength(101)
  expect(screenTop("hit 40")).toBe((VIEW - ROW) / 2)
  // So that the surroundings can be read, do not scroll to the end even when lines arrive after
  // removing the filter.
  rerender(<Harness lines={[...lines, ...linesFrom(101, 5)]} />)
  expect(screenTop("hit 40")).toBe((VIEW - ROW) / 2)

  onlyMatching()
  find("nothing")
  // Dividers remain even with no matches.
  expect(rowsOf().map((row) => row.textContent)).toEqual([
    "── Container restarted · previous run: reason unknown ──",
  ])
  expect(screen.getByText("No matches · 105 lines searched")).toBeTruthy()
})

it("shows all lines keeping the dividers, without moving the match being read, when the search is stopped on a log with change dividers", () => {
  const change: KeyedLogLine = {
    ...line(100, ""),
    divider: {
      kind: "change",
      what: "Saved",
      uncertain: false,
      localClock: false,
      operation: 1,
    },
  }
  render(
    <Harness lines={[...linesFrom(0, 20), change, ...linesFrom(20, 30)]} />,
  )
  fireEvent.focusIn(field())
  scrollTo(203)
  onlyMatching()
  find("hit")
  // The 5 matching lines and the divider.
  expect(rowsOf()).toHaveLength(6)
  const before = screenTop("hit 20")
  find("")
  expect(rowsOf()).toHaveLength(51)
  expect(rowsOf()[20].textContent).toContain("Saved from this app")
  expect(box().querySelector("mark")).toBeNull()
  expect(screenTop("hit 20")).toBe(before)
})

it("reports when filtering leaves 0 lines, and returns to the reading position when the text is cleared", () => {
  render(<Harness lines={linesFrom(0, 100)} />)
  fireEvent.focusIn(field())
  scrollTo(303)
  onlyMatching()
  find("nothing")
  expect(box().textContent).toBe("No matching lines")
  // Notification when content shrank and it stopped at the edge.
  expect(box().scrollTop).toBe(0)
  fireEvent.scroll(box())
  settle()
  find("")
  expect(rowsOf()).toHaveLength(100)
  expect(box().scrollTop).toBe(303)
})

it("shows no count and the existing text while there are no lines locally", () => {
  render(<Harness lines={[]} />)
  find("hit")
  // The response may not have arrived yet, so do not say there are no lines.
  expect(box().textContent).toBe("Waiting for log lines…")
  cleanup()
  // After learning that the container has not started yet, we can say there are no lines.
  render(<Harness lines={[]} status="waiting" />)
  expect(box().textContent).toBe("No log lines yet")
  expect(screen.queryByText(/searched/)).toBeNull()
})

it("keeps the position of the line being read while reading back, when the first line is discarded or lines are inserted midway", () => {
  const { rerender } = render(<Harness lines={linesFrom(0, 100)} />)
  find("hit")
  scrollTo(303)
  expect(screenTop("hit 40")).toBe(97)
  // Leave the height of discarded lines blank at the start and do not write scrollTop (a late
  // rewrite makes text appear to jitter).
  scrollWrites = 0
  rerender(<Harness lines={linesFrom(10, 100)} />)
  rerender(<Harness lines={linesFrom(20, 100)} />)
  expect(screenTop("hit 40")).toBe(97)
  rerender(<Harness lines={[line(900, "between"), ...linesFrom(20, 100)]} />)
  expect(screenTop("hit 40")).toBe(97)
  expect(scrollWrites).toBe(0)
  expect(box().scrollTop).toBe(303)
  // When the anchor line is discarded, put the remaining neighbor at the same height.
  rerender(<Harness lines={linesFrom(35, 100)} />)
  expect(rowsOf()[0].textContent).toBe("other")
  expect(gap() - box().scrollTop).toBe(-3)
})

it("does not write scrollTop while the user is scrolling, and shows arrived lines after it stops", () => {
  const { rerender } = render(<Harness lines={linesFrom(0, 100)} />)
  find("hit")
  fireEvent.wheel(box())
  box().scrollTop = 303
  fireEvent.scroll(box())
  rerender(<Harness lines={linesFrom(20, 100)} />)
  expect(box().scrollTop).toBe(303)
  expect(rowsOf()[0].textContent).toBe("hit 0")
  settle()
  expect(rowsOf()[0].textContent).toBe("hit 20")
  expect(screenTop("hit 40")).toBe(97)
})

it("closes the blank for discarded lines when scrolled up to it, on returning to following, and on changing line heights", () => {
  const { rerender } = render(<Harness lines={linesFrom(0, 100)} />)
  find("hit")
  scrollTo(303)
  rerender(<Harness lines={linesFrom(20, 100)} />)
  expect(gap()).toBe(200)
  scrollTo(190)
  expect(gap()).toBe(0)
  expect(box().scrollTop).toBe(0)

  scrollTo(303)
  rerender(<Harness lines={linesFrom(30, 100)} />)
  expect(gap()).toBe(100)
  scrollTo(1000)
  rerender(<Harness lines={linesFrom(40, 100)} />)
  expect(gap()).toBe(0)
  expect(box().scrollTop).toBe(900)

  scrollTo(303)
  rerender(<Harness lines={linesFrom(50, 100)} />)
  expect(gap()).toBe(100)
  const before = screenTop("hit 80")
  rerender(
    <Harness
      lines={linesFrom(50, 100)}
      options={{ ...DEFAULT_OPTIONS, separators: true }}
    />,
  )
  expect(gap()).toBe(0)
  expect(screenTop("hit 80")).toBe(before)
})

it("resets the current line when it is discarded, stops matching, or following restarts", () => {
  const { rerender } = render(<Harness lines={linesFrom(0, 50)} />)
  find("hit")
  enter()
  find("hit 1")
  expect(current()).toBeNull()
  // Restoring the text does not revive it.
  find("hit")
  expect(current()).toBeNull()

  enter()
  expect(current()).not.toBeNull()
  rerender(<Harness lines={linesFrom(60, 50)} />)
  expect(current()).toBeNull()
  expect(screen.getByText("5 matches · 50 lines searched")).toBeTruthy()

  enter()
  rerender(<Harness lines={[]} />)
  rerender(<Harness lines={linesFrom(200, 50)} />)
  expect(current()).toBeNull()
  expect(box().scrollTop).toBe(400)
})

it("counting, movement, and filtering work with a NOT-only search", () => {
  render(<Harness lines={linesFrom(0, 20)} />)
  find("-hit")
  expect(screen.getByText("18 matches · 20 lines searched")).toBeTruthy()
  expect(marks()).toEqual([])
  enter()
  expect(screen.getByText("18 of 18 · 20 lines searched")).toBeTruthy()
  onlyMatching()
  expect(rowsOf()).toHaveLength(18)
})

it("scrolls horizontally to a matching word off to the side when not wrapping, without returning to following from that movement", () => {
  let scrollLeft = 0
  vi.spyOn(Element.prototype, "scrollLeft", "get").mockImplementation(
    () => scrollLeft,
  )
  vi.spyOn(Element.prototype, "scrollLeft", "set").mockImplementation(
    (left) => {
      scrollLeft = left
    },
  )
  vi.spyOn(Element.prototype, "clientWidth", "get").mockReturnValue(200)
  vi.spyOn(HTMLElement.prototype, "offsetWidth", "get").mockReturnValue(20)
  vi.spyOn(HTMLElement.prototype, "offsetLeft", "get").mockImplementation(
    function (this: HTMLElement) {
      return this.tagName === "MARK" ? 500 : 0
    },
  )
  const lines = linesFrom(0, 96)
  const { rerender } = render(<Harness lines={lines} />)
  find("hit")
  // After scrolling to the end yourself, move to a match that is vertically visible.
  scrollTo(800)
  scrollTo(860)
  enter()
  expect(current()).toBe("hit 90")
  expect(scrollLeft).toBe(410)
  expect(box().scrollTop).toBe(860)
  fireEvent.scroll(box())
  settle()
  rerender(<Harness lines={[...lines, ...linesFrom(96, 20)]} />)
  expect(box().scrollTop).toBe(860)
})

it("centers the matching word when moving to a line taller than the frame", () => {
  // Make only the last line 500px and place the matching word 300px below its top.
  const TALL = 500
  const tall = () => rowsOf()[rowsOf().length - 1]
  vi.spyOn(HTMLElement.prototype, "offsetHeight", "get").mockImplementation(
    function (this: HTMLElement) {
      return this === tall() ? TALL : ROW
    },
  )
  vi.spyOn(HTMLElement.prototype, "offsetTop", "get").mockImplementation(
    function (this: HTMLElement) {
      return this.tagName === "MARK" ? 300 : rowsOf().indexOf(this) * ROW
    },
  )
  let scrollTop = 0
  vi.spyOn(Element.prototype, "scrollTop", "get").mockImplementation(
    () => scrollTop,
  )
  vi.spyOn(Element.prototype, "scrollTop", "set").mockImplementation((top) => {
    scrollTop = top
  })
  render(<Harness lines={[line(0, "other"), line(1, "a long hit")]} />)
  find("hit")
  scrollTo(0)
  enter()
  expect(current()).toBe("a long hit")
  expect(scrollTop).toBe(300 - (VIEW - ROW) / 2)
})

it("keeps following after pressing a line and filtering while following if the end is visible, also after removing if all lines fit", () => {
  const { rerender } = render(<Harness lines={linesFrom(0, 50)} />)
  find("hit")
  fireEvent.click(rowsOf()[40])
  onlyMatching()
  expect(rowsOf()).toHaveLength(5)
  rerender(<Harness lines={linesFrom(0, 300)} />)
  expect(box().scrollTop).toBe(200)

  cleanup()
  const short = render(<Harness lines={linesFrom(0, 5)} />)
  find("hit")
  fireEvent.click(rowsOf()[0])
  onlyMatching()
  onlyMatching()
  short.rerender(<Harness lines={linesFrom(0, 50)} />)
  expect(box().scrollTop).toBe(400)
})

it("does not scroll to the end when filtering with the current line away from the end or after Enter stopped following", () => {
  const { rerender } = render(<Harness lines={linesFrom(0, 300)} />)
  find("hit")
  fireEvent.click(rowsOf()[0])
  onlyMatching()
  rerender(<Harness lines={linesFrom(0, 400)} />)
  expect(box().scrollTop).toBe(0)

  cleanup()
  const moved = render(<Harness lines={linesFrom(0, 50)} />)
  find("hit")
  enter()
  onlyMatching()
  moved.rerender(<Harness lines={linesFrom(0, 300)} />)
  expect(box().scrollTop).toBe(0)
})

it("announces which line of how many when moving or pressing a line, without rewriting it as lines arrive", () => {
  const spoken = () =>
    [...document.querySelectorAll('search [aria-live="polite"]')].map(
      (region) => region.textContent,
    )[1]
  const { rerender } = render(<Harness lines={linesFrom(0, 50)} />)
  find("hit")
  expect(spoken()).toBe("")
  enter()
  expect(spoken()).toBe("5 of 5: hit 40")
  rerender(<Harness lines={linesFrom(0, 60)} />)
  expect(screen.getByText("5 of 6 · 60 lines searched")).toBeTruthy()
  expect(spoken()).toBe("5 of 5: hit 40")
  enter(true)
  expect(spoken()).toBe("4 of 6: hit 30")
  fireEvent.click(rowsOf()[10])
  expect(spoken()).toBe("2 of 6: hit 10")
  // Cleared when the text changes. Long lines are cut.
  type("long")
  expect(spoken()).toBe("")
  rerender(<Harness lines={[line(900, `\x1b[31mlong ${"x".repeat(300)}`)]} />)
  settle()
  enter()
  expect(spoken()).toBe(`1 of 1: long ${"x".repeat(195)}…`)
})

it("shows surrounding lines from the current line in a filtered view with the line button or Enter, and returns with the same action", () => {
  render(<Harness lines={linesFrom(0, 50)} />)
  find("hit")
  onlyMatching()
  const texts = () => rowsOf().map((row) => row.textContent)
  expect(texts()).toEqual(["hit 0", "hit 10", "hit 20", "hit 30", "hit 40"])
  // Enter while there is no current line, and Enter in the input field, do not remove the filter.
  fireEvent.keyDown(box(), { key: "Enter" })
  expect(rowsOf()).toHaveLength(5)

  // Pressing a line alone does not remove it. The button appears only on the current line.
  fireEvent.click(rowsOf()[2])
  enter()
  enter(true)
  expect(rowsOf()).toHaveLength(5)
  const button = () =>
    screen.getByRole("button", {
      name: /^(Show around this line|Back to filtered lines)$/,
    })
  expect(currentRow()?.contains(button())).toBe(true)
  expect(button().textContent).toBe("Show around this line")

  fireEvent.click(button())
  expect(rowsOf()).toHaveLength(50)
  expect(current()).toBe("hit 20")
  // Put the current line in the middle of the frame (100px).
  expect(20 * ROW - box().scrollTop).toBe((VIEW - ROW) / 2)
  expect(button().textContent).toBe("Back to filtered lines")
  // The search text and highlighting remain.
  expect(marks()).toHaveLength(5)

  // Holding the key down and Enter pressed on a button inside a line do not toggle.
  fireEvent.keyDown(box(), { key: "Enter", repeat: true })
  fireEvent.keyDown(button(), { key: "Enter" })
  expect(rowsOf()).toHaveLength(50)
  fireEvent.keyDown(box(), { key: "Enter" })
  expect(rowsOf()).toHaveLength(5)
  expect(current()).toBe("hit 20")
  fireEvent.keyDown(box(), { key: "Enter" })
  expect(rowsOf()).toHaveLength(50)

  // When removed by filtering again yourself, do not carry over the place to return to.
  onlyMatching()
  onlyMatching()
  expect(currentRow()?.querySelector("button")).toBeNull()
})

it("keeps the line's position as lines arrive when surrounding lines are shown while following with a filter", () => {
  const { rerender } = render(<Harness lines={linesFrom(0, 50)} />)
  find("hit")
  onlyMatching()
  fireEvent.click(rowsOf()[2])
  fireEvent.keyDown(box(), { key: "Enter" })
  const before = box().scrollTop
  rerender(<Harness lines={linesFrom(0, 60)} />)
  expect(box().scrollTop).toBe(before)
})

it("also removes a same-shape filter to show surrounding lines, and restores both filters on return", () => {
  render(<Harness lines={linesFrom(1000, 50)} />)
  find("hit")
  onlyMatching()
  fireEvent.click(screen.getByRole("button", { name: "Patterns" }))
  fireEvent.click(screen.getByRole("button", { name: "hit <number>" }))
  settle()
  expect(rowsOf()).toHaveLength(5)
  fireEvent.click(rowsOf()[2])
  fireEvent.keyDown(box(), { key: "Enter" })
  expect(rowsOf()).toHaveLength(50)
  expect(screen.queryByText("Pattern: hit <number>")).toBeNull()
  fireEvent.keyDown(box(), { key: "Enter" })
  expect(rowsOf()).toHaveLength(5)
  expect(screen.getByText("Pattern: hit <number>")).toBeTruthy()
})
