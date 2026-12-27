import { describe, expect, it } from "vitest"
import {
  dueRun,
  overdueReasons,
  resumeCronNotes,
  runState,
  scheduleOf,
  startsNow,
  suspendChange,
  suspendNotes,
} from "@/domain/cron-schedule"

const NOW = Date.parse("2026-12-23T12:00:30Z")
const time = (value: string) => Date.parse(`2026-12-23T${value}Z`)
const cronJob = (spec: object, status: object = {}, created = "00:00:00") => ({
  metadata: { creationTimestamp: `2026-12-23T${created}Z` },
  spec: { schedule: "0 * * * *", timeZone: "UTC", ...spec },
  status,
})
const last = (value: string) => ({ lastScheduleTime: `2026-12-23T${value}Z` })
const active = { active: [{ name: "job-1" }] }
const when = (at: number) => new Date(at).toISOString().slice(11, 16)

describe("time zone", () => {
  const zoneOf = (spec: object, status?: object) => {
    const schedule = scheduleOf(
      cronJob({ timeZone: undefined, ...spec }, status),
    )
    return schedule.kind === "ready" ? schedule.zone : schedule.kind
  }
  it("uses timeZone or the expression's TZ= if present. If both, uses the expression's", () => {
    expect(zoneOf({ timeZone: "Asia/Tokyo" })).toEqual({
      kind: "named",
      zone: "Asia/Tokyo",
    })
    expect(
      zoneOf({ timeZone: "Asia/Tokyo", schedule: "TZ=UTC 0 9 * * *" }),
    ).toEqual({ kind: "named", zone: "UTC" })
    expect(zoneOf({ timeZone: "Mars/Olympus" })).toBe("unreadable")
  })
  it("otherwise, decides only expressions independent of time zone", () => {
    expect(zoneOf({ schedule: "*/5 * * * *" })).toEqual({
      kind: "anchored",
      by: "pattern",
    })
    expect(zoneOf({ schedule: "0 9 * * *" })).toEqual({ kind: "unset" })
    expect(zoneOf({ schedule: "0 * * * 1-5" })).toEqual({ kind: "unset" })
  })
  it("decides hourly expressions only when the previous schedule matches in UTC minutes", () => {
    expect(zoneOf({})).toEqual({ kind: "unset" })
    expect(zoneOf({}, last("11:00:00"))).toEqual({
      kind: "anchored",
      by: "lastRun",
    })
    expect(zoneOf({ schedule: "*/10 * * * *" }, last("11:10:00"))).toEqual({
      kind: "anchored",
      by: "lastRun",
    })
    // A time zone offset by 30 minutes cannot be distinguished from an expression changed
    // afterwards.
    expect(zoneOf({}, last("11:30:00"))).toEqual({ kind: "unset" })
  })
})

describe("past schedules", () => {
  it("returns only the latest one after the previous schedule", () => {
    expect(dueRun(cronJob({}, last("08:00:00")), NOW)).toEqual({
      kind: "due",
      at: time("12:00:00"),
    })
    expect(dueRun(cronJob({}, last("12:00:00")), NOW)).toEqual({ kind: "none" })
  })
  it("without a previous schedule, counts from the creation time", () => {
    expect(dueRun(cronJob({}, {}, "11:30:00"), NOW).kind).toBe("due")
    expect(dueRun(cronJob({}, {}, "12:00:10"), NOW).kind).toBe("none")
  })
  it("a schedule caught by the starting deadline does not start", () => {
    const of = (startingDeadlineSeconds: number) =>
      dueRun(cronJob({ startingDeadlineSeconds }, last("08:00:00")), NOW).kind
    expect(of(60)).toBe("due")
    expect(of(20)).toBe("none")
  })
  it("does not decide with an unknown time zone or unreadable expression", () => {
    expect(
      dueRun(cronJob({ schedule: "0 9 * * *", timeZone: undefined }), NOW).kind,
    ).toBe("unknown")
    expect(dueRun(cronJob({ schedule: "@every 1h" }), NOW).kind).toBe("unknown")
  })
})

