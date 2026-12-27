import { cleanup, fireEvent, render, screen } from "@testing-library/react"
import { afterEach, beforeEach, expect, it, vi } from "vitest"
import { LogView, type LogViewProps } from "@/adapter/in/components/LogView"
import { readingOf } from "@/adapter/in/components/tests/log-reading"
import type { LogSource } from "@/domain/log-sources"
import { DEFAULT_SETTINGS } from "@/domain/settings"
import { logSource } from "@/domain/tests/log-source"

const DEFAULT_OPTIONS = {
  ...DEFAULT_SETTINGS.logView,
  autoScroll: true,
  events: false,
}

// Divider times are shown in the local time zone, so fix the time zone for the test.
beforeEach(() => vi.stubEnv("TZ", "UTC"))
afterEach(() => {
  cleanup()
  vi.unstubAllEnvs()
})

const T1 = "2026-12-06T10:00:01.000000000Z"
const T2 = "2026-12-06T10:00:02.000000000Z"
const LOCAL_T2 = "2026-12-06 10:00:02.000 +00:00"
const UNKNOWN = "previous run: reason unknown"
const RESTART = {
  kind: "restart" as const,
  missed: false,
  ended: null,
}

const props = (overrides: Partial<LogViewProps> = {}): LogViewProps => ({
  podChoice: null,
  containers: ["app"],
  container: "app",
  reading: readingOf(),
  lines: [],
  status: "streaming",
  error: "",
  reconnecting: "",
  waiting: "",
  dropped: false,
  options: DEFAULT_OPTIONS,
  onContainerChange: () => {},
  onOptionsChange: () => {},
  onRetry: () => {},
  ...overrides,
})

const podChoice = (
  overrides: Partial<NonNullable<LogViewProps["podChoice"]>> = {},
): NonNullable<LogViewProps["podChoice"]> => ({
  pods: ["web-1", "web-2"],
  pod: "",
  error: "",
  onChange: () => {},
  ...overrides,
})

const POD_NAMES = { label: "Pod names", of: ({ pod }: LogSource) => pod }

const logText = () => screen.getByRole("log").textContent

// Notice of the range read. Excludes the waiting-for-lines indicator inside the log.
const rangeNote = () =>
  screen
    .queryAllByRole("status")
    .find((element) => !element.closest('[role="log"]'))

it("reports a divider where the lines of an intermediate run could not be read with the divider text, without silently skipping it", () => {
  const lines = [
    { source: logSource("web-1"), time: T1, text: "before", key: 0 },
    {
      source: logSource("web-1"),
      time: T2,
      text: "",
      divider: { ...RESTART, missed: true },
      key: 1,
    },
  ]
  render(<LogView {...props({ lines })} />)
  expect(logText()).toBe(
    `before\n── Container restarted at ${LOCAL_T2} (could not read the logs of a run in between) · ${UNKNOWN} ──`,
  )
})

it("shows a restart divider as one line, using the Pod name when showing together with Pod names on", () => {
  const lines = [
    { source: logSource("web-1"), time: T1, text: "before", key: 0 },
    {
      source: logSource("web-1"),
      time: T2,
      text: "",
      divider: RESTART,
      key: 1,
    },
    {
      source: logSource("web-1"),
      time: null,
      text: "",
      divider: RESTART,
      key: 2,
    },
  ]
  const { rerender } = render(<LogView {...props({ lines })} />)
  expect(logText()).toBe(
    `before\n── Container restarted at ${LOCAL_T2} · ${UNKNOWN} ──\n── Container restarted · ${UNKNOWN} ──`,
  )

  // Even with times shown, dividers get no prefix.
  const timestamps = {
    ...DEFAULT_OPTIONS,
    timestamps: "utc" as const,
  }
  rerender(<LogView {...props({ lines, options: timestamps })} />)
  expect(logText()).toBe(
    `${T1} before\n── Container restarted at ${T2} · ${UNKNOWN} ──\n── Container restarted · ${UNKNOWN} ──`,
  )

  // One line with rules drawn too.
  const separators = { ...DEFAULT_OPTIONS, separators: true }
  rerender(<LogView {...props({ lines, options: separators })} />)
  expect(
    screen.getByText(`── Container restarted at ${LOCAL_T2} · ${UNKNOWN} ──`),
  ).toBeTruthy()

  const podNames = { ...DEFAULT_OPTIONS, podNames: true }
  rerender(
    <LogView {...props({ lines, names: POD_NAMES, options: podNames })} />,
  )
  expect(logText()).toBe(
    `[web-1] before\n── web-1 restarted at ${LOCAL_T2} · ${UNKNOWN} ──\n── web-1 restarted · ${UNKNOWN} ──`,
  )
})

