import { act, cleanup, renderHook, waitFor } from "@testing-library/react"
import { createElement, type ReactNode } from "react"
import { afterEach, expect, it, vi } from "vitest"
import {
  LARGE_MAP_REFRESH_MS,
  MAP_REFRESH_MS,
  useClusterMap,
} from "@/adapter/in/hooks/useClusterMap"
import {
  type RefreshMode,
  RefreshModeContext,
} from "@/adapter/in/hooks/useRefreshMode"
import type { ClusterMapData, MapStep } from "@/domain/cluster-map"

afterEach(() => {
  cleanup()
  vi.useRealTimers()
})

// The read number is put into truncated to tell reads apart
const mapOf = (call: number): ClusterMapData => ({
  namespaces: [],
  pods: [],
  workloads: [],
  services: [],
  ingresses: [],
  networkPolicies: [],
  failed: [],
  truncated: [String(call)],
  otherPolicyApis: [],
})

const tick = () => act(() => vi.advanceTimersByTimeAsync(MAP_REFRESH_MS))

it("while shown, reads the map and re-reads at a fixed interval", async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true })
  let calls = 0
  const api = { clusterMap: async () => mapOf(++calls) }
  const { result } = renderHook(() => useClusterMap(api, "c1", true))
  expect(result.current.loading).toBe(true)

  await waitFor(() => expect(result.current.data?.truncated).toEqual(["1"]))
  expect(result.current.loading).toBe(false)

  await tick()
  await waitFor(() => expect(result.current.data?.truncated).toEqual(["2"]))
  // The next is booked after reading finishes, so there is only one read per interval
  expect(calls).toBe(2)
})

it("does not read while not shown, and reads when shown", async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true })
  let calls = 0
  const api = { clusterMap: async () => mapOf(++calls) }
  const { result, rerender } = renderHook(
    ({ enabled }) => useClusterMap(api, "c1", enabled),
    { initialProps: { enabled: false } },
  )

  await tick()
  expect(calls).toBe(0)

  rerender({ enabled: true })
  await waitFor(() => expect(result.current.data?.truncated).toEqual(["1"]))

  // Hiding also stops re-reading
  rerender({ enabled: false })
  await tick()
  await tick()
  expect(calls).toBe(1)
})

it("when a re-read fails, keeps the previous map with the reason and recovers on the next successful read", async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true })
  let calls = 0
  const api = {
    clusterMap: async () => {
      calls += 1
      if (calls === 2) throw "connection refused"
      return mapOf(calls)
    },
  }
  const { result } = renderHook(() => useClusterMap(api, "c1", true))
  await waitFor(() => expect(result.current.data?.truncated).toEqual(["1"]))

  await tick()
  await waitFor(() => expect(result.current.error).toBe("connection refused"))
  expect(result.current.data?.truncated).toEqual(["1"])

  await tick()
  await waitFor(() => expect(result.current.data?.truncated).toEqual(["3"]))
  expect(result.current.error).toBe("")
})

it("re-reads immediately when asked", async () => {
  let calls = 0
  const api = { clusterMap: async () => mapOf(++calls) }
  const { result } = renderHook(() => useClusterMap(api, "c1", true))
  await waitFor(() => expect(result.current.data?.truncated).toEqual(["1"]))

  act(() => result.current.refresh())
  expect(result.current.loading).toBe(true)
  await waitFor(() => expect(result.current.data?.truncated).toEqual(["2"]))
  expect(result.current.loading).toBe(false)
})

