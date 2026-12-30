// The text of the notices below the log bar. Does not use React.
import type { Note } from "@/adapter/in/components/NoteLines"
import type { LogRange } from "@/adapter/in/hooks/useLogRange"
import type { LogSave } from "@/adapter/in/hooks/useLogSave"
import { formatBytes } from "@/domain/format"
import { MAX_LOG_LINES } from "@/domain/log"
import { joined, linesKeptEach } from "@/domain/log-sources"
import { plural } from "@/domain/plural"

const number = (value: number) => value.toLocaleString("en-US")

// The number of lines read per Pod and container pair on open, and the number of lines kept locally
// (both the same)
const MAX_LINES = number(MAX_LOG_LINES)

// The range per workload followed together
export interface LogWorkloadRange {
  key: string
  label: string
  // The namespace, only when it differs from the open resource's
  namespace: string | null
  // Number of lines held locally
  lines: number
  // Time of the oldest retained line
  oldest: string | null
  dropped: boolean
  // Why the owned Pods could not be read
  error: string
  // Whether every pair it reads is also in a workload listed earlier. The lines appear under the
  // earlier one's name.
  covered: boolean
}

// "Also following api (team-b), db". The first is the open resource, so it is not shown. verb is
// reading for modes that do not follow.
export const alsoFollowingNote = (
  workloads: readonly LogWorkloadRange[],
  verb: "following" | "reading" = "following",
) =>
  workloads.length > 1
    ? `Also ${verb} ${workloads
        .slice(1)
        .map(({ label, namespace }) =>
          namespace && !label.startsWith(`${namespace}/`)
            ? `${label} (${namespace})`
            : label,
        )
        .join(", ")}`
    : ""

export function coveredNote(workloads: readonly LogWorkloadRange[]): string {
  const covered = workloads.filter((workload) => workload.covered)
  return covered.length > 0
    ? `The logs of ${joined(covered.map(({ label }) => label))} are already shown under another workload`
    : ""
}

export const unreadPodsNote = (workloads: readonly LogWorkloadRange[]) =>
  workloads
    .filter(({ error }) => error)
    .map(({ label, error }) => `Could not read the pods of ${label}: ${error}`)
    .join("\n")

// Workloads with no matching lines when filtering. matched is the keys of workloads with matching
// lines.
// Only the local lines were searched, so it says only that there is none in that range.
export function noMatchNote(
  workloads: readonly LogWorkloadRange[],
  matched: ReadonlySet<string>,
): string {
  const without = workloads.filter(({ key }) => !matched.has(key))
  const searched = without.filter(({ lines }) => lines > 0)
  return searched.length > 0
    ? `No match in the lines read from ${joined(searched.map(({ label }) => label))}.`
    : ""
}

export function noLinesNote(workloads: readonly LogWorkloadRange[]): string {
  const empty = workloads.filter(
    ({ lines, error, covered }) => lines === 0 && !error && !covered,
  )
  return empty.length > 0
    ? `No lines read from ${joined(empty.map(({ label }) => label))} yet.`
    : ""
}

// The text of the range read. unit is what is read together (null if only one).
// hasBars is whether the left end of the bar chart shows that old lines were discarded (if so, it
// is not repeated).
export function readRangeNote({
  dropped,
  hasBars,
  previous,
  unit,
  workloads,
  timeOf,
}: {
  dropped: boolean
  hasBars: boolean
  previous: boolean
  unit: "pod" | "container" | null
  workloads: readonly LogWorkloadRange[]
  timeOf: (time: string) => string
}): string {
  // The retained line count is divided per workload. Only the chattier ones have a shorter retained
  // period.
  if (workloads.length > 1) {
    const each = number(linesKeptEach(workloads))
    const from = workloads.flatMap(({ label, oldest }) =>
      oldest === null ? [] : [`${label} from ${timeOf(oldest)}`],
    )
    return dropped && from.length > 0
      ? `Showing the newest ${each} lines of each workload: ${joined(from)}.`
      : `Only the newest ${each} lines of each workload are kept.`
  }
  if (dropped)
    return `Showing the newest ${MAX_LINES} lines.${hasBars ? "" : " Older lines were dropped."}`
  if (previous)
    return `Read up to the last ${MAX_LINES} lines of the previous run${unit ? ` of each ${unit}` : ""}.`
  return unit
    ? `Read up to the last ${MAX_LINES} lines of each ${unit} and kept the newest ${MAX_LINES} across ${unit}s.`
    : `Read up to the last ${MAX_LINES} lines. Only the newest ${MAX_LINES} lines are kept.`
}