it("shows the reason while waiting, and makes the status text say it is waiting", () => {
  render(
    <LogView
      {...props({ status: "waiting", waiting: "web-1: CrashLoopBackOff" })}
    />,
  )
  expect(screen.getByText("Waiting for the container…")).toBeTruthy()
  expect(screen.getByText("web-1: CrashLoopBackOff")).toBeTruthy()
})

it("shows Retry only when there is a failure reason, and requests a restart when pressed (also when one fails while showing together)", () => {
  const onRetry = vi.fn()
  const { rerender } = render(<LogView {...props({ onRetry })} />)
  expect(screen.queryByRole("button", { name: "Retry" })).toBeNull()

  // Other Pods are being followed and have not ended.
  rerender(
    <LogView
      {...props({ onRetry, status: "streaming", error: "web-1: Unauthorized" })}
    />,
  )
  fireEvent.click(screen.getByRole("button", { name: "Retry" }))
  expect(onRetry).toHaveBeenCalledTimes(1)

  // Not shown when it ended without failure.
  rerender(<LogView {...props({ onRetry, status: "ended" })} />)
  expect(screen.queryByRole("button", { name: "Retry" })).toBeNull()
})

it("shows the sentence when only some are being read", () => {
  const followNote = "Following 20 of 5,000+ pods"
  render(<LogView {...props({ podChoice: podChoice(), followNote })} />)
  expect(screen.getByText(followNote)).toBeTruthy()
})

it("does not allow choosing Previous run when there is none, and requests the switch when chosen", () => {
  const onChange = vi.fn()
  const option = (name: string) =>
    screen.getByRole<HTMLOptionElement>("option", { name })
  const { rerender } = render(
    <LogView {...props({ reading: readingOf({ onChange }) })} />,
  )
  expect(option("Previous run (no restarts)").disabled).toBe(true)

  rerender(
    <LogView
      {...props({ reading: readingOf({ onChange, previousAvailable: true }) })}
    />,
  )
  expect(option("Previous run").disabled).toBe(false)
  fireEvent.change(screen.getByRole("combobox", { name: "Log range" }), {
    target: { value: "previous" },
  })
  expect(onChange).toHaveBeenCalledWith("previous")
})

it("shows Loading… while reading a previous run and Previous run when done, and reports the range read", () => {
  const reading = readingOf({ value: "previous", previousAvailable: true })
  const { rerender } = render(<LogView {...props({ reading })} />)
  expect(screen.getByText("Loading…")).toBeTruthy()
  expect(rangeNote()?.textContent).toBe(
    "Read up to the last 5,000 lines of the previous run.",
  )

  rerender(<LogView {...props({ reading, status: "ended" })} />)
  expect(screen.queryByText("Stream ended")).toBeNull()
  expect(
    screen.getAllByText("Previous run").some((node) => node.tagName === "SPAN"),
  ).toBe(true)

  // When it could not be read, show that it ended and why.
  rerender(
    <LogView {...props({ reading, status: "ended", error: "not found" })} />,
  )
  expect(screen.getByText("Stream ended")).toBeTruthy()

  // When showing them together.
  rerender(
    <LogView
      {...props({
        reading,
        podChoice: podChoice(),
        names: POD_NAMES,
      })}
    />,
  )
  expect(rangeNote()?.textContent).toBe(
    "Read up to the last 5,000 lines of the previous run of each pod.",
  )
})
