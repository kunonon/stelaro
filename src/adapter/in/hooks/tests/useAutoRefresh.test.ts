import { act, cleanup, renderHook } from "@testing-library/react"
import { createElement } from "react"
import { afterEach, expect, it, vi } from "vitest"
import {
  AUTO_REFRESH_MS,
  useAutoRefresh,
  useRefreshLoop,
} from "@/adapter/in/hooks/useAutoRefresh"
import {
  type RefreshMode,
  RefreshModeContext,
  refreshWait,
} from "@/adapter/in/hooks/useRefreshMode"

afterEach(() => {
  cleanup()
  vi.useRealTimers()
  // jsdom's document.hidden is a getter on the prototype, so deleting our own definition restores
  // it
  Reflect.deleteProperty(document, "hidden")
})

const setHidden = (hidden: boolean) =>
  Object.defineProperty(document, "hidden", {
    configurable: true,
    get: () => hidden,
  })

const advance = (ms: number) => act(() => vi.advanceTimersByTimeAsync(ms))

it("re-reads at the interval while the window is visible", async () => {
  vi.useFakeTimers()
  const refresh = vi.fn()
  const { result } = renderHook(() => useAutoRefresh(true, refresh))

  result.current()
  await advance(AUTO_REFRESH_MS)

  expect(refresh).toHaveBeenCalledTimes(1)
})

// Notifies that the window became visible. WebKitGTK fires this event on restore from minimize.
const show = () => {
  setHidden(false)
  act(() => {
    document.dispatchEvent(new Event("visibilitychange"))
  })
}

it("does not re-read while the window is hidden; without a became-visible event, re-reads at the next interval", async () => {
  vi.useFakeTimers()
  setHidden(true)
  const refresh = vi.fn()
  const { result } = renderHook(() => useAutoRefresh(true, refresh))

  result.current()
  await advance(AUTO_REFRESH_MS * 3)
  expect(refresh).not.toHaveBeenCalled()

  setHidden(false)
  await advance(AUTO_REFRESH_MS)
  expect(refresh).toHaveBeenCalledTimes(1)
})

it("a cancelled booking does not re-read even while waiting for a hidden window", async () => {
  vi.useFakeTimers()
  setHidden(true)
  const refresh = vi.fn()
  const { result } = renderHook(() => useAutoRefresh(true, refresh))

  const cancel = result.current()
  await advance(AUTO_REFRESH_MS)
  cancel()
  setHidden(false)
  await advance(AUTO_REFRESH_MS * 2)

  expect(refresh).not.toHaveBeenCalled()
})

it("if the interval passed while hidden, re-reads once on becoming visible without waiting for the next", async () => {
  vi.useFakeTimers()
  setHidden(true)
  const refresh = vi.fn()
  const { result } = renderHook(() => useAutoRefresh(true, refresh))

  result.current()
  await advance(AUTO_REFRESH_MS * 3)
  expect(refresh).not.toHaveBeenCalled()

  show()
  expect(refresh).toHaveBeenCalledTimes(1)
  // Nothing was booked when the read finished, so nothing is read when the interval comes (no read
  // booking remains)
  await advance(AUTO_REFRESH_MS * 2)
  expect(refresh).toHaveBeenCalledTimes(1)
})

it("if hidden and visible again before the interval, does not re-read at once", async () => {
  vi.useFakeTimers()
  const refresh = vi.fn()
  const { result } = renderHook(() => useAutoRefresh(true, refresh))

  result.current()
  await advance(AUTO_REFRESH_MS / 4)
  setHidden(true)
  act(() => {
    document.dispatchEvent(new Event("visibilitychange"))
  })
  await advance(AUTO_REFRESH_MS / 4)
  show()
  expect(refresh).not.toHaveBeenCalled()

  // When the booked interval comes, read once as before
  await advance(AUTO_REFRESH_MS / 2)
  expect(refresh).toHaveBeenCalledTimes(1)
})

