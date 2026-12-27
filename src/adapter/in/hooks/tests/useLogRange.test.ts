import { act, cleanup, renderHook, waitFor } from "@testing-library/react"
import { afterEach, expect, it } from "vitest"
import { useLogRange } from "@/adapter/in/hooks/useLogRange"
import { MAX_LOG_LINES } from "@/domain/log"
import type { LogSource } from "@/domain/log-sources"
import { logSource } from "@/domain/tests/log-source"
import type { ClusterApi, LogEvent, LogTarget } from "@/port/cluster-api"

afterEach(cleanup)

const at = (second: number) =>
  new Date(Date.UTC(2026, 11, 23, 10, 0, second))
    .toISOString()
    .replace("000Z", "000000000Z")

const START = "2026-12-23T10:00:00.400Z"
const nameOf = ({ pod }: LogSource) => pod

function fakeApi() {
  const reads: {
    target: LogTarget
    emit: (event: LogEvent) => void
    stopped: boolean
  }[] = []
  const api: Pick<ClusterApi, "streamLogs"> = {
    streamLogs: async (_connectionId, target, onEvent) => {
      const read = { target, emit: onEvent, stopped: false }
      reads.push(read)
      return () => {
        read.stopped = true
      }
    },
  }
  // Finishes the read of one target by delivering lines.
  const answer = (
    index: number,
    seconds: number[],
    { capped = false, error = null as string | null } = {},
  ) => {
    const { emit } = reads[index]
    emit({ kind: "reading", run: "run-1" })
    emit({
      kind: "lines",
      lines: seconds.map((second) => ({
        time: at(second),
        text: `${reads[index].target.pod}@${second}`,
      })),
    })
    if (capped) emit({ kind: "capped" })
    emit({ kind: "end", error })
  }
  return { api, reads, answer }
}

const texts = (lines: readonly { text: string }[] = []) =>
  lines.map(({ text }) => text)

it("splits the limit between targets and shows up to the time where lines of every target are complete; the continuation reads from after it", async () => {
  const { api, reads, answer } = fakeApi()
  const { result } = renderHook(() => useLogRange(api, "c1"))
  act(() =>
    result.current.read(START, [logSource("busy"), logSource("web")], nameOf),
  )
  expect(result.current.range).toMatchObject({ reading: "first", lines: [] })
  // Aligns the positions to whole seconds, and splits the line counts so that they total the limit.
  expect(reads.map(({ target }) => target.read)).toEqual([
    {
      kind: "from",
      time: at(0),
      resume: null,
      limit: MAX_LOG_LINES / 2,
    },
    {
      kind: "from",
      time: at(0),
      resume: null,
      limit: MAX_LOG_LINES / 2,
    },
  ])
  await act(async () => {
    answer(0, [1, 2, 3], { capped: true })
    answer(1, [2, 9])
  })
  const first = result.current.range
  expect(texts(first?.lines)).toEqual(["busy@1", "busy@2", "web@2", "busy@3"])
  expect(first).toMatchObject({ reading: null, end: at(3), error: "" })

  act(() => result.current.readNext())
  expect(result.current.range).toMatchObject({ reading: "next" })
  // Keeps the previous lines while reading.
  expect(result.current.range?.lines).toHaveLength(4)
  expect(reads.slice(2).map(({ target }) => target.read)).toEqual([
    {
      kind: "from",
      time: at(3),
      resume: { run: "run-1", since: at(2), skip: 2 },
      limit: MAX_LOG_LINES / 4,
    },
    // The discarded 9-second line arrives again.
    {
      kind: "from",
      time: at(2),
      resume: { run: "run-1", since: at(1), skip: 1 },
      limit: MAX_LOG_LINES / 4,
    },
  ])
  await act(async () => {
    answer(2, [4])
    answer(3, [9])
  })
  expect(texts(result.current.range?.lines)).toEqual([
    "busy@1",
    "busy@2",
    "web@2",
    "busy@3",
    "busy@4",
    "web@9",
  ])
  expect(result.current.range).toMatchObject({ end: null, empty: false })
  const keys = result.current.range?.lines.map(({ key }) => key)
  expect(new Set(keys).size).toBe(6)

  act(() => result.current.readNext())
  await act(async () => {
    answer(4, [])
    answer(5, [])
  })
  expect(result.current.range).toMatchObject({ empty: true })
  expect(result.current.range?.lines).toHaveLength(6)
})

it("treats a restart divider as part of the later run, and does not duplicate it in the continuation even if only the divider falls in range", async () => {
  const { api, reads } = fakeApi()
  const { result } = renderHook(() => useLogRange(api, "c1"))
  act(() =>
    result.current.read(START, [logSource("web"), logSource("busy")], nameOf),
  )
  const line = (second: number) => ({
    kind: "lines" as const,
    lines: [{ time: at(second), text: `${second}` }],
  })
  await act(async () => {
    const web = reads[0].emit
    web({ kind: "reading", run: "old" })
    web(line(1))
    web({ kind: "restarted", at: at(2), missed: false, ended: null })
    web({ kind: "reading", run: "new" })
    web(line(5))
    web({ kind: "end", error: null })
    const busy = reads[1].emit
    busy({ kind: "reading", run: "b" })
    busy(line(3))
    busy({ kind: "capped" })
    busy({ kind: "end", error: null })
  })
  expect(
    result.current.range?.lines.map(
      ({ text, divider }) => divider?.kind ?? text,
    ),
  ).toEqual(["1", "restart", "3"])
  act(() => result.current.readNext())
  expect(reads[2].target.read).toMatchObject({
    time: at(0),
    resume: { run: "new", since: at(0), skip: 0 },
  })
})

