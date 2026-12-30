import { act, cleanup, renderHook } from "@testing-library/react"
import { afterEach, expect, it, vi } from "vitest"
import type { DetailContext } from "@/adapter/in/hooks/useDetailSections"
import {
  type ListColumnContext,
  useListColumns,
} from "@/adapter/in/hooks/useListColumns"
import { useNamespaceRemains } from "@/adapter/in/hooks/useNamespaceRemains"
import { useRecentWrites } from "@/adapter/in/hooks/useRecentWrites"
import {
  NAMESPACE_KIND,
  POD_KIND,
  type ResourceKind,
  type ResourceTable,
} from "@/domain/resource"
import type { ClusterApi, ReadOutcome } from "@/port/cluster-api"

afterEach(() => {
  cleanup()
  vi.useRealTimers()
})

type Answer = ReadOutcome<{ table: ResourceTable }>
const tableOf = (names: string[], object: object = {}): ResourceTable => ({
  columns: ["Name", "Age"],
  rows: names.map((name) => ({
    key: name,
    name,
    namespace: null,
    cells: [name, "1d"],
    object,
  })),
  truncated: false,
})
const read = (table: ResourceTable): Answer => ({
  kind: "read",
  readAt: 1,
  table,
})

function fakeApi(answers: Record<string, Answer> = {}) {
  const calls: string[] = []
  const api = {
    listApiResources: async () => [],
    readObjects: async (_id: string, { kind }: ResourceKind) => {
      calls.push(kind)
      return answers[kind] ?? read(tableOf([]))
    },
  } as unknown as ClusterApi
  return { api, calls }
}

const tick = (ms = 100) => act(() => vi.advanceTimersByTimeAsync(ms))

const columns = (api: ClusterApi, saved?: string[]): ListColumnContext => ({
  api,
  connectionId: "c1",
  kind: NAMESPACE_KIND,
  table: tableOf(["shop"]),
  scope: [],
  saved,
  live: true,
  reloads: 0,
  now: 0,
  readAt: 0,
  brief: (reason) => reason,
})

it("reads only the needed kinds for Namespace total columns, only while shown, and reads right away when a column is added", async () => {
  vi.useFakeTimers()
  const { api, calls } = fakeApi()
  const { result, rerender } = renderHook(
    (given: ListColumnContext) => useListColumns(given),
    { initialProps: columns(api) },
  )
  await tick()
  expect(calls).toEqual([])

  rerender(columns(api, ["Name", "Running pods"]))
  await tick()
  expect(calls).toEqual(["Pod"])

  calls.length = 0
  rerender(columns(api, ["Name", "Running pods", "PVCs"]))
  await tick()
  expect(calls).toEqual(["PersistentVolumeClaim"])
  expect(result.current.namespaces?.totals("PVCs", "shop").text).toBe("0")

  calls.length = 0
  await tick(60_000)
  expect(calls.sort()).toEqual(["PersistentVolumeClaim", "Pod"])

  calls.length = 0
  rerender(columns(api, ["Name"]))
  await tick(120_000)
  expect(calls).toEqual([])
})

it("does not send kinds without permission in the next round and sends them on Refresh; the count is Unknown", async () => {
  vi.useFakeTimers()
  const { api, calls } = fakeApi({
    CronJob: {
      kind: "refused",
      code: 403,
      error: "cronjobs is forbidden",
      retryable: false,
    },
  })
  const given = columns(api, ["Workloads"])
  const { result } = renderHook(() => useListColumns(given))
  await tick()
  expect(calls).toHaveLength(5)
  expect(result.current.namespaces?.totals("Workloads", "shop").text).toBe(
    "Unknown",
  )
  expect(result.current.namespaces?.notes).toEqual([
    "Could not read workloads: cronjobs is forbidden",
  ])
  await tick(120_000)
  expect(calls).toHaveLength(5)
  act(() => result.current.namespaces?.refresh())
  await tick()
  expect(calls).toHaveLength(10)
})

