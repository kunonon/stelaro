import { describe, expect, it } from "vitest"
import {
  type Cron,
  isKnownZone,
  nextRun,
  nextRuns,
  parseCron,
  previousRun,
  zonedTime,
} from "@/domain/cron"

const fields = (schedule: string) => {
  const cron = parseCron(schedule)
  if (cron.kind !== "fields") throw new Error(`${schedule}: ${cron.kind}`)
  return cron as Extract<Cron, { kind: "fields" }>
}
const at = (time: string) => Date.parse(time)
const runs = (schedule: string, zone: string, from: string, count: number) =>
  nextRuns(fields(schedule), zone, at(from), count).map((run) =>
    new Date(run).toISOString().replace(":00.000Z", "Z"),
  )

describe("reading expressions", () => {
  // Both lists were matched to the results of Kubernetes 1.37 --dry-run=server.
  it.each([
    "0 0 ? * MON-fri",
    "@daily",
    "*-5 * * * *",
    "5/15 * * * *",
    "0 0 * JAN *",
    "0 0 31 2 *",
    "0 0 * * 1,",
    "  0   0 * * *  ",
  ])("reads %s, which the API server accepts", (schedule) => {
    expect(parseCron(schedule).kind).toBe("fields")
  })
  it.each([
    "0 0 * * 7",
    "@Daily",
    "0 0 0 * * *",
    "60 * * * *",
    "0 5-3 * * *",
    "*/0 * * * *",
    "0 0 1-2-3 * *",
    "1/2/3 * * * *",
    "-1 * * * *",
    "0 0 0 * *",
    "@toString",
    "",
  ])("does not read %s, which the API server rejects", (schedule) => {
    expect(parseCron(schedule).kind).toBe("invalid")
  })
  it("treats @every as a kind whose times are not computed", () => {
    expect(parseCron("@every 1h").kind).toBe("every")
  })
  it("reads TZ= and CRON_TZ= at the start of an expression as the time zone", () => {
    expect(fields("CRON_TZ=Asia/Tokyo 0 9 * * *").zone).toBe("Asia/Tokyo")
    expect(fields("TZ=UTC @hourly").zone).toBe("UTC")
    expect(fields("0 9 * * *").zone).toBeNull()
  })
})

describe("next schedule", () => {
  it("with both day and weekday written, runs if either matches. If one is *, only on days matching both", () => {
    const from = "2026-12-01T00:00:00Z" // Tuesday
    expect(runs("0 0 13 * 5", "UTC", from, 3)).toEqual([
      "2026-12-04T00:00Z",
      "2026-12-11T00:00Z",
      "2026-12-13T00:00Z",
    ])
    expect(runs("0 0 13 * *", "UTC", from, 1)).toEqual(["2026-12-13T00:00Z"])
    expect(runs("0 0 ? * 5", "UTC", from, 1)).toEqual(["2026-12-04T00:00Z"])
    // */2 is not treated as *, so it runs on odd days or Fridays.
    expect(runs("0 0 */2 * 5", "UTC", from, 3)).toEqual([
      "2026-12-03T00:00Z",
      "2026-12-04T00:00Z",
      "2026-12-05T00:00Z",
    ])
  })
  it("excludes the exact time and returns the next one", () => {
    expect(runs("*/10 * * * *", "UTC", "2026-12-23T12:10:00Z", 1)).toEqual([
      "2026-12-23T12:20Z",
    ])
  })
  it("does not run at times skipped by daylight saving, and runs twice at times that occur twice", () => {
    // 2026-03-08 has no 2 o'clock hour.
    expect(
      runs("30 2 * * *", "America/New_York", "2026-03-07T12:00:00Z", 1),
    ).toEqual(["2026-03-09T06:30Z"])
    // On 2026-11-01 the 1 o'clock hour occurs twice.
    expect(
      runs("30 1 * * *", "America/New_York", "2026-11-01T00:00:00Z", 3),
    ).toEqual(["2026-11-01T05:30Z", "2026-11-01T06:30Z", "2026-11-02T06:30Z"])
    // Other times on days when the offset changes.
    expect(
      runs("0 0,12 * * *", "America/New_York", "2026-03-08T00:00:00Z", 2),
    ).toEqual(["2026-03-08T05:00Z", "2026-03-08T16:00Z"])
  })
  it("time zones with non-hourly offsets, and daylight saving that changes by only 30 minutes", () => {
    expect(
      runs("0 9 * * *", "Asia/Kathmandu", "2026-12-23T00:00:00Z", 1),
    ).toEqual(["2026-12-23T03:15Z"])
    // On Lord Howe, 2:00 on 2026-10-04 becomes 2:30.
    expect(
      runs("15,45 2 * * *", "Australia/Lord_Howe", "2026-10-03T12:00:00Z", 2),
    ).toEqual(["2026-10-03T15:45Z", "2026-10-04T15:15Z"])
  })
  it("returns null for nonexistent dates, and searches across years for leap days", () => {
    expect(nextRun(fields("0 0 31 2 *"), "UTC", at("2026-12-23"))).toBeNull()
    expect(runs("0 0 29 2 *", "UTC", "2026-12-23T00:00:00Z", 1)).toEqual([
      "2028-02-29T00:00Z",
    ])
  })
})

describe("previous schedule", () => {
  it("returns the last schedule after after and up to until", () => {
    const cron = fields("0 * * * *")
    const range = (after: string, until: string) =>
      previousRun(cron, "UTC", { after: at(after), until: at(until) })
    expect(range("2026-12-23T08:00:00Z", "2026-12-23T12:00:00Z")).toBe(
      at("2026-12-23T12:00:00Z"),
    )
    expect(range("2026-12-23T12:00:00Z", "2026-12-23T12:59:00Z")).toBeNull()
  })
  it("matches the result of following next schedules", () => {
    for (const [schedule, zone] of [
      ["30 1 * * *", "America/New_York"],
      ["*/20 0-3 * * *", "Australia/Lord_Howe"],
      ["0 9 * * 1-5", "Asia/Tokyo"],
    ]) {
      const cron = fields(schedule)
      const start = at("2026-10-01T00:00:00Z")
      let before = start
      for (const run of nextRuns(cron, zone, start, 300)) {
        const until = run - 1
        expect(previousRun(cron, zone, { after: start, until })).toBe(
          before === start ? null : before,
        )
        before = run
      }
    }
  })
})

it("converts to clock time in the time zone and detects unknown time zones", () => {
  expect(zonedTime("Asia/Tokyo", at("2026-12-23T15:00:00Z"))).toBe(
    "2026-12-24 00:00",
  )
  expect(isKnownZone("Asia/Tokyo")).toBe(true)
  expect(isKnownZone("Mars/Olympus")).toBe(false)
})
