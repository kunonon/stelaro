import { act, cleanup, renderHook, waitFor } from "@testing-library/react"
import { afterEach, beforeEach, expect, it, vi } from "vitest"
import { MAP_REFRESH_MS, useClusterMap } from "@/adapter/in/hooks/useClusterMap"
import type { ClusterMapData, MapFailure } from "@/domain/cluster-map"
import { data } from "@/domain/tests/cluster-map-data"
import type { ClusterApi, KindRefusal } from "@/port/cluster-api"

beforeEach(() => vi.useFakeTimers({ shouldAdvanceTime: true }))
afterEach(() => {
  cleanup()
  vi.useRealTimers()
})

// Triggers re-reads one at a time
const tick = async (times = 1) => {
  for (let round = 0; round < times; round += 1)
    await act(() => vi.advanceTimersByTimeAsync(MAP_REFRESH_MS))
}

const failure = (kind: string, refused = true): MapFailure => ({
  kind,
  reason: refused ? `${kind} is forbidden` : "connection refused",
  partial: false,
  refused,
})

// A fake port whose answer can be swapped. Records the scope at each call and the rejected kinds
// passed.
function fakeApi(answer: (namespace: string | null) => ClusterMapData) {
  const calls: { namespace: string | null; refused: string[] }[] = []
  const state = { answer }
  const api: Pick<ClusterApi, "clusterMap"> = {
    clusterMap: async (
      _connectionId,
      _onProgress,
      _onPart,
      namespace,
      refused: readonly KindRefusal[] = [],
    ) => {
      calls.push({
        namespace: namespace ?? null,
        refused: refused.map(({ kind }) => kind),
      })
      return state.answer(namespace ?? null)
    },
  }
  return { api, calls, state }
}

interface Props {
  enabled: boolean
  changes: number
  namespace: string | null
  reconnects: number
}
const INITIAL: Props = {
  enabled: true,
  changes: 0,
  namespace: null,
  reconnects: 0,
}

const render = (api: Pick<ClusterApi, "clusterMap">, initial = INITIAL) =>
  renderHook(
    ({ enabled, changes, namespace, reconnects }: Props) =>
      useClusterMap(api, "c1", enabled, changes, namespace, reconnects),
    { initialProps: initial },
  )

it("passes rejected kinds to the next automatic re-read, and requests them again after Refresh, a change or a reconnect", async () => {
  const { api, calls } = fakeApi(() => data({ failed: [failure("Pod")] }))
  const { result, rerender } = render(api)
  await waitFor(() => expect(calls).toHaveLength(1))
  await tick(2)
  expect(calls.map(({ refused }) => refused)).toEqual([[], ["Pod"], ["Pod"]])

  act(() => result.current.refresh())
  await waitFor(() => expect(calls).toHaveLength(4))
  rerender({ ...INITIAL, changes: 1 })
  await waitFor(() => expect(calls).toHaveLength(5))
  rerender({ ...INITIAL, changes: 1, reconnects: 1 })
  await waitFor(() => expect(calls).toHaveLength(6))
  expect(calls.slice(3).map(({ refused }) => refused)).toEqual([[], [], []])
  await tick()
  expect(calls[6].refused).toEqual(["Pod"])
})

it("when all are rejected, stops re-reading, does not request on showing again, and reads on a scope change", async () => {
  const { api, calls } = fakeApi((namespace) =>
    namespace === null
      ? data({
          unreadable: true,
          failed: [failure("Namespace"), failure("Pod")],
        })
      : data({ scope: namespace }),
  )
  const { result, rerender } = render(api)
  await waitFor(() => expect(result.current.loading).toBe(false))
  expect(result.current).toMatchObject({
    data: null,
    refused: ["Namespace", "Pod"],
    reading: false,
    error: "failed to read Namespace: Namespace is forbidden",
  })
  await tick(4)
  rerender({ ...INITIAL, enabled: false })
  rerender(INITIAL)
  await tick(2)
  expect(calls).toHaveLength(1)
  expect(result.current.error).toContain("is forbidden")

  rerender({ ...INITIAL, namespace: "team-a" })
  // Do not leave the previous scope's reason as the new scope's
  expect(result.current).toMatchObject({ error: "", loading: true })
  await waitFor(() => expect(result.current.data?.scope).toBe("team-a"))
  expect(calls[1]).toEqual({ namespace: "team-a", refused: [] })
})

it("when every kind fails on communication after a read map, keeps the map and shows the latest reason", async () => {
  const { api, state, calls } = fakeApi(() =>
    data({ truncated: ["first"], failed: [failure("Secret")] }),
  )
  const { result } = render(api)
  await waitFor(() => expect(result.current.data).not.toBeNull())
  state.answer = () =>
    data({
      unreadable: true,
      failed: [failure("Secret"), failure("Pod", false)],
    })
  await tick()
  await waitFor(() => expect(result.current.error).not.toBe(""))
  expect(result.current.data?.truncated).toEqual(["first"])
  expect(result.current.error).toBe("failed to read Pod: connection refused")
  // It may heal, so re-reading continues
  state.answer = () => data({ truncated: ["second"] })
  await tick()
  await waitFor(() =>
    expect(result.current.data?.truncated).toEqual(["second"]),
  )
  expect(result.current.error).toBe("")
  expect(calls.length).toBeGreaterThanOrEqual(3)
})

it("a scope change clears the previous map at once; returning before the read ends reuses the ongoing load", async () => {
  const waiting = new Map<string, (value: ClusterMapData) => void>()
  const calls: string[] = []
  const api: Pick<ClusterApi, "clusterMap"> = {
    clusterMap: (_connectionId, _onProgress, _onPart, namespace) => {
      const scope = namespace ?? "all"
      calls.push(scope)
      return new Promise((resolve) => waiting.set(scope, resolve))
    },
  }
  const { result, rerender } = render(api)
  await waitFor(() => expect(calls).toEqual(["all"]))
  // Starts reading without waiting for the previous scope's load
  rerender({ ...INITIAL, namespace: "team-a" })
  await waitFor(() => expect(calls).toEqual(["all", "team-a"]))
  rerender(INITIAL)
  await act(async () => {})
  expect(calls).toEqual(["all", "team-a"])
  expect(result.current.reading).toBe(true)

  // The result for a scope not shown is not used
  await act(async () => waiting.get("team-a")?.(data({ scope: "team-a" })))
  expect(result.current.data).toBeNull()
  await act(async () => waiting.get("all")?.(data({ truncated: ["all"] })))
  expect(result.current.data?.truncated).toEqual(["all"])
  expect(result.current.reading).toBe(false)

  // Leaving a read scope clears the map in the same render
  rerender({ ...INITIAL, namespace: "team-a" })
  expect(result.current.data).toBeNull()
  await waitFor(() => expect(calls).toHaveLength(3))
})

it("keeps re-reading a missing namespace and shows a map once it is created", async () => {
  const { api, state } = fakeApi((scope) => data({ scope, missing: true }))
  const { result } = render(api, { ...INITIAL, namespace: "team-a" })
  await waitFor(() => expect(result.current.data?.missing).toBe(true))
  expect(result.current.error).toBe("")
  state.answer = (scope) => data({ scope })
  await tick()
  await waitFor(() => expect(result.current.data?.missing).toBeUndefined())
})
