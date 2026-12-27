// How the log bar chart is counted. Does not use React.

// Time slot widths (seconds). If these are not enough, widen to multiples of a day.
const WIDTHS = [
  1, 5, 10, 15, 30, 60, 120, 300, 600, 900, 1800, 3600, 7200, 10800, 21600,
  43200, 86400,
]

// Maximum number of bars
export const MAX_BARS = 60

export interface LogBar {
  // Start of the time slot (milliseconds)
  start: number
  count: number
  // The first line of the time slot. null if there are no lines.
  key: number | null
  // Number of lines per source (a Pod, or a Pod and container pair), largest first
  pods: [string, number][]
  // Before the lines of this time slot there is a divider for an intermediate run whose logs could
  // not be read (missed), so lines may be missing
  missed: boolean
}

export interface LogBars {
  // Width of the time slot (milliseconds)
  width: number
  bars: LogBar[]
}

// Counts lines over time. Dividers and lines without a time are not counted. null if fewer than 2
// time slots have lines.
// The marker for a missed divider is always put on a slot that has lines: the slot of the next line
// from the same source, or the last slot if there is no next line yet.
// lines must be in time order. sourceOf is the name of a line's source.
export function logBars<
  T extends {
    key: number
    time: string | null
    divider?: { kind?: string; missed?: boolean }
  },
>(lines: Iterable<T>, sourceOf: (line: T) => string): LogBars | null {
  const counted: { key: number; pod: string; at: number; missed: boolean }[] =
    []
  // Sources waiting for a line after a missed divider
  const gaps = new Set<string>()
  for (const line of lines) {
    const pod = sourceOf(line)
    if (line.divider) {
      if (line.divider.missed) gaps.add(pod)
      continue
    }
    if (line.time === null) continue
    // The narrowest width is 1 second, so read up to the seconds
    const at = Date.parse(`${line.time.slice(0, 19)}Z`)
    if (Number.isNaN(at)) continue
    const missed = gaps.delete(pod)
    counted.push({ key: line.key, pod, at, missed })
  }
  if (counted.length === 0) return null
  let first = counted[0].at
  let last = first
  for (const { at } of counted) {
    first = Math.min(first, at)
    last = Math.max(last, at)
  }
  const slots = (width: number) =>
    Math.floor(last / width) - Math.floor(first / width) + 1
  let width = WIDTHS.map((seconds) => seconds * 1000).find(
    (width) => slots(width) <= MAX_BARS,
  )
  if (width === undefined) {
    let days = 2
    while (slots(days * 86_400_000) > MAX_BARS) days += 1
    width = days * 86_400_000
  }
  const origin = Math.floor(first / width)
  const bars = Array.from({ length: slots(width) }, (_, at) => ({
    start: (origin + at) * width,
    count: 0,
    key: null as number | null,
    pods: new Map<string, number>(),
    missed: false,
  }))
  for (const line of counted) {
    const bar = bars[Math.floor(line.at / width) - origin]
    bar.count += 1
    bar.key ??= line.key
    bar.missed ||= line.missed
    bar.pods.set(line.pod, (bar.pods.get(line.pod) ?? 0) + 1)
  }
  if (gaps.size > 0) bars[bars.length - 1].missed = true
  if (bars.filter((bar) => bar.count > 0).length < 2) return null
  return {
    width,
    bars: bars.map((bar) => ({
      ...bar,
      pods: [...bar.pods].sort((a, b) => b[1] - a[1]),
    })),
  }
}
