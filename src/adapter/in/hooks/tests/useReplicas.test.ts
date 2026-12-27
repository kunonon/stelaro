import { act, cleanup, renderHook } from "@testing-library/react"
import { afterEach, beforeEach, expect, it, vi } from "vitest"
import { useArgoRollout } from "@/adapter/in/hooks/useArgoRollout"
import type { DetailContext } from "@/adapter/in/hooks/useDetailSections"
import { useReplicas } from "@/adapter/in/hooks/useReplicas"
import type { WorkloadSections } from "@/adapter/in/hooks/useWorkload"

beforeEach(() => vi.useFakeTimers())
afterEach(() => {
  cleanup()
  vi.useRealTimers()
})

const read = (...items: object[]) => ({
  kind: "read",
  readAt: 1,
  table: { rows: items.map((object) => ({ object })), truncated: false },
})
const REFUSED = {
  kind: "refused",
  code: 403,
  error: "forbidden",
  retryable: false,
}
const contextOf = (object: object, more: object = {}) =>
  ({
    connectionId: "c1",
    target: { namespace: "shop" },
    kinds: [],
    kindList: { unread: false, error: "", failed: [] },
    object,
    live: true,
    reconnects: 0,
    refusals: new Map(),
    isOpen: () => true,
    brief: (reason: string) => reason,
    ...more,
  }) as unknown as DetailContext
const WORKLOAD = { members: null, history: null } as unknown as WorkloadSections

const set = (volumeClaimTemplates: object[]) => ({
  apiVersion: "apps/v1",
  kind: "StatefulSet",
  metadata: { name: "db", uid: "s1" },
  spec: { replicas: 1, volumeClaimTemplates },
})
const TEMPLATE = { metadata: { name: "data" } }
const interval = () => act(async () => vi.advanceTimersByTime(10_500))

it("reads PVCs every 10 seconds only while the section is open and on screen, when there is a template", async () => {
  const readObjects = vi.fn(async () =>
    read({ metadata: { name: "data-db-4" } }),
  )
  const show = (object: object, more: object = {}) =>
    contextOf(object, { api: { readObjects }, ...more })
  const { result, rerender } = renderHook(
    (context: DetailContext) => useReplicas(context, WORKLOAD),
    { initialProps: show(set([])) },
  )
  await interval()
  expect(readObjects).not.toHaveBeenCalled()
  expect(result.current?.hasClaims).toBe(false)

  await act(async () => rerender(show(set([TEMPLATE]))))
  expect(readObjects).toHaveBeenCalledTimes(1)
  expect(result.current?.leftover).toMatchObject([{ name: "data-db-4" }])
  await interval()
  expect(readObjects).toHaveBeenCalledTimes(2)
  await act(async () => rerender(show(set([TEMPLATE]), { live: false })))
  await interval()
  expect(readObjects).toHaveBeenCalledTimes(2)
})

it("shows the reason without repeating the same request when there is no permission to read PVCs", async () => {
  const readObjects = vi.fn(async () => REFUSED)
  const context = contextOf(set([TEMPLATE]), { api: { readObjects } })
  const { result } = renderHook(() => useReplicas(context, WORKLOAD))
  await interval()
  await interval()
  expect(readObjects).toHaveBeenCalledTimes(1)
  expect(result.current).toMatchObject({
    claimsRead: false,
    claimsError: "forbidden",
  })
  expect(result.current?.rows).toBeNull()
})

it("reads AnalysisRun only once when that kind exists, remembers a refusal, and shows no section at all if absent", async () => {
  const rollout = {
    apiVersion: "argoproj.io/v1alpha1",
    kind: "Rollout",
    metadata: { name: "web", uid: "r1" },
    spec: { strategy: { canary: { steps: [] } } },
  }
  const readObjects = vi.fn(async () => REFUSED)
  const kinds = [
    {
      group: "argoproj.io",
      version: "v1alpha1",
      kind: "AnalysisRun",
      plural: "analysisruns",
      namespaced: true,
    },
  ]
  const context = contextOf(rollout, { api: { readObjects }, kinds })
  const { result, unmount } = renderHook(() =>
    useArgoRollout(context, WORKLOAD),
  )
  await interval()
  expect(readObjects).toHaveBeenCalledTimes(1)
  expect(result.current?.analysis).toMatchObject({
    runs: null,
    error: "forbidden",
  })
  // Closing and reopening does not send the same request.
  unmount()
  renderHook(() => useArgoRollout(context, WORKLOAD))
  await interval()
  expect(readObjects).toHaveBeenCalledTimes(1)

  const without = contextOf(rollout, { api: { readObjects } })
  expect(
    renderHook(() => useArgoRollout(without, null)).result.current,
  ).toMatchObject({ analysis: null, steps: { strategy: "canary" } })
  expect(
    renderHook(() => useArgoRollout(contextOf(set([])), WORKLOAD)).result
      .current,
  ).toBeNull()
})
