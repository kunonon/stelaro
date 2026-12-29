import { act, cleanup, renderHook } from "@testing-library/react"
import { createElement, type ReactNode } from "react"
import { afterEach, beforeEach, expect, it, vi } from "vitest"
import { useNodeLease } from "@/adapter/in/hooks/useNodeLease"
import { usePodResourceUsage } from "@/adapter/in/hooks/usePodResourceUsage"
import { usePodUsage } from "@/adapter/in/hooks/usePodUsage"
import {
  type RefreshMode,
  RefreshModeContext,
} from "@/adapter/in/hooks/useRefreshMode"

beforeEach(() => vi.useFakeTimers({ shouldAdvanceTime: true }))
afterEach(() => {
  cleanup()
  vi.useRealTimers()
})

const settle = () => act(() => vi.advanceTimersByTimeAsync(1))

const usageOf = (cpu: number) => ({
  pods: [{ namespace: "a", name: "web", cpu, memory: 1 }],
  usageError: null,
  retryable: true,
})

// A hook that stops returning values when hidden and shows the previous value on return. value is a
// value showing how many times it was read.
// api goes into the hook's dependencies, so it is not recreated on each re-render.
const HOOKS = {
  usePodUsage: (read: () => number) => {
    const api = { podMetrics: async () => usageOf(read()) }
    return (active: boolean, reloads: number) => {
      const usage = usePodUsage(api, "c1", active, [], reloads)
      return {
        value: usage.byPod?.get("a/web")?.cpu ?? null,
        refresh: usage.refresh,
      }
    }
  },
  usePodResourceUsage: (read: () => number) => {
    const api = {
      podResourceUsage: async () =>
        ({ count: read(), usageError: null, retryable: true }) as never,
    }
    return (active: boolean, reloads: number) => {
      const { usage, refresh } = usePodResourceUsage(
        api,
        "c1",
        "a",
        "web",
        active,
        reloads,
      )
      const count = (usage as unknown as { count: number } | null)?.count
      return { value: count ?? null, refresh }
    }
  },
}

for (const [name, make] of Object.entries(HOOKS)) {
  it(`while Paused, ${name} does not read on tab or section return and shows the old value; reads on request and after changes`, async () => {
    let calls = 0
    const hook = make(() => ++calls)
    let mode: RefreshMode = "auto"
    const { result, rerender } = renderHook(
      ({ active, reloads }) => hook(active, reloads),
      {
        initialProps: { active: true, reloads: 0 },
        wrapper: ({ children }: { children: ReactNode }) =>
          createElement(RefreshModeContext, { value: mode }, children),
      },
    )
    await settle()
    expect(result.current.value).toBe(1)

    mode = "paused"
    rerender({ active: false, reloads: 0 })
    await settle()
    expect(result.current.value).toBeNull()
    await act(() => vi.advanceTimersByTimeAsync(300_000))
    rerender({ active: true, reloads: 0 })
    await settle()
    expect(calls).toBe(1)
    expect(result.current.value).toBe(1)

    act(() => result.current.refresh())
    await settle()
    expect(calls).toBe(2)
    rerender({ active: true, reloads: 1 })
    await settle()
    expect(calls).toBe(3)

    // In Auto, reads on return as before
    mode = "auto"
    rerender({ active: false, reloads: 1 })
    await settle()
    rerender({ active: true, reloads: 1 })
    expect(result.current.value).toBeNull()
    await settle()
    expect(calls).toBe(4)
  })
}

it("usePodUsage reads even while Paused when returning to the Pod list from another kind", async () => {
  let calls = 0
  const api = { podMetrics: async () => usageOf(++calls) }
  const { result, rerender } = renderHook(
    ({ scope }: { scope: string[] | null }) =>
      usePodUsage(api, "c1", true, scope),
    {
      initialProps: { scope: [] as string[] | null },
      wrapper: ({ children }: { children: ReactNode }) =>
        createElement(RefreshModeContext, { value: "paused" }, children),
    },
  )
  await settle()
  expect(calls).toBe(1)
  rerender({ scope: null })
  await settle()
  expect(result.current.byPod).toBeNull()
  rerender({ scope: [] })
  await settle()
  expect(calls).toBe(2)
})

it("useNodeLease, Paused, does not read on return to a Node and returns the old time; Refresh and other Nodes read", async () => {
  let calls = 0
  const api = {
    getResource: async () => ({ spec: { renewTime: String(++calls) } }),
  }
  const { result, rerender } = renderHook(
    ({ enabled, name }) => useNodeLease(api, "c1", name, enabled),
    {
      initialProps: { enabled: true, name: "node" },
      wrapper: ({ children }: { children: ReactNode }) =>
        createElement(RefreshModeContext, { value: "paused" }, children),
    },
  )
  await settle()
  await act(() => vi.advanceTimersByTimeAsync(300_000))
  expect(result.current).toMatchObject({ renewTime: "1", paused: true })
  const { readAt } = result.current
  rerender({ enabled: false, name: "node" })
  await settle()
  rerender({ enabled: true, name: "node" })
  await settle()
  expect(result.current).toMatchObject({ renewTime: "1", readAt })
  expect(calls).toBe(1)

  act(() => result.current.refresh())
  await settle()
  expect(result.current.renewTime).toBe("2")
  rerender({ enabled: true, name: "other" })
  expect(result.current.renewTime).toBe("")
  await settle()
  expect(result.current.renewTime).toBe("3")
})
