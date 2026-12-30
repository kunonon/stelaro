import type { LogSource } from "@/domain/log-sources"
import { ranFor, runTimesOf } from "@/domain/overview"

// A finished container run (same fields as lastState.terminated). Times are RFC 3339 UTC.
export interface EndedRun {
  reason: string | null
  exitCode: number
  startedAt: string | null
  finishedAt: string | null
}

// A divider between lines. To add a kind, add one here and one in dividerText. Exclusion from
// search, staying through filtering and not counting as a line are decided by whether divider is
// present.
export type LogDivider =
  | {
      // Where the container restarted. time is when the new run started (null if unknown).
      kind: "restart"
      // Between the previous divider and this one there is a run that was skipped because its lines
      // could not be read.
      missed: boolean
      // missed, but whether any lines were skipped is unknown (the run read before disappeared
      // while reading the continuation).
      unsure?: boolean
      // The run just before the divider. Null if it cannot be matched.
      ended: EndedRun | null
    }
  // The end of the previous run's log. The current run is not running (waiting to restart, or
  // finished).
  | { kind: "exit"; ended: EndedRun }
  // A Pod event. A repeated one is placed only once, at its last occurrence.
  | {
      kind: "event"
      // Normal or Warning.
      type: string
      reason: string
      message: string
      count: number
    }
  // A change sent from this app (save, replicas, Pod deletion and so on).
  | {
      kind: "change"
      // What was done, such as "Saved" or "Deleted Pod web-0".
      what: string
      // No response arrived, so whether it was done is unknown.
      uncertain: boolean
      // The API server time is unknown, so it is placed by this computer's clock.
      localClock: boolean
      // ID of the Operation Log record.
      operation: number
    }

// One log line shown in the UI. time is UTC with 9 digits of fractional seconds, or null for lines
// where it could not be read.
export interface PodLogLine {
  // Which Pod and which container the line is from.
  source: LogSource
  time: string | null
  // The raw body, which may contain terminal control sequences. Pass it through parseAnsi for
  // display, or stripControlSequences when text without color is needed.
  text: string
  // A divider line. The body is empty.
  divider?: LogDivider
}

// The sentence on how a run ended. Runs without a reason and runs that could not be matched are
// reason unknown.
function endText(ended: EndedRun | null): string {
  if (ended === null) return "reason unknown"
  const duration = ranFor(runTimesOf(ended))
  return `${ended.reason ?? "reason unknown"}, exit code ${ended.exitCode}${duration ? `, ran for ${duration}` : ""}`
}

// The divider sentence. who is the subject (container or Pod name; empty for events when only one
// Pod is read), time is the time formatted in the UI time zone (empty if none).
export function dividerText(
  divider: LogDivider,
  who: string,
  time: string,
): string {
  const at = time ? ` at ${time}` : ""
  if (divider.kind === "exit") {
    return `── This run ended${at} · ${endText(divider.ended)} ──`
  }
  if (divider.kind === "event") {
    const count = divider.count > 1 ? ` (x${divider.count})` : ""
    const last = divider.count > 1 && time ? ", last" : ""
    const text = [
      `${divider.type} ${divider.reason}${count}${who ? ` for ${who}` : ""}${last}${at}`,
      divider.message,
    ]
    return `── ${text.filter(Boolean).join(" · ").trim()} ──`
  }
  if (divider.kind === "change") {
    const clock = divider.localClock ? " by this computer's clock" : ""
    const unknown = divider.uncertain ? ", result unknown" : ""
    return `── ${divider.what} from this app${at}${clock}${unknown} ──`
  }
  // When lines of an intermediate run could not be read, the divider says so instead of skipping
  // silently.
  const missed = divider.missed
    ? divider.unsure
      ? " (lines before this may be missing)"
      : " (could not read the logs of a run in between)"
    : ""
  return `── ${who} restarted${at}${missed} · previous run: ${endText(divider.ended)} ──`
}

// Terminal control sequences. Only CSI (ESC [ followed by parameter and intermediate characters,
// ending with one character from @ to ~; color codes and so on) and OSC (starting with ESC ] and
// ending with BEL or ESC \; terminal titles, links and so on) are targeted. Fragments without a
// final character are kept so as not to swallow the body.
const CONTROL_SEQUENCE =
  // biome-ignore lint/suspicious/noControlCharactersInRegex: to search for ESC and BEL
  /\x1b\[[0-?]*[ -/]*[@-~]|\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)/g

// Removes control sequences from a log line. No color is shown, only the body remains.
export function stripControlSequences(text: string): string {
  return text.replace(CONTROL_SEQUENCE, "")
}

// The time used for sorting. A line without a time is treated as having the time of the line
// before.
function keyAt(lines: readonly { time: string | null }[], at: number): string {
  for (let index = at; index >= 0; index--) {
    const time = lines[index].time
    if (time !== null) return time
  }
  return ""
}

// Inserts arriving lines in time order into lines sorted by time, keeping the newest max lines. A
// line with the same time goes after those already there. The order among arriving lines is not
// changed (a line without a time goes after the line that arrived just before). Times are UTC
// strings padded to equal width, so they are compared as strings. A line arriving after max lines
// are held that is older than the oldest held line would be cut at the end even if inserted, so it
// is discarded without inserting (as are the untimed lines that follow it). Even when lines from
// opening many Pods arrive at once, the array is not rebuilt for discarded lines.
export function mergeLogLines<T extends { time: string | null }>(
  current: readonly T[],
  incoming: readonly T[],
  max: number,
): T[] {
  const merged = [...current]
  // The position after the line just inserted. Arriving lines are not placed before it.
  let floor: number | null = null
  // Whether the previous line was discarded. A line without a time goes at the same position as the
  // previous one, so it is discarded together.
  let dropping = false
  for (const line of incoming) {
    let at = merged.length
    if (line.time === null) {
      if (dropping) continue
      at = floor ?? merged.length
    } else if (
      (floor ?? 0) === 0 &&
      merged.length >= max &&
      line.time < keyAt(merged, 0)
    ) {
      // If inserted it would be first and be cut (it is not placed before the line that arrived
      // just before, so only when floor is at the start).
      dropping = true
      floor = 0
      continue
    } else {
      let low = floor ?? 0
      while (low < at) {
        const middle = (low + at) >> 1
        if (keyAt(merged, middle) > line.time) at = middle
        else low = middle + 1
      }
    }
    dropping = false
    merged.splice(at, 0, line)
    floor = at + 1
  }
  return merged.length > max ? merged.slice(-max) : merged
}

// Merges lists, each sorted by time, into one. For lines with the same time, those of the list
// passed earlier come first. A line without a time follows the line before it.
export function zipLogLines<T extends { time: string | null }>(
  lists: readonly (readonly T[])[],
): readonly T[] {
  return lists.reduce((left, right) => {
    if (left.length === 0) return right
    const merged: T[] = []
    let at = 0
    for (const line of right) {
      while (
        line.time !== null &&
        at < left.length &&
        (left[at].time ?? "") <= line.time
      ) {
        merged.push(left[at])
        at += 1
      }
      merged.push(line)
    }
    for (; at < left.length; at++) merged.push(left[at])
    return merged
  }, [])
}

// At most this many lines from the end are kept (divided evenly per workload when following
// together). Older lines are discarded. When opening, this many lines per Pod are read too (same
// value as LOG_TAIL_LINES in Rust).
export const MAX_LOG_LINES = 5000
