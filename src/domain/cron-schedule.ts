// CronJob schedules. From the body alone, decides the next time, lateness and its reasons, and what
// suspending or resuming causes.
import type { ObjectChange, ResultLine } from "@/domain/change"
import {
  type Cron,
  isKnownZone,
  nextRun,
  parseCron,
  previousRun,
} from "@/domain/cron"
import { list, record, text } from "@/domain/json"

type CronFields = Extract<Cron, { kind: "fields" }>

// The time zone that determines the schedule times.
export type ScheduleZone =
  // spec.timeZone, or TZ= at the start of the expression.
  | { kind: "named"; zone: string }
  // No timeZone, but it runs at the same times in any time zone (pattern), or is determined from
  // the previous schedule time (lastRun).
  | { kind: "anchored"; by: "pattern" | "lastRun" }
  // No timeZone and cannot be decided. The controller's time zone cannot be read from the API.
  | { kind: "unset" }

export type Schedule =
  | { kind: "ready"; cron: CronFields; zone: ScheduleZone }
  // The reason the time cannot be decided.
  | { kind: "unreadable"; reason: string }

// All existing time zone offsets are multiples of 15 minutes.
const QUARTERS = [0, 15, 30, 45]

const millis = (value: unknown): number | null => {
  const at = Date.parse(text(value))
  return Number.isNaN(at) ? null : at
}

const specOf = (cronJob: unknown) => record(record(cronJob).spec)
const statusOf = (cronJob: unknown) => record(record(cronJob).status)

export const isSuspended = (cronJob: unknown): boolean =>
  specOf(cronJob).suspend === true

export const lastScheduled = (cronJob: unknown): number | null =>
  millis(statusOf(cronJob).lastScheduleTime)

export const lastSucceeded = (cronJob: unknown): number | null =>
  millis(statusOf(cronJob).lastSuccessfulTime)

// Names of Jobs the CronJob considers running. Manually run Jobs are not included.
export const activeJobs = (cronJob: unknown): string[] =>
  list(statusOf(cronJob).active)
    .map((job) => text(record(job).name))
    .filter((name) => name !== "")

// The time-zone-independent reading of an expression that selects neither hours nor days. Returns a
// value only when it may be computed in UTC.
function anchorOf(
  cron: CronFields,
  last: number | null,
): "pattern" | "lastRun" | null {
  if (!cron.everyHour) return null
  // The minutes it runs, listed in UTC, when the offset minutes are offset.
  const minutesAt = (offset: number) =>
    [...cron.minutes]
      .map((minute) => (minute - offset + 60) % 60)
      .sort((a, b) => a - b)
      .join()
  const same = (offsets: readonly number[]) =>
    offsets.includes(0) &&
    offsets.every((offset) => minutesAt(offset) === minutesAt(0))
  if (same(QUARTERS)) return "pattern"
  if (last === null) return null
  // Keeps only offsets matching the time it last ran.
  const minute = new Date(last).getUTCMinutes()
  return same(
    QUARTERS.filter((offset) => cron.minutes.has((minute + offset) % 60)),
  )
    ? "lastRun"
    : null
}

export function scheduleOf(cronJob: unknown): Schedule {
  const { schedule, timeZone } = specOf(cronJob)
  const cron = parseCron(text(schedule))
  if (cron.kind === "every")
    return {
      kind: "unreadable",
      reason: "@every counts from the previous run, not from the clock",
    }
  if (cron.kind === "invalid")
    return {
      kind: "unreadable",
      reason: `the schedule can't be read (${cron.reason})`,
    }
  // If the expression has TZ=, the controller ignores spec.timeZone.
  const named = cron.zone ?? text(timeZone)
  if (named !== "")
    return isKnownZone(named)
      ? { kind: "ready", cron, zone: { kind: "named", zone: named } }
      : {
          kind: "unreadable",
          reason: `this computer has no data for the time zone "${named}"`,
        }
  const by = anchorOf(cron, lastScheduled(cronJob))
  return {
    kind: "ready",
    cron,
    zone: by ? { kind: "anchored", by } : { kind: "unset" },
  }
}

