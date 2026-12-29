import { expect, it } from "vitest"
import { agoText, readAgoNote, staleAge } from "@/domain/freshness"

const MIN = 60_000

it("writes elapsed time in a single unit", () => {
  expect(
    [40_000, 4 * MIN, 200 * MIN, 24 * 60 * MIN, 50 * 60 * MIN].map(agoText),
  ).toEqual(["40 sec", "4 min", "3 hr", "1 day", "2 days"])
})

it("shows staleness only when nothing newer arrives past 3 times the wait", () => {
  const shown = { since: 0, failed: false }
  expect(staleAge(0, 30_000, 10_000, shown)).toBeUndefined()
  expect(staleAge(0, 31_000, 10_000, shown)).toBe("31 sec old")
  expect(staleAge(0, 4 * MIN, 10_000, shown)).toBe("4 min old")
  expect(staleAge(null, 4 * MIN, 10_000, shown)).toBeUndefined()
  // It is not refreshed automatically.
  expect(staleAge(0, 4 * MIN, Number.POSITIVE_INFINITY, shown)).toBeUndefined()
})

it("does not show it right after returning to a hidden screen until a failure or 3 times the wait", () => {
  const back = 12 * MIN
  const shown = { since: back, failed: false }
  expect(staleAge(0, back + 1_000, 10_000, shown)).toBeUndefined()
  expect(staleAge(0, back + 1_000, 10_000, { ...shown, failed: true })).toBe(
    "12 min old",
  )
  expect(staleAge(0, back + 31_000, 10_000, shown)).toBe("12 min old")
})

it("adds elapsed time to a delete question only when read 1 minute or more ago", () => {
  expect(readAgoNote(0, 59_000)).toBe("")
  expect(readAgoNote(null, 59_000)).toBe("")
  expect(readAgoNote(0, 4 * MIN)).toBe(" Its state was read 4 min ago.")
})
