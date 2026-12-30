import { act, cleanup, renderHook } from "@testing-library/react"
import { afterEach, beforeEach, expect, it, vi } from "vitest"
import { useAutoscalerForecasts } from "@/adapter/in/hooks/useAutoscalers"
import type { ForecastContext } from "@/adapter/in/hooks/useManifestForecasts"
import type { ResourceKind } from "@/domain/resource"

beforeEach(() => {
  vi.useFakeTimers()
})
afterEach(() => {
  cleanup()
  vi.useRealTimers()
})

const HPA_KIND: ResourceKind = {
  group: "autoscaling",
  version: "v2",
  plural: "horizontalpodautoscalers",
  kind: "HorizontalPodAutoscaler",
  namespaced: true,
  label: "HorizontalPodAutoscaler",
}
const NO_RANGES = { items: [], error: "" }
const READ = { unread: false, error: "", failed: [] }
const HPA = {
  metadata: { name: "web" },
  spec: {
    minReplicas: 2,
    maxReplicas: 4,
    scaleTargetRef: { apiVersion: "apps/v1", kind: "Deployment", name: "web" },
  },
}
const deployment = (replicas: number, metadata: object = {}) => ({
  apiVersion: "apps/v1",
  kind: "Deployment",
  metadata: { name: "web", namespace: "shop", ...metadata },
  spec: { replicas },
})
const table = (rows: unknown[], truncated = false) => ({
  kind: "read",
  readAt: 1,
  table: { columns: [], truncated, rows: rows.map((object) => ({ object })) },
})

function setup(outcome: unknown = table([HPA])) {
  const readObjects = vi.fn(async () => outcome)
  const context = (to: number, rest: object = {}) => {
    const object = deployment(2)
    return {
      api: { readObjects },
      connectionId: "c1",
      target: { namespace: "shop", name: "web" },
      kinds: [HPA_KIND],
      kindList: READ,
      object,
      yamlLive: true,
      reconnects: 0,
      refusals: new Map(),
      brief: (reason: string) => reason,
      change: {
        before: object,
        edited: deployment(to),
        after: deployment(to),
        checked: false,
      },
      ...rest,
    } as unknown as ForecastContext
  }
  const hook = renderHook(
    (props: ForecastContext) => useAutoscalerForecasts(props, NO_RANGES),
    { initialProps: context(2) },
  )
  const texts = () =>
    hook.result.current?.map(({ tone, text }) => [tone, text]) ?? null
  return { readObjects, context, texts, ...hook }
}
const settle = () => act(() => vi.advanceTimersByTimeAsync(0))

const BACK =
  "HorizontalPodAutoscaler web sets spec.replicas and may change it back."

it("does not read until replicas change; then shows it is reading and forecasts the targeting HPA", async () => {
  const { readObjects, context, texts, rerender } = setup()
  await settle()
  expect(readObjects).not.toHaveBeenCalled()
  expect(texts()).toBeNull()

  rerender(context(5))
  expect(texts()).toEqual([
    ["note", "Checking whether a HorizontalPodAutoscaler sets spec.replicas…"],
  ])
  await settle()
  expect(texts()).toEqual([["effect", BACK]])
  expect(readObjects.mock.calls).toEqual([
    ["c1", HPA_KIND, expect.objectContaining({ namespace: "shop" })],
  ])

  // While shown, read every 60 seconds. Not read while on another tab.
  await act(() => vi.advanceTimersByTimeAsync(60_000))
  expect(readObjects).toHaveBeenCalledTimes(2)
  rerender(context(5, { yamlLive: false }))
  await act(() => vi.advanceTimersByTimeAsync(120_000))
  expect(readObjects).toHaveBeenCalledTimes(2)
})

it("even with a controller owner, forecasts when an HPA targets it directly", async () => {
  const { readObjects, context, texts, rerender } = setup()
  rerender(
    context(5, {
      object: deployment(2, {
        ownerReferences: [{ kind: "Rollout", name: "x", controller: true }],
      }),
    }),
  )
  await settle()
  expect(readObjects).toHaveBeenCalledTimes(1)
  expect(texts()).toEqual([["effect", BACK]])
})

it("shows nothing without a targeting HPA, also when the kind list has no HPA", async () => {
  const { context, texts, rerender } = setup(table([]))
  rerender(context(5))
  await settle()
  expect(texts()).toBeNull()
  rerender(context(5, { kinds: [] }))
  expect(texts()).toBeNull()
  // A resource without a namespace is not an HPA target
  rerender(context(5, { target: { namespace: null, name: "web" } }))
  expect(texts()).toBeNull()
})

it("even if a re-read fails, keeps the previous HPA forecast and notes it could not be read", async () => {
  const { readObjects, context, texts, rerender } = setup()
  rerender(context(5))
  await settle()
  readObjects.mockResolvedValue({
    kind: "refused",
    code: 503,
    error: "unavailable",
    retryable: true,
  })
  await act(() => vi.advanceTimersByTimeAsync(60_000))
  expect(texts()).toEqual([
    ["effect", BACK],
    ["note", "Could not read HorizontalPodAutoscalers: unavailable"],
  ])
})

it("when unreadable, cut off at the limit or the kind list is unreadable, writes that it cannot be determined", async () => {
  const cannot = (reason: string) => [
    [
      "note",
      `Can't tell if an autoscaler changes spec.replicas. Could not read HorizontalPodAutoscalers: ${reason}`,
    ],
  ]
  const denied = setup({
    kind: "refused",
    code: 403,
    error: "forbidden",
    retryable: false,
  })
  denied.rerender(denied.context(5))
  await settle()
  expect(denied.texts()).toEqual(cannot("forbidden"))

  const cut = setup(table([], true))
  cut.rerender(cut.context(5))
  await settle()
  expect(cut.texts()).toEqual([
    [
      "note",
      "Only the first 5,000 HorizontalPodAutoscalers were read. Some HorizontalPodAutoscalers are not shown.",
    ],
  ])

  const unread = setup()
  const kinds = { kinds: [] }
  unread.rerender(
    unread.context(5, { ...kinds, kindList: { ...READ, unread: true } }),
  )
  expect(unread.texts()?.[0][1]).toMatch(/^Checking whether/)
  unread.rerender(
    unread.context(5, {
      ...kinds,
      kindList: { unread: true, error: "timed out", failed: [] },
    }),
  )
  expect(unread.texts()).toEqual(cannot("timed out"))
  unread.rerender(
    unread.context(5, {
      ...kinds,
      kindList: {
        ...READ,
        failed: [{ groupVersion: "autoscaling/v2", reason: "unavailable" }],
      },
    }),
  )
  expect(unread.texts()).toEqual(cannot("unavailable"))
})
