import { useMemo } from "react"
import { listTimes, localMinute } from "@/adapter/in/components/schedule-time"
import type { ForecastContext } from "@/adapter/in/hooks/useManifestForecasts"
import { useNow } from "@/adapter/in/hooks/useNow"
import { nextRuns } from "@/domain/cron"
import {
  isSuspended,
  scheduleOf,
  startsNow,
  zoneName,
} from "@/domain/cron-schedule"
import { CRON_JOB_KIND } from "@/domain/cronjob-runs"
import type { Forecast } from "@/domain/forecast"
import { losesOwner } from "@/domain/job-start"
import { isRecord, record } from "@/domain/json"
import { isSameKind, type ResourceKind } from "@/domain/resource"
import { isCronJob } from "@/domain/selector-impact"
import { JOB_KIND } from "@/domain/workload-events"

const COUNT = 5

const timingOf = (cronJob: unknown): string => {
  const { schedule, timeZone } = record(record(cronJob).spec)
  return JSON.stringify([schedule, timeZone])
}

// The next 5 runs after schedule, timeZone or suspend is changed. For creation, before is null.
export function scheduleForecasts(
  { before, after }: { before: unknown; after: unknown },
  now: number,
): Forecast[] {
  const sameTiming = timingOf(before) === timingOf(after)
  if (
    !isRecord(after) ||
    (sameTiming && isSuspended(before) === isSuspended(after))
  )
    return []
  // The body may lack status, so the previous schedule and creation time are taken from the current
  // state.
  const saved = isRecord(before)
    ? { ...after, metadata: before.metadata, status: before.status }
    : after
  const item = (
    id: string,
    tone: Forecast["tone"],
    text: string,
    details: string[] = [],
  ): Forecast => ({ id: `schedule-${id}`, group: "times", tone, text, details })
  const schedule = scheduleOf(saved)
  if (schedule.kind === "unreadable")
    return [
      item("runs", "note", `Next runs can't be determined: ${schedule.reason}`),
    ]
  const zone = zoneName(schedule.zone)
  const runs = nextRuns(schedule.cron, zone, now, COUNT)
  const assumed =
    schedule.zone.kind === "unset"
      ? [
          "spec.timeZone is not set, so these times assume UTC. The controller uses its own time zone.",
        ]
      : []
  const times = listTimes(zone, runs)
  if (isSuspended(after))
    return [
      item(
        "runs",
        "effect",
        "No jobs start while the CronJob is suspended",
        runs.length > 0
          ? ["If it were not suspended:", ...assumed, ...times]
          : [],
      ),
    ]
  // A passed run starts right away only when only resuming. If the expression or time zone is also
  // changed, the controller waits until the next scheduled time.
  const starts = sameTiming
    ? startsNow(saved, now, (at) => `${localMinute(at)} local time`)
    : null
  return [
    ...(starts === null ? [] : [item("missed", "warning", starts)]),
    runs.length === 0
      ? item("runs", "warning", "The schedule has no run in the next 5 years")
      : item("runs", "effect", `Next run: ${times[0]}`, [
          ...assumed,
          ...times.slice(1),
        ]),
  ]
}

// Scheduled times of a CronJob.
export function useScheduleForecasts({
  object,
  change,
  visible,
}: ForecastContext): Forecast[] | null {
  const offered = isCronJob(object)
  const { now } = useNow(visible && offered)
  return useMemo(
    () =>
      !offered
        ? null
        : typeof change === "string"
          ? []
          : scheduleForecasts(change, now),
    [offered, change, now],
  )
}

// Forecast for the create screen. For CronJob the next 5 runs; for Job, that a manual run loses its
// owner. null for other kinds.
export function useCreateForecasts(
  place: { kind: ResourceKind; namespace: string | null } | null,
  start: unknown,
  written: unknown,
  active: boolean,
): Forecast[] | null {
  const kind = place?.kind ?? null
  const namespace = place?.namespace ?? null
  const isCronJob = kind !== null && isSameKind(kind, CRON_JOB_KIND)
  const isJob = kind !== null && isSameKind(kind, JOB_KIND)
  const { now } = useNow(active && isCronJob)
  return useMemo(() => {
    if (isCronJob)
      return scheduleForecasts({ before: null, after: written }, now)
    return isJob && losesOwner(start, written, namespace)
      ? [
          {
            id: "job-owner",
            group: "removes",
            tone: "warning",
            text: "The job is deleted soon after it is created",
            details: [
              "metadata.ownerReferences points to a CronJob in another namespace. Remove it to keep the job.",
            ],
          },
        ]
      : null
  }, [isCronJob, isJob, start, written, namespace, now])
}