it("shows the reason for an unreadable target and drops it from the continuation, and Retry re-reads only it, keeping the other lines and positions", async () => {
  const { api, reads, answer } = fakeApi()
  const { result } = renderHook(() => useLogRange(api, "c1"))
  act(() =>
    result.current.read(START, [logSource("web"), logSource("api")], nameOf),
  )
  const { session } = result.current
  await act(async () => {
    answer(0, [1])
    // Lines that arrived only partway are not shown, because the range is not complete.
    answer(1, [2], { error: "Forbidden" })
  })
  expect(result.current.range).toMatchObject({ error: "api: Forbidden" })
  expect(texts(result.current.range?.lines)).toEqual(["web@1"])
  act(() => result.current.readNext())
  expect(reads).toHaveLength(3)
  await act(async () => answer(2, []))
  expect(result.current.range?.error).toBe("api: Forbidden")
  expect(result.current.range?.left).toEqual([
    { name: "api", error: "Forbidden" },
  ])
  act(() => result.current.retry())
  expect(reads).toHaveLength(4)
  expect(reads[3].target).toMatchObject({
    pod: "api",
    read: { time: at(0), resume: null, limit: MAX_LOG_LINES },
  })
  expect(result.current.range).toMatchObject({ reading: "left" })
  expect(texts(result.current.range?.lines)).toEqual(["web@1"])
  // If it cannot be read again, only the reason is replaced.
  await act(async () => answer(3, [], { error: "timed out" }))
  expect(result.current.range).toMatchObject({
    reading: null,
    error: "api: timed out",
    left: [{ name: "api", error: "timed out" }],
  })
  act(() => result.current.retry())
  await act(async () => answer(4, [1]))
  expect(texts(result.current.range?.lines)).toEqual(["web@1", "api@1"])
  expect(result.current.range).toMatchObject({ error: "", left: [], end: null })
  expect(result.current.session).toBe(session)
  // The continuation also reads the restored target.
  act(() => result.current.readNext())
  expect(reads.slice(5).map(({ target }) => target.pod)).toEqual(["web", "api"])
})

it("retries a target dropped by Read next from its last read position, and allows another Retry if it is cut off at the limit and cannot catch up", async () => {
  const { api, reads, answer } = fakeApi()
  const { result } = renderHook(() => useLogRange(api, "c1"))
  act(() =>
    result.current.read(START, [logSource("busy"), logSource("web")], nameOf),
  )
  await act(async () => {
    answer(0, [1])
    answer(1, [1])
  })
  for (const first of [2, 4]) {
    act(() => result.current.readNext())
    await act(async () => {
      answer(first, [], { error: "gone" })
      answer(first + 1, [5, 9], { capped: true })
    })
  }
  const before = texts(result.current.range?.lines)
  expect(before).toEqual(["busy@1", "web@1", "web@5", "web@9"])
  expect(result.current.range).toMatchObject({
    end: at(9),
    error: "busy: gone",
  })

  act(() => result.current.retry())
  expect(reads).toHaveLength(7)
  expect(reads[6].target.read).toMatchObject({
    time: at(1),
    resume: { run: "run-1", since: at(0), skip: 1 },
  })
  await act(async () => answer(6, [3, 4], { capped: true }))
  expect(texts(result.current.range?.lines)).toEqual([
    "busy@1",
    "web@1",
    "busy@3",
    "busy@4",
    "web@5",
    "web@9",
  ])
  expect(result.current.range?.left).toMatchObject([{ name: "busy" }])

  act(() => result.current.retry())
  expect(reads[7].target.read).toMatchObject({ time: at(4) })
  // Lines later than the other targets' range are read together in the continuation.
  await act(async () => answer(7, [8, 12]))
  expect(texts(result.current.range?.lines)).toEqual([
    "busy@1",
    "web@1",
    "busy@3",
    "busy@4",
    "web@5",
    "busy@8",
    "web@9",
  ])
  expect(result.current.range).toMatchObject({
    end: at(9),
    left: [],
    error: "",
  })
})