it("holds progress until the first read finishes, and not during re-reads", async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true })
  const reading: MapStep[] = [{ name: "Pod", items: 500, state: "reading" }]
  // Hold the load midway and send only the progress first
  let finish: (data: ClusterMapData) => void = () => {}
  let report: ((steps: MapStep[]) => void) | undefined
  let calls = 0
  const api = {
    clusterMap: (_: string, onProgress?: (steps: MapStep[]) => void) => {
      calls += 1
      report = onProgress
      return new Promise<ClusterMapData>((resolve) => {
        finish = resolve
      })
    },
  }
  const { result } = renderHook(() => useClusterMap(api, "c1", true))
  await waitFor(() => expect(report).toBeDefined())
  expect(result.current.reading).toBe(true)

  act(() => report?.(reading))
  expect(result.current.progress).toEqual(reading)
  await act(async () => finish(mapOf(1)))
  expect(result.current.progress).toBeNull()
  expect(result.current.reading).toBe(false)

  // Background re-read. The map exists, so no progress is held, only that it is reading.
  await tick()
  await waitFor(() => expect(calls).toBe(2))
  expect(result.current.reading).toBe(true)
  act(() => report?.(reading))
  expect(result.current.progress).toBeNull()
  await act(async () => finish(mapOf(2)))
  expect(result.current.reading).toBe(false)
  expect(result.current.data?.truncated).toEqual(["2"])
})

// A fake port that holds loading midway and lets it be finished from outside
const pending = () => {
  const finishes: ((data: ClusterMapData) => void)[] = []
  const fails: ((cause: unknown) => void)[] = []
  const api = {
    clusterMap: () =>
      new Promise<ClusterMapData>((resolve, reject) => {
        finishes.push(resolve)
        fails.push(reject)
      }),
  }
  return { api, finishes, fails }
}

it("when the first load fails, stops loading without a map and holds the reason", async () => {
  const { api, fails } = pending()
  const { result } = renderHook(() => useClusterMap(api, "c1", true))
  await waitFor(() => expect(fails).toHaveLength(1))

  await act(async () => fails[0]("connection refused"))
  expect(result.current.data).toBeNull()
  expect(result.current.loading).toBe(false)
  expect(result.current.reading).toBe(false)
  expect(result.current.error).toBe("connection refused")
})

it("when hidden mid-load, keeps the results and progress that arrive later", async () => {
  const reading: MapStep[] = [{ name: "Pod", items: 500, state: "reading" }]
  let finish: (data: ClusterMapData) => void = () => {}
  let report: ((steps: MapStep[]) => void) | undefined
  let calls = 0
  const api = {
    clusterMap: (_: string, onProgress?: (steps: MapStep[]) => void) => {
      calls += 1
      report = onProgress
      return new Promise<ClusterMapData>((resolve) => {
        finish = resolve
      })
    },
  }
  const { result, rerender } = renderHook(
    ({ enabled }) => useClusterMap(api, "c1", enabled),
    { initialProps: { enabled: true } },
  )
  await waitFor(() => expect(report).toBeDefined())

  rerender({ enabled: false })
  act(() => report?.(reading))
  expect(result.current.progress).toEqual(reading)
  await act(async () => finish(mapOf(1)))
  expect(result.current.data?.truncated).toEqual(["1"])
  expect(result.current.loading).toBe(false)
  expect(calls).toBe(1)

  // Showing it again after reading finished re-reads in the background with the map still shown
  rerender({ enabled: true })
  await waitFor(() => expect(calls).toBe(2))
  expect(result.current.data?.truncated).toEqual(["1"])
  expect(result.current.loading).toBe(false)
})

it("hiding and showing mid-load waits for the same load to finish without re-reading", async () => {
  const { api, finishes } = pending()
  const { result, rerender } = renderHook(
    ({ enabled }) => useClusterMap(api, "c1", enabled),
    { initialProps: { enabled: true } },
  )
  await waitFor(() => expect(finishes).toHaveLength(1))

  rerender({ enabled: false })
  rerender({ enabled: true })
  await act(async () => {})
  expect(finishes).toHaveLength(1)
  expect(result.current.reading).toBe(true)

  await act(async () => finishes[0](mapOf(1)))
  expect(result.current.data?.truncated).toEqual(["1"])
  expect(result.current.reading).toBe(false)
  await act(async () => {})
  expect(finishes).toHaveLength(1)
})

