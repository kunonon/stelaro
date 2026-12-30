import { localTime } from "@/adapter/in/components/date-time"
import { FieldList } from "@/adapter/in/components/FieldList"
import { OverviewSection } from "@/adapter/in/components/overview/OverviewSection"
import { bothTimes } from "@/adapter/in/components/schedule-time"
import type { OpenRelated } from "@/adapter/in/hooks/useDetailSections"
import type { ScheduleValue } from "@/adapter/in/hooks/useScheduleSection"
import {
  activeJobs,
  lastScheduled,
  lastSucceeded,
  missedNote,
  overdueReasons,
  type RunState,
  runState,
  scheduleOf,
  zoneName,
} from "@/domain/cron-schedule"
import { elapsedAgo, formatElapsed } from "@/domain/format"
import { record, text } from "@/domain/json"
import type { OverviewField } from "@/domain/overview"

const zoneText = (cronJob: unknown): string => {
  const written = text(record(record(cronJob).spec).timeZone)
  const schedule = scheduleOf(cronJob)
  if (schedule.kind === "unreadable") return written || "Not set"
  const { zone } = schedule
  if (zone.kind === "named") return zone.zone
  if (zone.kind === "unset")
    return "Not set. These times assume UTC. The controller uses its own time zone."
  return zone.by === "pattern"
    ? "Not set. This schedule runs at the same times in every time zone."
    : "Not set. The last scheduled run shows that UTC gives the right times."
}

const nextText = (state: RunState, zone: string, now: number): string => {
  const at = (time: number) =>
    `${bothTimes(zone, time)}, in ${formatElapsed(time - now)}`
  switch (state.kind) {
    case "deleting":
      return "None. This CronJob is being deleted."
    case "suspended":
      return "None while suspended"
    case "unreadable":
      return `Can't be determined: ${state.reason}`
    case "never":
      return "None in the next 5 years"
    case "unset":
      return state.at === null
        ? "None in the next 5 years"
        : `${at(state.at)}, if the controller uses UTC`
    case "next":
      return at(state.at)
    case "overdue":
      return state.next === null ? "None in the next 5 years" : at(state.next)
  }
}

// The CronJob's schedule. The next time and the reason for a delay appear only here.
export function ScheduleSection({
  cronJob,
  namespace,
  now,
  readAt,
  openRelated,
}: Omit<ScheduleValue, "refresh"> & { openRelated: OpenRelated }) {
  const schedule = scheduleOf(cronJob)
  const zone = schedule.kind === "ready" ? zoneName(schedule.zone) : "UTC"
  const state = runState(cronJob, now, readAt)
  const past = (at: number | null) =>
    at === null
      ? "None recorded"
      : [localTime(new Date(at).toISOString()), elapsedAgo(now - at)]
          .filter((part) => part !== "")
          .join(", ")
  const fields: OverviewField[] = [
    { label: "Schedule", value: text(record(record(cronJob).spec).schedule) },
    { label: "Time zone", value: zoneText(cronJob) },
    { label: "Next run", value: nextText(state, zone, now) },
    { label: "Last scheduled", value: past(lastScheduled(cronJob)) },
    { label: "Last success", value: past(lastSucceeded(cronJob)) },
    ...activeJobs(cronJob).map((name) => ({
      label: "Running job",
      value: name,
      target: { group: "batch", kind: "Job", namespace, name },
    })),
  ]
  const late = state.kind === "overdue" ? state : null
  return (
    <OverviewSection
      id="schedule"
      title="Schedule"
      initiallyOpen
      problem={late ? "Overdue" : undefined}
      summary={state.kind === "suspended" ? "Suspended" : undefined}
    >
      {late && (
        <div className="mb-1.5">
          <p className="text-destructive">
            Overdue {formatElapsed(now - late.since)}. The run at{" "}
            {bothTimes(zone, late.since)} did not start.
          </p>
          {overdueReasons(cronJob, now).map((reason) => (
            <p key={reason} className="break-words">
              {reason}
            </p>
          ))}
        </div>
      )}
      {state.kind === "next" && state.missed !== null && (
        <p className="mb-1.5 break-words">
          The run at {bothTimes(zone, state.missed)} did not start.{" "}
          {missedNote(cronJob)}
        </p>
      )}
      {state.kind === "suspended" && (
        <p className="mb-1.5">
          Suspended. No jobs start until this CronJob is resumed.
        </p>
      )}
      <FieldList fields={fields} openRelated={openRelated} />
    </OverviewSection>
  )
}
