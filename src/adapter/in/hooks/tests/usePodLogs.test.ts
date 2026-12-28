import { act, cleanup, renderHook, waitFor } from "@testing-library/react"
import { afterEach, expect, it } from "vitest"
import {
  LINES_INTERVAL_MS,
  type LogRequest,
} from "@/adapter/in/hooks/log-follow"
import { usePodLogs as useLogs } from "@/adapter/in/hooks/usePodLogs"
import { MAX_LOG_LINES } from "@/domain/log"
import type { LogCandidate, LogGroup } from "@/domain/log-sources"
import { logSource } from "@/domain/tests/log-source"
import type {
  ClusterApi,
  LogEvent,
  LogLine,
  LogTarget,
} from "@/port/cluster-api"

afterEach(cleanup)

interface Target {
  namespace: string
  pods: string[]
  container: string | null
  previous: boolean
}

const TARGET: Target = {
  namespace: "shop",
  pods: ["web-1"],
  container: "app",
  previous: false,
}

const candidate = (
  pod: string,
  overrides: Partial<LogCandidate> = {},
): LogCandidate => ({
  ...logSource(pod),
  isNew: false,
  finished: false,
  ...overrides,
})

const group = (
  candidates: LogCandidate[],
  overrides: Partial<LogGroup> = {},
): LogGroup => ({
  key: "Deployment/shop/web",
  label: "web",
  candidates,
  total: candidates.length,
  unit: "pods",
  truncated: false,
  overlap: 0,
  ...overrides,
})

const request = (
  groups: LogGroup[],
  overrides: Partial<LogRequest> = {},
): LogRequest => ({
  groups,
  selection: "",
  previous: false,
  nameOf: ({ pod }) => pod,
  ...overrides,
})

// Follows the Pods of one workload as the target.
const usePodLogs = (
  api: Pick<ClusterApi, "streamLogs">,
  connectionId: string,
  target: Target | null,
  visible: boolean,
) =>
  useLogs(
    api,
    connectionId,
    target &&
      request(
        [
          group(
            target.pods.map((pod) =>
              candidate(pod, { container: target.container ?? "" }),
            ),
          ),
        ],
        {
          selection: target.container ?? "",
          previous: target.previous,
        },
      ),
    visible,
  )

// Times are UTC with the fraction of a second padded to 9 digits.
const at = (second: number) =>
  `2026-12-06T10:00:${String(second).padStart(2, "0")}.000000000Z`
const lines = (...texts: string[]): LogLine[] =>
  texts.map((text) => ({ time: null, text }))
// Lines are emitted together in the next frame after an interval since the last emit, so waits
// until then.
const nextFrame = () =>
  act(
    () =>
      new Promise<void>((resolve) =>
        setTimeout(
          () => requestAnimationFrame(() => resolve()),
          LINES_INTERVAL_MS,
        ),
      ),
  )

// Fake port that records follow starts and stops and can feed notices per Pod.
function fakeLogs() {
  const started: string[] = []
  const stopped: string[] = []
  const streams: ((event: LogEvent) => void)[] = []
  const byPod = new Map<string, (event: LogEvent) => void>()
  // Targets when following started, including whether to read the previous run.
  const targets: LogTarget[] = []
  const api: Pick<ClusterApi, "streamLogs"> = {
    streamLogs: async (_connectionId, target, onEvent) => {
      const name = `${target.pod}/${target.container}`
      started.push(name)
      targets.push(target)
      streams.push(onEvent)
      byPod.set(target.pod, onEvent)
      return () => {
        stopped.push(name)
      }
    },
  }
  const emit = (pod: string, event: LogEvent) =>
    act(() => byPod.get(pod)?.(event))
  return { api, started, stopped, streams, targets, emit }
}

it("does not follow while there is no target, and adds lines once there is one", async () => {
  const { api, started, streams } = fakeLogs()
  const { result, rerender } = renderHook(
    ({ target }: { target: Target | null }) =>
      usePodLogs(api, "c1", target, true),
    { initialProps: { target: null as Target | null } },
  )
  expect(result.current).toEqual({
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
    retry: expect.any(Function),
    follow: expect.any(Function),
    detach: expect.any(Function),
  })
  expect(started).toEqual([])

  rerender({ target: TARGET })
  await waitFor(() => expect(streams).toHaveLength(1))
  expect(result.current.status).toBe("streaming")

  act(() => streams[0]({ kind: "lines", lines: lines("a", "b") }))
  act(() => streams[0]({ kind: "lines", lines: lines("c") }))
  await nextFrame()
  expect(result.current.lines.map((line) => line.text)).toEqual(["a", "b", "c"])
  expect(result.current.lines[0]).toEqual({
    source: candidate("web-1"),
    time: null,
    text: "a",
    key: 0,
  })

  act(() => streams[0]({ kind: "end", error: "connection reset" }))
  expect(result.current.status).toBe("ended")
  expect(result.current.error).toBe("connection reset")
})

