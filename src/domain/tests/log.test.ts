import { expect, it } from "vitest"
import {
  dividerText,
  mergeLogLines,
  stripControlSequences,
  zipLogLines,
} from "@/domain/log"

// Time is UTC with 9 digits of fractional seconds.
const at = (second: number) =>
  `2026-12-06T10:00:${String(second).padStart(2, "0")}.000000000Z`
const line = (
  pod: string,
  second: number | null,
  text = `${pod}${second}`,
) => ({
  pod,
  time: second === null ? null : at(second),
  text,
})
const texts = (lines: { text: string }[]) => lines.map((one) => one.text)

it("appends new lines at the end and inserts old lines at their time position", () => {
  const web1 = [line("web-1", 1), line("web-1", 3), line("web-1", 5)]
  // Lines of another Pod that arrive later are placed in time order even if their time is earlier.
  const merged = mergeLogLines(
    web1,
    [line("web-2", 2), line("web-2", 4), line("web-2", 6)],
    100,
  )
  expect(texts(merged)).toEqual([
    "web-11",
    "web-22",
    "web-13",
    "web-24",
    "web-15",
    "web-26",
  ])
  // The original array is not changed.
  expect(texts(web1)).toEqual(["web-11", "web-13", "web-15"])
})

it("places lines with the same time after those already there, without changing the order among arriving lines", () => {
  const merged = mergeLogLines(
    [line("web-1", 1, "a"), line("web-1", 2, "b")],
    [line("web-2", 1, "c"), line("web-2", 1, "d"), line("web-2", 2, "e")],
    100,
  )
  expect(texts(merged)).toEqual(["a", "c", "d", "b", "e"])
})

it("places a line without a time after the line that arrived just before, or at the end if it is the first", () => {
  const current = [line("web-1", 1, "a"), line("web-1", 5, "b")]
  expect(
    texts(
      mergeLogLines(
        current,
        [line("web-2", 2, "c"), line("web-2", null, "d")],
        100,
      ),
    ),
  ).toEqual(["a", "c", "d", "b"])
  expect(
    texts(mergeLogLines(current, [line("web-2", null, "d")], 100)),
  ).toEqual(["a", "b", "d"])
  // A line without a time is treated as having the time of the line just before when placing later
  // lines.
  expect(
    texts(
      mergeLogLines(
        [
          line("web-1", 1, "a"),
          line("web-1", null, "n"),
          line("web-1", 5, "b"),
        ],
        [line("web-2", 3, "c")],
        100,
      ),
    ),
  ).toEqual(["a", "n", "c", "b"])
})

it("discards from the oldest when over the limit", () => {
  const merged = mergeLogLines(
    [line("web-1", 2, "b"), line("web-1", 4, "d")],
    [line("web-2", 1, "a"), line("web-2", 3, "c")],
    3,
  )
  expect(texts(merged)).toEqual(["b", "c", "d"])
})

it("after reaching the limit, discards lines before the oldest and the untimed lines following them, with the same result as inserting then cutting", () => {
  // Compares with the result of inserting without a limit and then cutting (without a limit,
  // everything is inserted without discarding).
  const reference = (
    current: ReturnType<typeof line>[],
    incoming: ReturnType<typeof line>[],
    max: number,
  ) => mergeLogLines(current, incoming, Number.POSITIVE_INFINITY).slice(-max)
  const current = [line("a", 10), line("a", 12), line("a", null), line("a", 14)]
  const cases = [
    // Before the oldest line and lines without a time after it, lines with the same time, and new
    // lines.
    [line("b", 5), line("b", null), line("b", 10), line("b", 13)],
    // Lines with earlier times that arrive after new lines are placed after, keeping arrival order
    // (not discarded).
    [line("b", 15), line("b", 1), line("b", null)],
    // Starts with a line without a time.
    [line("b", null), line("b", 3), line("b", null), line("b", 11)],
    // Only earlier lines.
    [line("b", 1), line("b", 2), line("b", null), line("b", 3)],
  ]
  for (const incoming of cases) {
    for (const max of [2, 3, 4, 6]) {
      const kept = current.slice(-max)
      expect(texts(mergeLogLines(kept, incoming, max))).toEqual(
        texts(reference(kept, incoming, max)),
      )
    }
  }
  // At the limit, lines before the oldest line are discarded.
  expect(
    texts(mergeLogLines(current, [line("b", 5), line("b", null, "x")], 4)),
  ).toEqual(texts(current))
})

