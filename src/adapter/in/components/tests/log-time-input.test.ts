import { afterEach, expect, it, vi } from "vitest"
import { parseLogTime } from "@/adapter/in/components/log-time-input"

afterEach(() => vi.unstubAllEnvs())

const NOW = Date.parse("2026-12-23T03:30:00Z")
const read = (text: string, utc = false) => {
  const parsed = parseLogTime(text, NOW, utc)
  return "time" in parsed ? parsed.time : parsed.error
}

it("reads durations, times, datetimes and RFC 3339, taking those without a time zone as in the chosen zone", () => {
  vi.stubEnv("TZ", "Asia/Tokyo")
  expect(read("15m")).toBe("2026-12-23T03:15:00.000Z")
  expect(read(" 1h30m ")).toBe("2026-12-23T02:00:00.000Z")
  expect(read("2d")).toBe("2026-12-21T03:30:00.000Z")
  // 12:30 in the local time zone
  expect(read("10:30")).toBe("2026-12-23T01:30:00.000Z")
  expect(read("10:30:15")).toBe("2026-12-23T01:30:15.000Z")
  expect(read("2026-12-22 10:30")).toBe("2026-12-22T01:30:00.000Z")
  expect(read("2026-12-22 10:30", true)).toBe("2026-12-22T10:30:00.000Z")
  expect(read("2026-12-22T10:30:15.123456789Z")).toBe(
    "2026-12-22T10:30:15.123Z",
  )
  expect(read("2026-12-22 10:30:15 +0100")).toBe("2026-12-22T09:30:15.000Z")
})

it("a time not yet reached means yesterday, and a future with a date is refused", () => {
  vi.stubEnv("TZ", "Asia/Tokyo")
  expect(read("13:00")).toBe("2026-12-22T04:00:00.000Z")
  expect(read("10:30", true)).toBe("2026-12-22T10:30:00.000Z")
  expect(read("2027-01-01 00:00")).toBe("That time is in the future.")
})

it.each([
  "",
  "abc",
  "25:00",
  "10:75",
  "15",
  "15x",
  "2026-02-30 10:00",
  "2026-12-23",
])("cannot read %s", (text) => {
  expect(read(text)).toMatch(/^Enter a time such as/)
})
