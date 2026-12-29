import { cleanup, fireEvent, render, screen } from "@testing-library/react"
import { afterEach, expect, it } from "vitest"
import { LogView, type LogViewProps } from "@/adapter/in/components/LogView"
import { readingOf } from "@/adapter/in/components/tests/log-reading"
import { DEFAULT_SETTINGS } from "@/domain/settings"
import { logSource } from "@/domain/tests/log-source"

const DEFAULT_OPTIONS = {
  ...DEFAULT_SETTINGS.logView,
  autoScroll: true,
  events: false,
}

afterEach(cleanup)

const linesOf = (count: number) =>
  Array.from({ length: count }, (_, at) => ({
    source: logSource("web-1"),
    time: null,
    text: `line ${at}`,
    key: at,
  }))

const props = (overrides: Partial<LogViewProps> = {}): LogViewProps => ({
  podChoice: null,
  containers: [],
  container: "",
  lines: [],
  status: "streaming",
  error: "",
  reconnecting: "",
  waiting: "",
  reading: readingOf(),
  onRetry: () => {},
  dropped: false,
  options: DEFAULT_OPTIONS,
  onContainerChange: () => {},
  onOptionsChange: () => {},
  ...overrides,
})

// jsdom does not compute layout, so fix the content and frame heights.
function layout(box: HTMLElement, scrollHeight: number) {
  Object.defineProperty(box, "scrollHeight", {
    configurable: true,
    value: scrollHeight,
  })
  Object.defineProperty(box, "clientHeight", { configurable: true, value: 100 })
}

// Notice of the range read. Excludes the waiting-for-lines indicator inside the log.
const rangeNote = () =>
  screen
    .queryAllByRole("status")
    .find((element) => !element.closest('[role="log"]'))

it("does not scroll while reading back even with Auto-scroll on, and scrolls again on returning near the end", () => {
  const { rerender } = render(<LogView {...props({ lines: linesOf(1) })} />)
  const box = screen.getByRole("log")
  layout(box, 1000)

  // While at the end, scroll to the end when lines arrive.
  rerender(<LogView {...props({ lines: linesOf(2) })} />)
  expect(box.scrollTop).toBe(1000)

  // After scrolling up, the position does not move even when lines arrive.
  box.scrollTop = 300
  fireEvent.scroll(box)
  rerender(<LogView {...props({ lines: linesOf(3) })} />)
  expect(box.scrollTop).toBe(300)

  // Returning to within 48px of the end (frame bottom at 852 or more) scrolls again.
  box.scrollTop = 852
  fireEvent.scroll(box)
  rerender(<LogView {...props({ lines: linesOf(4) })} />)
  expect(box.scrollTop).toBe(1000)
})

it("scrolls to the end from the next line when lines become empty while reading back (on reselection)", () => {
  const { rerender } = render(<LogView {...props({ lines: linesOf(3) })} />)
  const box = screen.getByRole("log")
  layout(box, 1000)
  box.scrollTop = 300
  fireEvent.scroll(box)

  rerender(<LogView {...props({ lines: [] })} />)
  rerender(<LogView {...props({ lines: linesOf(1) })} />)
  expect(box.scrollTop).toBe(1000)
})

it("scrolls to the end and resumes following when Auto-scroll is turned back on, even while reading back", () => {
  const off = { ...DEFAULT_OPTIONS, autoScroll: false }
  const { rerender } = render(
    <LogView {...props({ lines: linesOf(1), options: off })} />,
  )
  const box = screen.getByRole("log")
  layout(box, 1000)
  box.scrollTop = 300
  fireEvent.scroll(box)

  rerender(<LogView {...props({ lines: linesOf(1) })} />)
  expect(box.scrollTop).toBe(1000)
  // After turning it back on, the end is being viewed, so it scrolls when lines arrive.
  layout(box, 1200)
  rerender(<LogView {...props({ lines: linesOf(2) })} />)
  expect(box.scrollTop).toBe(1200)
})

it("shows the given initial place without scrolling to the end, and does not move when lines arrive", () => {
  const top = Object.getOwnPropertyDescriptor(
    HTMLElement.prototype,
    "offsetTop",
  )
  // Treat a line as 20px.
  Object.defineProperty(HTMLElement.prototype, "offsetTop", {
    configurable: true,
    get(this: HTMLElement) {
      return Array.from(this.parentElement?.children ?? []).indexOf(this) * 20
    },
  })
  try {
    const { rerender } = render(
      <LogView
        {...props({ lines: linesOf(50), place: { key: 30, offset: -5 } })}
      />,
    )
    const box = screen.getByRole("log")
    layout(box, 1000)
    expect(box.scrollTop).toBe(605)
    rerender(
      <LogView
        {...props({ lines: linesOf(51), place: { key: 30, offset: -5 } })}
      />,
    )
    expect(box.scrollTop).toBe(605)
  } finally {
    if (top) Object.defineProperty(HTMLElement.prototype, "offsetTop", top)
  }
})

it("reports above the log the range read on opening and the retention limit, switching the text once discarding starts", () => {
  const { rerender } = render(<LogView {...props()} />)
  expect(rangeNote()?.textContent).toBe(
    "Read up to the last 5,000 lines. Only the newest 5,000 lines are kept.",
  )

  rerender(<LogView {...props({ dropped: true })} />)
  expect(rangeNote()?.textContent).toBe(
    "Showing the newest 5,000 lines. Older lines were dropped.",
  )

  // Not shown while not following.
  rerender(<LogView {...props({ status: "idle" })} />)
  expect(rangeNote()).toBeUndefined()
})

it("shows that child Pods together read up to 5,000 lines per Pod and keep the newest 5,000 lines combined", () => {
  render(
    <LogView
      {...props({
        podChoice: {
          pods: ["web-1", "web-2"],
          pod: "",
          error: "",
          onChange: () => {},
        },
        names: { label: "Pod names", of: ({ pod }) => pod },
      })}
    />,
  )
  expect(rangeNote()?.textContent).toBe(
    "Read up to the last 5,000 lines of each pod and kept the newest 5,000 across pods.",
  )
})
