import { act, cleanup, renderHook, waitFor } from "@testing-library/react"
import { afterEach, expect, it, vi } from "vitest"
import { USAGE_REFRESH_MS, usePodUsage } from "@/adapter/in/hooks/usePodUsage"

afterEach(() => {
  cleanup()
  vi.useRealTimers()
})

const usageOf = (cpu: number) => ({
  pods: [{ namespace: "default", name: "web", cpu, memory: 1024 }],
  usageError: null,
  retryable: true,
})

const tick = () => act(() => vi.advanceTimersByTimeAsync(USAGE_REFRESH_MS))

it("reads usage while shown and re-reads at a fixed interval", async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true })
  let calls = 0
  const api = { podMetrics: async () => usageOf(++calls) }
  const { result } = renderHook(() => usePodUsage(api, "c1", true))

  await waitFor(() =>
    expect(result.current.byPod?.get("default/web")?.cpu).toBe(1),
  )
  expect(result.current.error).toBe("")

  await tick()
  await waitFor(() =>
    expect(result.current.byPod?.get("default/web")?.cpu).toBe(2),
  )
  expect(calls).toBe(2)
})

it("does not schedule the next until loading finishes, so requests do not overlap even with slow responses", async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true })
  const resolves: Array<() => void> = []
  const api = {
    podMetrics: () =>
      new Promise<ReturnType<typeof usageOf>>((resolve) =>
        resolves.push(() => resolve(usageOf(resolves.length))),
      ),
  }
  renderHook(() => usePodUsage(api, "c1", true))
  await waitFor(() => expect(resolves).toHaveLength(1))

  // While loading continues, advancing the clock does not add requests.
  await act(() => vi.advanceTimersByTimeAsync(USAGE_REFRESH_MS * 3))
  expect(resolves).toHaveLength(1)

  // One interval after reading finishes, reads the next.
  await act(async () => resolves[0]())
  await tick()
  await waitFor(() => expect(resolves).toHaveLength(2))
})

it("does not read while not shown, and reads when shown", async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true })
  let calls = 0
  const api = { podMetrics: async () => usageOf(++calls) }
  const { result, rerender } = renderHook(
    ({ enabled }) => usePodUsage(api, "c1", enabled),
    { initialProps: { enabled: false } },
  )

  await tick()
  expect(calls).toBe(0)
  expect(result.current.byPod).toBeNull()

  rerender({ enabled: true })
  await waitFor(() => expect(result.current.byPod).not.toBeNull())

  // When no longer shown, the schedule is canceled and the previous values are not held.
  expect(vi.getTimerCount()).toBe(1)
  rerender({ enabled: false })
  expect(vi.getTimerCount()).toBe(0)
  expect(result.current.byPod).toBeNull()
  await tick()
  await tick()
  expect(calls).toBe(1)

  // When shown again, does not show old values until read.
  rerender({ enabled: true })
  expect(result.current.byPod).toBeNull()
  await waitFor(() => expect(result.current.byPod).not.toBeNull())
})

it("discards usage and keeps the reason when unreadable, and recovers once read again", async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true })
  let fail = false
  const api = {
    podMetrics: async () => {
      if (fail) throw "metrics API is not available"
      return usageOf(1)
    },
  }
  const { result } = renderHook(() => usePodUsage(api, "c1", true))
  await waitFor(() => expect(result.current.byPod).not.toBeNull())

  fail = true
  await tick()
  await waitFor(() =>
    expect(result.current.error).toBe("metrics API is not available"),
  )
  expect(result.current.byPod).toBeNull()

  fail = false
  await tick()
  await waitFor(() => expect(result.current.byPod).not.toBeNull())
  expect(result.current.error).toBe("")
})

it("re-reads without returning the previous connection's usage when the connection changes", async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true })
  const resolves: Array<() => void> = []
  const api = {
    podMetrics: () =>
      new Promise<ReturnType<typeof usageOf>>((resolve) =>
        resolves.push(() => resolve(usageOf(resolves.length))),
      ),
  }
  const { result, rerender } = renderHook(
    ({ connectionId }) => usePodUsage(api, connectionId, true),
    { initialProps: { connectionId: "c1" } },
  )
  await waitFor(() => expect(resolves).toHaveLength(1))
  await act(async () => resolves[0]())
  expect(result.current.byPod?.get("default/web")?.cpu).toBe(1)

  rerender({ connectionId: "c2" })
  expect(result.current.byPod).toBeNull()
  await waitFor(() => expect(resolves).toHaveLength(2))
  await act(async () => resolves[1]())
  expect(result.current.byPod?.get("default/web")?.cpu).toBe(2)
})

it("reads the passed namespace's usage, and on change re-reads without waiting and returns no values of the previous namespace", async () => {
  const asked: (string | undefined)[] = []
  const api = {
    podMetrics: async (_connectionId: string, namespace?: string) => {
      asked.push(namespace)
      return {
        pods: [
          { namespace: namespace ?? "default", name: "web", cpu: 1, memory: 1 },
        ],
        usageError: null,
        retryable: true,
      }
    },
  }
  const { result, rerender } = renderHook(
    ({ scope }) => usePodUsage(api, "c1", true, scope),
    { initialProps: { scope: ["team-a"] } },
  )
  await waitFor(() =>
    expect(result.current.byPod?.has("team-a/web")).toBe(true),
  )
  expect(asked).toEqual(["team-a"])

  // Removing the namespace filter reads usage of all namespaces.
  rerender({ scope: [] })
  expect(result.current.byPod).toBeNull()
  await waitFor(() =>
    expect(result.current.byPod?.has("default/web")).toBe(true),
  )
  expect(asked).toEqual(["team-a", undefined])
})

