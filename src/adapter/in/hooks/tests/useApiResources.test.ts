import { act, cleanup, renderHook, waitFor } from "@testing-library/react"
import { afterEach, expect, it, vi } from "vitest"
import {
  API_RESOURCES_MAX_RETRIES,
  API_RESOURCES_RETRY_MS,
  useApiResources,
} from "@/adapter/in/hooks/useApiResources"
import type { DiscoveredKind, KindDiscovery } from "@/domain/resource"

afterEach(() => {
  cleanup()
  vi.useRealTimers()
})

const APPLICATIONS: DiscoveredKind[] = [
  {
    group: "argoproj.io",
    version: "v1alpha1",
    plural: "applications",
    kind: "Application",
    namespaced: true,
    shortNames: ["app"],
  },
]
const FOUND: KindDiscovery = { kinds: APPLICATIONS, failed: [] }

function deferred<T>() {
  let resolve!: (value: T) => void
  let reject!: (reason: unknown) => void
  const promise = new Promise<T>((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

it("reads kinds once per connection and does not re-read on re-render", async () => {
  const calls: string[] = []
  const api = {
    listKinds: async (connectionId: string) => {
      calls.push(connectionId)
      return FOUND
    },
  }
  const { result, rerender } = renderHook(
    ({ connectionId }) => useApiResources(api, connectionId),
    { initialProps: { connectionId: "c1" } },
  )

  expect(result.current.kinds).toBeNull()
  expect(result.current.error).toBeNull()
  await waitFor(() => expect(result.current.kinds).toEqual(APPLICATIONS))
  rerender({ connectionId: "c1" })
  expect(calls).toEqual(["c1"])

  rerender({ connectionId: "c2" })
  await waitFor(() => expect(calls).toEqual(["c1", "c2"]))
})

it("when some groups cannot be read, returns failed along with the read kinds", async () => {
  const failed = [{ groupVersion: "example.com/v1", reason: "503" }]
  const api = { listKinds: async () => ({ kinds: APPLICATIONS, failed }) }
  const { result } = renderHook(() => useApiResources(api, "c1"))
  await waitFor(() => expect(result.current.failed).toEqual(failed))
  expect(result.current.kinds).toEqual(APPLICATIONS)
  expect(result.current.error).toBeNull()
})

it("switching connections resets to null and shows the new result; a late previous result does not overwrite it", async () => {
  const pending = {
    c1: deferred<KindDiscovery>(),
    c2: deferred<KindDiscovery>(),
  }
  const api = {
    listKinds: (connectionId: string) =>
      pending[connectionId as "c1" | "c2"].promise,
  }
  const { result, rerender } = renderHook(
    ({ connectionId }) => useApiResources(api, connectionId),
    { initialProps: { connectionId: "c1" } },
  )
  rerender({ connectionId: "c2" })
  await act(async () => pending.c1.resolve(FOUND))
  expect(result.current.kinds).toBeNull()

  await act(async () => pending.c2.resolve({ kinds: [], failed: [] }))
  expect(result.current.kinds).toEqual([])
})

it("on failure reports nothing, re-reads at intervals and recovers", async () => {
  vi.useFakeTimers()
  let calls = 0
  const api = {
    listKinds: async () => {
      calls += 1
      if (calls === 1) throw "timeout"
      return FOUND
    },
  }
  const { result } = renderHook(() => useApiResources(api, "c1"))
  await act(async () => undefined)
  expect(calls).toBe(1)
  expect(result.current.kinds).toBeNull()
  expect(result.current.error).toBeNull()

  await act(() => vi.advanceTimersByTimeAsync(API_RESOURCES_RETRY_MS - 1))
  expect(calls).toBe(1)
  await act(() => vi.advanceTimersByTimeAsync(1))
  expect(calls).toBe(2)
  expect(result.current.kinds).toEqual(APPLICATIONS)

  await act(() => vi.advanceTimersByTimeAsync(API_RESOURCES_RETRY_MS * 2))
  expect(calls).toBe(2)
})

it("after the maximum failed tries, puts the last reason in error and stops; retry reads once, clearing on success", async () => {
  vi.useFakeTimers()
  let calls = 0
  let rejecting = true
  const api = {
    listKinds: async () => {
      calls += 1
      if (rejecting) throw `forbidden ${calls}`
      return FOUND
    },
  }
  const { result } = renderHook(() => useApiResources(api, "c1"))
  await act(() =>
    vi.advanceTimersByTimeAsync(
      API_RESOURCES_RETRY_MS * (API_RESOURCES_MAX_RETRIES + 3),
    ),
  )
  expect(calls).toBe(API_RESOURCES_MAX_RETRIES + 1)
  expect(result.current.kinds).toBeNull()
  expect(result.current.error).toBe(`forbidden ${calls}`)

  // On failure, show the new reason and do not restart automatic re-reading
  act(() => result.current.retry())
  await act(async () => undefined)
  expect(calls).toBe(API_RESOURCES_MAX_RETRIES + 2)
  expect(result.current.error).toBe(`forbidden ${calls}`)
  await act(() => vi.advanceTimersByTimeAsync(API_RESOURCES_RETRY_MS * 3))
  expect(calls).toBe(API_RESOURCES_MAX_RETRIES + 2)

  rejecting = false
  act(() => result.current.retry())
  await act(async () => undefined)
  expect(result.current.error).toBeNull()
  expect(result.current.kinds).toEqual(APPLICATIONS)
})

it("switching connections cancels the previous connection's scheduled re-read", async () => {
  vi.useFakeTimers()
  const calls: string[] = []
  const api = {
    listKinds: async (connectionId: string) => {
      calls.push(connectionId)
      if (connectionId === "c1") throw "timeout"
      return FOUND
    },
  }
  const { rerender } = renderHook(
    ({ connectionId }) => useApiResources(api, connectionId),
    { initialProps: { connectionId: "c1" } },
  )
  await act(async () => undefined)
  rerender({ connectionId: "c2" })
  await act(() => vi.advanceTimersByTimeAsync(API_RESOURCES_RETRY_MS * 2))
  expect(calls).toEqual(["c1", "c2"])
})

it("when the reconnect count advances, re-reads and recovers even after exhausting the limit", async () => {
  vi.useFakeTimers()
  let rejected = true
  let calls = 0
  const api = {
    listKinds: async () => {
      calls += 1
      if (rejected) throw "Unauthorized"
      return FOUND
    },
  }
  const { result, rerender } = renderHook(
    ({ reloads }) => useApiResources(api, "c1", reloads),
    { initialProps: { reloads: 0 } },
  )
  await act(() =>
    vi.advanceTimersByTimeAsync(
      API_RESOURCES_RETRY_MS * (API_RESOURCES_MAX_RETRIES + 3),
    ),
  )
  expect(calls).toBe(API_RESOURCES_MAX_RETRIES + 1)
  expect(result.current.kinds).toBeNull()

  rejected = false
  rerender({ reloads: 1 })
  await act(async () => undefined)
  expect(calls).toBe(API_RESOURCES_MAX_RETRIES + 2)
  expect(result.current.kinds).toEqual(APPLICATIONS)
  expect(result.current.error).toBeNull()
})

it("keeps the previous result while re-reading or on failure, and keeps passing the same array for equal results", async () => {
  const second = deferred<KindDiscovery>()
  let calls = 0
  const api = {
    listKinds: async () => {
      calls += 1
      // Same content, different array
      if (calls === 2) return { kinds: [...APPLICATIONS], failed: [] }
      return calls === 1 ? FOUND : second.promise
    },
  }
  const { result, rerender } = renderHook(
    ({ reloads }) => useApiResources(api, "c1", reloads),
    { initialProps: { reloads: 0 } },
  )
  await waitFor(() => expect(result.current.kinds).toEqual(APPLICATIONS))
  const first = result.current.kinds

  rerender({ reloads: 1 })
  await act(async () => undefined)
  expect(calls).toBe(2)
  expect(result.current.kinds).toBe(first)

  act(() => result.current.retry())
  expect(result.current.kinds).toBe(first)
  await act(async () => second.reject("timeout"))
  expect(calls).toBe(3)
  expect(result.current.kinds).toBe(first)
  // A retry failure shows the reason while keeping the previous result
  expect(result.current.error).toBe("timeout")
})