// The time zone used for computation. If it cannot be decided, treated as UTC (showing that is the
// caller's job).
export const zoneName = (zone: ScheduleZone): string =>
  zone.kind === "named" ? zone.zone : "UTC"

// The time from which the controller starts counting passed schedules: the previous schedule, or
// else the creation time.
const countedFrom = (cronJob: unknown): number | null =>
  lastScheduled(cronJob) ??
  millis(record(record(cronJob).metadata).creationTimestamp)

const deadlineOf = (cronJob: unknown): number | null => {
  const { startingDeadlineSeconds: seconds } = specOf(cronJob)
  return typeof seconds === "number" ? seconds : null
}

// The schedule the controller would start if it looked now. While suspended, the one it would start
// on resume.
// Only the latest one after the previous schedule and not caught by the starting deadline starts.
// Earlier ones do not.
export type DueRun =
  | { kind: "due"; at: number }
  | { kind: "none" }
  | { kind: "unknown" }

export function dueRun(cronJob: unknown, now: number): DueRun {
  const base = countedFrom(cronJob)
  // Not yet created (the body on the create screen).
  if (base === null) return { kind: "none" }
  const schedule = scheduleOf(cronJob)
  if (schedule.kind !== "ready" || schedule.zone.kind === "unset")
    return { kind: "unknown" }
  const deadline = deadlineOf(cronJob)
  const at = previousRun(schedule.cron, zoneName(schedule.zone), {
    after: deadline === null ? base : Math.max(base, now - deadline * 1000),
    until: now,
  })
  return at === null ? { kind: "none" } : { kind: "due", at }
}

// The state shown in the Next run column of the list and the Schedule section.
export type RunState =
  | { kind: "deleting" }
  | { kind: "suspended" }
  | { kind: "unreadable"; reason: string }
  // at is the time when treated as UTC.
  | { kind: "unset"; at: number | null }
  // missed is the first schedule that passed its starting deadline without starting. null if none.
  | { kind: "next"; at: number; missed: number | null }
  // No schedule within the next 5 years.
  | { kind: "never" }
  // since is the first schedule that did not start.
  | { kind: "overdue"; since: number; next: number | null }

// A slightly delayed start and the refresh interval are not treated as late.
const GRACE = 2 * 60_000

// readAt is when the body was read. Used so that schedules that passed while not being read are not
// treated as late.
export function runState(
  cronJob: unknown,
  now: number,
  readAt: number = now,
): RunState {
  if (record(record(cronJob).metadata).deletionTimestamp)
    return { kind: "deleting" }
  if (isSuspended(cronJob)) return { kind: "suspended" }
  const schedule = scheduleOf(cronJob)
  if (schedule.kind === "unreadable") return schedule
  const zone = zoneName(schedule.zone)
  const next = nextRun(schedule.cron, zone, now)
  if (schedule.zone.kind === "unset") return { kind: "unset", at: next }
  const base = countedFrom(cronJob)
  const missed = base === null ? null : nextRun(schedule.cron, zone, base)
  const seen = Math.min(now, readAt)
  const late = missed !== null && missed + GRACE <= seen
  if (
    late &&
    (heldBack(cronJob) ||
      startsLate(deadlineOf(cronJob), schedule.cron, zone, seen))
  )
    return { kind: "overdue", since: missed, next }
  return next === null
    ? { kind: "never" }
    : { kind: "next", at: next, missed: late ? missed : null }
}

// There is a running Job, so the next Job is not started.
const heldBack = (cronJob: unknown) =>
  policyOf(cronJob) === "Forbid" && activeJobs(cronJob).length > 0

// A schedule that should start even now has not started. A schedule past its starting deadline will
// never start.
// Whether it passed during a suspension or could not start cannot be read from the body, so it is
// not called late.
function startsLate(
  deadline: number | null,
  cron: CronFields,
  zone: string,
  now: number,
): boolean {
  if (deadline === null) return true
  const first = nextRun(cron, zone, now - deadline * 1000)
  return first !== null && first + GRACE <= now
}