it("has a limit on lines kept locally, discarding the oldest", async () => {
  const { api, streams } = fakeLogs()
  const { result } = renderHook(() => usePodLogs(api, "c1", TARGET, true))
  await waitFor(() => expect(streams).toHaveLength(1))

  const many = Array.from({ length: MAX_LOG_LINES + 10 }, (_, at) => `${at}`)
  act(() => streams[0]({ kind: "lines", lines: lines(...many) }))
  await nextFrame()

  expect(result.current.lines).toHaveLength(MAX_LOG_LINES)
  // The UI reports that lines were discarded.
  expect(result.current.dropped).toBe(true)
  expect(result.current.lines[0].text).toBe("10")
  // Even after discarded lines, the keys of remaining lines stay as the numbers in arrival order.
  expect(result.current.lines[0].key).toBe(10)

  // Even if the limit is exceeded by several arrivals, the oldest lines are discarded.
  act(() => streams[0]({ kind: "lines", lines: lines("x", "y") }))
  await nextFrame()
  expect(result.current.lines).toHaveLength(MAX_LOG_LINES)
  expect(result.current.lines[0].text).toBe("12")
  expect(result.current.lines[MAX_LOG_LINES - 1].text).toBe("y")
})

it("does not count anything as discarded up to exactly the limit", async () => {
  const { api, streams } = fakeLogs()
  const { result } = renderHook(() => usePodLogs(api, "c1", TARGET, true))
  await waitFor(() => expect(streams).toHaveLength(1))

  const full = Array.from({ length: MAX_LOG_LINES }, (_, at) => `${at}`)
  act(() => streams[0]({ kind: "lines", lines: lines(...full) }))
  await nextFrame()
  expect(result.current.lines).toHaveLength(MAX_LOG_LINES)
  expect(result.current.dropped).toBe(false)
})

it("emits lines arriving in succession together in the next frame", async () => {
  const { api, streams } = fakeLogs()
  let renders = 0
  const { result } = renderHook(() => {
    renders += 1
    return usePodLogs(api, "c1", TARGET, true)
  })
  await waitFor(() => expect(streams).toHaveLength(1))
  const before = renders

  act(() => streams[0]({ kind: "lines", lines: lines("a") }))
  act(() => streams[0]({ kind: "lines", lines: lines("b") }))
  expect(result.current.lines).toEqual([])
  expect(renders).toBe(before)

  await nextFrame()
  expect(result.current.lines.map((line) => line.text)).toEqual(["a", "b"])
  expect(renders).toBe(before + 1)
})

it("inserts and emits pending lines in time order without waiting for a frame when a status notice arrives", async () => {
  const { api, started, emit } = fakeLogs()
  const { result } = renderHook(() =>
    usePodLogs(
      api,
      "c1",
      { ...TARGET, pods: ["web-1", "web-2", "web-3"] },
      true,
    ),
  )
  await waitFor(() =>
    expect(started).toEqual(["web-1/app", "web-2/app", "web-3/app"]),
  )

  emit("web-1", {
    kind: "lines",
    lines: [
      { time: at(1), text: "a" },
      { time: at(4), text: "d" },
    ],
  })
  await nextFrame()

  // A line that goes between the emitted lines arrives while waiting for the next frame, followed
  // by the end.
  emit("web-2", { kind: "lines", lines: [{ time: at(3), text: "c" }] })
  emit("web-3", { kind: "lines", lines: [{ time: at(2), text: "b" }] })
  emit("web-2", { kind: "end", error: null })
  expect(result.current.lines.map((line) => line.text)).toEqual([
    "a",
    "b",
    "c",
    "d",
  ])
})