const kind = (plural: string, name: string, group = ""): ResourceKind => ({
  ...POD_KIND,
  group,
  plural,
  kind: name,
  label: `${name}s`,
})
const KINDS = [
  kind("configmaps", "ConfigMap"),
  kind("secrets", "Secret"),
  kind("leases", "Lease", "coordination.k8s.io"),
]

const context = (
  api: ClusterApi,
  change: Partial<DetailContext> = {},
): DetailContext =>
  ({
    api,
    connectionId: "c1",
    target: { kind: NAMESPACE_KIND, namespace: null, name: "shop" },
    kinds: KINDS,
    kindList: { unread: false, error: "", failed: [] },
    object: null,
    tab: "overview",
    visible: true,
    live: true,
    lost: false,
    reconnects: 0,
    refusals: new Map(),
    isOpen: () => true,
    brief: (reason: string) => reason,
    ...change,
  }) as unknown as DetailContext

it("does not read Recent writes until the tab is opened, nor Secrets until clicked", async () => {
  vi.useFakeTimers()
  const { api, calls } = fakeApi()
  const { result, rerender } = renderHook(
    (given: DetailContext) => useRecentWrites(given),
    { initialProps: context(api) },
  )
  await tick()
  expect(calls).toEqual([])

  rerender(context(api, { tab: "writes" }))
  await tick()
  expect(calls).toEqual(["ConfigMap"])
  expect(result.current).toMatchObject({ done: 1, total: 1 })

  // Returning from another tab does not re-read.
  rerender(context(api, { tab: "overview" }))
  rerender(context(api, { tab: "writes" }))
  await tick()
  expect(calls).toEqual(["ConfigMap"])

  act(() => result.current?.includeSecrets?.())
  await tick()
  expect(calls).toEqual(["ConfigMap", "Secret"])
  expect(result.current?.includeSecrets).toBeNull()
})

it("does not read on Refresh and Reconnect while Recent writes is not shown, and reads without Secrets when shown", async () => {
  vi.useFakeTimers()
  const { api, calls } = fakeApi()
  const { result, rerender } = renderHook(
    (given: DetailContext) => useRecentWrites(given),
    { initialProps: context(api, { tab: "writes" }) },
  )
  await tick()
  act(() => result.current?.includeSecrets?.())
  await tick()
  expect(calls).toEqual(["ConfigMap", "Secret"])

  // Refresh while still shown also re-reads the Secrets that were requested.
  calls.length = 0
  act(() => result.current?.refresh())
  await tick()
  expect(calls).toEqual(["ConfigMap", "Secret"])

  calls.length = 0
  rerender(context(api))
  act(() => result.current?.refresh())
  await tick()
  rerender(context(api, { reconnects: 1 }))
  await tick()
  expect(calls).toEqual([])

  rerender(context(api, { tab: "writes", reconnects: 1 }))
  await tick()
  expect(calls).toEqual(["ConfigMap"])
  expect(result.current?.includeSecrets).not.toBeNull()

  // Reconnect while still shown also returns Secrets to before the click.
  act(() => result.current?.includeSecrets?.())
  await tick()
  calls.length = 0
  rerender(context(api, { tab: "writes", reconnects: 2 }))
  await tick()
  expect(calls).toEqual(["ConfigMap"])

  // Returning to the tab after reading finished does not re-read.
  rerender(context(api, { reconnects: 2 }))
  rerender(context(api, { tab: "writes", reconnects: 2 }))
  await tick()
  expect(calls).toEqual(["ConfigMap"])
})

