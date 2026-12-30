import { act, cleanup, renderHook, waitFor } from "@testing-library/react"
import { afterEach, expect, it, vi } from "vitest"
import { MAP_REFRESH_MS, useClusterMap } from "@/adapter/in/hooks/useClusterMap"
import type { ClusterMapData } from "@/domain/cluster-map"

afterEach(() => {
  cleanup()
  vi.useRealTimers()
})

// Returns a new object on every read. The content is decided by label.
const mapOf = (label: string): ClusterMapData => ({
  namespaces: [],
  pods: [],
  workloads: [],
  services: [],
  ingresses: [],
  networkPolicies: [],
  failed: [],
  truncated: [label],
  otherPolicyApis: [],
})

const tick = () => act(() => vi.advanceTimersByTimeAsync(MAP_REFRESH_MS))

it("returns the previous reference if the re-read content is the same, and a new one if it differs", async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true })
  const labels = ["a", "a", "b"]
  let calls = 0
  const api = { clusterMap: async () => mapOf(labels[calls++] ?? "b") }
  const { result } = renderHook(() => useClusterMap(api, "c1", true))
  await waitFor(() => expect(result.current.data).not.toBeNull())
  const first = result.current.data

  await tick()
  await waitFor(() => expect(calls).toBe(2))
  await waitFor(() => expect(result.current.reading).toBe(false))
  expect(result.current.data).toBe(first)

  await tick()
  await waitFor(() => expect(result.current.data?.truncated).toEqual(["b"]))
  expect(result.current.data).not.toBe(first)
})

it("the loading indicator clears even if a requested re-read returns the same content", async () => {
  let calls = 0
  const api = {
    clusterMap: async () => {
      calls += 1
      return mapOf("a")
    },
  }
  const { result } = renderHook(() => useClusterMap(api, "c1", true))
  await waitFor(() => expect(result.current.loading).toBe(false))
  const first = result.current.data

  act(() => result.current.refresh())
  expect(result.current.loading).toBe(true)
  await waitFor(() => expect(result.current.loading).toBe(false))
  expect(calls).toBe(2)
  expect(result.current.data).toBe(first)
})