it("stops following and empties when there is no target, without emitting lines that arrived before stopping", async () => {
  const { api, stopped, streams } = fakeLogs()
  const { result, rerender } = renderHook(
    ({ target }: { target: Target | null }) =>
      usePodLogs(api, "c1", target, true),
    { initialProps: { target: TARGET as Target | null } },
  )
  await waitFor(() => expect(streams).toHaveLength(1))
  act(() => streams[0]({ kind: "lines", lines: lines("shown") }))
  await nextFrame()
  expect(result.current.lines.map((line) => line.text)).toEqual(["shown"])

  // Removes the target while the frame before emitting remains.
  act(() => streams[0]({ kind: "lines", lines: lines("pending") }))
  rerender({ target: null })
  expect(stopped).toEqual(["web-1/app"])
  expect(result.current).toEqual({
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
    retry: expect.any(Function),
    follow: expect.any(Function),
    detach: expect.any(Function),
  })

  // Lines arriving after stopping are not mixed in either.
  act(() => streams[0]({ kind: "lines", lines: lines("late") }))
  await nextFrame()
  expect(result.current.lines).toEqual([])
})

it("stops the previous follow when the target changes, and does not mix in late lines of the previous one", async () => {
  const { api, started, stopped, streams } = fakeLogs()
  const { result, rerender, unmount } = renderHook(
    ({ target }: { target: Target }) => usePodLogs(api, "c1", target, true),
    { initialProps: { target: TARGET } },
  )
  await waitFor(() => expect(streams).toHaveLength(1))

  rerender({ target: { ...TARGET, container: "sidecar" } })
  await waitFor(() => expect(streams).toHaveLength(2))
  expect(started).toEqual(["web-1/app", "web-1/sidecar"])
  expect(stopped).toEqual(["web-1/app"])

  act(() => streams[0]({ kind: "lines", lines: lines("old") }))
  act(() => streams[1]({ kind: "lines", lines: lines("new") }))
  await nextFrame()
  expect(result.current.lines.map((line) => line.text)).toEqual(["new"])

  // Merely rebuilding the array listing the same Pods does not restart following.
  rerender({ target: { ...TARGET, pods: ["web-1"], container: "sidecar" } })
  expect(started).toHaveLength(2)

  unmount()
  expect(stopped).toEqual(["web-1/app", "web-1/sidecar"])
})

it("stops right after starting when removed from the UI before following starts", async () => {
  const stopped: string[] = []
  let start: (stop: () => void) => void = () => {}
  const api: Pick<ClusterApi, "streamLogs"> = {
    streamLogs: () => new Promise((resolve) => (start = resolve)),
  }
  const { unmount } = renderHook(() => usePodLogs(api, "c1", TARGET, true))

  unmount()
  await act(async () => start(() => stopped.push("late")))

  expect(stopped).toEqual(["late"])
})

it("shows the reason when following cannot be started", async () => {
  const api: Pick<ClusterApi, "streamLogs"> = {
    streamLogs: async () => {
      throw "container is required"
    },
  }
  const { result } = renderHook(() => usePodLogs(api, "c1", TARGET, true))

  await waitFor(() => expect(result.current.status).toBe("ended"))
  expect(result.current.error).toBe("container is required")
})

it("shows the reason while reconnecting after a lost connection, and clears it once reconnected", async () => {
  const { api, streams } = fakeLogs()
  const { result } = renderHook(() => usePodLogs(api, "c1", TARGET, true))
  await waitFor(() => expect(streams).toHaveLength(1))

  act(() => streams[0]({ kind: "reconnecting", error: "connection reset" }))
  expect(result.current.status).toBe("reconnecting")
  expect(result.current.reconnecting).toBe("connection reset")
  expect(result.current.error).toBe("")

  act(() => streams[0]({ kind: "resumed" }))
  expect(result.current.status).toBe("streaming")
  expect(result.current.reconnecting).toBe("")
})

it("follows all of multiple Pods, merges them in time order, and does not end until all have ended", async () => {
  const { api, started, stopped, emit } = fakeLogs()
  const { result, unmount } = renderHook(() =>
    usePodLogs(api, "c1", { ...TARGET, pods: ["web-1", "web-2"] }, true),
  )
  await waitFor(() => expect(started).toEqual(["web-1/app", "web-2/app"]))

  emit("web-1", {
    kind: "lines",
    lines: [
      { time: at(1), text: "a" },
      { time: at(3), text: "c" },
    ],
  })
  // A line with an earlier time that arrives later is also ordered by time.
  emit("web-2", { kind: "lines", lines: [{ time: at(2), text: "b" }] })
  await nextFrame()
  expect(
    result.current.lines.map((line) => `${line.source.pod} ${line.text}`),
  ).toEqual(["web-1 a", "web-2 b", "web-1 c"])

  // If any Pod is reconnecting, shows that. The reason is prefixed with the Pod name.
  emit("web-2", { kind: "reconnecting", error: "connection reset" })
  expect(result.current.status).toBe("reconnecting")
  expect(result.current.reconnecting).toBe("web-2: connection reset")

  // Even if one ends, it is not ended while the rest are being followed.
  emit("web-1", { kind: "end", error: "container is waiting to start" })
  emit("web-2", { kind: "resumed" })
  expect(result.current.status).toBe("streaming")
  expect(result.current.error).toBe("web-1: container is waiting to start")
  emit("web-2", { kind: "end", error: null })
  expect(result.current.status).toBe("ended")

  unmount()
  expect(stopped).toEqual(["web-1/app", "web-2/app"])
})

