import { act, cleanup, renderHook } from "@testing-library/react"
import { StrictMode } from "react"
import { afterEach, beforeEach, expect, it, vi } from "vitest"
import {
  PROGRESS_FAST_FOR_MS,
  PROGRESS_LIMIT_MS,
  useProgress,
} from "@/adapter/in/hooks/useProgress"
import type { ResultLine } from "@/domain/change"

beforeEach(() => {
  vi.useFakeTimers()
})

afterEach(() => {
  cleanup()
  vi.useRealTimers()
  hide(false)
})

function hide(hidden: boolean) {
  Object.defineProperty(document, "hidden", {
    configurable: true,
    value: hidden,
  })
  document.dispatchEvent(new Event("visibilitychange"))
}

const pass = (ms: number) => act(() => vi.advanceTimersByTimeAsync(ms))

const waitingFor = (left: number): ResultLine =>
  left === 0
    ? { tone: "done", text: "Ready" }
    : { tone: "progress", text: `${left} left` }

it("reads every 2 seconds for the first 30 seconds and every 5 seconds after, without adding re-reads when the interval switches", async () => {
  const at: number[] = []
  const started = Date.now()
  const read = vi.fn(async () => {
    at.push((Date.now() - started) / 1000)
    return 1
  })
  const { result } = renderHook(() => useProgress(read, waitingFor))
  await pass(0)
  expect(result.current.line).toEqual({ tone: "progress", text: "1 left" })
  await pass(PROGRESS_FAST_FOR_MS + 11_000)
  const fast = Array.from({ length: 16 }, (_, index) => index * 2)
  expect(at).toEqual([...fast, 35, 40])
})

it("stops reading when finished and keeps the row", async () => {
  let left = 2
  const read = vi.fn(async () => left--)
  const { result } = renderHook(() => useProgress(read, waitingFor))
  await pass(60_000)
  expect(result.current.line).toEqual({ tone: "done", text: "Ready" })
  expect(read).toHaveBeenCalledTimes(3)
})

it("stops reading and reports it after 10 minutes without change, and refresh restarts the count and reads", async () => {
  const read = vi.fn(async () => 1)
  const { result } = renderHook(() => useProgress(read, waitingFor))
  await pass(PROGRESS_LIMIT_MS + 5_000)
  expect(result.current.line).toEqual({
    tone: "note",
    text: "No change for 10 minutes. Stopped checking.",
    detail: "1 left",
  })
  expect(result.current.stopped).toBe(true)
  const count = read.mock.calls.length
  await pass(60_000)
  expect(read).toHaveBeenCalledTimes(count)

  act(() => result.current.refresh())
  expect(result.current).toMatchObject({ line: null, stopped: false })
  await pass(4_000)
  expect(read).toHaveBeenCalledTimes(count + 3)
  expect(result.current.line?.text).toBe("1 left")
})

it("shows the reason and keeps reading when it cannot be read", async () => {
  let fails = true
  const read = async () => {
    if (fails) throw "pods is forbidden"
    return 0
  }
  const { result } = renderHook(() => useProgress(read, waitingFor))
  await pass(0)
  expect(result.current.line).toEqual({
    tone: "progress",
    text: "Still waiting",
    detail: "Pods is forbidden",
  })
  fails = false
  await pass(2_000)
  expect(result.current.line?.tone).toBe("done")
})

it("does not read while the window is hidden, and reads as soon as it becomes visible", async () => {
  const read = vi.fn(async () => 1)
  renderHook(() => useProgress(read, waitingFor))
  await pass(0)
  hide(true)
  await pass(20_000)
  expect(read).toHaveBeenCalledTimes(1)
  hide(false)
  await pass(0)
  expect(read).toHaveBeenCalledTimes(2)
  // Does not read all at once what accumulated while hidden.
  await pass(1_000)
  expect(read).toHaveBeenCalledTimes(2)
})

it("discards the previous row when key changes or read becomes null, and also discards results arriving later", async () => {
  const replies: ((left: number) => void)[] = []
  const read = () =>
    new Promise<number>((resolve) => {
      replies.push(resolve)
    })
  const { result, rerender } = renderHook(
    ({ key, waits }) => useProgress(waits ? read : null, waitingFor, key),
    { initialProps: { key: "a", waits: true } },
  )
  await act(async () => replies[0](3))
  expect(result.current.line?.text).toBe("3 left")
  await pass(2_000)
  rerender({ key: "b", waits: true })
  expect(result.current.line).toBeNull()
  await act(async () => replies[1](2))
  expect(result.current.line).toBeNull()
  await act(async () => replies[2](5))
  expect(result.current.line?.text).toBe("5 left")
  rerender({ key: "b", waits: false })
  expect(result.current.line).toBeNull()
  // Returning to the same key does not revive the previous row.
  rerender({ key: "b", waits: true })
  expect(result.current.line).toBeNull()
})

it("keeps a single reading flow even when remounted by StrictMode, and does not read once unmounted", async () => {
  const read = vi.fn(async () => 1)
  const { unmount } = renderHook(() => useProgress(read, waitingFor), {
    wrapper: StrictMode,
  })
  await pass(0)
  read.mockClear()
  await pass(6_000)
  expect(read).toHaveBeenCalledTimes(3)
  unmount()
  await pass(20_000)
  expect(read).toHaveBeenCalledTimes(3)
})

it("keeps both the text of the last read row and detail when stopping after 10 minutes", async () => {
  const { result } = renderHook(() =>
    useProgress(
      async () => 1,
      () => ({ tone: "progress", text: "1 of 3", detail: "web-1 is pending" }),
    ),
  )
  await pass(PROGRESS_LIMIT_MS + 5_000)
  expect(result.current.line?.detail).toBe("1 of 3\nweb-1 is pending")
})

it("keeps reading past 10 minutes while changes continue, and stops 10 minutes after they stop", async () => {
  let left = 300
  const read = vi.fn(async () => Math.max(100, left--))
  const { result } = renderHook(() => useProgress(read, waitingFor))
  await pass(PROGRESS_LIMIT_MS + 60_000)
  expect(result.current.line?.tone).toBe("progress")
  expect(result.current.stopped).toBe(false)
  await pass(PROGRESS_LIMIT_MS + 10 * 60_000)
  expect(result.current.stopped).toBe(true)
  expect(result.current.line?.detail).toBe("100 left")
})

it("keeps reading on recoverable failures and reports done once recovered, and stops reading on unrecoverable ones", async () => {
  let ready = false
  const read = vi.fn(async () => ready)
  const line = (done: boolean): ResultLine =>
    done
      ? { tone: "done", text: "Ready" }
      : { tone: "failed", text: "The rollout stopped", recoverable: true }
  const { result } = renderHook(() => useProgress(read, line))
  await pass(20_000)
  expect(result.current.line?.tone).toBe("failed")
  ready = true
  await pass(5_000)
  expect(result.current.line).toEqual({ tone: "done", text: "Ready" })

  const once = vi.fn(async () => 1)
  renderHook(() => useProgress(once, () => ({ tone: "failed", text: "Gone" })))
  await pass(60_000)
  expect(once).toHaveBeenCalledTimes(1)
})