it("keeps the reason without re-reading on a permanent failure, and reads again when refresh is called", async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true })
  let calls = 0
  const api = {
    podMetrics: async () => {
      calls += 1
      return { pods: [], usageError: "forbidden", retryable: false }
    },
  }
  const { result } = renderHook(() => usePodUsage(api, "c1", true))
  await waitFor(() => expect(result.current.error).toBe("forbidden"))
  expect(result.current.byPod).toBeNull()

  await tick()
  await tick()
  expect(calls).toBe(1)
  expect(result.current.error).toBe("forbidden")

  // Reads once on Refresh, and stops again on another permanent failure.
  act(() => result.current.refresh())
  await waitFor(() => expect(calls).toBe(2))
  await tick()
  await tick()
  expect(calls).toBe(2)
})

it("reads again when the scope changes after stopping on a permanent failure, but not merely on showing again", async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true })
  let calls = 0
  const api = {
    podMetrics: async () => {
      calls += 1
      return { pods: [], usageError: "forbidden", retryable: false }
    },
  }
  const { result, rerender } = renderHook(
    ({ enabled, scope }) => usePodUsage(api, "c1", enabled, scope),
    { initialProps: { enabled: true, scope: ["team-a"] } },
  )
  await waitFor(() => expect(result.current.error).toBe("forbidden"))
  await tick()
  expect(calls).toBe(1)

  rerender({ enabled: true, scope: ["team-b"] })
  await waitFor(() => expect(calls).toBe(2))
  await waitFor(() => expect(result.current.error).toBe("forbidden"))
  // Merely showing it again does not repeat a refused request. The reason shown is the remembered
  // one.
  rerender({ enabled: false, scope: ["team-b"] })
  expect(result.current.error).toBe("")
  rerender({ enabled: true, scope: ["team-b"] })
  await waitFor(() => expect(result.current.error).toBe("forbidden"))
  await tick()
  expect(calls).toBe(2)
})

it("shows the reason and keeps re-reading on retryable failures (communication failures and 5xx)", async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true })
  let calls = 0
  const api = {
    podMetrics: async () => {
      calls += 1
      return { pods: [], usageError: "service unavailable", retryable: true }
    },
  }
  const { result } = renderHook(() => usePodUsage(api, "c1", true))
  await waitFor(() => expect(result.current.error).toBe("service unavailable"))
  await tick()
  await waitFor(() => expect(calls).toBe(2))
})

it("reads while still showing the previous reason when reloads advances, even if stopped by a permanent failure, and recovers once read", async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true })
  let calls = 0
  let rejected = true
  const api = {
    podMetrics: async () => {
      calls += 1
      return rejected
        ? { pods: [], usageError: "Unauthorized", retryable: false }
        : usageOf(5)
    },
  }
  const { result, rerender } = renderHook(
    ({ reloads }) => usePodUsage(api, "c1", true, [], reloads),
    { initialProps: { reloads: 0 } },
  )
  await waitFor(() => expect(result.current.error).toBe("Unauthorized"))
  await tick()
  expect(calls).toBe(1)

  rejected = false
  rerender({ reloads: 1 })
  // Stays at the previous value until the re-read result arrives.
  expect(result.current.error).toBe("Unauthorized")
  await waitFor(() =>
    expect(result.current.byPod?.get("default/web")?.cpu).toBe(5),
  )
  expect(calls).toBe(2)
  expect(result.current.error).toBe("")
})

it("reads several namespaces one by one, and stops re-reading only the namespaces with a permanent failure", async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true })
  const asked: (string | undefined)[] = []
  const api = {
    podMetrics: async (_connectionId: string, namespace?: string) => {
      asked.push(namespace)
      return namespace === "b"
        ? { pods: [], usageError: "b is forbidden", retryable: false }
        : {
            pods: [
              { namespace: namespace ?? "", name: "web", cpu: 1, memory: 1 },
            ],
            usageError: null,
            retryable: true,
          }
    },
  }
  const { result, rerender } = renderHook(
    ({ reloads }) => usePodUsage(api, "c1", true, ["a", "b"], reloads),
    { initialProps: { reloads: 0 } },
  )
  await waitFor(() => expect(result.current.byPod?.has("a/web")).toBe(true))
  const gaps = [{ namespace: "b", reason: "b is forbidden" }]
  expect(result.current.gaps).toEqual(gaps)
  expect(result.current.error).toBe("")

  for (let round = 0; round < 4; round += 1) await tick()
  expect(asked.filter((namespace) => namespace === "b")).toHaveLength(1)
  expect(asked.filter((namespace) => namespace === "a")).toHaveLength(5)
  expect(result.current.gaps).toEqual(gaps)

  // Requests again on a reconnect or a change.
  rerender({ reloads: 1 })
  await waitFor(() =>
    expect(asked.filter((namespace) => namespace === "b")).toHaveLength(2),
  )
})