it("does not read the remaining kinds while Recent writes is hidden, and reads the rest on return", async () => {
  vi.useFakeTimers()
  const calls: string[] = []
  const pending: (() => void)[] = []
  const api = {
    readObjects: (_id: string, { kind }: ResourceKind) => {
      calls.push(kind)
      return new Promise((resolve) =>
        pending.push(() => resolve(read(tableOf([])))),
      )
    },
  } as unknown as ClusterApi
  const kinds = Array.from({ length: 8 }, (_, at) => kind(`k${at}s`, `K${at}`))
  const { result, rerender } = renderHook(
    (given: DetailContext) => useRecentWrites(given),
    { initialProps: context(api, { tab: "writes", kinds }) },
  )
  await tick()
  expect(calls).toHaveLength(6)
  rerender(context(api, { kinds }))
  for (const done of pending.splice(0)) done()
  await tick()
  expect(calls).toHaveLength(6)
  rerender(context(api, { tab: "writes", kinds }))
  await tick()
  expect(calls).toHaveLength(8)
  expect(new Set(calls).size).toBe(8)
  expect(result.current).toMatchObject({ done: 6, total: 8, reading: true })
  for (const done of pending.splice(0)) done()
  await tick()
  expect(result.current).toMatchObject({ done: 8, complete: true })
})

it("shows the previous rows in Recent writes during a re-read, and groups unreadable kinds by the same reason", async () => {
  vi.useFakeTimers()
  const written = {
    metadata: {
      managedFields: [{ manager: "m", time: "2020-01-01T00:00:00Z" }],
    },
  }
  const refused: Answer = {
    kind: "refused",
    code: 401,
    error: "Unauthorized",
    retryable: false,
  }
  const { api } = fakeApi({
    ConfigMap: read(tableOf(["a"], written)),
    A: refused,
    B: refused,
  })
  const given = context(api, {
    tab: "writes",
    kinds: [...KINDS, kind("as", "A"), kind("bs", "B")],
    brief: (reason) => reason && `brief ${reason}`,
  })
  const { result } = renderHook(() => useRecentWrites(given))
  await tick()
  act(() => result.current?.setPeriod("all"))
  expect(result.current?.rows.map(({ name }) => name)).toEqual(["a"])
  expect(result.current?.failures).toEqual([
    { reason: "brief Unauthorized", labels: ["As", "Bs"] },
  ])
  act(() => result.current?.refresh())
  expect(result.current?.reading).toBe(true)
  expect(result.current?.rows).toHaveLength(1)
  await tick()
  expect(result.current?.reading).toBe(false)
})

it("does not treat Recent writes as fully read while the list of kinds is unread", async () => {
  vi.useFakeTimers()
  const { api, calls } = fakeApi()
  const { result, rerender } = renderHook(
    (given: DetailContext) => useRecentWrites(given),
    {
      initialProps: context(api, {
        tab: "writes",
        kindList: { unread: true, error: "", failed: [] },
      }),
    },
  )
  await tick()
  expect(result.current).toMatchObject({ reading: true, complete: false })
  rerender(
    context(api, {
      tab: "writes",
      kindList: { unread: true, error: "refused", failed: [] },
    }),
  )
  expect(result.current).toMatchObject({
    reading: false,
    complete: false,
    kindsError: "refused",
  })
  expect(calls).toEqual([])
})

it("sends at most 6 at once even with all total columns shown", async () => {
  vi.useFakeTimers()
  let running = 0
  let most = 0
  const api = {
    listApiResources: async () => [],
    readObjects: async () => {
      running += 1
      most = Math.max(most, running)
      await new Promise((resolve) => setTimeout(resolve, 10))
      running -= 1
      return read(tableOf([]))
    },
  } as unknown as ClusterApi
  const given = columns(api, ["CPU requests", "CPU usage", "Last change"])
  const { result } = renderHook(() => useListColumns(given))
  await tick()
  expect(most).toBeLessThanOrEqual(6)
  expect(result.current.namespaces?.reading.size).toBe(0)
})

it("combines the kinds cut off at the limit into one sentence", async () => {
  vi.useFakeTimers()
  const cut = read({ ...tableOf([]), truncated: true })
  const { api } = fakeApi({ Pod: cut, Job: cut })
  const given = columns(api, ["CPU requests", "Workloads"])
  const { result } = renderHook(() => useListColumns(given))
  await tick()
  expect(result.current.namespaces?.notes).toEqual([
    "Only the first 5,000 of these were read: pods, Jobs. Sums marked + are partial, and counts are Unknown.",
    "(n unset) is the number of containers without that request.",
  ])
})

