import { expect, it } from "vitest"
import {
  logBars as logBarsOf,
  MAX_BARS,
} from "@/adapter/in/components/log-bars"

const logBars = (
  lines: Iterable<ReturnType<typeof line> & { divider?: { missed?: boolean } }>,
) => logBarsOf(lines, ({ pod }) => pod)

const at = (seconds: number) =>
  `${new Date(Date.UTC(2026, 11, 6) + seconds * 1000).toISOString().slice(0, 19)}.000000000Z`
const line = (key: number, time: string | null, pod = "web-1") => ({
  key,
  pod,
  time,
})

it("counts with the narrowest width that fits within 60 bars, keeping each slot's first line and per-Pod counts", () => {
  const found = logBars([
    line(0, at(0)),
    line(1, at(0), "web-2"),
    line(2, at(0)),
    line(3, at(2)),
  ])
  expect(found?.width).toBe(1000)
  expect(found?.bars.map((bar) => [bar.count, bar.key])).toEqual([
    [3, 0],
    [0, null],
    [1, 3],
  ])
  expect(found?.bars[0].pods).toEqual([
    ["web-1", 2],
    ["web-2", 1],
  ])
})

it("does not count dividers or lines without a time, and shows nothing with fewer than 2 slots that have lines", () => {
  expect(logBars([])).toBeNull()
  expect(logBars([line(0, at(0)), line(1, null)])).toBeNull()
  expect(
    logBars([line(0, at(0)), { ...line(1, at(100)), divider: {} }]),
  ).toBeNull()
})

it("sets the possibly-missing marker only on slots with a divider for an intermediate run that could not be read", () => {
  const restart = (key: number, seconds: number, missed: boolean) => ({
    ...line(key, at(seconds)),
    divider: { missed },
  })
  const found = logBars([
    line(0, at(0)),
    restart(1, 1, false),
    restart(2, 2, true),
    line(3, at(2)),
  ])
  expect(found?.bars.map((bar) => [bar.count, bar.missed])).toEqual([
    [1, false],
    [0, false],
    [1, true],
  ])
})

it("always puts the possibly-missing marker on a slot that has lines", () => {
  const missed = (key: number, seconds: number, pod = "web-1") => ({
    ...line(key, at(seconds), pod),
    divider: { missed: true },
  })
  const marks = (lines: Parameters<typeof logBars>[0]) =>
    logBars(lines)?.bars.map((bar) => [bar.count, bar.missed])
  // If the divider's time slot has no lines, it is attached to the time slot of the next line of
  // the same Pod
  expect(
    marks([
      line(0, at(0)),
      missed(1, 1),
      line(2, at(2), "web-2"),
      line(3, at(3)),
    ]),
  ).toEqual([
    [1, false],
    [0, false],
    [1, false],
    [1, true],
  ])
  // If there is no line of the new run yet, it is attached to the last time slot
  expect(marks([line(0, at(0)), line(1, at(1)), missed(2, 9)])).toEqual([
    [1, false],
    [1, true],
  ])
})

it("uses a multiple of a day as the width for ranges over 60 days", () => {
  const found = logBars([line(0, at(0)), line(1, at(400 * 86_400))])
  expect(found).not.toBeNull()
  expect(found?.bars.length).toBeLessThanOrEqual(MAX_BARS)
  expect((found?.width ?? 0) % 86_400_000).toBe(0)
  expect(found?.bars[found.bars.length - 1].count).toBe(1)
})
