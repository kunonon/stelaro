import { expect, it } from "vitest"
import {
  deadlineText,
  leftText,
  untilAt,
} from "@/adapter/in/components/write-access-time"

const at = (day: number, hour: number, minute: number) =>
  new Date(2026, 11, day, hour, minute).getTime()
const NOW = at(23, 18, 2)

it("the end time is the next occurrence of that time, the next day if already past", () => {
  expect(untilAt("18:30", NOW)).toBe(at(23, 18, 30))
  expect(untilAt("18:02", NOW)).toBe(at(24, 18, 2))
  expect(untilAt("9:05", NOW)).toBe(at(24, 9, 5))
  for (const wrong of ["", "24:00", "18:60", "6pm", "18"])
    expect(untilAt(wrong, NOW)).toBeNull()
})

it("the expiry text always writes the date when it differs", () => {
  expect(deadlineText(at(23, 18, 30), NOW)).toBe("at 18:30")
  expect(deadlineText(at(24, 18, 0), NOW)).toBe("tomorrow at 18:00")
  expect(deadlineText(at(25, 0, 15), NOW)).toBe("at 2026-12-25 00:15")
})

it("rounds the remaining time to minutes, writing 1 min even below a minute", () => {
  expect(leftText(NOW + 1, NOW)).toBe("1 min")
  // Stays the chosen duration even if the drawing clock is a few seconds behind
  expect(leftText(NOW + 30 * 60_000 + 9_000, NOW)).toBe("30 min")
  expect(leftText(NOW + 28 * 60_000, NOW)).toBe("28 min")
  expect(leftText(NOW + 60 * 60_000, NOW)).toBe("1 h")
  expect(leftText(at(24, 18, 1), NOW)).toBe("23 h 59 min")
})