it("keeps the terminal color codes in the text of arriving lines", async () => {
  const { api, streams } = fakeLogs()
  const { result } = renderHook(() => usePodLogs(api, "c1", TARGET, true))
  await waitFor(() => expect(streams).toHaveLength(1))

  act(() =>
    streams[0]({
      kind: "lines",
      lines: lines("\x1b[32mINFO\x1b[0m server started", "plain [32m text"),
    }),
  )
  await nextFrame()
  expect(result.current.lines.map((line) => line.text)).toEqual([
    "\x1b[32mINFO\x1b[0m server started",
    "plain [32m text",
  ])
})

it("shows the reason while waiting for a container, giving priority to any Pod being followed", async () => {
  const { api, started, emit } = fakeLogs()
  const { result } = renderHook(() =>
    usePodLogs(api, "c1", { ...TARGET, pods: ["web-1", "web-2"] }, true),
  )
  await waitFor(() => expect(started).toHaveLength(2))

  emit("web-1", { kind: "waiting", reason: "CrashLoopBackOff" })
  // web-2 is being followed.
  expect(result.current.status).toBe("streaming")
  expect(result.current.waiting).toBe("web-1: CrashLoopBackOff")
  emit("web-2", { kind: "end", error: null })
  expect(result.current.status).toBe("waiting")
  // If any Pod is reconnecting, it takes priority.
  emit("web-1", { kind: "reconnecting", error: "connection reset" })
  expect(result.current.status).toBe("reconnecting")
  expect(result.current.waiting).toBe("")
  emit("web-1", { kind: "waiting", reason: "ContainerCreating" })
  expect(result.current.status).toBe("waiting")
  // Cleared once reading starts.
  emit("web-1", { kind: "resumed" })
  expect(result.current.status).toBe("streaming")
  expect(result.current.waiting).toBe("")
})

it("inserts the Pod's divider line at its time when a restart notice arrives, and clears the waiting and counts it", async () => {
  const { api, started, emit } = fakeLogs()
  const { result } = renderHook(() =>
    usePodLogs(api, "c1", { ...TARGET, pods: ["web-1", "web-2"] }, true),
  )
  await waitFor(() => expect(started).toHaveLength(2))

  emit("web-1", { kind: "lines", lines: [{ time: at(1), text: "a" }] })
  emit("web-2", { kind: "lines", lines: [{ time: at(4), text: "d" }] })
  emit("web-1", { kind: "waiting", reason: "CrashLoopBackOff" })
  emit("web-1", { kind: "restarted", at: at(2), missed: false, ended: null })
  emit("web-1", { kind: "lines", lines: [{ time: at(3), text: "c" }] })
  await nextFrame()
  expect(
    result.current.lines.map(
      (line) => `${line.source.pod} ${line.divider?.kind ?? line.text}`,
    ),
  ).toEqual(["web-1 a", "web-1 restart", "web-1 c", "web-2 d"])
  expect(result.current.lines[1]).toMatchObject({
    time: at(2),
    text: "",
    divider: { kind: "restart", missed: false, ended: null },
  })
  expect(result.current.status).toBe("streaming")
  expect(result.current.waiting).toBe("")
  expect(result.current.restarts).toBe(1)
  // A divider with unknown time is placed after the line that arrived just before. If Rust reports
  // that lines of the runs in between could not be read, marks the divider line.
  emit("web-2", { kind: "restarted", at: null, missed: true, ended: null })
  await nextFrame()
  expect(result.current.lines[result.current.lines.length - 1]).toMatchObject({
    source: { pod: "web-2" },
    time: null,
    divider: { kind: "restart", missed: true, ended: null },
  })
  expect(result.current.restarts).toBe(2)
})