// The text when some schedules passed their starting deadline and will not start.
export const missedNote = (cronJob: unknown): string =>
  `Its start deadline (startingDeadlineSeconds: ${deadlineOf(cronJob)}) has passed, so it will not start. This is expected if the CronJob was suspended at that time, or if its schedule was changed later.`

const names = (jobs: readonly string[]) => jobs.join(", ")
const policyOf = (cronJob: unknown) =>
  text(specOf(cronJob).concurrencyPolicy) || "Allow"

// The reasons for lateness that can be said from the body values.
// After changing the expression or time zone, the controller waits until the next schedule. The
// change time cannot be reliably read from the body, so it is written as a possibility.
export function overdueReasons(cronJob: unknown, now: number): string[] {
  const active = activeJobs(cronJob)
  const deadline = deadlineOf(cronJob)
  const reasons = [
    ...(heldBack(cronJob)
      ? [
          `${names(active)} is still running, and concurrencyPolicy is Forbid. No other job starts until it finishes.`,
        ]
      : []),
    ...(deadline !== null && dueRun(cronJob, now).kind === "none"
      ? [
          `The start deadline (startingDeadlineSeconds: ${deadline}) of the last missed run has passed, so that run will not start.`,
        ]
      : []),
  ]
  return reasons.length > 0
    ? reasons
    : [
        "The CronJob does not record why. Check its events. If the schedule or time zone was changed after that time, this is expected until the next run.",
      ]
}

export const suspendChange = (suspend: boolean): ObjectChange => ({
  patch: {
    type: "json",
    body: [{ op: "add", path: "/spec/suspend", value: suspend }],
  },
  ...(!suspend && { expect: [{ pointer: "/spec/suspend", value: true }] }),
})

// The reason sending would change nothing. null if it would change.
export const suspendBlocker = (
  cronJob: unknown,
  suspend: boolean,
): string | null =>
  isSuspended(cronJob) !== suspend
    ? null
    : suspend
      ? "This cronjob is already suspended."
      : "This cronjob is no longer suspended."

export const suspendLine = (cronJob: unknown, suspend: boolean): ResultLine =>
  isSuspended(cronJob) === suspend
    ? { tone: "done", text: suspend ? "Suspended" : "Resumed" }
    : {
        tone: "note",
        text: `The change was saved, but something else has ${suspend ? "resumed" : "suspended"} this cronjob since`,
      }

export function suspendNotes(cronJob: unknown): string[] {
  const active = activeJobs(cronJob)
  return [
    active.length === 0
      ? "Jobs that are already running are not stopped."
      : // status.active does not include manually run Jobs.
        `Jobs that are already running are not stopped: ${names(active)}, and any job started with Run now.`,
    "The most recent run missed while it is suspended may start when you resume it.",
  ]
}

// Whether a passed schedule starts immediately on resume. null if it does not start.
// when is a function that formats the time for the screen.
export function startsNow(
  cronJob: unknown,
  now: number,
  when: (at: number) => string,
): string | null {
  const due = dueRun(cronJob, now)
  if (due.kind === "none") return null
  const active = activeJobs(cronJob)
  if (heldBack(cronJob))
    return `A missed run does not start while ${names(active)} is running, because concurrencyPolicy is Forbid.`
  const effect =
    policyOf(cronJob) === "Replace" && active.length > 0
      ? ` It replaces ${names(active)}, which is deleted.`
      : ""
  return due.kind === "due"
    ? `The run missed at ${when(due.at)} starts immediately.${effect}`
    : `A missed run may start immediately.${effect}`
}

export function resumeCronNotes(
  cronJob: unknown,
  now: number,
  when: (at: number) => string,
): string[] {
  const starts = startsNow(cronJob, now, when)
  if (starts !== null) return [starts]
  const schedule = scheduleOf(cronJob)
  if (schedule.kind !== "ready") return []
  const next = nextRun(schedule.cron, zoneName(schedule.zone), now)
  return [
    next === null
      ? "No missed run starts now, and the schedule has no run in the next 5 years."
      : `No missed run starts now. The next run is at ${when(next)}.`,
  ]
}