it("if the interval passed while hidden but the tab is hidden on becoming visible, reads on return to the tab", async () => {
  vi.useFakeTimers()
  setHidden(true)
  const refresh = vi.fn()
  const { result, rerender } = renderHook(
    ({ active }) => useAutoRefresh(active, refresh),
    { initialProps: { active: true } },
  )

  result.current()
  await advance(AUTO_REFRESH_MS)
  rerender({ active: false })
  show()
  expect(refresh).not.toHaveBeenCalled()

  rerender({ active: true })
  expect(refresh).toHaveBeenCalledTimes(1)
})

it("after re-reading on becoming visible, there is one end-of-read booking and it reads once at the next interval", async () => {
  vi.useFakeTimers()
  setHidden(true)
  // Like the caller, book the next one when reading finishes
  const schedule: { current: () => () => void } = {
    current: () => () => {},
  }
  const refresh = vi.fn(() => {
    schedule.current()
  })
  const { result } = renderHook(() => useAutoRefresh(true, refresh))
  schedule.current = result.current

  result.current()
  await advance(AUTO_REFRESH_MS * 3)
  show()
  expect(refresh).toHaveBeenCalledTimes(1)

  await advance(AUTO_REFRESH_MS)
  expect(refresh).toHaveBeenCalledTimes(2)
  await advance(AUTO_REFRESH_MS)
  expect(refresh).toHaveBeenCalledTimes(3)
})

it("a cancelled booking does not re-read even on a became-visible event", async () => {
  vi.useFakeTimers()
  setHidden(true)
  const refresh = vi.fn()
  const { result } = renderHook(() => useAutoRefresh(true, refresh))

  const cancel = result.current()
  await advance(AUTO_REFRESH_MS)
  cancel()
  show()

  expect(refresh).not.toHaveBeenCalled()
})

it("after unmount, does not re-read even on a became-visible event", async () => {
  vi.useFakeTimers()
  setHidden(true)
  const refresh = vi.fn()
  const { result, unmount } = renderHook(() => useAutoRefresh(true, refresh))

  result.current()
  await advance(AUTO_REFRESH_MS)
  unmount()
  show()

  expect(refresh).not.toHaveBeenCalled()
})

it("useRefreshLoop also reads on becoming visible after a missed interval, with only one later booking", async () => {
  vi.useFakeTimers()
  let calls = 0
  renderHook(() =>
    useRefreshLoop(async () => {
      calls += 1
    }, []),
  )
  await advance(0)
  expect(calls).toBe(1)

  setHidden(true)
  await advance(AUTO_REFRESH_MS * 3)
  expect(calls).toBe(1)

  show()
  await advance(0)
  expect(calls).toBe(2)
  await advance(AUTO_REFRESH_MS)
  expect(calls).toBe(3)
  await advance(AUTO_REFRESH_MS)
  expect(calls).toBe(4)
})

it("useRefreshLoop books nothing when read resolves false, and books for other values", async () => {
  vi.useFakeTimers()
  let calls = 0
  let result: unknown = false
  const { result: hook } = renderHook(() =>
    useRefreshLoop(async () => {
      calls += 1
      return result
    }, []),
  )
  await advance(0)
  expect(calls).toBe(1)
  await advance(AUTO_REFRESH_MS * 3)
  expect(calls).toBe(1)

  // Calling the returned function reads again even when stopped. Resolving with undefined books as
  // before.
  result = undefined
  act(() => hook.current())
  await advance(0)
  expect(calls).toBe(2)
  await advance(AUTO_REFRESH_MS)
  expect(calls).toBe(3)
})

// Renders in a way that allows changing the refresh mode midway
function withMode(initial: RefreshMode, active = true) {
  const refresh = vi.fn()
  let mode = initial
  const hook = renderHook(({ active }) => useAutoRefresh(active, refresh), {
    initialProps: { active },
    wrapper: ({ children }) =>
      createElement(RefreshModeContext.Provider, { value: mode }, children),
  })
  return {
    ...hook,
    refresh,
    setMode: (next: RefreshMode, active = true) => {
      mode = next
      hook.rerender({ active })
    },
  }
}

