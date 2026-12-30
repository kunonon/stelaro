import { act, cleanup, renderHook } from "@testing-library/react"
import { afterEach, beforeEach, expect, it, vi } from "vitest"
import type { DetailContext } from "@/adapter/in/hooks/useDetailSections"
import {
  type ForecastContext,
  useManifestForecasts,
} from "@/adapter/in/hooks/useManifestForecasts"
import { useQuotaNotice } from "@/adapter/in/hooks/useQuotaNotice"
import { useRoomToGrow } from "@/adapter/in/hooks/useRoomToGrow"
import type { ResourceKind } from "@/domain/resource"

beforeEach(() => {
  vi.useFakeTimers()
  vi.setSystemTime(new Date(2026, 11, 1, 12))
})
afterEach(() => {
  cleanup()
  vi.useRealTimers()
})

const kindOf = (group: string, kind: string, plural: string): ResourceKind => ({
  group,
  version: group === "autoscaling" ? "v2" : "v1",
  plural,
  kind,
  namespaced: true,
  label: kind,
})
const HPA_KIND = kindOf(
  "autoscaling",
  "HorizontalPodAutoscaler",
  "horizontalpodautoscalers",
)
const KINDS = [HPA_KIND, kindOf("apps", "StatefulSet", "statefulsets")]

const refused = (error = "forbidden", code = 403) => ({
  kind: "refused",
  code,
  error,
  retryable: false,
})
const table = (rows: unknown[], truncated = false) => ({
  kind: "read",
  readAt: 1,
  table: { columns: [], truncated, rows: rows.map((object) => ({ object })) },
})
const quota = (hard: object, used: object) => ({
  metadata: { name: "team" },
  status: { hard, used },
})
const settle = () => act(() => vi.advanceTimersByTimeAsync(0))

// Fake port that decides the answer per kind.
function fakeReads(answers: Record<string, unknown>) {
  const readObjects = vi.fn(
    async (_id: string, { kind }: ResourceKind, _options: object) =>
      answers[kind] ?? table([]),
  )
  const readObject = vi.fn(async () => answers.target)
  const kinds = () => readObjects.mock.calls.map(([, { kind }]) => kind).sort()
  return { api: { readObjects, readObject }, readObjects, readObject, kinds }
}
const base = (api: unknown) => ({
  api,
  connectionId: "c1",
  target: { kind: HPA_KIND, namespace: "shop", name: "web" },
  kinds: KINDS,
  kindList: { unread: false, error: "", failed: [] },
  live: true,
  yamlLive: true,
  reconnects: 0,
  created: [],
  refusals: new Map(),
  isOpen: () => true,
  brief: (reason: string) => reason,
})

const workload = (cpu: string, spec: object = {}) => ({
  apiVersion: "apps/v1",
  kind: "Deployment",
  metadata: { name: "web", namespace: "shop", generation: 1 },
  spec: {
    replicas: 4,
    template: {
      spec: {
        containers: [{ name: "app", resources: { requests: { cpu } } }],
      },
    },
    ...spec,
  },
  status: { observedGeneration: 1, replicas: 4, updatedReplicas: 4 },
})

function setupForecasts(answers: Record<string, unknown>) {
  const reads = fakeReads(answers)
  const shared = base(reads.api)
  const before = workload("200m")
  const context = (after: unknown, rest: object = {}) =>
    ({
      ...shared,
      object: before,
      change: { before, edited: after, after, checked: false },
      ...rest,
    }) as unknown as ForecastContext
  const hook = renderHook(
    (props: ForecastContext) => useManifestForecasts(props),
    {
      initialProps: context(workload("200m", { minReadySeconds: 9 })),
    },
  )
  const counts = () => {
    const found = hook.result.current
    return found?.state === "ready"
      ? found.items
          .filter(({ id }) => /^(quota|autoscaler)/.test(id))
          .map(({ tone, text }) => [tone, text])
      : null
  }
  return { ...reads, context, counts, rerender: hook.rerender }
}

const HPA = {
  metadata: { name: "web" },
  spec: {
    minReplicas: 1,
    maxReplicas: 10,
    scaleTargetRef: { apiVersion: "apps/v1", kind: "Deployment", name: "web" },
    metrics: [
      {
        type: "Resource",
        resource: {
          name: "cpu",
          target: { type: "Utilization", averageUtilization: 60 },
        },
      },
    ],
  },
  status: {
    currentReplicas: 4,
    currentMetrics: [
      {
        type: "Resource",
        resource: {
          name: "cpu",
          current: { averageUtilization: 40, averageValue: "80m" },
        },
      },
    ],
  },
}

