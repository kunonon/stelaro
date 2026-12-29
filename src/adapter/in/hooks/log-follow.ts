import {
  type LogDivider,
  mergeLogLines,
  type PodLogLine,
  zipLogLines,
} from "@/domain/log"
import {
  isCovered,
  type LogGroup,
  type LogSource,
  linesKeptEach,
  MAX_FOLLOWED,
  pickSources,
  sourceKey,
} from "@/domain/log-sources"
import type { ClusterApi } from "@/port/cluster-api"

// waiting means waiting for the container to start (CrashLoopBackOff and so on)
export type LogStatus =
  | "idle"
  | "streaming"
  | "reconnecting"
  | "waiting"
  | "ended"

// One line shown on screen. key is a sequence number in arrival order, used as the React key when
// drawing lines.
// Discarding the head at the limit does not change the keys of remaining lines. Restarting a follow
// does not reuse the previous run's numbers (so that a line remembered by key does not point to
// another line after a restart).
export type KeyedLogLine = PodLogLine & { key: number }

// What is followed
export interface LogRequest {
  // Candidates. Up to the limit on concurrent follows is picked from them. When they change, only
  // the difference is started or stopped, and read lines are kept.
  groups: readonly LogGroup[]
  // A string representing what the user chose. When it changes, lines are cleared and everything
  // restarts.
  selection: string
  // If true, reads the previous run's log once
  previous: boolean
  // The target's name. Prefixed to failure reasons.
  nameOf: (source: LogSource) => string
}

// The range held locally per workload
export interface KeptRange {
  group: string
  lines: number
  // Time of the oldest retained line. null if no line has a time.
  oldest: string | null
  // Whether old lines were discarded beyond the limit
  dropped: boolean
}

export interface LogState {
  lines: readonly KeyedLogLine[]
  status: LogStatus
  // Why following ended in failure. With several targets, "name: reason" on separate lines.
  error: string
  // Why the connection dropped and is being re-established. Same form as error.
  reconnecting: string
  // Why it is waiting for the container to start. Same form as error.
  waiting: string
  // Whether old lines were discarded beyond the limit
  dropped: boolean
  // Number of notices that the container restarted while following (not counted when reading the
  // previous run)
  restarts: number
  // The targets picked within the limit and being read
  picked: readonly LogSource[]
  // Everything followed since the start, including those that yielded their slot and those gone
  // from the list
  seen: readonly LogSource[]
  kept: readonly KeptRange[]
}

export const NO_LOGS: LogState = {
  lines: [],
  status: "idle",
  error: "",
  reconnecting: "",
  waiting: "",
  dropped: false,
  restarts: 0,
  picked: [],
  seen: [],
  kept: [],
}

// Receives arriving lines and status separately from what is shown on screen (log-wait.ts waiting
// for a word). Called on arrival even while hidden.
export interface LogTap {
  lines: (source: LogSource, lines: readonly PodLogLine[]) => void
  // There may be lines that could not be read
  missed: () => void
  // The follow status may have changed
  status: (status: LogStatus) => void
  // Following was stopped. Nothing arrives after this.
  stopped: () => void
}

// A followed pair or candidate. openFor is how long (milliseconds) it has been read continuously;
// null if not being read.
export interface FollowedSource {
  key: string
  // Time of the newest line read
  newest: string | null
  openFor: number | null
}

// Interval between publishing lines (milliseconds). Laying out and drawing a 5,000-line body takes
// tens of milliseconds each time, so redrawing every frame would use up the CPU while lines keep
// arriving. Status notices are published without waiting.
export const LINES_INTERVAL_MS = 500

// Time (milliseconds) to wait for the follow of a Pod gone from the list to read the remaining
// lines and end on its own.
// A Pod that only dropped out because its labels changed does not disappear, so it is stopped after
// this.
const DRAIN_MS = 10_000

// Follow state per pair
interface Stream {
  source: LogSource
  status: LogStatus
  error: string
  reconnecting: string
  waiting: string
  // Stops the current follow
  stop: () => void
  // Whether it is picked. false means it is gone from the list and reading the rest, or finished
  // and yielded its slot.
  picked: boolean
  // When it disappeared from the list
  goneAt: number | null
  // When reading started
  openedAt: number
}

// Lines per workload
interface Buffer {
  lines: KeyedLogLine[]
  // Lines not yet published. Inserting into lines of up to 5000 on every arrival would rebuild the
  // array each time, so what arrives before publishing is gathered here and inserted into lines
  // once on publish.
  pending: KeyedLogLine[]
  // Whether lines were discarded at the limit. A retry removes lines, so it is not decided from the
  // number of lines that arrived.
  dropped: boolean
}

