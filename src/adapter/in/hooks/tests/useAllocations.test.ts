import { act, cleanup, renderHook, waitFor } from "@testing-library/react"
import { afterEach, expect, it, vi } from "vitest"
import { useAllocationView } from "@/adapter/in/hooks/useAllocationView"
import { useDaemonNodes } from "@/adapter/in/hooks/useDaemonNodes"
import type { DetailContext } from "@/adapter/in/hooks/useDetailSections"
import {
  type ListColumnContext,
  useListColumns,
} from "@/adapter/in/hooks/useListColumns"
import type { ListViewContext } from "@/adapter/in/hooks/useListViews"
import { useNodeAllocation } from "@/adapter/in/hooks/useNodeAllocation"
import { useNodeComparison } from "@/adapter/in/hooks/useNodeComparison"
import {
  NODE_KIND,
  POD_KIND,
  type ResourceKind,
  type ResourceTable,
} from "@/domain/resource"
import type { ClusterApi, ReadOutcome } from "@/port/cluster-api"

afterEach(() => {
  cleanup()
  vi.useRealTimers()
})

const tableOf = (
  objects: { metadata: { name: string } }[],
  truncated = false,
): ResourceTable => ({
  columns: ["Name", "Age"],
  rows: objects.map((object) => ({
    key: object.metadata.name,
    name: object.metadata.name,
    namespace: null,
    cells: [object.metadata.name, "1d"],
    object,
  })),
  truncated,
})
const NODES = tableOf(
  ["n1", "n2"].map((name) => ({
    metadata: { name },
    status: { allocatable: { cpu: "4", memory: "8Gi", pods: "10" } },
  })),
)
const PODS = tableOf([
  {
    metadata: { name: "a" },
    spec: {
      nodeName: "n1",
      containers: [{ resources: { requests: { cpu: "1" } } }],
    },
  } as never,
])
const USAGE = tableOf([
  { metadata: { name: "n1" }, usage: { cpu: "2" } } as never,
])

type Answer = ReadOutcome<{ table: ResourceTable }>
const read = (table: ResourceTable): Answer => ({
  kind: "read",
  readAt: 1,
  table,
})
const forbidden: Answer = {
  kind: "refused",
  code: 403,
  error: "pods is forbidden",
  retryable: false,
}

function fakeApi(answers: Record<string, Answer> = {}, metrics = true) {
  const calls: string[] = []
  const all: Record<string, Answer> = {
    Node: read(NODES),
    Pod: read(PODS),
    NodeMetrics: read(USAGE),
    ...answers,
  }
  const api = {
    listApiResources: async () => {
      calls.push("api")
      return metrics ? [] : null
    },
    readObjects: async (
      _id: string,
      { kind }: ResourceKind,
      options: { fieldSelector?: string },
    ) => {
      calls.push([kind, options.fieldSelector].filter(Boolean).join(" "))
      return all[kind]
    },
    readObject: async (_id: string, { name }: { name: string }) => {
      calls.push(`usage of ${name}`)
      return { kind: "read", readAt: 1, object: { usage: { cpu: "2" } } }
    },
    podMetrics: async () => {
      calls.push("pod usage")
      return { pods: [], usageError: null, retryable: true }
    },
  } as unknown as ClusterApi
  return { api, calls }
}

const columns = (
  api: ClusterApi,
  change: Partial<ListColumnContext> = {},
): ListColumnContext => ({
  api,
  connectionId: "c1",
  kind: NODE_KIND,
  scope: [],
  table: NODES,
  saved: undefined,
  live: true,
  reloads: 0,
  now: 0,
  readAt: 0,
  brief: (reason) => reason,
  ...change,
})
const HOLDING = "Pod status.phase!=Succeeded,status.phase!=Failed"
const once = ["Node", HOLDING, "NodeMetrics", "api"]

it("Node columns read excluding finished Pods, re-read every 60s, and check for the usage API only once", async () => {
  vi.useFakeTimers()
  const { api, calls } = fakeApi()
  const given = columns(api)
  const { result } = renderHook(() => useListColumns(given))
  await act(() => vi.advanceTimersByTimeAsync(100))
  expect([...calls].sort()).toEqual([...once].sort())
  expect(
    result.current.nodes?.allocations?.[0].held?.requested.get("cpu"),
  ).toBe(1000)
  expect(result.current.nodes?.usages.get("n1")?.get("cpu")).toBe(2000)
  calls.length = 0
  await act(() => vi.advanceTimersByTimeAsync(59_000))
  expect(calls).toEqual([])
  await act(() => vi.advanceTimersByTimeAsync(2_000))
  expect([...calls].sort()).toEqual(["Node", "NodeMetrics", HOLDING].sort())
})