describe("state of the list and section", () => {
  it("not treated as late until 2 minutes past the schedule", () => {
    const late = cronJob({}, last("11:00:00"))
    expect(runState(late, time("12:01:59"))).toEqual({
      kind: "next",
      at: time("13:00:00"),
      missed: null,
    })
    expect(runState(late, time("12:02:00"))).toEqual({
      kind: "overdue",
      since: time("12:00:00"),
      next: time("13:00:00"),
    })
  })
  it("lateness is counted from the first schedule that did not start", () => {
    expect(runState(cronJob({}, last("08:00:00")), NOW)).toMatchObject({
      kind: "overdue",
      since: time("09:00:00"),
    })
  })
  it("a schedule that passed while not being read is not treated as late", () => {
    expect(
      runState(cronJob({}, last("08:00:00")), NOW, time("08:30:00")).kind,
    ).toBe("next")
  })
  it("a schedule past its starting deadline may be from a suspension, so it is not called late", () => {
    expect(
      runState(cronJob({ startingDeadlineSeconds: 20 }, last("08:00:00")), NOW),
    ).toEqual({
      kind: "next",
      at: time("13:00:00"),
      missed: time("09:00:00"),
    })
  })
  it("even with a deadline, late if a schedule due from now remains or a running Job blocks it", () => {
    expect(
      runState(
        cronJob({ startingDeadlineSeconds: 3600 }, last("08:00:00")),
        time("12:30:00"),
      ).kind,
    ).toBe("overdue")
    expect(
      runState(
        cronJob(
          { startingDeadlineSeconds: 20, concurrencyPolicy: "Forbid" },
          { ...last("08:00:00"), ...active },
        ),
        NOW,
      ).kind,
    ).toBe("overdue")
  })
  it("while suspended, being deleted, time zone unknown, no schedule", () => {
    expect(
      runState(cronJob({ suspend: true }, last("08:00:00")), NOW).kind,
    ).toBe("suspended")
    expect(
      runState(
        { ...cronJob({}), metadata: { deletionTimestamp: "2026-12-23" } },
        NOW,
      ).kind,
    ).toBe("deleting")
    expect(
      runState(cronJob({ schedule: "0 13 * * *", timeZone: undefined }), NOW),
    ).toEqual({ kind: "unset", at: time("13:00:00") })
    expect(runState(cronJob({ schedule: "0 0 31 2 *" }), NOW).kind).toBe(
      "never",
    )
    expect(runState(cronJob({ schedule: "nope" }), NOW).kind).toBe("unreadable")
  })
  it("gives only lateness reasons that can be said from the body values", () => {
    expect(
      overdueReasons(
        cronJob(
          { concurrencyPolicy: "Forbid" },
          { ...last("08:00:00"), ...active },
        ),
        NOW,
      ),
    ).toEqual([
      "job-1 is still running, and concurrencyPolicy is Forbid. No other job starts until it finishes.",
    ])
    expect(
      overdueReasons(
        cronJob({ startingDeadlineSeconds: 20 }, last("08:00:00")),
        NOW,
      )[0],
    ).toMatch(/startingDeadlineSeconds: 20/)
    expect(
      overdueReasons(cronJob({}, { ...last("08:00:00"), ...active }), NOW),
    ).toEqual([
      "The CronJob does not record why. Check its events. If the schedule or time zone was changed after that time, this is expected until the next run.",
    ])
  })
})

describe("suspend and resume", () => {
  it("changes only spec.suspend, and resume verifies that it is suspended", () => {
    expect(suspendChange(true)).toEqual({
      patch: {
        type: "json",
        body: [{ op: "add", path: "/spec/suspend", value: true }],
      },
    })
    expect(suspendChange(false).expect).toEqual([
      { pointer: "/spec/suspend", value: true },
    ])
  })
  it("says, with names, that suspending does not stop running Jobs", () => {
    expect(suspendNotes(cronJob({}, active))[0]).toBe(
      "Jobs that are already running are not stopped: job-1, and any job started with Run now.",
    )
  })
  it("before resuming, says whether a passed schedule starts immediately", () => {
    const notes = (spec: object, status: object = last("08:00:00")) =>
      resumeCronNotes(cronJob({ suspend: true, ...spec }, status), NOW, when)
    expect(notes({})).toEqual(["The run missed at 12:00 starts immediately."])
    expect(notes({ startingDeadlineSeconds: 20 })).toEqual([
      "No missed run starts now. The next run is at 13:00.",
    ])
    expect(notes({ schedule: "0 9 * * *", timeZone: undefined })).toEqual([
      "A missed run may start immediately.",
    ])
  })
  it("says Forbid does not start while one is running, and Replace deletes the running Job", () => {
    const starts = (concurrencyPolicy: string) =>
      startsNow(
        cronJob({ concurrencyPolicy }, { ...last("08:00:00"), ...active }),
        NOW,
        when,
      )
    expect(starts("Forbid")).toMatch(/does not start while job-1 is running/)
    expect(starts("Replace")).toBe(
      "The run missed at 12:00 starts immediately. It replaces job-1, which is deleted.",
    )
    expect(starts("Allow")).toBe("The run missed at 12:00 starts immediately.")
  })
})
