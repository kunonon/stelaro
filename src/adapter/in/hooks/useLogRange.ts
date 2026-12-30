import { useCallback, useEffect, useRef, useState } from "react"
import type { KeyedLogLine } from "@/adapter/in/hooks/log-follow"
import { MAX_LOG_LINES, type PodLogLine, zipLogLines } from "@/domain/log"
import {
  cutRange,
  placeAt,
  type RangeItem,
  type RangePlace,
  type RangeRead,
  rangeEnd,
} from "@/domain/log-range"
import type { LogSource } from "@/domain/log-sources"
import type { ClusterApi } from "@/port/cluster-api"

// Total number of lines read at once. The continuation is half the number of lines kept, so that
// the lines being read are not discarded.
const FIRST_LINES = MAX_LOG_LINES
const NEXT_LINES = MAX_LOG_LINES / 2

// Line keys count from a point that does not overlap with followed lines, so that switching the
// reading mode does not make a line the UI remembered by key point to a different one.
const FIRST_KEY = 2 ** 40

// Logs read from a time.
export interface LogRange {
  // Time reading starts from.
  start: string
  // Time up to which lines of every target are complete. null means up to the end as of readAt.
  end: string | null
  // Time of the last successful read (UNIX milliseconds). null if no target has been read yet.
  readAt: number | null
  // Whether a read is in progress. left is the re-read of targets that were dropped.
  reading: "first" | "next" | "left" | null
  lines: readonly KeyedLogLine[]
  // Targets to read. Decided when Read is clicked, and unchanged even if Pods are replaced while
  // reading.
  sources: readonly LogSource[]
  // Reason it could not be read. With multiple targets, lists "name: reason" on separate lines.
  error: string
  // Whether the continuation could not be read. The range and positions are unchanged, and it can
  // be re-read from the same position.
  stalled: boolean
  // Dropped targets and why. Their lines are missing from the start or are only partial.
  left: readonly { name: string; error: string }[]
  // Targets whose oldest remaining line is later than the requested time, and that time.
  oldest: readonly { name: string; time: string }[]
  // Targets whose lines before the continuation no longer remain and may be missing.
  gaps: readonly string[]
  // Whether the last continuation read had no new lines.
  empty: boolean
  // Whether old lines were discarded for exceeding the limit.
  dropped: boolean
}

interface Reading {
  source: LogSource
  place: RangePlace
  // Whether, in the previous continuation, this target could not be read while others could.
  failed: boolean
}

type Outcome =
  | {
      kind: "read"
      read: RangeRead<KeyedLogLine>
      oldest: string | null
      gap: boolean
    }
  | { kind: "failed"; error: string }

// Says that the re-read target was cut off at the limit and did not catch up with the range of the
// other targets.
const MORE_LEFT =
  "Only some of the missing lines were read. Select Retry to read more."

