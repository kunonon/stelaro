import { act, cleanup, renderHook, waitFor } from "@testing-library/react"
import { afterEach, expect, it, vi } from "vitest"
import { usePodResourceUsage } from "@/adapter/in/hooks/usePodResourceUsage"
import { USAGE_REFRESH_MS } from "@/adapter/in/hooks/usePodUsage"
import type { PodCpuMemoryUsage } from "@/domain/usage"

afterEach(() => {
  cleanup()
  vi.useRealTimers()
})

const usageOf = (cpu: number): PodCpuMemoryUsage => {
  const entry = {
    cpuRequest: 100,
    cpuLimit: null,
    memoryRequest: null,
    memoryLimit: null,
    cpu,
    memory: 1024,
  }
  return {
    containers: [{ name: "app", sidecar: false, ...entry }],
    total: entry,
    usageError: null,
    retryable: true,
  }
}

const tick = () => act(() => vi.advanceTimersByTimeAsync(USAGE_REFRESH_MS))

it("reads that Pod's requests, limits and usage while shown, and re-reads at a fixed interval", async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true })
  const calls: string[] = []
  const api = {
    podResourceUsage: async (
      connectionId: string,
      namespace: string,
      name: string,
    ) => {
      calls.push(`${connectionId}:${namespace}/${name}`)
      return usageOf(calls.length)
    },
  }
  const { result } = renderHook(() =>
    usePodResourceUsage(api, "c1", "shop", "web", true),
  )

  await waitFor(() => expect(result.current.usage?.total.cpu).toBe(1))
  await tick()
  await waitFor(() => expect(result.current.usage?.total.cpu).toBe(2))
  expect(calls).toEqual(["c1:shop/web", "c1:shop/web"])
})

it("does not schedule the next until loading finishes, so requests do not overlap even with slow responses", async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true })
  const resolves: Array<() => void> = []
  const api = {
    podResourceUsage: () =>
      new Promise<PodCpuMemoryUsage>((resolve) =>
        resolves.push(() => resolve(usageOf(resolves.length))),
      ),
  }
  renderHook(() => usePodResourceUsage(api, "c1", "shop", "web", true))
  await waitFor(() => expect(resolves).toHaveLength(1))

  await act(() => vi.advanceTimersByTimeAsync(USAGE_REFRESH_MS * 3))
  expect(resolves).toHaveLength(1)

  await act(async () => resolves[0]())
  await tick()
  await waitFor(() => expect(resolves).toHaveLength(2))
})

it("discards values when no longer shown, and shows no old values on showing again until read", async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true })
  const api = { podResourceUsage: async () => usageOf(1) }
  const { result, rerender } = renderHook(
    ({ enabled }) => usePodResourceUsage(api, "c1", "shop", "web", enabled),
    { initialProps: { enabled: true } },
  )
  await waitFor(() => expect(result.current.usage).not.toBeNull())

  rerender({ enabled: false })
  expect(result.current.usage).toBeNull()

  rerender({ enabled: true })
  expect(result.current.usage).toBeNull()
  await waitFor(() => expect(result.current.usage).not.toBeNull())
})

it("does not read while not shown, or for resources without a namespace", async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true })
  let calls = 0
  const api = {
    podResourceUsage: async () => usageOf(++calls),
  }
  const { result, rerender } = renderHook(
    ({ enabled, namespace }: { enabled: boolean; namespace: string | null }) =>
      usePodResourceUsage(api, "c1", namespace, "web", enabled),
    { initialProps: { enabled: false, namespace: "shop" as string | null } },
  )
  await tick()
  rerender({ enabled: true, namespace: null })
  await tick()
  expect(calls).toBe(0)
  expect(result.current.usage).toBeNull()

  rerender({ enabled: true, namespace: "shop" })
  await waitFor(() => expect(result.current.usage?.total.cpu).toBe(1))
})

it("discards the previous value and keeps the reason when unreadable, and recovers once read again", async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true })
  let fail = false
  const api = {
    podResourceUsage: async () => {
      if (fail) throw 'pods "web" not found'
      return usageOf(1)
    },
  }
  const { result } = renderHook(() =>
    usePodResourceUsage(api, "c1", "shop", "web", true),
  )
  await waitFor(() => expect(result.current.usage).not.toBeNull())

  fail = true
  await tick()
  await waitFor(() => expect(result.current.error).toBe('pods "web" not found'))
  expect(result.current.usage).toBeNull()

  fail = false
  await tick()
  await waitFor(() => expect(result.current.usage).not.toBeNull())
  expect(result.current.error).toBe("")
})

it("re-reads without returning the previous Pod's values after switching to another Pod", async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true })
  const resolves: Array<() => void> = []
  const api = {
    podResourceUsage: () =>
      new Promise<PodCpuMemoryUsage>((resolve) =>
        resolves.push(() => resolve(usageOf(resolves.length))),
      ),
  }
  const { result, rerender } = renderHook(
    ({ name }) => usePodResourceUsage(api, "c1", "shop", name, true),
    { initialProps: { name: "web" } },
  )
  await waitFor(() => expect(resolves).toHaveLength(1))
  await act(async () => resolves[0]())
  expect(result.current.usage?.total.cpu).toBe(1)

  rerender({ name: "api" })
  expect(result.current.usage).toBeNull()
  await waitFor(() => expect(resolves).toHaveLength(2))
  await act(async () => resolves[1]())
  expect(result.current.usage?.total.cpu).toBe(2)
})

it("keeps the reason without re-reading on a permanent usage failure, and reads again when refresh is called", async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true })
  let calls = 0
  let retryable = false
  const api = {
    podResourceUsage: async () => {
      calls += 1
      return { ...usageOf(1), usageError: "forbidden", retryable }
    },
  }
  const { result } = renderHook(() =>
    usePodResourceUsage(api, "c1", "shop", "web", true),
  )
  await waitFor(() =>
    expect(result.current.usage?.usageError).toBe("forbidden"),
  )
  await tick()
  await tick()
  expect(calls).toBe(1)

  // Read on Refresh, and if it has become a failure that may be re-read, reads at a fixed interval
  // again.
  retryable = true
  act(() => result.current.refresh())
  await waitFor(() => expect(calls).toBe(2))
  await tick()
  await waitFor(() => expect(calls).toBe(3))
})

it("reads while still showing the previous values when reloads advances, even if stopped by a permanent usage failure, and recovers once read", async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true })
  let calls = 0
  let rejected = true
  const api = {
    podResourceUsage: async () => {
      calls += 1
      return rejected
        ? { ...usageOf(1), usageError: "Unauthorized", retryable: false }
        : usageOf(2)
    },
  }
  const { result, rerender } = renderHook(
    ({ reloads }) =>
      usePodResourceUsage(api, "c1", "shop", "web", true, reloads),
    { initialProps: { reloads: 0 } },
  )
  await waitFor(() =>
    expect(result.current.usage?.usageError).toBe("Unauthorized"),
  )
  await tick()
  expect(calls).toBe(1)

  rejected = false
  rerender({ reloads: 1 })
  // Stays at the previous value until the re-read result arrives.
  expect(result.current.usage?.usageError).toBe("Unauthorized")
  await waitFor(() => expect(result.current.usage?.total.cpu).toBe(2))
  expect(calls).toBe(2)
  expect(result.current.usage?.usageError).toBeNull()
})
