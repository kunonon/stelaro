import { act, cleanup, renderHook } from "@testing-library/react"
import { afterEach, beforeEach, expect, it, vi } from "vitest"
import { useRefreshModes } from "@/adapter/in/hooks/useRefreshModes"

beforeEach(() => vi.useFakeTimers())
afterEach(() => {
  cleanup()
  vi.useRealTimers()
})

function setup() {
  const throttle = { send: (_id: string) => {}, stopped: false }
  const api = {
    watchThrottled: async (onThrottled: (id: string) => void) => {
      throttle.send = onThrottled
      return () => {
        throttle.stopped = true
      }
    },
  }
  return { throttle, ...renderHook(() => useRefreshModes(api)) }
}

const wait = (ms: number) => act(() => vi.advanceTimersByTimeAsync(ms))

it("makes only that connection's Auto slowed when rejected twice in 30 seconds, and restores it 60 seconds after the last rejection", async () => {
  const { throttle, result } = setup()
  await wait(0)
  act(() => throttle.send("c1"))
  expect(result.current.modeOf("c1")).toBe("auto")
  // A second one 31 seconds apart is not considered continuing.
  await wait(31_000)
  act(() => throttle.send("c1"))
  expect(result.current.modeOf("c1")).toBe("auto")
  act(() => throttle.send("c1"))
  expect(result.current.modeOf("c1")).toBe("slowed")
  expect(result.current.chosenOf("c1")).toBe("auto")
  expect(result.current.modeOf("c2")).toBe("auto")

  await wait(50_000)
  act(() => throttle.send("c1"))
  await wait(50_000)
  expect(result.current.modeOf("c1")).toBe("slowed")
  await wait(10_000)
  expect(result.current.modeOf("c1")).toBe("auto")
})

it("does not change the user's chosen mode even when congested, and remembers it per connection", async () => {
  const { throttle, result } = setup()
  await wait(0)
  act(() => result.current.choose("c1", "paused"))
  act(() => {
    throttle.send("c1")
    throttle.send("c1")
  })
  expect(result.current.modeOf("c1")).toBe("paused")
  // Requested re-reads also become slow, so congestion is still reported.
  expect(result.current.isBusy("c1")).toBe(true)
  expect(result.current.isBusy("c2")).toBe(false)
  expect(result.current.modeOf("c2")).toBe("auto")
})

it("stops the subscription to congestion notices on unmount", async () => {
  const { throttle, unmount } = setup()
  await wait(0)
  unmount()
  expect(throttle.stopped).toBe(true)
})