// The text of the range read from a time. States only the range for which lines of every target are
// complete.
// timeOf turns a UTC time into a time in the UI's time zone. targets is the text saying the targets
// were narrowed.
// What is said about the range is combined into one notice. Splitting it would occupy up to 2 lines
// at once and collapse the other notices.
export function rangeNotes(
  range: Pick<
    LogRange,
    | "start"
    | "end"
    | "readAt"
    | "reading"
    | "lines"
    | "sources"
    | "oldest"
    | "left"
    | "gaps"
    | "dropped"
  >,
  timeOf: (time: string) => string,
  targets = "",
): Note[] {
  const { start, end, readAt, lines, sources, oldest, left, gaps, dropped } =
    range
  if (readAt === null) return []
  const asOf = timeOf(new Date(readAt).toISOString())
  // Whether none of the read targets had lines left from the requested time. Lines of targets that
  // became unreadable while reading the rest also remain in the range.
  const unread = left.filter(
    ({ name }) => !oldest.some((entry) => entry.name === name),
  )
  const allLate =
    oldest.length > 0 && oldest.length === sources.length - unread.length
  // After discarding, from the oldest retained line
  const from = timeOf(
    (dropped
      ? lines.find(({ time }) => time !== null)?.time
      : allLate
        ? oldest.map(({ time }) => time).sort()[0]
        : null) ?? start,
  )
  const text =
    lines.length === 0
      ? `No lines from ${from} to the end, as of ${asOf}.`
      : end === null
        ? `Lines from ${from} to the end, as of ${asOf}.`
        : `Lines from ${from} to ${timeOf(end)}.`
  const several = sources.length > 1
  // If every target has the same time, do not list per target
  const oldestText = () => {
    const times = new Set(oldest.map(({ time }) => timeOf(time)))
    return times.size === 1 && allLate
      ? `The oldest available line is ${[...times][0]}.`
      : oldest
          .map(
            ({ name, time }) =>
              `The oldest available line of ${name} is ${timeOf(time)}.`,
          )
          .join("\n")
  }
  return [
    ...(gaps.length > 0
      ? [
          {
            id: "gaps",
            tone: "warning" as const,
            text: `Some lines after the earlier read could not be read${several ? ` from ${joined(gaps)}` : ""}.`,
          },
        ]
      : []),
    {
      id: "range",
      tone: "muted",
      text: [
        text,
        left.length > 0 &&
          `Some lines of ${joined(left.map(({ name }) => name))} are missing because they could not be read.`,
        // Why they are not retained is unknown here, so it is not written
        oldest.length > 0 && oldestText(),
        targets,
      ]
        .filter(Boolean)
        .join("\n"),
      status: true,
    },
  ]
}

// Notices about saving to a file. What could not be read comes first, then progress and results.
export function saveNotes(save: LogSave): Note[] {
  const saved = save.files - save.failures.length
  const notes: Note[] = []
  const fail = (id: string, text: string) =>
    notes.push({ id, tone: "failed", text })
  if (save.status === "failed")
    fail("save-failed", `Could not save the logs: ${save.error}`)
  if (save.status === "running")
    notes.push({
      id: "save",
      tone: "muted",
      text: `Saving ${plural(save.files, "log file")}… ${save.files > 1 ? `${save.done} of ${save.files}, ` : ""}${formatBytes(save.bytes)}`,
      action: { label: "Cancel", onSelect: save.cancel },
    })
  if (save.status === "cancelled")
    notes.push({
      id: "save",
      tone: "muted",
      text: "Cancelled saving the logs. No files were saved.",
      status: true,
    })
  if (save.status === "done") {
    // This failure happens right after the press, so it goes first
    if (save.error)
      fail("save-reveal", `Could not show the folder: ${save.error}`)
    const failed = save.failures.length > 0
    // A partial save failure is also combined into one notice. Splitting it would take up 2 notices
    // and collapse the follow failure and wait reasons.
    notes.push({
      id: "save",
      tone: failed ? "failed" : "muted",
      text: [
        ...(failed
          ? [
              `Could not save the logs of ${plural(save.failures.length, "container")}:`,
              ...save.failures,
            ]
          : []),
        [
          `Saved ${plural(saved, "log file")}${save.path ? ` to ${save.path}` : ""}.`,
          "Older logs that the node has rotated out are not included.",
          ...(save.truncated
            ? [
                "The pod list was cut off, so the logs of some pods are not included.",
              ]
            : []),
        ].join(" "),
      ].join("\n"),
      ...(!failed && { status: true as const }),
      action: { label: "Show in folder", onSelect: save.reveal },
    })
  }
  return notes
}
