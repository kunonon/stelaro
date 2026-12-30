import { cleanup, fireEvent, render, screen } from "@testing-library/react"
import { afterEach, beforeEach, expect, it, vi } from "vitest"
import { LogView, type LogViewProps } from "@/adapter/in/components/LogView"
import { readingOf } from "@/adapter/in/components/tests/log-reading"
import type { KeyedLogLine } from "@/adapter/in/hooks/log-follow"
import { DEFAULT_SETTINGS } from "@/domain/settings"
import { logSource } from "@/domain/tests/log-source"

const OPTIONS = {
  ...DEFAULT_SETTINGS.logView,
  autoScroll: true,
  events: false,
  ownChanges: true,
}
const box = () => screen.getByRole("log")
const isRow = (element: HTMLElement) =>
  element.parentElement?.parentElement === box()

// jsdom does not compute layout, so answer that a line is 10px and the frame is 100px.
let count = 0
beforeEach(() => {
  vi.stubEnv("TZ", "UTC")
  vi.spyOn(HTMLElement.prototype, "offsetTop", "get").mockImplementation(
    function (this: HTMLElement) {
      return isRow(this)
        ? [...(this.parentElement?.children ?? [])].indexOf(this) * 10
        : 0
    },
  )
  vi.spyOn(HTMLElement.prototype, "offsetHeight", "get").mockReturnValue(10)
  vi.spyOn(HTMLElement.prototype, "clientHeight", "get").mockReturnValue(100)
  vi.spyOn(HTMLElement.prototype, "scrollHeight", "get").mockImplementation(
    () => count * 10,
  )
})
afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
  vi.unstubAllEnvs()
})

const line = (key: number): KeyedLogLine => ({
  source: logSource("web-1"),
  time: `2026-12-23T10:30:${String(key).padStart(2, "0")}.000000000Z`,
  text: `line ${key}`,
  key,
})
const LINES = Array.from({ length: 50 }, (_, key) => line(key))
// Divider that goes in above the position being read (from line 30).
const CHANGE: KeyedLogLine = {
  ...line(5),
  key: 1000,
  text: "",
  divider: {
    kind: "change",
    what: "Saved",
    uncertain: false,
    localClock: false,
    operation: 1,
  },
}
const CHANGED = [...LINES.slice(0, 6), CHANGE, ...LINES.slice(6)]

const view = (lines: KeyedLogLine[], props: Partial<LogViewProps> = {}) => {
  count = lines.length
  return (
    <LogView
      podChoice={null}
      containers={["app"]}
      container="app"
      reading={readingOf()}
      lines={lines}
      status="streaming"
      error=""
      reconnecting=""
      waiting=""
      dropped={false}
      options={OPTIONS}
      onContainerChange={() => {}}
      onOptionsChange={() => {}}
      onRetry={() => {}}
      {...props}
    />
  )
}
const marked = () => box().textContent?.includes("Saved from this app") ?? false
const select = (isCollapsed: boolean) =>
  vi.spyOn(window, "getSelection").mockReturnValue({
    isCollapsed,
    anchorNode: null,
    focusNode: null,
    toString: () => "",
  } as unknown as Selection)

it("shows a change divider that arrives while following the end, and keeps following the end", () => {
  const { rerender } = render(view(LINES))
  rerender(view(CHANGED))
  expect(marked()).toBe(true)
  expect(box().scrollTop).toBe(510)
  rerender(view([...CHANGED, line(50)]))
  expect(box().scrollTop).toBe(520)
})

it("does not move the line being read when a change divider goes in above while reading back", () => {
  const { rerender } = render(view(LINES))
  box().scrollTop = 300
  fireEvent.scroll(box())
  rerender(view(CHANGED))
  expect(marked()).toBe(true)
  // Advance by the one line inserted above, showing the same line at the same position.
  const row = [...(box().firstElementChild?.children ?? [])].findIndex(
    (element) => element.textContent?.includes("line 30"),
  )
  expect(row * 10 - box().scrollTop).toBe(0)
  // Do not scroll to the end even when lines keep arriving.
  const kept = box().scrollTop
  rerender(view([...CHANGED, line(50)]))
  expect(box().scrollTop).toBe(kept)
})

it("does not change the rendering while body text is selected, and shows the divider after the selection is gone", () => {
  const { rerender } = render(view(LINES))
  box().scrollTop = 300
  fireEvent.scroll(box())
  select(false)
  const body = box().firstElementChild
  rerender(view(CHANGED))
  expect(marked()).toBe(false)
  expect(box().firstElementChild).toBe(body)
  expect(box().scrollTop).toBe(300)

  select(true)
  rerender(view([...CHANGED, line(50)]))
  expect(marked()).toBe(true)
  expect(box().scrollTop).toBe(310)
})