// Reads logs from a time onward, once, up to the limit per target. Does not follow. Reads only on a
// user action (read, readNext, retry). While the detail pane is open, keeps reading even after
// moving to another tab, and keeps the lines read (it is a read with an end, so that it can
// continue from the same position on return).
export function useLogRange(
  api: Pick<ClusterApi, "streamLogs">,
  connectionId: string,
) {
  const [range, setRange] = useState<LogRange | null>(null)
  // Number that increases every time reading starts.
  const [session, setSession] = useState(0)
  // Positions to continue reading from, and how names are formed. left is the last read position of
  // the dropped targets (same order as LogRange.left).
  const known = useRef<{
    readings: Reading[]
    left: Reading[]
    nameOf: (source: LogSource) => string
  }>({ readings: [], left: [], nameOf: ({ pod }) => pod })
  // Stops the current read.
  const stop = useRef(() => {})
  const nextKey = useRef(FIRST_KEY)
  useEffect(() => () => stop.current(), [])

  // Reads readings from their respective positions. null if stopped partway.
  const readAll = async (
    base: LogRange,
    readings: readonly Reading[],
    limit: number,
  ): Promise<Outcome[] | null> => {
    stop.current()
    let stale = false
    const stops: (() => void)[] = []
    stop.current = () => {
      stale = true
      for (const cancel of stops) cancel()
    }
    setRange(base)
    const readOne = ({ source, place }: Reading) =>
      new Promise<Outcome>((resolve) => {
        const items: RangeItem<KeyedLogLine>[] = []
        let run = place.position.resume?.run ?? null
        let capped = false
        let gap = false
        let oldest: string | null = null
        // A divider up to the next reading belongs to the later run.
        let waiting: PodLogLine[] = []
        const add = (line: PodLogLine) =>
          items.push({ run, line: { ...line, key: nextKey.current++ } })
        api
          .streamLogs(
            connectionId,
            {
              namespace: source.namespace,
              pod: source.pod,
              uid: source.uid || null,
              container: source.container || null,
              read: { kind: "from", limit, ...place.position },
            },
            (event) => {
              if (stale) return
              if (event.kind === "lines") {
                for (const line of event.lines) add({ source, ...line })
              } else if (event.kind === "restarted") {
                waiting.push({
                  source,
                  time: event.at,
                  text: "",
                  divider: {
                    kind: "restart",
                    missed: event.missed,
                    unsure: event.missed && place.position.resume !== null,
                    ended: event.ended,
                  },
                })
              } else if (event.kind === "reading") {
                run = event.run
                for (const line of waiting) add(line)
                waiting = []
              } else if (event.kind === "capped") capped = true
              else if (event.kind === "gap") gap = true
              else if (event.kind === "oldest") oldest = event.time
              else if (event.kind === "end")
                resolve(
                  event.error === null
                    ? {
                        kind: "read",
                        read: { place, items, capped },
                        oldest,
                        gap,
                      }
                    : { kind: "failed", error: event.error },
                )
            },
          )
          .then(
            (cancel) => {
              if (stale) cancel()
              else stops.push(cancel)
            },
            (cause) => resolve({ kind: "failed", error: String(cause) }),
          )
      })
    const outcomes = await Promise.all(readings.map(readOne))
    return stale ? null : outcomes
  }

  const errorOf = (
    { sources }: LogRange,
    left: readonly { name: string; error: string }[],
  ) =>
    left
      .map(({ name, error }) =>
        sources.length > 1 ? `${name}: ${error}` : error,
      )
      .join("\n")

  const load = async (base: LogRange, limit: number) => {
    const { readings, left: dropped, nameOf } = known.current
    const first = base.reading === "first"
    const outcomes = await readAll(base, readings, limit)
    if (!outcomes) return

    const failed: { reading: Reading; name: string; error: string }[] = []
    const oldest: { name: string; time: string }[] = []
    const gaps: string[] = []
    const read: { source: LogSource; read: RangeRead<KeyedLogLine> }[] = []
    for (const [at, outcome] of outcomes.entries()) {
      const reading = readings[at]
      const name = nameOf(reading.source)
      if (outcome.kind === "failed") {
        failed.push({ reading, name, error: outcome.error })
        continue
      }
      read.push({ source: reading.source, read: outcome.read })
      if (outcome.oldest !== null) oldest.push({ name, time: outcome.oldest })
      if (outcome.gap) gaps.push(name)
    }
    // If any target could not read the continuation, the data of the targets that could is not used
    // either, and the range and positions stay as they were. Advancing only the others would no
    // longer give a range where lines of every target are complete. A target that fails twice in a
    // row while others can be read (a deleted Pod and so on) is dropped, and reading continues with
    // the rest.
    const stalled =
      !first &&
      (read.length === 0 || failed.some(({ reading }) => !reading.failed))
    if (stalled || read.length === 0) {
      if (stalled && read.length > 0)
        known.current = {
          nameOf,
          left: dropped,
          readings: readings.map((reading, at) => ({
            ...reading,
            failed: outcomes[at].kind === "failed",
          })),
        }
      setRange({
        ...base,
        reading: null,
        stalled,
        error: errorOf(base, [...base.left, ...failed]),
      })
      return
    }
    const left = [
      ...base.left,
      ...failed.map(({ name, error }) => ({ name, error })),
    ]
    const end = rangeEnd(read.map(({ read }) => read))
    const cuts = read.map(({ source, read }) => ({
      source,
      ...cutRange(read, end),
    }))
    known.current = {
      nameOf,
      left: [...dropped, ...failed.map(({ reading }) => reading)],
      readings: cuts.map(({ source, next }) => ({
        source,
        place: next,
        failed: false,
      })),
    }
    const added = cuts.reduce((count, { lines }) => count + lines.length, 0)
    const all = zipLogLines([base.lines, ...cuts.map(({ lines }) => lines)])
    setRange({
      ...base,
      end,
      readAt: Date.now(),
      reading: null,
      lines: all.length > MAX_LOG_LINES ? all.slice(-MAX_LOG_LINES) : all,
      error: errorOf(base, left),
      stalled: false,
      left,
      oldest: first ? oldest : base.oldest,
      gaps: [...new Set([...base.gaps, ...gaps])],
      empty: !first && added === 0,
      dropped: base.dropped || all.length > MAX_LOG_LINES,
    })
  }

  // Re-reads only the dropped targets from their last read position. Lines and positions of the
  // other targets are unchanged. A target that catches up to the end of the current range returns
  // to the targets whose continuation is read.
  const readLeft = async (range: LogRange, readAt: number) => {
    const { readings, left, nameOf } = known.current
    const base: LogRange = { ...range, reading: "left", empty: false }
    const outcomes = await readAll(
      base,
      left,
      Math.max(1, Math.floor(FIRST_LINES / left.length)),
    )
    if (!outcomes) return
    // End of the current range. If it was read to the end, the read time (with the fraction of a
    // second padded to 9 digits, the same as line times), or, even if the machine clock is behind,
    // up to the newest line shown.
    const goal =
      range.end ??
      range.lines.reduce(
        (latest, { time }) => (time !== null && time > latest ? time : latest),
        new Date(readAt).toISOString().replace("Z", "000000Z"),
      )
    const lines: KeyedLogLine[][] = []
    const back: Reading[] = []
    const still: { reading: Reading; name: string; error: string }[] = []
    const oldest = [...range.oldest]
    const gaps = new Set(range.gaps)
    for (const [at, outcome] of outcomes.entries()) {
      const { source, place } = left[at]
      const name = nameOf(source)
      if (outcome.kind === "failed") {
        still.push({ reading: left[at], name, error: outcome.error })
        continue
      }
      const reached = rangeEnd([outcome.read])
      const caught =
        !outcome.read.capped || (reached !== null && reached >= goal)
      const cut = cutRange(outcome.read, caught ? goal : null)
      lines.push(cut.lines)
      const reading = { source, place: cut.next, failed: false }
      if (caught) back.push(reading)
      else still.push({ reading, name, error: MORE_LEFT })
      if (outcome.oldest !== null && place.position.resume === null)
        oldest.push({ name, time: outcome.oldest })
      if (outcome.gap) gaps.add(name)
    }
    known.current = {
      nameOf,
      readings: [...readings, ...back],
      left: still.map(({ reading }) => reading),
    }
    const all = zipLogLines([range.lines, ...lines])
    setRange({
      ...range,
      lines: all.length > MAX_LOG_LINES ? all.slice(-MAX_LOG_LINES) : all,
      error: errorOf(range, still),
      left: still.map(({ name, error }) => ({ name, error })),
      oldest,
      gaps: [...gaps],
      empty: false,
      dropped: range.dropped || all.length > MAX_LOG_LINES,
    })
  }

  // Reads sources from start (UTC) onward.
  const read = (
    start: string,
    sources: readonly LogSource[],
    nameOf: (source: LogSource) => string,
  ) => {
    // Positions are decided in whole seconds.
    const time = `${start.slice(0, 19)}.000000000Z`
    known.current = {
      nameOf,
      left: [],
      readings: sources.map((source) => ({
        source,
        place: placeAt(time),
        failed: false,
      })),
    }
    setSession((count) => count + 1)
    void load(
      {
        start: time,
        end: null,
        readAt: null,
        reading: "first",
        lines: [],
        sources,
        error: "",
        stalled: false,
        left: [],
        oldest: [],
        gaps: [],
        empty: false,
        dropped: false,
      },
      Math.max(1, Math.floor(FIRST_LINES / Math.max(1, sources.length))),
    )
  }

  const readNext = () => {
    const { readings } = known.current
    if (!range || range.reading || range.readAt === null) return
    void load(
      { ...range, reading: "next", empty: false },
      Math.max(1, Math.floor(NEXT_LINES / readings.length)),
    )
  }
  // Re-reads only what could not be read, without losing the lines and positions read. If nothing
  // has been read, reads from the initial time.
  const retry = () => {
    if (!range?.error || range.reading) return
    if (range.readAt === null)
      read(range.start, range.sources, known.current.nameOf)
    else if (range.stalled) readNext()
    else void readLeft(range, range.readAt)
  }

  return {
    range,
    session,
    read,
    readNext,
    retry,
    // Discards what was read.
    clear: useCallback(() => {
      stop.current()
      stop.current = () => {}
      setRange(null)
    }, []),
  }
}