it("does not read until requests are changed; once changed, reads HPA, LimitRange and quota once each and shows the outlook for replicas and quota", async () => {
  const { context, counts, rerender, kinds } = setupForecasts({
    HorizontalPodAutoscaler: table([HPA]),
    ResourceQuota: table([
      quota({ "requests.cpu": "2" }, { "requests.cpu": "800m" }),
    ]),
  })
  await settle()
  expect(kinds()).toEqual([])
  expect(counts()).toEqual([])

  rerender(context(workload("100m")))
  expect(counts()).toEqual([
    [
      "note",
      "Cannot determine how autoscalers react to the new requests. Reading HorizontalPodAutoscalers…",
    ],
    [
      "note",
      "Can't estimate whether the pods fit the quota. Reading ResourceQuotas and LimitRanges…",
    ],
  ])
  await settle()
  expect(kinds()).toEqual([
    "HorizontalPodAutoscaler",
    "LimitRange",
    "ResourceQuota",
  ])
  // replicas was not changed, so it does not write "replicas may be reverted".
  expect(counts()).toEqual([
    [
      "effect",
      "HPA web: CPU 40% → 80% of requests (target 60%), about 4 → 6 replicas (max 10)",
    ],
    ["note", "Fits quota team"],
  ])
  // quota and LimitRange are not read repeatedly.
  await act(() => vi.advanceTimersByTimeAsync(60_000))
  expect(kinds().filter((kind) => kind !== "HorizontalPodAutoscaler")).toEqual([
    "LimitRange",
    "ResourceQuota",
  ])
})

it("shows the reason, writing neither that there is no room nor that there is enough, when unreadable", async () => {
  const denied = setupForecasts({
    HorizontalPodAutoscaler: refused("no hpa"),
    ResourceQuota: refused("no quota"),
  })
  denied.rerender(denied.context(workload("100m")))
  await settle()
  expect(denied.counts()).toEqual([
    [
      "note",
      "Cannot determine how autoscalers react to the new requests. Could not read HorizontalPodAutoscalers: no hpa",
    ],
    [
      "note",
      "Can't estimate whether the pods fit the quota. Could not read ResourceQuotas: no quota",
    ],
  ])
  const ranges = setupForecasts({ LimitRange: refused("no ranges") })
  ranges.rerender(ranges.context(workload("100m")))
  await settle()
  expect(ranges.counts()).toEqual([
    [
      "note",
      "Can't estimate whether the pods fit the quota. Could not read LimitRanges: no ranges",
    ],
  ])
  const capped = setupForecasts({ ResourceQuota: table([], true) })
  capped.rerender(capped.context(workload("100m")))
  await settle()
  expect(capped.counts()?.[0][1]).toContain(
    "Only the first 5,000 ResourceQuotas were read",
  )
})

const target = (spec: object) => ({
  kind: "read",
  readAt: 1,
  object: { spec },
})
const pod = {
  spec: {
    containers: [{ name: "app", resources: { requests: { cpu: "500m" } } }],
  },
  status: { phase: "Running" },
}
function setupRoom(answers: Record<string, unknown>, rest: object = {}) {
  const reads = fakeReads({
    target: target({ selector: { matchLabels: { app: "web" } } }),
    Pod: table([pod]),
    ResourceQuota: table([
      quota(
        { "requests.cpu": "4", pods: "9" },
        { "requests.cpu": "1", pods: "2" },
      ),
    ]),
    ...answers,
  })
  const context = {
    ...base(reads.api),
    object: {
      ...HPA,
      spec: {
        ...HPA.spec,
        scaleTargetRef: {
          apiVersion: "apps/v1",
          kind: "StatefulSet",
          name: "web",
        },
      },
    },
    ...rest,
  } as unknown as DetailContext
  const { result } = renderHook(() => useRoomToGrow(context))
  return { ...reads, result }
}

it("reads Pods by the target's selector, and shows the number needed up to maxReplicas and the number the quota allows", async () => {
  const { result, readObjects, readObject } = setupRoom({})
  expect(result.current?.room).toBeNull()
  await settle()
  await settle()
  expect(readObject.mock.calls[0]).toEqual([
    "c1",
    { kind: KINDS[1], namespace: "shop", name: "web" },
    ["spec/selector", "spec/volumeClaimTemplates/metadata/name"],
  ])
  expect(
    readObjects.mock.calls.find(([, { kind }]) => kind === "Pod")?.[2],
  ).toMatchObject({ namespace: "shop", labelSelector: "app=web" })
  expect(result.current).toMatchObject({
    needed: "6 more pods to reach maxReplicas (10).",
    room: { text: "Quota has room for 6 more pods.", notes: [] },
  })
  // Not read repeatedly while open either.
  await act(() => vi.advanceTimersByTimeAsync(120_000))
  expect(readObjects).toHaveBeenCalledTimes(2)
})