it("not read while Node columns are hidden, the table is not shown or for other kinds; read at once on restore", async () => {
  const { api, calls } = fakeApi()
  const { rerender, result } = renderHook(
    (props: ListColumnContext) => useListColumns(props),
    { initialProps: columns(api, { saved: ["Name", "Age"] }) },
  )
  rerender(columns(api, { live: false }))
  rerender(columns(api, { kind: POD_KIND }))
  expect(result.current.nodes).toBeNull()
  await act(async () => {})
  expect(calls).toEqual([])
  rerender(columns(api, { saved: ["Name", "Memory"] }))
  await waitFor(() => expect(result.current.nodes?.allocations).toBeTruthy())
  // If none of the saved columns is in the table, it falls back to the default columns, so it is
  // read
  expect(result.current.nodes?.columns).toEqual(["Memory"])
})

it("when Pods are rejected, reports the reason, leaves requests undetermined, and re-reads skip only the Pod read", async () => {
  vi.useFakeTimers()
  const { api, calls } = fakeApi({ Pod: forbidden })
  const given = columns(api)
  const { result } = renderHook(() => useListColumns(given))
  await act(() => vi.advanceTimersByTimeAsync(100))
  expect(result.current.nodes?.allocations?.[0].held).toBeNull()
  expect(result.current.nodes?.notes).toEqual([
    "Requests and free amounts are not shown, because pods could not be read: pods is forbidden",
  ])
  calls.length = 0
  await act(() => vi.advanceTimersByTimeAsync(61_000))
  expect([...calls].sort()).toEqual(["Node", "NodeMetrics"])
  calls.length = 0
  // Refresh sends again
  await act(async () => result.current.nodes?.refresh())
  expect(calls).toContain(HOLDING)
})

it("reports separate reasons for Pods cut off at the limit and for a missing metrics-server", async () => {
  const { api } = fakeApi({ Pod: read({ ...PODS, truncated: true }) }, false)
  const given = columns(api)
  const { result } = renderHook(() => useListColumns(given))
  await waitFor(() => expect(result.current.nodes?.notes).toHaveLength(1))
  expect(result.current.nodes?.notes[0]).toContain("only the first 5,000 pods")
  // A button for following up on the reason is attached, so it is returned separately from other
  // notices
  expect(result.current.nodes?.usageNote).toContain(
    "the cluster does not serve metrics.k8s.io/v1beta1",
  )
})

const viewContext = (
  api: ClusterApi,
  change: Partial<ListViewContext> = {},
): ListViewContext => ({
  api,
  connectionId: "c1",
  kind: NODE_KIND,
  kinds: [NODE_KIND, POD_KIND],
  kindList: { unread: false, error: "", failed: [] },
  table: null,
  namespace: null,
  scope: [],
  filter: (table) => table,
  live: true,
  reconnects: 0,
  isShown: () => true,
  openDetail: () => {},
  brief: (reason) => reason,
  ...change,
})

it("Allocation is read only while selected and filters Nodes by the list search", async () => {
  const { api, calls } = fakeApi()
  const { rerender, result } = renderHook(
    (props: ListViewContext) => useAllocationView(props),
    { initialProps: viewContext(api, { isShown: () => false }) },
  )
  expect(result.current?.label).toBe("Allocation")
  expect(calls).toEqual([])
  const filter = (table: ResourceTable) => ({
    ...table,
    rows: table.rows.filter(({ name }) => name === "n2"),
  })
  rerender(viewContext(api, { filter }))
  await waitFor(() =>
    expect(result.current?.nodes?.map(({ name }) => name)).toEqual(["n2"]),
  )
  expect(result.current?.total).toBe(2)
  rerender(viewContext(api, { kind: POD_KIND }))
  expect(result.current).toBeNull()
})