// Combines the states of the pairs into one. Looks only at picked ones (those gone from the list
// and reading the rest only when nothing is picked).
// If any is reconnecting, shows that; if any is following, that; if any is waiting, that. Ended
// when all have ended.
function summarize(
  streams: readonly Stream[],
  nameOf: LogRequest["nameOf"],
): Pick<LogState, "status" | "error" | "reconnecting" | "waiting"> {
  const picked = streams.filter((stream) => stream.picked)
  const counted = picked.length > 0 ? picked : streams
  const any = (status: LogStatus) =>
    counted.some((stream) => stream.status === status)
  const status: LogStatus =
    streams.length === 0
      ? "idle"
      : any("reconnecting")
        ? "reconnecting"
        : any("streaming")
          ? "streaming"
          : any("waiting")
            ? "waiting"
            : "ended"
  const reasons = (key: "error" | "reconnecting" | "waiting") =>
    picked
      .filter((stream) => stream[key])
      .map((stream) =>
        picked.length > 1
          ? `${nameOf(stream.source)}: ${stream[key]}`
          : stream[key],
      )
      .join("\n")
  return {
    status,
    error: reasons("error"),
    reconnecting: reasons("reconnecting"),
    waiting: reasons("waiting"),
  }
}

// Log following. Picks up to the limit from the candidates, follows them, and merges lines in time
// order. With previous, reads the previous run's log once.
// It lives outside React so that it can outlive the detail pane that started it (the follow and
// lines are handed to the bottom panel as is).
// keys is the key of the next arriving line. The caller holds it so that numbering continues even
// when following restarts.
export function createLogFollow(
  api: Pick<ClusterApi, "streamLogs">,
  connectionId: string,
  first: LogRequest,
  keys: { next: number },
  shown: boolean,
) {
  let request = first
  let visible = shown
  // Whether there are unpublished lines or status while hidden
  let owed = false
  let state = NO_LOGS
  const listeners = new Set<() => void>()
  let tap: LogTap | null = null
  const summary = () =>
    summarize([...streams.values()], (source) => request.nameOf(source))
  let stale = false
  const streams = new Map<string, Stream>()
  // Pairs stopped after yielding their slot. When picked again, they are re-read from the tail, so
  // their previous lines are removed first.
  const left = new Set<string>()
  const buffers = new Map<string, Buffer>()
  const bufferOf = (group: string): Buffer => {
    const known = buffers.get(group)
    if (known) return known
    const created: Buffer = { lines: [], pending: [], dropped: false }
    buffers.set(group, created)
    return created
  }
  let picked: readonly LogSource[] = []
  let seen: readonly LogSource[] = []
  let restarts = 0
  const limit = () =>
    linesKeptEach(
      request.groups.map((group) => ({
        covered: isCovered(group),
        lines: buffers.get(group.key)?.lines.length ?? 0,
      })),
    )
  // Inserts and cuts at the limit. If lines were cut, remembers that they were discarded.
  const merge = (
    buffer: Buffer,
    current: KeyedLogLine[],
    incoming: readonly KeyedLogLine[],
  ) => {
    const merged = mergeLogLines(current, incoming, limit())
    if (merged.length < current.length + incoming.length) buffer.dropped = true
    return merged
  }

  // The published lines. Rebuilt only when lines change (so the UI does not re-format lines when
  // only status changed).
  let lines: readonly KeyedLogLine[] = []
  let changed = false
  let publishedAt = Number.NEGATIVE_INFINITY
  let frame = 0
  let timer: ReturnType<typeof setTimeout> | undefined
  const publish = () => {
    cancelAnimationFrame(frame)
    clearTimeout(timer)
    frame = 0
    timer = undefined
    tap?.status(summary().status)
    // Do not redraw while hidden. Publish when it becomes visible.
    if (!visible) {
      owed = true
      return
    }
    owed = false
    for (const buffer of buffers.values()) {
      if (buffer.pending.length === 0) continue
      buffer.lines = merge(buffer, buffer.lines, buffer.pending)
      buffer.pending = []
      changed = true
    }
    if (changed) {
      lines = zipLogLines([...buffers.values()].map(({ lines }) => lines))
      changed = false
      publishedAt = performance.now()
    }
    state = {
      lines,
      restarts,
      picked,
      seen,
      dropped: [...buffers.values()].some(({ dropped }) => dropped),
      kept: [...buffers].map(([group, { lines, dropped }]) => ({
        group,
        dropped,
        lines: lines.length,
        oldest: lines.find(({ time }) => time !== null)?.time ?? null,
      })),
      ...summary(),
    }
    for (const listener of listeners) listener()
  }
  // Lines are published together, after an interval since the last publish
  const publishSoon = () => {
    if (!visible) owed = true
    else if (frame === 0 && timer === undefined) {
      const wait = publishedAt + LINES_INTERVAL_MS - performance.now()
      const request = () => {
        timer = undefined
        frame = requestAnimationFrame(publish)
      }
      if (wait > 0) timer = setTimeout(request, wait)
      else request()
    }
  }
  // Insert per notice and keep in time order. Just appending would leave another Pod's earlier-time
  // lines behind.
  // Even if the window or tab is hidden and frames stop, it is cut at the limit, so it does not
  // keep growing.
  const add = (group: string, incoming: KeyedLogLine[]) => {
    const buffer = bufferOf(group)
    buffer.pending = merge(buffer, buffer.pending, incoming)
  }
  const divide = (
    source: LogSource,
    time: string | null,
    divider: LogDivider,
  ) =>
    add(source.group, [{ source, time, text: "", divider, key: keys.next++ }])
  // Removes the lines of pairs being re-read (keeping them would show the same lines twice)
  const dropLines = (keys: ReadonlySet<string>) => {
    const kept = ({ source }: KeyedLogLine) => !keys.has(sourceKey(source))
    for (const buffer of buffers.values()) {
      buffer.lines = buffer.lines.filter(kept)
      buffer.pending = buffer.pending.filter(kept)
      // If all lines were removed, no discarded lines remain either
      if (buffer.lines.length === 0 && buffer.pending.length === 0)
        buffer.dropped = false
    }
    changed = true
  }

  const start = (stream: Stream) => {
    const { source } = stream
    // Do not mix in notices that arrive late from the previous follow after a retry or stop
    let gone = false
    stream.stop = () => {
      gone = true
    }
    stream.openedAt = Date.now()
    // Following ended. If a slot is free, move to a waiting target.
    const end = (error: string) => {
      if (error) tap?.missed()
      stream.status = "ended"
      stream.reconnecting = ""
      stream.waiting = ""
      stream.error = error
      reconcile()
    }
    api
      .streamLogs(
        connectionId,
        {
          namespace: source.namespace,
          pod: source.pod,
          uid: source.uid || null,
          container: source.container || null,
          read: { kind: request.previous ? "previous" : "follow" },
        },
        (event) => {
          if (stale || gone) return
          if (event.kind === "lines") {
            const lines = event.lines.map((line) => ({
              source,
              // The body is kept as it arrived. Colors are rendered in the UI, so terminal color
              // codes are not stripped.
              ...line,
              key: keys.next++,
            }))
            add(source.group, lines)
            tap?.lines(source, lines)
            publishSoon()
            return
          }
          if (event.kind === "reconnecting") {
            stream.status = "reconnecting"
            stream.reconnecting = event.error
            stream.waiting = ""
          } else if (event.kind === "waiting") {
            stream.status = "waiting"
            stream.waiting = event.reason
            stream.reconnecting = ""
          } else if (event.kind === "resumed") {
            stream.status = "streaming"
            stream.reconnecting = ""
            stream.waiting = ""
          } else if (event.kind === "restarted") {
            // Insert a divider line at the start of a new run. Lines are ordered by time, so it
            // lands in each pair's position even when published together.
            divide(source, event.at, {
              kind: "restart",
              missed: event.missed,
              ended: event.ended,
            })
            if (!request.previous) restarts += 1
            if (event.missed) tap?.missed()
            stream.status = "streaming"
            stream.reconnecting = ""
            stream.waiting = ""
          } else if (event.kind === "exited") {
            divide(source, event.at, { kind: "exit", ended: event.ended })
          } else if (event.kind === "end") {
            end(event.error ?? "")
          }
          publish()
        },
      )
      .then(
        (stop) => {
          // Stop immediately if it left the screen or was retried before starting
          if (stale || gone) stop()
          else
            stream.stop = () => {
              gone = true
              stop()
            }
        },
        (cause) => {
          if (stale || gone) return
          end(String(cause))
          publish()
        },
      )
  }

  // Reselects the targets to follow from the latest candidates and starts or stops only the
  // difference.
  // - Newly picked: start
  // - Yielded their slot: stop if still running. Either way the lines are kept.
  // - Gone from the list: not stopped immediately. It ends on its own after reading the remaining
  //   lines written before the Pod disappeared.
  //   It uses a slot until then.
  const reconcile = () => {
    const groups = request.groups
    // The candidate pairs, and whether they will write no more
    const listed = new Map(
      groups.flatMap(({ candidates }) =>
        candidates.map((source): [string, boolean] => [
          sourceKey(source),
          source.finished,
        ]),
      ),
    )
    let draining = 0
    let dropped = false
    const following = new Map<string, boolean>()
    for (const [key, stream] of streams) {
      const open = stream.status !== "ended"
      // Ones that ended in failure wait for Retry, so they do not yield their slot (so that lacking
      // permission does not pile failures across all Pods).
      // But ones that will write no more, like evicted Pods, yield to running Pods.
      // The previous run ends after one read, so ending does not move on to the next Pod.
      following.set(
        key,
        open || request.previous || (stream.error !== "" && !listed.get(key)),
      )
      if (listed.has(key)) {
        stream.goneAt = null
      } else if (open) {
        if (stream.goneAt === null) {
          stream.goneAt = Date.now()
          setTimeout(() => {
            if (!stale) reconcile()
          }, DRAIN_MS)
        }
        if (Date.now() - stream.goneAt < DRAIN_MS) draining += 1
        else {
          stream.stop()
          streams.delete(key)
          dropped = true
        }
      }
    }
    const next = pickSources(groups, following, MAX_FOLLOWED - draining)
    const keys = new Set(next.map(sourceKey))
    for (const [key, stream] of streams) {
      stream.picked = keys.has(key)
      if (stream.picked || !listed.has(key) || stream.status === "ended")
        continue
      stream.stop()
      streams.delete(key)
      left.add(key)
    }
    const added = next.filter((source) => !streams.has(sourceKey(source)))
    const again = new Set(
      added.map(sourceKey).filter((key) => left.delete(key)),
    )
    if (again.size > 0) dropLines(again)
    const same =
      picked.length === next.length &&
      picked.every((source) => keys.has(sourceKey(source)))
    if (!same) picked = next
    const known = new Set(seen.map(sourceKey))
    const fresh = added.filter((source) => !known.has(sourceKey(source)))
    if (fresh.length > 0) seen = [...seen, ...fresh]
    const started = added.map((source) => {
      const stream: Stream = {
        source,
        status: "streaming",
        error: "",
        reconnecting: "",
        waiting: "",
        stop: () => {},
        picked: true,
        goneAt: null,
        openedAt: 0,
      }
      streams.set(sourceKey(source), stream)
      return stream
    })
    if (!same || dropped) publish()
    for (const stream of started) start(stream)
  }
  // Remove the previous target's lines before starting
  publish()
  reconcile()

  // Restart only those that ended in failure. They are re-read on open, so their lines are removed.
  const retry = () => {
    const failed = [...streams.values()].filter(
      (stream) => stream.picked && stream.status === "ended" && stream.error,
    )
    if (failed.length === 0) return
    dropLines(new Set(failed.map(({ source }) => sourceKey(source))))
    for (const stream of failed) {
      stream.stop()
      stream.status = "streaming"
      stream.error = ""
      start(stream)
    }
    publish()
  }

  return {
    current: () => state,
    subscribe: (listener: () => void) => {
      listeners.add(listener)
      return () => {
        listeners.delete(listener)
      }
    },
    // Candidates or names changed. If candidates changed, only the difference is started or
    // stopped.
    update: (next: LogRequest) => {
      const same = next.groups === request.groups
      request = next
      if (!same) reconcile()
    },
    // Whether it is shown on screen. Following continues and lines accumulate while hidden, and
    // they are published once when it becomes visible.
    setVisible: (next: boolean) => {
      visible = next
      if (visible && owed) publish()
    },
    // Starts receiving arriving lines and status. Only one at a time. null to stop.
    tap: (next: LogTap | null) => {
      tap = next
    },
    // The current candidates and the pairs being followed
    sources: (): FollowedSource[] => {
      const newest = new Map<string, string>()
      for (const { lines, pending } of buffers.values())
        for (const { source, time } of [...lines, ...pending]) {
          const key = sourceKey(source)
          if (time !== null && time > (newest.get(key) ?? ""))
            newest.set(key, time)
        }
      const keys = new Set([
        ...streams.keys(),
        ...request.groups.flatMap(({ candidates }) =>
          candidates.map(sourceKey),
        ),
      ])
      return [...keys].map((key) => {
        const stream = streams.get(key)
        return {
          key,
          newest: newest.get(key) ?? null,
          openFor:
            stream?.status === "streaming"
              ? Date.now() - stream.openedAt
              : null,
        }
      })
    },
    // Restarts only follows that ended in failure. Other follows and lines continue. Does nothing
    // if none ended in failure.
    retry,
    stop: () => {
      stale = true
      cancelAnimationFrame(frame)
      clearTimeout(timer)
      listeners.clear()
      for (const stream of streams.values()) stream.stop()
      tap?.stopped()
      tap = null
    },
  }
}

export type LogFollow = ReturnType<typeof createLogFollow>
