// Groups log lines in a form with the values that change on every write (times, IDs, long numbers
// and so on) removed.
import { type PodLogLine, stripControlSequences } from "@/domain/log"

// Listed in replacement order. Unless larger chunks are replaced first, parts of dates and times
// remain as numbers.
const REPLACED: readonly [RegExp, string][] = [
  [
    /\b\d{4}[-/]\d\d[-/]\d\d[T ]\d\d:\d\d(?::\d\d(?:[.,]\d+)?)?(?:Z|[+-]\d\d:?\d\d)?/g,
    "<time>",
  ],
  [/\b\d\d\/[A-Z][a-z]{2}\/\d{4}:\d\d:\d\d:\d\d(?: [+-]\d{4})?/g, "<time>"],
  [/\b[A-Z][a-z]{2} [ \d]\d \d\d:\d\d:\d\d(?:\.\d+)?/g, "<time>"],
  [/\b\d\d:\d\d:\d\d(?:[.,]\d+)?/g, "<time>"],
  [/\b[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}\b/gi, "<uuid>"],
  [/\b\d{1,3}(?:\.\d{1,3}){3}\b/g, "<ip>"],
  // IPv6 with elided parts, and IPv6 without.
  [
    /(?<![\w:])(?:[0-9a-f]{1,4}(?::[0-9a-f]{1,4})*)?::(?:[0-9a-f]{1,4}(?::[0-9a-f]{1,4})*)?(?![\w:])/gi,
    "<ip>",
  ],
  [/(?<![\w:])(?:[0-9a-f]{1,4}:){7}[0-9a-f]{1,4}(?![\w:])/gi, "<ip>"],
  // Those with digits only are handled by the number rules below.
  [/\b(?=\d*[a-f])[0-9a-f]{12,}\b/gi, "<id>"],
  // Up to 3 digits are kept, so that different results such as HTTP 200 and 500 are not combined
  // into one.
  [/\d{4,}(?:\.\d+)?/g, "<number>"],
]

const known = new WeakMap<object, string>()

// The line pattern. A line does not change after arriving, so it is examined only once.
export function patternOf(line: Pick<PodLogLine, "text">): string {
  const found = known.get(line)
  if (found !== undefined) return found
  const pattern = REPLACED.reduce(
    (text, [value, name]) => text.replace(value, name),
    stripControlSequences(line.text),
  ).trimEnd()
  known.set(line, pattern)
  return pattern
}

export interface LogPattern {
  pattern: string
  count: number
  // Number of Pods that produced it.
  pods: number
  // Null if there is no line with a time.
  first: string | null
  last: string | null
}

// The range of the counted lines.
export interface PodRange {
  uid: string
  pod: string
  lines: number
  first: string | null
  last: string | null
}

// Dividers (restarts, events) are not counted. Returned most first.
export function logPatterns(lines: Iterable<PodLogLine>): {
  patterns: LogPattern[]
  ranges: PodRange[]
  total: number
} {
  const patterns = new Map<string, LogPattern & { uids: Set<string> }>()
  const ranges = new Map<string, PodRange>()
  let total = 0
  const extend = (
    range: { first: string | null; last: string | null },
    time: string | null,
  ) => {
    if (time === null) return
    if (range.first === null || time < range.first) range.first = time
    if (range.last === null || time > range.last) range.last = time
  }
  for (const line of lines) {
    if (line.divider) continue
    total += 1
    const { uid, pod } = line.source
    const pattern = patternOf(line)
    const entry = patterns.get(pattern) ?? {
      pattern,
      count: 0,
      pods: 0,
      first: null,
      last: null,
      uids: new Set<string>(),
    }
    entry.count += 1
    entry.uids.add(uid || pod)
    entry.pods = entry.uids.size
    extend(entry, line.time)
    patterns.set(pattern, entry)
    const range = ranges.get(uid || pod) ?? {
      uid,
      pod,
      lines: 0,
      first: null,
      last: null,
    }
    range.lines += 1
    extend(range, line.time)
    ranges.set(uid || pod, range)
  }
  return {
    patterns: [...patterns.values()]
      .map(({ uids: _, ...entry }) => entry)
      .sort((a, b) => b.count - a.count),
    ranges: [...ranges.values()],
    total,
  }
}