it("writes the reason, not that it is enough, when there is no quota, it is unreadable or the target has no selector", async () => {
  const text = async (answers: Record<string, unknown>) => {
    const { result } = setupRoom(answers)
    await settle()
    await settle()
    return result.current?.room?.text
  }
  expect(await text({ ResourceQuota: table([]), Pod: refused() })).toBe(
    "There is no ResourceQuota in this namespace to compare with.",
  )
  expect(await text({ ResourceQuota: refused("no quota") })).toBe(
    "Can't tell how many pods fit the quota. Could not read ResourceQuotas: no quota",
  )
  expect(await text({ Pod: refused("no pods") })).toBe(
    "Can't tell how many pods fit the quota. Could not read pods of the target: no pods",
  )
  expect(await text({ target: refused("not found", 404) })).toBe(
    "Can't tell how many pods fit the quota. Could not read the target: not found",
  )
  // With no selector, not all Pods of the namespace are taken as the target Pods.
  expect(await text({ target: target({}) })).toBe(
    "Can't tell how many pods fit the quota. The target has no pod selector.",
  )
})

it("does not read while the section is closed or hidden, or for kinds other than HPA; writes that volume quota is not included", async () => {
  for (const rest of [{ isOpen: () => false }, { live: false }]) {
    const { readObjects, readObject } = setupRoom({}, rest)
    await settle()
    expect(readObjects).not.toHaveBeenCalled()
    expect(readObject).not.toHaveBeenCalled()
  }
  const other = setupRoom(
    {},
    { target: { kind: KINDS[1], namespace: "shop", name: "web" } },
  )
  await settle()
  expect(other.result.current).toBeNull()
  expect(other.readObjects).not.toHaveBeenCalled()

  const { result } = setupRoom({
    target: target({
      selector: { matchLabels: { app: "web" } },
      volumeClaimTemplates: [{ metadata: { name: "data" } }],
    }),
    ResourceQuota: table([
      quota({ "requests.storage": "10Gi", pods: "9" }, { pods: "2" }),
    ]),
  })
  await settle()
  await settle()
  expect(result.current?.room?.notes).toEqual([
    "The volume claims of new pods are not included.",
  ])
})

it("reads quota every 60 seconds only while the list is shown; remembers a 403 without resending, and shows nothing", async () => {
  const setup = (answer: unknown) => {
    const { api, readObjects } = fakeReads({ ResourceQuota: answer })
    const refusals = new Map<string, string>()
    const hook = renderHook(
      (props: { namespace: string | null; active: boolean; changes: number }) =>
        useQuotaNotice(api as never, "c1", {
          reconnects: 0,
          refusals,
          ...props,
        }),
      { initialProps: { namespace: null, active: true, changes: 0 } as never },
    )
    return { ...hook, readObjects, refusals }
  }
  const near = setup(table([quota({ pods: "10" }, { pods: "9" })]))
  await settle()
  expect(near.readObjects).not.toHaveBeenCalled()
  near.rerender({ namespace: "shop", active: true, changes: 0 })
  await settle()
  expect(near.result.current.notice?.text).toBe(
    "Quota team: pods is 90% used (9 of 10)",
  )
  await act(() => vi.advanceTimersByTimeAsync(60_000))
  expect(near.readObjects).toHaveBeenCalledTimes(2)
  near.rerender({ namespace: "shop", active: false, changes: 0 })
  await act(() => vi.advanceTimersByTimeAsync(180_000))
  expect(near.readObjects).toHaveBeenCalledTimes(2)

  const denied = setup(refused())
  denied.rerender({ namespace: "shop", active: true, changes: 0 })
  await settle()
  expect(denied.result.current.notice).toBeNull()
  // Even when a change calls for a re-read, refused requests are not resent.
  denied.rerender({ namespace: "shop", active: true, changes: 1 })
  await act(() => vi.advanceTimersByTimeAsync(120_000))
  expect(denied.readObjects).toHaveBeenCalledTimes(1)
  // When the user clicks Refresh, clears only this memory and resends.
  denied.refusals.set("0 other", "forbidden")
  act(() => denied.result.current.refresh())
  await settle()
  expect(denied.readObjects).toHaveBeenCalledTimes(2)
  expect(denied.refusals.has("0 other")).toBe(true)
})