const ESC = "\x1b"
const BEL = "\x07"

it("removes color codes (CSI) and keeps the body", () => {
  expect(
    stripControlSequences(`${ESC}[32mINFO${ESC}[0m server started on :8080`),
  ).toBe("INFO server started on :8080")
  // No argument, multiple arguments, with ?, cursor movement and line erasing are also CSI.
  expect(stripControlSequences(`${ESC}[mA${ESC}[1;31;48;5;196mB`)).toBe("AB")
  expect(stripControlSequences(`${ESC}[?25lC${ESC}[2K${ESC}[10GD`)).toBe("CD")
})

it("removes OSC terminated by either BEL or ESC \\", () => {
  expect(stripControlSequences(`${ESC}]0;title${BEL}body`)).toBe("body")
  expect(
    stripControlSequences(
      `${ESC}]8;;https://example.com${ESC}\\link${ESC}]8;;${ESC}\\ end`,
    ),
  ).toBe("link end")
})

it("keeps characters that are not control sequences", () => {
  // Brackets without ESC, a lone ESC and fragments without a final character are kept as body text.
  expect(stripControlSequences("[32m not an escape [0m")).toBe(
    "[32m not an escape [0m",
  )
  expect(stripControlSequences(`a${ESC}b`)).toBe(`a${ESC}b`)
  expect(stripControlSequences(`a${ESC}[12`)).toBe(`a${ESC}[12`)
  expect(stripControlSequences(`${ESC}]0;title only`)).toBe(
    `${ESC}]0;title only`,
  )
  // The body resumes right after the final character.
  expect(stripControlSequences(`${ESC}[0mmessage`)).toBe("message")
  expect(stripControlSequences("")).toBe("")
})

it("the divider sentence adds how the previous run ended, and says reason unknown without a reason or a match", () => {
  const ended = {
    reason: "OOMKilled",
    exitCode: 137,
    startedAt: "2026-12-06T10:00:00Z",
    finishedAt: "2026-12-06T10:04:12Z",
  }
  const restart = { kind: "restart", missed: false } as const
  expect(dividerText({ ...restart, ended }, "Container", "10:32:05")).toBe(
    "── Container restarted at 10:32:05 · previous run: OOMKilled, exit code 137, ran for 4m12s ──",
  )
  expect(
    dividerText(
      // The startedAt of a run that failed to start is in 1970.
      {
        ...restart,
        ended: { ...ended, reason: null, startedAt: "1970-01-01T00:00:00Z" },
      },
      "web-1",
      "",
    ),
  ).toBe("── web-1 restarted · previous run: reason unknown, exit code 137 ──")
  expect(dividerText({ ...restart, ended: null }, "web-1", "")).toBe(
    "── web-1 restarted · previous run: reason unknown ──",
  )
  // The rest of the previous run could not be read. Whether there was any is unknown.
  expect(
    dividerText(
      { ...restart, missed: true, unsure: true, ended: null },
      "web-1",
      "",
    ),
  ).toContain("(lines before this may be missing)")
  expect(dividerText({ kind: "exit", ended }, "Container", "10:32:05")).toBe(
    "── This run ended at 10:32:05 · OOMKilled, exit code 137, ran for 4m12s ──",
  )
})

it("merges ordered line lists by time, with untimed lines following the line before", () => {
  const web = [line("web", 1), line("web", null, "trace"), line("web", 4)]
  const api = [line("api", null, "head"), line("api", 1), line("api", 3)]
  const db = [line("db", 5)]
  expect(texts([...zipLogLines([web, api, [], db])])).toEqual([
    "head",
    "web1",
    "trace",
    "api1",
    "api3",
    "web4",
    "db5",
  ])
  // With only one, it is not rebuilt.
  expect(zipLogLines([web])).toBe(web)
})
