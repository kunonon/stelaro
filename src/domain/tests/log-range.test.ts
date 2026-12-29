import { expect, it } from "vitest"
import type { PodLogLine } from "@/domain/log"
import {
  cutRange,
  placeAt,
  type RangeItem,
  type RangePlace,
  type RangeRead,
  rangeEnd,
} from "@/domain/log-range"
import { logSource } from "@/domain/tests/log-source"

const at = (second: string) => {
  const [whole, fraction = ""] = second.split(".")
  return `2026-12-23T10:00:${whole.padStart(2, "0")}.${fraction.padEnd(9, "0")}Z`
}

// Lines per run of one container. [seconds, body]
type Runs = [string, string][][]

const START = placeAt(at("0"))

// Returns them with the same reading method as Rust's log_range. Read while the previous run
// remains, so it can continue from partway through a run.
function readFrom(
  pod: string,
  runs: Runs,
  place: RangePlace,
  limit: number,
): RangeRead {
  const { position } = place
  const since = position.resume?.since ?? position.time
  const source = logSource(pod)
  const first =
    position.resume === null
      ? 0
      : runs.findIndex((_, run) => `${pod}-${run}` === position.resume?.run)
  const items: RangeItem[] = []
  let sent = 0
  for (let run = first; run < runs.length; run++) {
    const id = `${pod}-${run}`
    if (run > first) {
      const divider = { kind: "restart", missed: false, ended: null } as const
      items.push({
        run: id,
        line: { source, time: at(runs[run][0][0]), text: "", divider },
      })
    }
    let skip = run === first ? (position.resume?.skip ?? 0) : 0
    for (const [second, text] of runs[run]) {
      const time = at(second)
      if (time < since) continue
      if (skip > 0 && time <= position.time) {
        skip -= 1
        continue
      }
      skip = 0
      if (sent === limit) return { place, items, capped: true }
      sent += 1
      items.push({ run: id, line: { source, time, text } })
    }
  }
  return { place, items, capped: false }
}

const texts = (lines: readonly PodLogLine[]) =>
  lines.map((line) => (line.divider ? "--" : line.text))

// Reads until there is no more, returning the lines per target.
function readAll(sources: Record<string, Runs>, limit: number, start = START) {
  const places = new Map(Object.keys(sources).map((pod) => [pod, start]))
  const read = new Map<string, string[]>()
  for (let turn = 0; turn < 100; turn++) {
    const reads = Object.entries(sources).map(([pod, runs]) => ({
      pod,
      read: readFrom(pod, runs, places.get(pod) ?? start, limit),
    }))
    const end = rangeEnd(reads.map(({ read }) => read))
    let added = 0
    for (const { pod, read: part } of reads) {
      const { lines, next } = cutRange(part, end)
      added += lines.length
      places.set(pod, next)
      read.set(pod, [...(read.get(pod) ?? []), ...texts(lines)])
      for (const { time } of lines)
        expect(end === null || (time ?? "") <= end).toBe(true)
    }
    if (end === null) return read
    expect(added).toBeGreaterThan(0)
  }
  throw new Error("reading does not finish")
}

const SOURCES: Record<string, Runs> = {
  // Lines with the same time continue across runs. Times of standard error lines go back and forth.
  web: [
    [
      ["1.1", "w1"],
      ["2.5", "w2"],
      ["2.5", "w3"],
      ["2.5", "w4"],
      ["2.9", "w5"],
      ["2.8", "w6"],
      ["2.9", "w7"],
    ],
    [
      ["3.0", "w8"],
      ["3.0", "w9"],
      ["9.0", "w10"],
    ],
  ],
  // Writes only a little.
  api: [
    [
      ["2.5", "a1"],
      ["3.0", "a2"],
    ],
  ],
  // Writes a lot.
  busy: [
    Array.from({ length: 40 }, (_, n): [string, string] => [
      `${2 + Math.floor(n / 10)}.${n % 10 < 5 ? 1 : 7}`,
      `b${n}`,
    ]),
  ],
  // Goes back and forth across second boundaries.
  mixed: [
    [
      ["1.1", "m1"],
      ["4.9", "m2"],
      ["5.1", "m3"],
      ["6.0", "m4"],
      ["5.9", "m5"],
      ["6.2", "m6"],
      ["7.1", "m7"],
      ["6.9", "m8"],
      ["8.0", "m9"],
    ],
  ],
  silent: [[]],
}

