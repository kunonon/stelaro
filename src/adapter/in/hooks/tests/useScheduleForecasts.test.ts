import { renderHook } from "@testing-library/react"
import { expect, it } from "vitest"
import { listTimes } from "@/adapter/in/components/schedule-time"
import {
  scheduleForecasts,
  useCreateForecasts,
} from "@/adapter/in/hooks/useScheduleForecasts"
import { nextRuns, parseCron } from "@/domain/cron"
import { JOB_KIND } from "@/domain/workload-events"

const NOW = Date.parse("2026-12-23T12:00:30Z")
const cron = (spec: object, status?: object) => ({
  apiVersion: "batch/v1",
  kind: "CronJob",
  metadata: { creationTimestamp: "2026-12-01T00:00:00Z" },
  spec: { schedule: "0 9 * * *", timeZone: "Asia/Tokyo", ...spec },
  ...(status && { status }),
})
const before = cron({}, { lastScheduleTime: "2026-12-23T00:00:00Z" })

it("lists the next 5 runs in the CronJob's and local time zones only while the schedule is being changed", () => {
  expect(scheduleForecasts({ before, after: before }, NOW)).toEqual([])
  expect(
    scheduleForecasts(
      { before, after: cron({ concurrencyPolicy: "Forbid" }) },
      NOW,
    ),
  ).toEqual([])
  const [item, ...rest] = scheduleForecasts(
    { before, after: cron({ schedule: "0 10 * * *" }) },
    Date.parse("2026-12-23T00:30:00Z"),
  )
  expect(rest).toEqual([])
  expect(item).toMatchObject({ group: "times", tone: "effect" })
  // The first is in the heading, and the remaining 4 are inside when expanded.
  expect(item.details).toHaveLength(4)
  expect(item.text).toMatch(
    /^Next run: 2026-12-23 10:00 Asia\/Tokyo \(2026-12-2\d \d\d:\d\d local time\)$/,
  )
})

it("for a save that only resumes, reports a run that starts right away even without status in the body", () => {
  const starts = (from: object, to: object) =>
    scheduleForecasts(
      {
        before: cron(from, { lastScheduleTime: "2026-12-22T00:00:00Z" }),
        after: cron(to),
      },
      NOW,
    ).filter(({ id }) => id === "schedule-missed")
  const [missed] = starts({ suspend: true }, { suspend: false })
  expect(missed.tone).toBe("warning")
  expect(missed.text).toMatch(/^The run missed at .* starts immediately\.$/)
  // If the expression or time zone is also changed, the controller waits until the next scheduled
  // time.
  expect(starts({}, { schedule: "0 12 * * *" })).toEqual([])
  expect(starts({}, { timeZone: "UTC" })).toEqual([])
  expect(
    starts({ suspend: true }, { suspend: false, schedule: "0 12 * * *" }),
  ).toEqual([])
})

it("writes that UTC was assumed when there is no timeZone, and that it does not run while suspended", () => {
  // A body before creation has no creation time.
  const unset = scheduleForecasts(
    {
      before: null,
      after: { ...cron({ timeZone: undefined }), metadata: { name: "new" } },
    },
    NOW,
  )
  expect(unset).toHaveLength(1)
  expect(unset[0].details[0]).toMatch(/assume UTC/)
  const [stopped] = scheduleForecasts(
    { before, after: cron({ suspend: true }) },
    NOW,
  )
  expect(stopped.text).toBe("No jobs start while the CronJob is suspended")
})

it("writes that it cannot be determined for unreadable expressions and @every", () => {
  for (const schedule of ["@every 1h", "0 0 * *"])
    expect(
      scheduleForecasts({ before, after: cron({ schedule }) }, NOW),
    ).toMatchObject([
      { tone: "note", text: expect.stringMatching(/can't be determined/) },
    ])
})

it("distinguishes times occurring twice on the day daylight saving ends by adding the offset", () => {
  const cron = parseCron("30 1 * * *")
  if (cron.kind !== "fields") throw new Error(cron.kind)
  const zone = "America/New_York"
  const runs = nextRuns(cron, zone, Date.parse("2026-10-31T12:00:00Z"), 3)
  const texts = listTimes(zone, runs)
  expect(new Set(texts).size).toBe(3)
  // If the local time zone is also the same, without an offset they would be the same text.
  const twice = listTimes(zone, [runs[0], runs[0]])
  expect(twice[0]).toMatch(/^2026-11-01 01:30 -04:00 America\/New_York \(/)
  expect(listTimes(zone, [runs[1], runs[1]])[0]).toMatch(
    /^2026-11-01 01:30 -05:00 America\/New_York \(/,
  )
})

it("reports that it will be deleted when a manual run is created in a namespace other than the owner's", () => {
  const start = {
    metadata: { namespace: "shop", ownerReferences: [{ kind: "CronJob" }] },
  }
  const written = { metadata: { ownerReferences: [{ kind: "CronJob" }] } }
  const inNamespace = (namespace: string) =>
    renderHook(() =>
      useCreateForecasts({ kind: JOB_KIND, namespace }, start, written, true),
    ).result.current
  expect(inNamespace("default")).toMatchObject([
    { id: "job-owner", tone: "warning" },
  ])
  expect(inNamespace("shop")).toBeNull()
})
