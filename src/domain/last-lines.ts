import type { RunTimes } from "@/domain/overview"

// Number of lines at the end of a container log read in place within a section.
export const LAST_LINES = 20

export interface TailLine {
  // When the line was written (RFC 3339 UTC). Empty for lines whose leading time could not be read.
  time: string
  // The raw body, which may contain terminal control sequences.
  text: string
}

const TIMED = /^(\d{4}-\d\d-\d\dT\S+) ?(.*)$/

// Splits the text returned by ClusterApi.readLogTail into lines.
export function tailLines(log: string): TailLine[] {
  const lines = log.replace(/\r/g, "").split("\n")
  // What follows the last newline is not a line.
  if (lines[lines.length - 1] === "") lines.pop()
  return lines.map((line) => {
    const [, time = "", text = line] = TIMED.exec(line) ?? []
    return { time, text }
  })
}

// Depending on the WebView, Date.parse does not accept digits below milliseconds.
const at = (time: string) => Date.parse(time.replace(/(\.\d{3})\d+/, "$1"))

// Whether the lines read belong to the run shown (times). The log API can only ask for "the
// previous run", so if the container restarts before the request, lines of another run come back.
// Lines and runs without times cannot decide it, so they are treated as belonging to that run.
export function runOfLines(
  lines: readonly TailLine[],
  { startedAt, finishedAt }: RunTimes,
): "same" | "later" | "earlier" {
  const times = lines.map(({ time }) => at(time)).filter(Number.isFinite)
  if (times.length === 0) return "same"
  // Run times are truncated to seconds.
  if (Math.max(...times) >= Date.parse(finishedAt) + 1000) return "later"
  if (Math.max(...times) < Date.parse(startedAt)) return "earlier"
  return "same"
}
