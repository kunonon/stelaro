import { cleanup, render, screen } from "@testing-library/react"
import { afterEach, expect, it } from "vitest"
import { LogView } from "@/adapter/in/components/LogView"
import { readingOf } from "@/adapter/in/components/tests/log-reading"
import type { KeyedLogLine } from "@/adapter/in/hooks/log-follow"
import { DEFAULT_SETTINGS } from "@/domain/settings"
import { logSource } from "@/domain/tests/log-source"

const DEFAULT_OPTIONS = {
  ...DEFAULT_SETTINGS.logView,
  autoScroll: true,
  events: false,
}

afterEach(cleanup)

const T = "2026-01-01T00:00:00.000000000Z"

function view(lines: KeyedLogLine[], separators: boolean, wrap = false) {
  return (
    <LogView
      podChoice={{
        pods: ["web-1", "web-2"],
        pod: "",
        error: "",
        onChange: () => {},
      }}
      names={{ label: "Pod names", of: ({ pod }) => pod }}
      containers={["app"]}
      container="app"
      lines={lines}
      status="streaming"
      error=""
      reconnecting=""
      dropped={false}
      options={{ ...DEFAULT_OPTIONS, timestamps: "utc", separators, wrap }}
      onContainerChange={() => {}}
      onOptionsChange={() => {}}
      reading={readingOf()}
      waiting=""
      onRetry={() => {}}
    />
  )
}
function show(lines: KeyedLogLine[], separators: boolean) {
  render(view(lines, separators))
  return screen.getByRole("log")
}

// A colored line, a line without color, a line with only color codes, and a line without a time.
const COLORED: KeyedLogLine[] = [
  {
    key: 0,
    source: logSource("web-1"),
    time: T,
    text: "\x1b[32mINFO\x1b[0m ok",
  },
  { key: 1, source: logSource("web-2"), time: T, text: "plain" },
  {
    key: 2,
    source: logSource("web-1"),
    time: null,
    text: "\x1b[1;31mERROR\x1b[0m bad",
  },
  { key: 3, source: logSource("web-2"), time: T, text: "\x1b[0m" },
]

it("shows colored lines with color classes and the body as text without colors (no rules)", () => {
  const box = show(COLORED, false)
  expect(box.textContent).toBe(
    [
      `[web-1] ${T} INFO ok`,
      `[web-2] ${T} plain`,
      "[web-1] ERROR bad",
      `[web-2] ${T} `,
    ].join("\n"),
  )
  expect(box.textContent).not.toContain("\x1b")
  expect(box.textContent).not.toContain("[32m")
  expect(box.querySelector(".text-ansi-2")?.textContent).toBe("INFO")
  const error = box.querySelector(".text-ansi-1")
  expect(error?.textContent).toBe("ERROR")
  expect(error?.className).toContain("font-semibold")
})

it("shows colored lines with color classes and the body as text without colors (with rules)", () => {
  const box = show(COLORED, true)
  const rows = [...box.querySelectorAll(".border-b")].map(
    (row) => row.textContent,
  )
  expect(rows).toEqual([
    `[web-1] ${T} INFO ok`,
    `[web-2] ${T} plain`,
    "[web-1] ERROR bad",
    `[web-2] ${T} `,
  ])
  expect(box.textContent).not.toContain("\x1b")
  expect(box.querySelector(".text-ansi-2")?.textContent).toBe("INFO")
})

it("gives a line with only color codes and no prefix the height of one line even with rules", () => {
  render(
    <LogView
      podChoice={null}
      containers={["app"]}
      container="app"
      lines={[
        { key: 0, source: logSource("web-1"), time: T, text: "\x1b[0m" },
        { key: 1, source: logSource("web-1"), time: T, text: "" },
      ]}
      status="streaming"
      error=""
      reconnecting=""
      dropped={false}
      options={{ ...DEFAULT_OPTIONS, separators: true }}
      onContainerChange={() => {}}
      onOptionsChange={() => {}}
      reading={readingOf()}
      waiting=""
      onRetry={() => {}}
    />,
  )
  const rows = [...screen.getByRole("log").querySelectorAll(".border-b")]
  expect(rows.map((row) => row.textContent)).toEqual(["\u200b", "\u200b"])
})

it("emits a block of lines without color codes as one string", () => {
  const box = show(
    [
      { key: 0, source: logSource("web-1"), time: T, text: "a" },
      {
        key: 1,
        source: logSource("web-2"),
        time: null,
        text: "plain [32m text",
      },
    ],
    false,
  )
  const chunks = box.firstElementChild?.children ?? []
  expect(chunks).toHaveLength(1)
  expect(chunks[0].childNodes).toHaveLength(1)
  expect(chunks[0].firstChild?.nodeType).toBe(Node.TEXT_NODE)
  expect(box.textContent).toBe(`[web-1] ${T} a\n[web-2] plain [32m text`)
})

it.each([
  ["without color codes", ""],
  ["with color codes", "\x1b[32m"],
])(
  "%s: splitting the body into blocks of about 100 lines does not change the text, and discarding the head and adding lines does not recreate the middle blocks",
  (_, color) => {
    const source = logSource("web-1")
    // The last lines of blocks (99 and 299) and the last line of the body are empty.
    const lines = Array.from({ length: 351 }, (_, key) => ({
      key,
      source,
      time: null,
      text: key % 100 === 99 || key === 350 ? "" : `${color}line ${key}`,
    }))
    const textOf = (shown: typeof lines) =>
      shown.map(({ text }) => `[web-1] ${text.replace(color, "")}`).join("\n")
    const { rerender } = render(view(lines.slice(20, 330), false))
    const box = screen.getByRole("log")
    const chunks = () => [...(box.firstElementChild?.children ?? [])]
    const before = chunks()
    expect(before).toHaveLength(4)
    expect(before[0].textContent?.endsWith("[web-1] \n")).toBe(true)
    expect(box.textContent).toBe(textOf(lines.slice(20, 330)))

    const kept = before[1].firstChild
    rerender(view(lines.slice(30), false))
    expect(box.textContent).toBe(textOf(lines.slice(30)))
    expect(chunks().every((chunk, at) => chunk === before[at])).toBe(true)
    expect(chunks()[1].firstChild).toBe(kept)
    // Without wrapping, make it the width of the longest line.
    expect(box.firstElementChild?.className).toBe("w-max min-w-full")
    rerender(view(lines.slice(30), false, true))
    expect(box.firstElementChild?.className).toBe("")
  },
)