it("holds no read time and reads no continuation when none can be read, and Retry reads from the start", async () => {
  const { api, reads, answer } = fakeApi()
  const { result } = renderHook(() => useLogRange(api, "c1"))
  act(() => result.current.read(START, [logSource("web")], nameOf))
  await act(async () => answer(0, [], { error: "Forbidden" }))
  expect(result.current.range).toMatchObject({
    readAt: null,
    reading: null,
    error: "Forbidden",
    empty: false,
  })
  act(() => result.current.readNext())
  expect(reads).toHaveLength(1)
  act(() => result.current.retry())
  expect(reads[1].target.read).toMatchObject({ time: at(0), resume: null })
  await act(async () => answer(1, [1]))
  expect(result.current.range).toMatchObject({ error: "" })
  expect(texts(result.current.range?.lines)).toEqual(["web@1"])
})

it("keeps the range and lines when the continuation cannot be read, and both Read next and Retry re-read from the same position", async () => {
  const { api, reads, answer } = fakeApi()
  const { result } = renderHook(() => useLogRange(api, "c1"))
  act(() => result.current.read(START, [logSource("web")], nameOf))
  await act(async () => answer(0, [1, 2], { capped: true }))
  const before = result.current.range
  act(() => result.current.readNext())
  // Lines that arrived only partway are not shown either.
  await act(async () => answer(1, [3], { error: "connection reset" }))
  expect(result.current.range).toEqual({
    ...before,
    error: "connection reset",
    stalled: true,
  })
  for (const [at, again] of [
    result.current.readNext,
    () => result.current.retry(),
    () => result.current.retry(),
  ].entries()) {
    act(() => again())
    expect(reads[at + 2].target.read).toEqual(reads[1].target.read)
    if (at < 2)
      await act(async () => answer(at + 2, [], { error: "connection reset" }))
  }
  await act(async () => answer(4, [3]))
  expect(texts(result.current.range?.lines)).toEqual([
    "web@1",
    "web@2",
    "web@3",
  ])
  expect(result.current.range).toMatchObject({
    error: "",
    stalled: false,
    end: null,
    empty: false,
  })
})

it("does not advance the complete range when only some targets cannot read the continuation, and drops a target that fails twice in a row", async () => {
  const { api, reads, answer } = fakeApi()
  const { result } = renderHook(() => useLogRange(api, "c1"))
  act(() =>
    result.current.read(START, [logSource("busy"), logSource("web")], nameOf),
  )
  await act(async () => {
    answer(0, [1, 2], { capped: true })
    answer(1, [1])
  })
  act(() => result.current.readNext())
  await act(async () => {
    answer(2, [], { error: "gone" })
    answer(3, [5])
  })
  expect(result.current.range).toMatchObject({
    end: at(2),
    empty: false,
    stalled: true,
    error: "busy: gone",
    left: [],
  })
  expect(result.current.range?.lines).toHaveLength(3)
  act(() => result.current.readNext())
  expect(reads[5].target.read).toEqual(reads[3].target.read)
  await act(async () => {
    answer(4, [], { error: "gone" })
    answer(5, [5])
  })
  expect(texts(result.current.range?.lines)).toContain("web@5")
  expect(result.current.range).toMatchObject({
    end: null,
    stalled: false,
    error: "busy: gone",
    left: [{ name: "busy", error: "gone" }],
  })
  act(() => result.current.readNext())
  expect(reads).toHaveLength(7)
})

it("discards old lines beyond the limit and can keep reading", async () => {
  const { api, answer } = fakeApi()
  const { result } = renderHook(() => useLogRange(api, "c1"))
  const seconds = (from: number, count: number) =>
    Array.from({ length: count }, (_, n) => from + n)
  act(() => result.current.read(START, [logSource("web")], nameOf))
  await act(async () => answer(0, seconds(0, MAX_LOG_LINES), { capped: true }))
  act(() => result.current.readNext())
  await act(async () =>
    answer(1, seconds(MAX_LOG_LINES, MAX_LOG_LINES / 2), { capped: true }),
  )
  const lines = result.current.range?.lines
  expect(lines).toHaveLength(MAX_LOG_LINES)
  expect(lines?.[0].text).toBe(`web@${MAX_LOG_LINES / 2}`)
  expect(result.current.range).toMatchObject({
    dropped: true,
    end: at(MAX_LOG_LINES * 1.5 - 1),
  })
})

it("stops the previous read and does not mix its results when re-reading, discarding or removed from the UI", async () => {
  const { api, reads, answer } = fakeApi()
  const { result, unmount } = renderHook(() => useLogRange(api, "c1"))
  act(() => result.current.read(START, [logSource("web")], nameOf))
  await waitFor(() => expect(reads).toHaveLength(1))
  act(() => result.current.read(START, [logSource("api")], nameOf))
  expect(reads[0].stopped).toBe(true)
  await act(async () => answer(0, [1]))
  expect(result.current.range).toMatchObject({ reading: "first", lines: [] })
  await act(async () => answer(1, [2]))
  expect(texts(result.current.range?.lines)).toEqual(["api@2"])
  act(() => result.current.readNext())
  act(() => result.current.clear())
  expect(result.current.range).toBeNull()
  await waitFor(() => expect(reads[2].stopped).toBe(true))
  act(() => result.current.read(START, [logSource("web")], nameOf))
  await act(async () => {})
  unmount()
  expect(reads[3].stopped).toBe(true)
})