it("inserts at the time position even if the Pod status is late and the divider and previous run lines arrive after the next run lines", async () => {
  const { api, started, emit } = fakeLogs()
  const { result } = renderHook(() => usePodLogs(api, "c1", TARGET, true))
  await waitFor(() => expect(started).toHaveLength(1))

  emit("web-1", { kind: "lines", lines: [{ time: at(1), text: "a" }] })
  emit("web-1", { kind: "restarted", at: at(2), missed: false, ended: null })
  // Rust, meaning the previous run, sent lines of the next run.
  emit("web-1", { kind: "lines", lines: [{ time: at(5), text: "b" }] })
  await nextFrame()
  // It notices later, and sends the unread lines of the previous run and the divider of the next
  // run.
  emit("web-1", { kind: "lines", lines: [{ time: at(3), text: "x" }] })
  emit("web-1", { kind: "restarted", at: at(4), missed: false, ended: null })
  await nextFrame()
  expect(
    result.current.lines.map((line) =>
      line.divider ? `restart ${line.time}` : line.text,
    ),
  ).toEqual(["a", `restart ${at(2)}`, "x", `restart ${at(4)}`, "b"])
  expect(result.current.restarts).toBe(2)
})

it("requests with previous when reading the previous run, and does not count divider notices as restarts", async () => {
  const { api, targets, emit } = fakeLogs()
  const { result } = renderHook(() =>
    usePodLogs(api, "c1", { ...TARGET, previous: true }, true),
  )
  await waitFor(() => expect(targets).toHaveLength(1))
  expect(targets[0]).toEqual({
    namespace: "shop",
    pod: "web-1",
    uid: "web-1-uid",
    container: "app",
    read: { kind: "previous" },
  })

  emit("web-1", { kind: "lines", lines: [{ time: at(1), text: "last" }] })
  emit("web-1", { kind: "restarted", at: at(5), missed: false, ended: null })
  emit("web-1", { kind: "end", error: null })
  expect(result.current.lines.map((line) => line.divider?.kind)).toEqual([
    undefined,
    "restart",
  ])
  expect(result.current.restarts).toBe(0)
  expect(result.current.status).toBe("ended")
})

it("gives the divider how the previous run ended, and makes a notice where the current run is not running a divider not counted as a restart", async () => {
  const ended = {
    reason: "OOMKilled",
    exitCode: 137,
    startedAt: at(1),
    finishedAt: at(2),
  }
  const { api, targets, emit } = fakeLogs()
  const { result } = renderHook(() => usePodLogs(api, "c1", TARGET, true))
  await waitFor(() => expect(targets).toHaveLength(1))

  emit("web-1", { kind: "restarted", at: at(3), missed: false, ended })
  emit("web-1", { kind: "exited", at: at(4), ended })
  await nextFrame()
  expect(result.current.lines.map((line) => line.divider)).toEqual([
    { kind: "restart", missed: false, ended },
    { kind: "exit", ended },
  ])
  expect(result.current.restarts).toBe(1)
})

it("retry restarts only the Pods that ended in failure and removes their lines, keeping the other Pods' follow and lines", async () => {
  const { api, started, stopped, streams, emit } = fakeLogs()
  const { result } = renderHook(() =>
    usePodLogs(api, "c1", { ...TARGET, pods: ["web-1", "web-2"] }, true),
  )
  await waitFor(() => expect(started).toHaveLength(2))
  const oldWeb1 = streams[0]

  // Does nothing if nothing ended in failure.
  act(() => result.current.retry())
  expect(started).toHaveLength(2)

  emit("web-1", { kind: "lines", lines: [{ time: at(1), text: "a" }] })
  emit("web-2", { kind: "lines", lines: [{ time: at(2), text: "b" }] })
  emit("web-1", { kind: "end", error: "Unauthorized" })
  expect(result.current.error).toBe("web-1: Unauthorized")

  act(() => result.current.retry())
  await waitFor(() =>
    expect(started).toEqual(["web-1/app", "web-2/app", "web-1/app"]),
  )
  expect(stopped).toEqual(["web-1/app"])
  expect(result.current.status).toBe("streaming")
  expect(result.current.error).toBe("")
  expect(
    result.current.lines.map((line) => `${line.source.pod} ${line.text}`),
  ).toEqual(["web-2 b"])
  // Removing lines does not count as discarding for the limit.
  expect(result.current.dropped).toBe(false)

  // Late lines from the previous follow are not mixed in.
  act(() => oldWeb1({ kind: "lines", lines: [{ time: at(3), text: "late" }] }))
  emit("web-1", { kind: "lines", lines: [{ time: at(1), text: "a" }] })
  await nextFrame()
  expect(
    result.current.lines.map((line) => `${line.source.pod} ${line.text}`),
  ).toEqual(["web-1 a", "web-2 b"])
})

