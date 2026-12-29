import { createElement } from "react"
import { localTime } from "@/adapter/in/components/date-time"
import type { ExtraColumn } from "@/adapter/in/components/extra-column"
import { bothTimes } from "@/adapter/in/components/schedule-time"
import type { CronJobColumns } from "@/adapter/in/hooks/useCronJobColumns"
import {
  lastScheduled,
  lastSucceeded,
  type RunState,
  runState,
  scheduleOf,
  zoneName,
} from "@/domain/cron-schedule"
import { elapsedAgo, formatElapsed } from "@/domain/format"
import type { ResourceRow } from "@/domain/resource"

const stateText = (state: RunState, now: number): string => {
  switch (state.kind) {
    case "deleting":
      return "Deleting"
    case "suspended":
      return "Suspended"
    case "unreadable":
      return "Can't be determined"
    case "unset":
      return "Time zone unknown"
    case "never":
      return "None"
    case "next":
      return `in ${formatElapsed(state.at - now)}${state.missed === null ? "" : " (missed)"}`
    case "overdue":
      return `Overdue ${formatElapsed(now - state.since)}`
  }
}

// The columns added to the CronJob list. Next run sorts delayed ones first. The reason is shown in
// the Schedule section of the details.
export function cronJobColumns({ now, readAt }: CronJobColumns): ExtraColumn[] {
  // The same row is looked at many times when drawing and sorting, so compute once per row
  const states = new WeakMap<ResourceRow, RunState>()
  const stateOf = (row: ResourceRow): RunState => {
    const known = states.get(row)
    if (known) return known
    // A schedule that passed while the list was not read is not treated as delayed
    const state = runState(row.object, now, readAt ?? 0)
    states.set(row, state)
    return state
  }
  const nextTitle = (row: ResourceRow): string | undefined => {
    const state = stateOf(row)
    const at =
      state.kind === "next"
        ? state.at
        : state.kind === "overdue"
          ? state.since
          : null
    const schedule = scheduleOf(row.object)
    return at === null || schedule.kind !== "ready"
      ? undefined
      : bothTimes(zoneName(schedule.zone), at)
  }
  // It has run before but has no record of success
  const neverSucceeded = (row: ResourceRow) =>
    lastSucceeded(row.object) === null && lastScheduled(row.object) !== null
  const successText = (row: ResourceRow) => {
    const at = lastSucceeded(row.object)
    if (at === null) return neverSucceeded(row) ? "None recorded" : "—"
    return elapsedAgo(now - at) || localTime(new Date(at).toISOString())
  }
  return [
    {
      name: "Last success",
      cell: (row) => {
        const at = lastSucceeded(row.object)
        return createElement(
          "span",
          {
            title:
              at === null ? undefined : localTime(new Date(at).toISOString()),
          },
          successText(row),
        )
      },
      text: successText,
      // Sort those that never succeeded as the oldest
      sortValue: (row) =>
        lastSucceeded(row.object) ?? (neverSucceeded(row) ? 0 : null),
      kept: true,
      width: 13,
    },
    {
      name: "Next run",
      cell: (row) => {
        const state = stateOf(row)
        return createElement(
          "span",
          {
            title: nextTitle(row),
            className:
              state.kind === "overdue" ? "text-destructive" : undefined,
          },
          stateText(state, now),
        )
      },
      text: (row) => stateText(stateOf(row), now),
      sortValue: (row) => {
        const state = stateOf(row)
        // A delay starts before now, so in ascending order it always comes before upcoming runs
        return state.kind === "overdue"
          ? state.since
          : state.kind === "next"
            ? state.at
            : null
      },
      width: 19,
    },
  ]
}
