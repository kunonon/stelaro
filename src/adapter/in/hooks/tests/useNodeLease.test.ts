import { act, cleanup, renderHook } from "@testing-library/react"
import { afterEach, beforeEach, expect, it, vi } from "vitest"
import { AUTO_REFRESH_MS } from "@/adapter/in/hooks/useAutoRefresh"
import { useNodeLease } from "@/adapter/in/hooks/useNodeLease"
import type { ResourceRef } from "@/domain/resource"

beforeEach(() => {
  vi.useFakeTimers()
})
afterEach(() => {
  cleanup()
  vi.useRealTimers()
})

const EMPTY = { read: false, renewTime: "", error: "" }
const leaseAt = (renewTime: string) => ({ spec: { renewTime } })

// Fake port that holds responses and lets the test return them oldest first.
function open(initial = { name: "n1", enabled: true, reloads: 0 }) {
  const asked: string[] = []
  const waiting: {
    resolve: (lease: unknown) => void
    reject: (cause: unknown) => void
  }[] = []
  const api = {
    getResource: (_connectionId: string, target: ResourceRef) => {
      asked.push(
        `${target.kind.group}/${target.kind.plural} ${target.namespace}/${target.name}`,
      )
      return new Promise<unknown>((resolve, reject) =>
        waiting.push({ resolve, reject }),
      )
    },
  }
  const hook = renderHook(
    ({ name, enabled, reloads }) =>
      useNodeLease(api, "c1", name, enabled, reloads),
    { initialProps: initial },
  )
  const value = () => {
    const { refresh: _, paused: __, readAt: ___, ...rest } = hook.result.current
    return rest
  }
  return {
    ...hook,
    asked,
    value,
    answer: (lease: unknown) =>
      act(async () => waiting.shift()?.resolve(lease)),
    fail: (cause: string) => act(async () => waiting.shift()?.reject(cause)),
    tick: () => act(() => vi.advanceTimersByTimeAsync(AUTO_REFRESH_MS)),
  }
}

it("reads the kube-node-lease Lease while shown, and re-reads at a fixed interval", async () => {
  const { asked, value, answer, tick } = open()
  expect(asked).toEqual(["coordination.k8s.io/leases kube-node-lease/n1"])
  expect(value()).toEqual(EMPTY)
  await answer(leaseAt("2026-12-22T05:00:00.000000Z"))
  expect(value()).toEqual({
    read: true,
    renewTime: "2026-12-22T05:00:00.000000Z",
    error: "",
  })
  await tick()
  expect(asked).toHaveLength(2)
  await answer(leaseAt("2026-12-22T05:00:10.000000Z"))
  expect(value().renewTime).toBe("2026-12-22T05:00:10.000000Z")
})

it("shows the reason and stops if the first load fails, and reads again on refresh and reconnect", async () => {
  const { asked, value, fail, tick, result, rerender } = open()
  await fail("leases is forbidden")
  expect(value()).toEqual({ ...EMPTY, error: "leases is forbidden" })
  await tick()
  await tick()
  expect(asked).toHaveLength(1)

  act(() => result.current.refresh())
  expect(asked).toHaveLength(2)
  await fail("leases is forbidden")
  rerender({ name: "n1", enabled: true, reloads: 1 })
  expect(asked).toHaveLength(3)
})

it("discards the previous time, shows the reason and keeps re-reading on a failure after a successful read", async () => {
  const { asked, value, answer, fail, tick } = open()
  await answer(leaseAt("2026-12-22T05:00:00Z"))
  await tick()
  await fail("timed out")
  expect(value()).toEqual({ read: true, renewTime: "", error: "timed out" })
  await tick()
  await fail("timed out")
  await tick()
  expect(asked).toHaveLength(4)
  await answer(leaseAt("2026-12-22T05:00:30Z"))
  expect(value()).toEqual({
    read: true,
    renewTime: "2026-12-22T05:00:30Z",
    error: "",
  })
})

it("does not show the previous Node's values or late results after switching to another Node", async () => {
  const { value, answer, tick, rerender } = open()
  await answer(leaseAt("2026-12-22T05:00:00Z"))
  await tick()
  rerender({ name: "n2", enabled: true, reloads: 0 })
  expect(value()).toEqual(EMPTY)
  await answer(leaseAt("2026-12-22T05:00:10Z"))
  expect(value()).toEqual(EMPTY)
  await answer(leaseAt("2026-12-22T06:00:00Z"))
  expect(value().renewTime).toBe("2026-12-22T06:00:00Z")
})

it("does not read while not shown, and reads without showing previous values when shown again", async () => {
  const { asked, value, answer, tick, rerender } = open()
  await answer(leaseAt("2026-12-22T05:00:00Z"))
  rerender({ name: "n1", enabled: false, reloads: 0 })
  await tick()
  await tick()
  expect(asked).toHaveLength(1)
  expect(value()).toEqual(EMPTY)
  rerender({ name: "n1", enabled: true, reloads: 0 })
  expect(value()).toEqual(EMPTY)
  expect(asked).toHaveLength(2)
})