it("when resources change mid-load, shows the current result then re-reads, still holding that it is reading", async () => {
  const { api, finishes } = pending()
  const { result, rerender } = renderHook(
    ({ changes }) => useClusterMap(api, "c1", true, changes),
    { initialProps: { changes: 0 } },
  )
  await waitFor(() => expect(finishes).toHaveLength(1))

  rerender({ changes: 1 })
  await act(async () => {})
  // Loads are not stacked
  expect(finishes).toHaveLength(1)

  await act(async () => finishes[0](mapOf(1)))
  await waitFor(() => expect(finishes).toHaveLength(2))
  expect(result.current.data?.truncated).toEqual(["1"])
  expect(result.current.reading).toBe(true)
  await act(async () => finishes[1](mapOf(2)))
  expect(result.current.data?.truncated).toEqual(["2"])
  expect(result.current.reading).toBe(false)
})

it("the first load holds the map up to the stage received, and a re-read holds only the final result", async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true })
  const part: ClusterMapData = { ...mapOf(0), pending: ["Pod"] }
  let finish: (data: ClusterMapData) => void = () => {}
  let onPart: ((data: ClusterMapData) => void) | undefined
  let calls = 0
  const api = {
    clusterMap: (
      _: string,
      _onProgress?: (steps: MapStep[]) => void,
      onPartOf?: (data: ClusterMapData) => void,
    ) => {
      calls += 1
      onPart = onPartOf
      return new Promise<ClusterMapData>((resolve) => {
        finish = resolve
      })
    },
  }
  const { result } = renderHook(() => useClusterMap(api, "c1", true))
  await waitFor(() => expect(onPart).toBeDefined())

  act(() => onPart?.(part))
  expect(result.current.data).toBe(part)
  expect(result.current.loading).toBe(true)
  await act(async () => finish(mapOf(1)))
  expect(result.current.data?.truncated).toEqual(["1"])

  // A background re-read does not request intermediate maps
  await tick()
  await waitFor(() => expect(calls).toBe(2))
  expect(onPart).toBeUndefined()
})

it("when the first load fails after sending an intermediate map, holds the reason without a map", async () => {
  let fail: (cause: unknown) => void = () => {}
  let onPart: ((data: ClusterMapData) => void) | undefined
  const api = {
    clusterMap: (
      _: string,
      _onProgress?: (steps: MapStep[]) => void,
      onPartOf?: (data: ClusterMapData) => void,
    ) => {
      onPart = onPartOf
      return new Promise<ClusterMapData>((_resolve, reject) => {
        fail = reject
      })
    },
  }
  const { result } = renderHook(() => useClusterMap(api, "c1", true))
  await waitFor(() => expect(onPart).toBeDefined())

  act(() => onPart?.({ ...mapOf(0), pending: ["Pod"] }))
  await act(async () => fail("connection refused"))
  expect(result.current.data).toBeNull()
  expect(result.current.loading).toBe(false)
  expect(result.current.error).toBe("connection refused")
})

it("discards results arriving after cleanup", async () => {
  const { api, finishes } = pending()
  const { result, unmount } = renderHook(() => useClusterMap(api, "c1", true))
  await waitFor(() => expect(finishes).toHaveLength(1))
  const before = result.current
  unmount()
  await act(async () => finishes[0](mapOf(1)))
  expect(result.current).toBe(before)
})

