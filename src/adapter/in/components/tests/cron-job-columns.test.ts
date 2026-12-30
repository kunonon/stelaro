import { expect, it } from "vitest"
import { cronJobColumns } from "@/adapter/in/components/cron-job-columns"
import { sortRows } from "@/domain/columns"
import type { ResourceRow } from "@/domain/resource"

const NOW = Date.parse("2026-12-23T12:00:30Z")
const row = (name: string, spec: object, status: object = {}): ResourceRow => ({
  key: name,
  name,
  namespace: "shop",
  cells: [],
  object: {
    metadata: { creationTimestamp: "2026-12-23T11:59:00Z" },
    spec: { schedule: "0 13 * * *", timeZone: "UTC", ...spec },
    status,
  },
})
const at = (time: string) => `2026-12-23T${time}Z`
const rows = [
  row("suspended", { suspend: true }),
  row("next", {}, { lastSuccessfulTime: at("10:00:30") }),
  row("unset", { timeZone: undefined }),
  row(
    "late",
    { schedule: "0 10 * * *" },
    { lastScheduleTime: "2026-12-22T10:00:00Z" },
  ),
]
const [success, next] = cronJobColumns({
  now: NOW,
  readAt: NOW,
  refresh: () => {},
  usageNote: null,
  notes: [],
  columns: [],
})
const sorted = (column: typeof next, descending = false) =>
  sortRows(rows, column.sortValue, descending).map(({ name }) => name)

it("shows the next time, delay, suspension and unknown time zone, and sorts delayed ones first", () => {
  expect(rows.map((row) => next.text?.(row))).toEqual([
    "Suspended",
    "in 59m",
    "Time zone unknown",
    "Overdue 120m",
  ])
  expect(sorted(next).slice(0, 2)).toEqual(["late", "next"])
})

it("a run that missed its starting deadline is not treated as delayed, only noted", () => {
  const missed = row(
    "missed",
    { schedule: "0 * * * *", startingDeadlineSeconds: 20 },
    { lastScheduleTime: at("09:00:00") },
  )
  expect(next.text?.(missed)).toBe("in 59m (missed)")
})

it("sorts those with no record of success as the oldest", () => {
  expect(rows.map((row) => success.text?.(row))).toEqual([
    "—",
    "120m ago",
    "—",
    "None recorded",
  ])
  expect(sorted(success).slice(0, 2)).toEqual(["late", "next"])
})

it("a schedule that passed while the list was unread is not treated as delayed, and disappeared rows show no next run", () => {
  const textAt = (readAt: number | null) =>
    cronJobColumns({
      now: NOW,
      readAt,
      refresh: () => {},
      usageNote: null,
      notes: [],
      columns: [],
    })[1].text(rows[3])
  expect(textAt(Date.parse(at("09:59:00")))).toBe("in 21h")
  expect(textAt(null)).toBe("in 21h")
  expect(textAt(NOW)).toBe("Overdue 120m")
  expect(next.kept).toBeUndefined()
})
