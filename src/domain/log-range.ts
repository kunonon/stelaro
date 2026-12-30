// How to decide the range and continuation position of logs read by time. Each pair (Pod and
// container) is read up to the limit, so busier pairs are cut off sooner. The range extends to the
// time up to which every pair has lines; lines beyond it are discarded and re-read when reading the
// continuation.
import type { PodLogLine } from "@/domain/log"

// The next read position per pair. Counted the same way as log_range::RangeFrom in Rust.
export interface LogPosition {
  // Initially the time to read from; for a continuation, the newest time among the lines shown (UTC
  // with 9 digits of fractional seconds).
  time: string
  // Null if nothing has been shown yet.
  resume: {
    // The run of the last thing shown. After showing a restart divider, the run after the divider.
    run: string | null
    // When to start re-reading. Times of standard output and standard error can go back and forth
    // across second boundaries, so it is 1 second before the second of time (but not before the
    // start time). The API can only set the position in seconds.
    since: string
    // How many lines of that run written after since have been shown.
    skip: number
  } | null
}

// The position, and the times of the counted lines used to recount skip next time.
export interface RangePlace {
  position: LogPosition
  recent: readonly string[]
}

// The position for starting to read from start (a time truncated to seconds).
export const placeAt = (start: string): RangePlace => ({
  position: { time: start, resume: null },
  recent: [],
})

// One line or divider that was read, with its run. A divider belongs to the later run.
export interface RangeItem<T extends PodLogLine = PodLogLine> {
  run: string | null
  line: T
}

export interface RangeRead<T extends PodLogLine = PodLogLine> {
  place: RangePlace
  items: readonly RangeItem<T>[]
  // Whether it was cut off at the limit and there is more.
  capped: boolean
}

// 1 second before the second of that time.
const secondBefore = (time: string) =>
  `${new Date(Date.parse(`${time.slice(0, 19)}Z`) - 1000).toISOString().slice(0, 19)}.000000000Z`

const newest = (times: readonly (string | null)[]): string | null =>
  times.reduce(
    (latest, time) =>
      time !== null && (latest === null || time > latest) ? time : latest,
    null,
  )

// The time up to which every pair has lines. Null if no pair was cut off (up to the end of the
// current lines).
export function rangeEnd(reads: readonly RangeRead[]): string | null {
  const ends = reads.flatMap(({ capped, items }) => {
    if (!capped) return []
    // Times of standard output and standard error can go back and forth, so the newest time is used
    // rather than the last line.
    const end = newest(
      items.map(({ line }) => (line.divider ? null : line.time)),
    )
    return end === null ? [] : [end]
  })
  return ends.sort()[0] ?? null
}

// The lines up to the range end (end; null means the last), and the position for continuing to read
// after it.
export function cutRange<T extends PodLogLine>(
  { place, items }: RangeRead<T>,
  end: string | null,
): { lines: T[]; next: RangePlace } {
  const { position, recent } = place
  const beyond =
    end === null
      ? -1
      : items.findIndex(({ line }) => line.time !== null && line.time > end)
  const kept = beyond < 0 ? items : items.slice(0, beyond)
  const lines = kept.map(({ line }) => line)
  if (kept.length === 0) return { lines, next: place }
  const { run } = kept[kept.length - 1]
  const same = position.resume !== null && position.resume.run === run
  const times = kept.flatMap(({ run: of, line }) =>
    of === run && !line.divider && line.time !== null ? [line.time] : [],
  )
  const time = newest([...times, same ? position.time : null]) ?? position.time
  const floor = position.resume?.since ?? position.time
  const wanted = secondBefore(time)
  const since = newest([wanted, floor]) ?? floor
  // Lines shown earlier also arrive again on re-read if they are of the same run.
  const again = [...(same ? recent : []), ...times].filter((at) => at >= since)
  return {
    lines,
    next: {
      position: { time, resume: { run, since, skip: again.length } },
      recent: again,
    },
  }
}
