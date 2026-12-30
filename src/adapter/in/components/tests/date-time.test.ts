import { expect, it, vi } from "vitest"
import { daySeconds, localTime } from "@/adapter/in/components/date-time"

it("converts an API time to a date and time in the local time zone", () => {
  // The development container is in UTC, so fix a time zone that also exposes the mistake of
  // showing UTC as is
  vi.stubEnv("TZ", "Asia/Tokyo")
  try {
    expect(localTime("2026-12-06T10:00:05Z")).toBe("2026-12-06 19:00:05")
    // Crosses the date boundary
    expect(localTime("2026-12-31T20:30:00Z")).toBe("2027-01-01 05:30:00")
  } finally {
    vi.unstubAllEnvs()
  }
  // An unreadable value is shown as is
  expect(localTime("soon")).toBe("soon")
})

it("a time with seconds gets a date unless it is today", () => {
  const at = new Date(2026, 11, 22, 18, 20, 11).getTime()
  const day = (date: number) => new Date(2026, 11, date, 23, 59).getTime()
  expect(daySeconds(at, day(22))).toBe("18:20:11")
  expect(daySeconds(at, day(23))).toBe("2026-12-22 18:20:11")
})