it("emits no lines or status while not visible, emits them at once when visible, and does not restart following", async () => {
  const { api, started, stopped, emit } = fakeLogs()
  let renders = 0
  const { result, rerender } = renderHook(
    ({ visible }: { visible: boolean }) => {
      renders += 1
      return usePodLogs(api, "c1", TARGET, visible)
    },
    { initialProps: { visible: true } },
  )
  await waitFor(() => expect(started).toHaveLength(1))
  emit("web-1", { kind: "lines", lines: lines("before") })
  await nextFrame()

  rerender({ visible: false })
  const before = renders
  emit("web-1", { kind: "lines", lines: lines("hidden") })
  emit("web-1", { kind: "reconnecting", error: "connection reset" })
  emit("web-1", { kind: "resumed" })
  emit("web-1", { kind: "restarted", at: null, missed: false, ended: null })
  await nextFrame()
  expect(renders).toBe(before)
  expect(result.current.lines.map((line) => line.text)).toEqual(["before"])
  expect(result.current.restarts).toBe(0)

  rerender({ visible: true })
  expect(result.current.lines.map((line) => line.text)).toEqual([
    "before",
    "hidden",
    "",
  ])
  expect(result.current.status).toBe("streaming")
  expect(result.current.restarts).toBe(1)
  expect(started).toHaveLength(1)
  expect(stopped).toEqual([])

  // If nothing arrives while hidden, there is nothing to redraw on return.
  rerender({ visible: false })
  rerender({ visible: true })
  expect(started).toHaveLength(1)
})

it("does not overlap the keys of lines after restarting following with those of the previous run", async () => {
  const { api, streams } = fakeLogs()
  const { result, rerender } = renderHook(
    ({ target }: { target: Target }) => usePodLogs(api, "c1", target, true),
    { initialProps: { target: TARGET } },
  )
  await waitFor(() => expect(streams).toHaveLength(1))
  act(() => streams[0]({ kind: "lines", lines: lines("a", "b") }))
  await nextFrame()
  const before = result.current.lines.map((line) => line.key)

  rerender({ target: { ...TARGET, container: "sidecar" } })
  await waitFor(() => expect(streams).toHaveLength(2))
  act(() => streams[1]({ kind: "lines", lines: lines("c", "d") }))
  await nextFrame()
  const after = result.current.lines.map((line) => line.key)
  expect(after).toHaveLength(2)
  expect(after.filter((key) => before.includes(key))).toEqual([])
})

const texts = (lines: readonly { source: { pod: string }; text: string }[]) =>
  lines.map(({ source, text }) => `${source.pod} ${text}`)

const renderGroups = (api: Pick<ClusterApi, "streamLogs">, first: LogRequest) =>
  renderHook(({ now }: { now: LogRequest }) => useLogs(api, "c1", now, true), {
    initialProps: { now: first },
  })

it("starts only the added ones when candidates increase, keeping the read lines and keys", async () => {
  const { api, started, stopped, emit } = fakeLogs()
  const { result, rerender } = renderGroups(
    api,
    request([group([candidate("web-1")])]),
  )
  await waitFor(() => expect(started).toHaveLength(1))
  emit("web-1", { kind: "lines", lines: [{ time: at(2), text: "b" }] })
  await nextFrame()

  rerender({
    now: request([group([candidate("web-1"), candidate("web-2")])]),
  })
  await waitFor(() => expect(started).toEqual(["web-1/app", "web-2/app"]))
  emit("web-2", { kind: "lines", lines: [{ time: at(1), text: "a" }] })
  await nextFrame()
  expect(texts(result.current.lines)).toEqual(["web-2 a", "web-1 b"])
  expect(result.current.lines[1].key).toBe(0)
  expect(stopped).toEqual([])
})

it("waits for a Pod gone from the list to be read to the end, keeps its lines and removes it from the reason text", async () => {
  const { api, started, stopped, emit } = fakeLogs()
  const { result, rerender } = renderGroups(
    api,
    request([group([candidate("web-1"), candidate("web-2")])]),
  )
  await waitFor(() => expect(started).toHaveLength(2))
  emit("web-1", { kind: "reconnecting", error: "connection reset" })
  expect(result.current.reconnecting).toBe("web-1: connection reset")

  rerender({ now: request([group([candidate("web-2")])]) })
  expect(result.current.reconnecting).toBe("")
  expect(stopped).toEqual([])
  emit("web-1", { kind: "lines", lines: [{ time: at(1), text: "last" }] })
  emit("web-1", { kind: "end", error: null })
  expect(texts(result.current.lines)).toEqual(["web-1 last"])
  expect(result.current.status).toBe("streaming")
})