it("60s mode stretches the interval to 60 seconds and leaves longer intervals unchanged", () => {
  expect(refreshWait("auto", 10_000)).toBe(10_000)
  expect(refreshWait("60s", 10_000)).toBe(60_000)
  expect(refreshWait("60s", 90_000)).toBe(90_000)
})

it("changing the mode recounts pending bookings from their booking time; the booking function stays the same", async () => {
  vi.useFakeTimers()
  const { result, refresh, setMode } = withMode("auto")
  const schedule = result.current

  schedule()
  await advance(5_000)
  setMode("60s")
  await advance(54_000)
  expect(refresh).not.toHaveBeenCalled()
  await advance(1_000)
  expect(refresh).toHaveBeenCalledTimes(1)

  schedule()
  await advance(5_000)
  setMode("auto")
  await advance(5_000)
  expect(refresh).toHaveBeenCalledTimes(2)
  setMode("paused")
  expect(result.current).toBe(schedule)
})

it("while Paused, does not read on interval, tab or window, and reads once on resume", async () => {
  vi.useFakeTimers()
  const { result, refresh, rerender, setMode } = withMode("paused")

  result.current()
  await advance(AUTO_REFRESH_MS * 3)
  setHidden(true)
  await advance(AUTO_REFRESH_MS * 3)
  show()
  rerender({ active: false })
  rerender({ active: true })
  await advance(AUTO_REFRESH_MS)
  expect(refresh).not.toHaveBeenCalled()

  setMode("auto")
  await advance(0)
  expect(refresh).toHaveBeenCalledTimes(1)
  await advance(AUTO_REFRESH_MS * 3)
  expect(refresh).toHaveBeenCalledTimes(1)
})

it("if Paused while hidden, the pending booking does not read on becoming visible", async () => {
  vi.useFakeTimers()
  const { result, refresh, setMode } = withMode("auto")
  setHidden(true)
  result.current()
  await advance(AUTO_REFRESH_MS * 2)
  setMode("paused")
  show()
  await advance(AUTO_REFRESH_MS * 2)
  expect(refresh).not.toHaveBeenCalled()
})

it("if resumed while the window is hidden, reads once on becoming visible", async () => {
  vi.useFakeTimers()
  const { result, refresh, setMode } = withMode("paused")
  result.current()
  setHidden(true)
  await advance(AUTO_REFRESH_MS * 2)
  setMode("auto")
  await advance(AUTO_REFRESH_MS / 2)
  expect(refresh).not.toHaveBeenCalled()
  show()
  expect(refresh).toHaveBeenCalledTimes(1)
  await advance(AUTO_REFRESH_MS * 2)
  expect(refresh).toHaveBeenCalledTimes(1)
})

it("if resumed while the tab is hidden, reads on return to the tab", async () => {
  vi.useFakeTimers()
  const { result, refresh, rerender, setMode } = withMode("paused", false)
  result.current()
  await advance(AUTO_REFRESH_MS * 2)
  setMode("auto", false)
  await advance(AUTO_REFRESH_MS / 2)
  expect(refresh).not.toHaveBeenCalled()
  rerender({ active: true })
  expect(refresh).toHaveBeenCalledTimes(1)
})

it("useRefreshLoop, in hooks not holding values, reads once when read returns from null even while Paused", async () => {
  vi.useFakeTimers()
  const read = vi.fn(async () => {})
  const { rerender } = renderHook(
    ({ shown }) => useRefreshLoop(shown ? read : null, []),
    {
      initialProps: { shown: true },
      wrapper: ({ children }) =>
        createElement(
          RefreshModeContext.Provider,
          { value: "paused" },
          children,
        ),
    },
  )
  await advance(AUTO_REFRESH_MS * 3)
  expect(read).toHaveBeenCalledTimes(1)
  rerender({ shown: false })
  rerender({ shown: true })
  await advance(AUTO_REFRESH_MS * 3)
  expect(read).toHaveBeenCalledTimes(2)
})