it("while Paused, with a read map, showing again does not read; a change, Refresh or restoring the mode does", async () => {
  vi.useFakeTimers()
  let mode: RefreshMode = "paused"
  let calls = 0
  const api = {
    clusterMap: async () => {
      if (++calls === 1) throw new Error("no")
      return mapOf(calls)
    },
  }
  const { result, rerender } = renderHook(
    ({ enabled, changes }) => useClusterMap(api, "c1", enabled, changes),
    {
      initialProps: { enabled: true, changes: 0 },
      wrapper: ({ children }: { children: ReactNode }) =>
        createElement(RefreshModeContext.Provider, { value: mode }, children),
    },
  )
  const show = async (enabled: boolean, changes: number) => {
    rerender({ enabled, changes })
    await tick()
  }
  await tick()
  expect(calls).toBe(1)

  // There is no read map yet, so showing it again reads
  await show(false, 0)
  await show(true, 0)
  expect(calls).toBe(2)
  await show(false, 0)
  await show(true, 0)
  expect(calls).toBe(2)
  expect(result.current.data?.truncated).toEqual(["2"])

  // Changes made while hidden are read when shown
  await show(false, 1)
  expect(calls).toBe(2)
  await show(true, 1)
  expect(calls).toBe(3)
  act(() => result.current.refresh())
  await tick()
  expect(calls).toBe(4)

  // Even after showing again without reading, restoring the mode continues the re-reads
  await show(false, 1)
  await show(true, 1)
  expect(calls).toBe(4)
  mode = "auto"
  rerender({ enabled: true, changes: 1 })
  await act(() => vi.advanceTimersByTimeAsync(0))
  expect(calls).toBe(5)
  await tick()
  expect(calls).toBe(6)
})

it("the last successful read time advances even with the same content and survives failures", async () => {
  vi.useFakeTimers()
  let failing = false
  const api = {
    clusterMap: async () => {
      if (failing) throw new Error("connection refused")
      return mapOf(1)
    },
  }
  const { result } = renderHook(() => useClusterMap(api, "c1", true))
  await tick()
  const first = result.current.readAt ?? 0
  const { data } = result.current
  await act(() => vi.advanceTimersByTimeAsync(MAP_REFRESH_MS))
  const second = result.current.readAt ?? 0
  expect(second).toBeGreaterThan(first)
  expect(result.current.data).toBe(data)
  failing = true
  await act(() => vi.advanceTimersByTimeAsync(MAP_REFRESH_MS))
  expect(result.current.error).toBe("connection refused")
  expect(result.current.readAt).toBe(second)
})

it("a large map with Pods cut off re-reads every 30 seconds, returning to 15 once all can be read", async () => {
  vi.useFakeTimers()
  let calls = 0
  let truncated = ["Pod"]
  const api = {
    clusterMap: async () => ({ ...mapOf(++calls), truncated }),
  }
  const { result } = renderHook(() => useClusterMap(api, "c1", true))
  await act(() => vi.advanceTimersByTimeAsync(0))
  expect(calls).toBe(1)
  expect(result.current.wait).toBe(30_000)
  await tick()
  expect(calls).toBe(1)
  truncated = []
  await tick()
  expect(calls).toBe(2)
  expect(result.current.wait).toBe(MAP_REFRESH_MS)
  await tick()
  expect(calls).toBe(3)
})

it("lengthens the interval on clusters where reading every 15 seconds would exceed 90 requests a minute", async () => {
  vi.useFakeTimers()
  const pods = (count: number) => new Array(count).fill({}) as never[]
  // With Argo CD, Gateway API and HPA all present, 22 requests per read. Over 500 Pods adds 1.
  const full = {
    argoCd: { applications: [], applicationSets: [], appProjects: [] },
    gatewayApi: { routes: [], gateways: [], listenerSets: [] },
    autoscalers: [],
  }
  for (const [parts, wait] of [
    [{ pods: pods(5000) }, MAP_REFRESH_MS],
    [{ ...full, pods: pods(500) }, MAP_REFRESH_MS],
    [{ ...full, pods: pods(501) }, LARGE_MAP_REFRESH_MS],
    [{ truncated: ["Pod"] }, LARGE_MAP_REFRESH_MS],
  ] as [Partial<ClusterMapData>, number][]) {
    const api = { clusterMap: async () => ({ ...mapOf(1), ...parts }) }
    const { result, unmount } = renderHook(() => useClusterMap(api, "c1", true))
    await act(() => vi.advanceTimersByTimeAsync(0))
    expect(result.current.wait).toBe(wait)
    unmount()
  }
})