it("starts a Pod recreated under the same name as a separate target, without mixing with the previous Pod's lines", async () => {
  const { api, targets, emit } = fakeLogs()
  const { result, rerender } = renderGroups(
    api,
    request([group([candidate("web-0", { uid: "old" })])]),
  )
  await waitFor(() => expect(targets).toHaveLength(1))
  emit("web-0", { kind: "lines", lines: [{ time: at(1), text: "a" }] })
  // Rust ends without a reason when it is replaced by a different Pod of the same name.
  emit("web-0", { kind: "end", error: null })

  rerender({
    now: request([group([candidate("web-0", { uid: "new" })])]),
  })
  await waitFor(() => expect(targets).toHaveLength(2))
  expect(targets.map(({ uid }) => uid)).toEqual(["old", "new"])
  emit("web-0", { kind: "lines", lines: [{ time: at(2), text: "b" }] })
  await nextFrame()
  expect(
    result.current.lines.map(({ source, text }) => `${source.uid} ${text}`),
  ).toEqual(["old a", "new b"])
  expect(result.current.seen.map(({ uid }) => uid)).toEqual(["old", "new"])
})

it("lets a completed Pod give up its slot and moves to a Pod that started running later, keeping the lines and not re-reading the yielded Pod", async () => {
  const { api, started, emit } = fakeLogs()
  const running = Array.from({ length: 21 }, (_, n) => candidate(`job-${n}`))
  const { result, rerender } = renderGroups(api, request([group(running)]))
  await waitFor(() => expect(started).toHaveLength(20))
  emit("job-0", { kind: "lines", lines: [{ time: at(1), text: "done" }] })
  // When it ends, moves to the waiting Pod before the list is re-read.
  emit("job-0", { kind: "end", error: null })
  await waitFor(() => expect(started).toHaveLength(21))
  expect(started[20]).toBe("job-20/app")
  expect(texts(result.current.lines)).toEqual(["job-0 done"])

  // The list shows it completed, and a new Pod has also appeared.
  const next = [
    ...running.slice(1),
    candidate("job-21"),
    candidate("job-0", { finished: true }),
  ]
  emit("job-1", { kind: "end", error: null })
  rerender({ now: request([group(next)]) })
  await waitFor(() => expect(started).toHaveLength(22))
  expect(started[21]).toBe("job-21/app")
  // If there is nothing waiting, the finished Pod is not re-read.
  emit("job-2", { kind: "end", error: null })
  expect(started).toHaveLength(22)
  expect(result.current.picked).toHaveLength(20)
})

it("does not give up the slot for one that ended in failure, nor move to the next Pod after finishing the previous run", async () => {
  const pods = Array.from({ length: 30 }, (_, n) => candidate(`web-${n}`))
  for (const previous of [false, true]) {
    const { api, started, emit } = fakeLogs()
    const { unmount } = renderGroups(api, request([group(pods)], { previous }))
    await waitFor(() => expect(started).toHaveLength(20))
    for (let n = 0; n < 20; n++)
      emit(`web-${n}`, { kind: "end", error: previous ? null : "Forbidden" })
    expect(started).toHaveLength(20)
    unmount()
  }
})

it("removes the previous lines before re-reading when a Pod stopped by yielding its slot is selected again", async () => {
  const { api, started, stopped, emit } = fakeLogs()
  const old = Array.from({ length: 20 }, (_, n) => candidate(`old-${n}`))
  const { result, rerender } = renderGroups(api, request([group(old)]))
  await waitFor(() => expect(started).toHaveLength(20))
  emit("old-19", { kind: "lines", lines: [{ time: at(1), text: "a" }] })
  await nextFrame()

  // A Pod of the new revision is always put into a slot.
  rerender({
    now: request([group([...old, candidate("new-0", { isNew: true })])]),
  })
  await waitFor(() => expect(started).toHaveLength(21))
  expect(stopped).toEqual(["old-19/app"])
  expect(texts(result.current.lines)).toEqual(["old-19 a"])

  rerender({ now: request([group(old)]) })
  // When following a deleted Pod ends, its slot is returned.
  emit("new-0", { kind: "end", error: null })
  await waitFor(() => expect(started).toHaveLength(22))
  expect(started[21]).toBe("old-19/app")
  expect(result.current.lines).toEqual([])
  emit("old-19", { kind: "lines", lines: [{ time: at(1), text: "a" }] })
  await nextFrame()
  expect(texts(result.current.lines)).toEqual(["old-19 a"])
})

