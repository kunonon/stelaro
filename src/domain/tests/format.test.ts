import { expect, it } from "vitest"
import { formatByteProgress, formatBytes, formatElapsed } from "@/domain/format"

const KB = 1024
const MB = KB * 1024
const GB = MB * 1024

it("shows byte counts in B, KiB, MiB, GiB and TiB", () => {
  expect(formatBytes(null)).toBe("")
  expect(formatBytes(0)).toBe("0 B")
  expect(formatBytes(512)).toBe("512 B")
  expect(formatBytes(1023)).toBe("1023 B")
  expect(formatBytes(KB)).toBe("1.0 KiB")
  expect(formatBytes(2048)).toBe("2.0 KiB")
  expect(formatBytes(3 * MB)).toBe("3.0 MiB")
  expect(formatBytes(5 * GB)).toBe("5.0 GiB")
  expect(formatBytes(2 * GB * KB)).toBe("2.0 TiB")
})

it("carries a value that rounds to 1024 up to the next unit", () => {
  expect(formatBytes(MB - 1)).toBe("1.0 MiB")
  expect(formatBytes(GB - 1)).toBe("1.0 GiB")
  // 1023.9 KiB stays 1023.9 even after rounding.
  expect(formatBytes(Math.round(1023.9 * KB))).toBe("1023.9 KiB")
})

it("keeps values larger than TiB in TiB", () => {
  expect(formatBytes(2048 * GB * KB)).toBe("2048.0 TiB")
})

it("writes both progress values in the unit of the total, and only the done amount when the total is unknown", () => {
  expect(formatByteProgress(13 * MB, 200 * MB)).toBe("13.0 of 200.0 MiB")
  expect(formatByteProgress(0, 5 * GB)).toBe("0.0 of 5.0 GiB")
  expect(formatByteProgress(10, 512)).toBe("10 of 512 B")
  expect(formatByteProgress(13 * MB, null)).toBe("13.0 MiB")
})

const SECOND = 1000
const MINUTE = 60 * SECOND
const HOUR = 60 * MINUTE
const DAY = 24 * HOUR
const YEAR = 365 * DAY

it.each([
  [0, "0s"],
  [45 * SECOND, "45s"],
  [119 * SECOND + 999, "119s"],
  [2 * MINUTE, "2m"],
  [5 * MINUTE + 30 * SECOND, "5m30s"],
  [10 * MINUTE - SECOND, "9m59s"],
  [10 * MINUTE + 59 * SECOND, "10m"],
  [3 * HOUR - SECOND, "179m"],
  [3 * HOUR, "3h"],
  [4 * HOUR + 15 * MINUTE, "4h15m"],
  [8 * HOUR - MINUTE, "7h59m"],
  [8 * HOUR + 59 * MINUTE, "8h"],
  [2 * DAY - HOUR, "47h"],
  [2 * DAY, "2d"],
  [3 * DAY + 8 * HOUR, "3d8h"],
  [8 * DAY - HOUR, "7d23h"],
  [8 * DAY + 5 * HOUR, "8d"],
  [2 * YEAR - DAY, "729d"],
  [2 * YEAR, "2y"],
  [2 * YEAR + 5 * DAY, "2y5d"],
  [8 * YEAR - DAY, "7y364d"],
  [8 * YEAR + 5 * DAY, "8y"],
])(
  "formats an elapsed time of %d ms as %s, with the same breakpoints as kubectl AGE",
  (ms, expected) => {
    expect(formatElapsed(ms)).toBe(expected)
  },
)

it("shows 0s for a negative elapsed time under 2 seconds, and empty for larger ones and non-numbers", () => {
  expect(formatElapsed(-1)).toBe("0s")
  expect(formatElapsed(-1999)).toBe("0s")
  expect(formatElapsed(-2000)).toBe("")
  expect(formatElapsed(Number.NaN)).toBe("")
})