it("wherever it is cut, lines read in continuation equal those read at once, with no lines or dividers of the same time duplicated or missing", () => {
  const whole = readAll(SOURCES, 1000)
  expect(whole.get("web")).toHaveLength(11)
  expect(whole.get("busy")).toHaveLength(40)
  for (let limit = 1; limit <= 12; limit++)
    expect(readAll(SOURCES, limit)).toEqual(whole)
  // Lines before the start time (m2) are not shown even on re-read, and are not included in the
  // number skipped.
  const only = { mixed: SOURCES.mixed }
  const later = placeAt(at("5"))
  expect(readAll(only, 1000, later).get("mixed")).toHaveLength(7)
  for (let limit = 1; limit <= 8; limit++)
    expect(readAll(only, limit, later)).toEqual(readAll(only, 1000, later))
})

it("limits the range to the time up to which the cut-off targets have all lines, and leaves the end undecided if none was cut off", () => {
  const read = (seconds: string[], capped: boolean): RangeRead => ({
    place: START,
    capped,
    items: seconds.map((second) => ({
      run: "r",
      line: { source: logSource("web"), time: at(second), text: second },
    })),
  })
  expect(rangeEnd([read(["1", "9"], false)])).toBeNull()
  expect(
    rangeEnd([
      read(["1", "5"], true),
      read(["1", "3"], true),
      read(["9"], false),
    ]),
  ).toBe(at("3"))
  expect(texts(cutRange(read(["1", "3", "4"], false), at("3")).lines)).toEqual([
    "1",
    "3",
  ])
})

it("does not change the position of targets with no lines in the range, and continues from the start of the later run if only a divider entered", () => {
  const place: RangePlace = {
    position: {
      time: at("2.5"),
      resume: { run: "a", since: at("1"), skip: 3 },
    },
    recent: [at("1.2"), at("2.5"), at("2.5")],
  }
  const divider: RangeItem = {
    run: "b",
    line: {
      source: logSource("web"),
      time: at("4"),
      text: "",
      divider: { kind: "restart", missed: false, ended: null },
    },
  }
  const line: RangeItem = {
    run: "b",
    line: { source: logSource("web"), time: at("6"), text: "x" },
  }
  const read = { place, items: [divider, line], capped: false }
  expect(cutRange(read, at("3"))).toEqual({ lines: [], next: place })
  expect(cutRange(read, at("5")).next.position).toEqual({
    time: at("2.5"),
    resume: { run: "b", since: at("1"), skip: 0 },
  })
  expect(cutRange(read, null).next.position).toEqual({
    time: at("6"),
    resume: { run: "b", since: at("5"), skip: 1 },
  })
})

it("also counts the earlier lines that fall within the part to be re-read, and not those that fell out of it", () => {
  const items = ["2.6", "2.7"].map(
    (second): RangeItem => ({
      run: "a",
      line: { source: logSource("web"), time: at(second), text: second },
    }),
  )
  const next = (recent: string[]) =>
    cutRange(
      {
        place: {
          position: {
            time: at(recent[recent.length - 1]),
            resume: { run: "a", since: at("0"), skip: recent.length },
          },
          recent: recent.map(at),
        },
        items,
        capped: true,
      },
      null,
    ).next.position
  expect(next(["0.5", "1.2", "2.5"])).toEqual({
    time: at("2.7"),
    resume: { run: "a", since: at("1"), skip: 4 },
  })
  expect(next(["0.5", "0.6"]).resume?.skip).toBe(2)
})