it("splits the number of lines kept per workload, so that the chattier one does not push out other lines", async () => {
  const { api, started, emit } = fakeLogs()
  const { result } = renderGroups(
    api,
    request([
      group([candidate("web-1")]),
      group([candidate("api-1", { group: "api" })], { key: "api" }),
    ]),
  )
  await waitFor(() => expect(started).toHaveLength(2))
  emit("api-1", { kind: "lines", lines: [{ time: at(1), text: "quiet" }] })
  emit("web-1", {
    kind: "lines",
    lines: Array.from({ length: MAX_LOG_LINES }, () => ({
      time: at(2),
      text: "x",
    })),
  })
  await nextFrame()
  expect(result.current.lines).toHaveLength(MAX_LOG_LINES / 2 + 1)
  expect(texts(result.current.lines)[0]).toBe("api-1 quiet")
  expect(result.current.kept).toEqual([
    { group: "api", lines: 1, oldest: at(1), dropped: false },
    {
      group: "Deployment/shop/web",
      lines: MAX_LOG_LINES / 2,
      oldest: at(2),
      dropped: true,
    },
  ])
})

it("does not count a workload whose pairs are all in an earlier workload when allotting lines kept, since it holds no lines", async () => {
  const { api, started, emit } = fakeLogs()
  const { result } = renderGroups(
    api,
    request([
      group([candidate("web-1")]),
      group([], { key: "canary", total: 0, overlap: 1 }),
    ]),
  )
  await waitFor(() => expect(started).toHaveLength(1))
  emit("web-1", {
    kind: "lines",
    lines: lines(...Array.from({ length: MAX_LOG_LINES }, () => "x")),
  })
  await nextFrame()
  expect(result.current.lines).toHaveLength(MAX_LOG_LINES)
  expect(result.current.dropped).toBe(false)
})

it("gives up the slot to a running Pod added later even after ending in failure, if the Pod has finished", async () => {
  const { api, started, emit } = fakeLogs()
  const running = Array.from({ length: 3 }, (_, n) => candidate(`run-${n}`))
  const evicted = Array.from({ length: 30 }, (_, n) =>
    candidate(`evicted-${n}`, { finished: true }),
  )
  const { result, rerender } = renderGroups(
    api,
    request([group([...running, ...evicted])]),
  )
  await waitFor(() => expect(started).toHaveLength(20))
  for (let n = 0; n < 17; n++)
    emit(`evicted-${n}`, { kind: "end", error: "container not found" })
  // Does not move to the remaining finished Pods, so failures do not pile up.
  expect(started).toHaveLength(20)

  rerender({
    now: request([group([...running, candidate("run-3"), ...evicted])]),
  })
  await waitFor(() => expect(started).toHaveLength(21))
  expect(started[20]).toBe("run-3/app")
  expect(result.current.picked).toHaveLength(20)
})

it("does not stop or restart a handed-over follow when removed from the UI, and the receiver gets the following lines", async () => {
  const { api, started, stopped, streams } = fakeLogs()
  const { result, rerender, unmount } = renderHook(
    ({ target }: { target: Target | null }) =>
      usePodLogs(api, "c1", target, true),
    { initialProps: { target: TARGET as Target | null } },
  )
  await waitFor(() => expect(streams).toHaveLength(1))
  act(() => streams[0]({ kind: "lines", lines: lines("a") }))
  await nextFrame()

  let follow = null as ReturnType<typeof result.current.detach>
  act(() => {
    follow = result.current.detach()
  })
  rerender({ target: null })
  expect(result.current.lines).toEqual([])
  // No longer holds it.
  expect(result.current.detach()).toBeNull()
  unmount()
  expect(stopped).toEqual([])
  expect(started).toHaveLength(1)

  let told = 0
  follow?.subscribe(() => {
    told += 1
  })
  streams[0]({ kind: "lines", lines: lines("b") })
  await nextFrame()
  expect(told).toBe(1)
  expect(follow?.current().lines.map(({ text, key }) => [text, key])).toEqual([
    ["a", 0],
    ["b", 1],
  ])
  follow?.stop()
  expect(stopped).toEqual(["web-1/app"])
})