const detail = (
  api: ClusterApi,
  change: Partial<DetailContext> = {},
): DetailContext =>
  ({
    api,
    connectionId: "c1",
    target: { kind: NODE_KIND, namespace: null, name: "n1" },
    object: NODES.rows[0].object,
    podTable: PODS,
    live: true,
    lost: false,
    tab: "overview",
    visible: true,
    reconnects: 0,
    isOpen: () => true,
    brief: (reason: string) => reason,
    openTab: () => {},
    ...change,
  }) as unknown as DetailContext

it("Node detail reads no extra Pods, and per-Pod usage is read only on the Pods tab", async () => {
  const { api, calls } = fakeApi()
  const { rerender, result } = renderHook(
    (props: DetailContext) => useNodeAllocation(props),
    { initialProps: detail(api) },
  )
  await waitFor(() => expect(result.current?.usage?.get("cpu")).toBe(2000))
  expect(result.current?.allocation.held?.requested.get("cpu")).toBe(1000)
  expect(calls).toEqual(["api", "usage of n1"])
  rerender(detail(api, { live: false, tab: "pods" }))
  await waitFor(() => expect(calls).toContain("pod usage"))
  expect(calls).not.toContain("Pod")
})

it("Node usage is not read until the object arrives and is re-read while not yet measured (404)", async () => {
  vi.useFakeTimers()
  const { api, calls } = fakeApi()
  const measured = api.readObject
  api.readObject = async () => {
    calls.push("not measured")
    return {
      kind: "refused",
      code: 404,
      error: "not found",
      retryable: false,
    }
  }
  const { rerender, result } = renderHook(
    (props: DetailContext) => useNodeAllocation(props),
    { initialProps: detail(api, { object: null }) },
  )
  await act(() => vi.advanceTimersByTimeAsync(100))
  expect(calls).toEqual([])
  rerender(detail(api))
  await act(() => vi.advanceTimersByTimeAsync(100))
  expect(calls).toEqual(["api", "not measured"])
  expect(result.current?.usageError).toBe("not found")
  api.readObject = measured
  await act(() => vi.advanceTimersByTimeAsync(16_000))
  expect(calls).toEqual(["api", "not measured", "api", "usage of n1"])
  expect(result.current?.usage?.get("cpu")).toBe(2000)
  expect(result.current?.usageError).toBe("")
})

const PENDING = {
  metadata: { uid: "p1" },
  spec: { containers: [{ resources: { requests: { cpu: "8" } } }] },
  status: { conditions: [{ type: "PodScheduled", status: "False" }] },
}
const pendingPod = (api: ClusterApi) =>
  detail(api, {
    target: { kind: POD_KIND, namespace: "shop", name: "a" },
    object: PENDING,
  })

it("Compare with nodes is not read on open, only when pressed", async () => {
  const { api, calls } = fakeApi()
  const given = pendingPod(api)
  const { result } = renderHook(() => useNodeComparison(given))
  await act(async () => {})
  expect(calls).toEqual([])
  expect(result.current?.refresh).toBeUndefined()
  act(() => result.current?.compare())
  await waitFor(() =>
    expect(result.current?.nodes?.map(({ unmet }) => unmet)).toEqual([
      ["CPU: needs 8, free 3"],
      ["CPU: needs 8, free 4"],
    ]),
  )
  expect(calls).toEqual(["Node", HOLDING])
  expect(result.current?.refresh).toBeTypeOf("function")
})

it("does not show Compare with nodes for a placed Pod", () => {
  const { api } = fakeApi()
  const given = {
    ...pendingPod(api),
    object: { ...PENDING, spec: { nodeName: "n1" } },
  }
  const { result } = renderHook(() => useNodeComparison(given))
  expect(result.current).toBeNull()
})

it("DaemonSet Nodes reads Nodes only while the section is open and does not decide absence without Pods", async () => {
  const { api, calls } = fakeApi()
  const daemonSet = {
    apiVersion: "apps/v1",
    kind: "DaemonSet",
    metadata: { uid: "d1" },
    spec: { template: { spec: {} } },
  }
  const given = (open: boolean) =>
    detail(api, { object: daemonSet, podTable: null, isOpen: () => open })
  const { rerender, result } = renderHook(
    ({ open }) => useDaemonNodes(given(open), null),
    { initialProps: { open: false } },
  )
  await act(async () => {})
  expect(calls).toEqual([])
  rerender({ open: true })
  await waitFor(() =>
    expect(result.current?.nodes?.map(({ state }) => state)).toEqual([
      "unknown",
      "unknown",
    ]),
  )
  expect(calls).toEqual(["Node"])
})