const terminating = (configMaps: number) => ({
  metadata: { uid: "u1", deletionTimestamp: "2026-01-01T00:00:00Z" },
  status: {
    conditions: [
      {
        type: "NamespaceContentRemaining",
        status: "True",
        message: `Some resources are remaining: configmaps. has ${configMaps} resource instances, secrets. has 1 resource instances`,
      },
    ],
  },
})

it("reads only the kinds the Conditions listed for what remains, and no Secrets until clicked", async () => {
  vi.useFakeTimers()
  const { api, calls } = fakeApi()
  const { result, rerender } = renderHook(
    (given: DetailContext) => useNamespaceRemains(given),
    { initialProps: context(api, { object: terminating(2) }) },
  )
  await tick()
  expect(calls).toEqual(["ConfigMap"])

  // Finalizers can change even when counts do not, so reads every 60 seconds. Secrets are not
  // included.
  await tick(60_000)
  expect(calls).toEqual(["ConfigMap", "ConfigMap"])

  calls.length = 0
  act(() => result.current?.includeSecrets?.())
  await tick()
  expect(calls).toEqual(["Secret"])
  expect(result.current?.includeSecrets).toBeNull()

  // Refresh while shown also re-reads the Secrets already read.
  calls.length = 0
  act(() => result.current?.refresh())
  await tick()
  expect(calls.sort()).toEqual(["ConfigMap", "Secret"])

  // Refresh while not shown returns Secrets to before the click.
  calls.length = 0
  rerender(context(api, { object: terminating(2), live: false }))
  act(() => result.current?.refresh())
  await tick()
  expect(calls).toEqual([])
  rerender(context(api, { object: terminating(2) }))
  await tick()
  expect(calls).toEqual(["ConfigMap"])
  expect(result.current?.includeSecrets).not.toBeNull()
})

it("reads without waiting for the next interval when the kinds listed by the Conditions grow, and not when they shrink", async () => {
  vi.useFakeTimers()
  const { api, calls } = fakeApi()
  const remaining = (...resources: string[]) => ({
    ...terminating(1),
    status: {
      conditions: [
        {
          type: "NamespaceContentRemaining",
          status: "True",
          message: `Some resources are remaining: ${resources.map((name) => `${name} has 1 resource instances`).join(", ")}`,
        },
      ],
    },
  })
  const { result, rerender } = renderHook(
    (given: DetailContext) => useNamespaceRemains(given),
    { initialProps: context(api, { object: remaining("configmaps.") }) },
  )
  await tick()
  expect(calls).toEqual(["ConfigMap"])

  calls.length = 0
  rerender(
    context(api, {
      object: remaining("configmaps.", "leases.coordination.k8s.io"),
    }),
  )
  // Shown results are kept during a re-read.
  expect(result.current?.kinds[0].result).not.toBeNull()
  await tick()
  expect(calls.sort()).toEqual(["ConfigMap", "Lease"])
  expect(result.current?.kinds.every(({ result }) => result)).toBe(true)

  calls.length = 0
  rerender(context(api, { object: remaining("leases.coordination.k8s.io") }))
  await tick()
  expect(calls).toEqual([])
})

it("uses the oldest time among the shown results as the time of what remains", async () => {
  vi.useFakeTimers()
  const { api } = fakeApi({
    ConfigMap: { kind: "read", readAt: 50, table: tableOf(["a"]) },
    Secret: { kind: "read", readAt: 20, table: tableOf(["b"]) },
  })
  const given = context(api, { object: terminating(1) })
  const { result } = renderHook(() => useNamespaceRemains(given))
  await tick()
  expect(result.current?.readAt).toBe(50)
  act(() => result.current?.includeSecrets?.())
  await tick()
  expect(result.current?.readAt).toBe(20)
})

it("shows no section for a Namespace not being deleted", () => {
  const { api } = fakeApi()
  const given = context(api, { object: { metadata: { uid: "u1" } } })
  const { result } = renderHook(() => useNamespaceRemains(given))
  expect(result.current).toBeNull()
})
