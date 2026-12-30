import { act, cleanup, renderHook, waitFor } from "@testing-library/react"
import { afterEach, expect, it, vi } from "vitest"
import { noWatch } from "@/adapter/in/hooks/tests/no-watch"
import { AUTO_REFRESH_MS } from "@/adapter/in/hooks/useAutoRefresh"
import { useResourceList } from "@/adapter/in/hooks/useResourceList"
import type { ResourceKind, ResourceTable } from "@/domain/resource"

afterEach(() => {
  cleanup()
  vi.useRealTimers()
})

const SERVICES: ResourceKind = {
  group: "",
  version: "v1",
  plural: "services",
  kind: "Service",
  namespaced: true,
  label: "Services",
}

const tableOf = (name: string): ResourceTable => ({
  columns: ["Name"],
  rows: [{ key: name, name, namespace: null, cells: [name] }],
  truncated: false,
})

it("reads Pods first, and re-reads when a kind is selected or on refresh", async () => {
  const calls: string[] = []
  const api = {
    watchResources: noWatch,
    listResources: async (connectionId: string, kind: ResourceKind) => {
      calls.push(`${connectionId}:${kind.plural}`)
      return tableOf(kind.plural)
    },
  }
  const { result } = renderHook(() => useResourceList(api, "c1"))

  await waitFor(() => expect(result.current.table).toEqual(tableOf("pods")))

  act(() => result.current.selectKind(SERVICES))
  // Rows of another kind are not shown under the new kind's heading.
  expect(result.current.table).toBeNull()
  await waitFor(() => expect(result.current.table).toEqual(tableOf("services")))

  act(() => result.current.refresh())
  await waitFor(() =>
    expect(calls).toEqual(["c1:pods", "c1:services", "c1:services"]),
  )
  expect(result.current.kind).toEqual(SERVICES)
})

it("does not overwrite the current kind's list with late results of the previous kind", async () => {
  const pending = new Map<string, (table: ResourceTable) => void>()
  const api = {
    watchResources: noWatch,
    listResources: (_connectionId: string, kind: ResourceKind) =>
      new Promise<ResourceTable>((resolve) =>
        pending.set(kind.plural, resolve),
      ),
  }
  const { result } = renderHook(() => useResourceList(api, "c1"))

  act(() => result.current.selectKind(SERVICES))
  await act(async () => pending.get("services")?.(tableOf("services")))
  await act(async () => pending.get("pods")?.(tableOf("pods")))

  expect(result.current.table).toEqual(tableOf("services"))
  expect(result.current.loading).toBe(false)
})

it("puts the reason into error with no list when the first load fails", async () => {
  const api = {
    watchResources: noWatch,
    listResources: async (): Promise<ResourceTable> => {
      throw "pods is forbidden"
    },
  }
  const { result } = renderHook(() => useResourceList(api, "c1"))

  await waitFor(() => expect(result.current.error).toBe("pods is forbidden"))
  expect(result.current.table).toBeNull()
  expect(result.current.loading).toBe(false)
})

it("keeps the shown list when refresh fails, and shows no previous kind's list even on failure when another kind is selected", async () => {
  let fail = false
  const api = {
    watchResources: noWatch,
    listResources: async (_connectionId: string, kind: ResourceKind) => {
      if (fail) throw "connection refused"
      return tableOf(kind.plural)
    },
  }
  const { result } = renderHook(() => useResourceList(api, "c1"))
  await waitFor(() => expect(result.current.table).toEqual(tableOf("pods")))

  fail = true
  act(() => result.current.refresh())
  await waitFor(() => expect(result.current.error).toBe("connection refused"))
  expect(result.current.table).toEqual(tableOf("pods"))
  expect(result.current.loading).toBe(false)

  // Rows of another kind are not kept.
  act(() => result.current.selectKind(SERVICES))
  await waitFor(() => expect(result.current.loading).toBe(false))
  expect(result.current.error).toBe("connection refused")
  expect(result.current.table).toBeNull()
})

// Advances the clock to trigger a background re-read.
const tick = () => act(() => vi.advanceTimersByTimeAsync(AUTO_REFRESH_MS))

it("re-reads at a fixed interval while on screen, showing no loading indicator", async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true })
  let calls = 0
  const api = {
    watchResources: noWatch,
    listResources: async () => tableOf(`pods-${++calls}`),
  }
  // loading on every render.
  const seen: boolean[] = []
  const { result } = renderHook(() => {
    const list = useResourceList(api, "c1")
    seen.push(list.loading)
    return list
  })
  await waitFor(() => expect(result.current.table).toEqual(tableOf("pods-1")))

  seen.length = 0
  await tick()
  await waitFor(() => expect(result.current.table).toEqual(tableOf("pods-2")))
  expect(calls).toBe(2)
  expect(seen).not.toContain(true)

  await tick()
  await waitFor(() => expect(result.current.table).toEqual(tableOf("pods-3")))
})

it("does not schedule the next until loading finishes, so requests do not overlap even with slow responses", async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true })
  const resolves: Array<() => void> = []
  const api = {
    watchResources: noWatch,
    listResources: () =>
      new Promise<ResourceTable>((resolve) =>
        resolves.push(() => resolve(tableOf(`pods-${resolves.length}`))),
      ),
  }
  renderHook(() => useResourceList(api, "c1"))
  await waitFor(() => expect(resolves).toHaveLength(1))

  await act(() => vi.advanceTimersByTimeAsync(AUTO_REFRESH_MS * 3))
  expect(resolves).toHaveLength(1)

  await act(async () => resolves[0]())
  await tick()
  await waitFor(() => expect(resolves).toHaveLength(2))
})

it("does not re-read in a hidden tab, and re-reads right away on return", async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true })
  let calls = 0
  const api = {
    watchResources: noWatch,
    listResources: async () => tableOf(`pods-${++calls}`),
  }
  const { result, rerender } = renderHook(
    ({ active }) => useResourceList(api, "c1", active),
    { initialProps: { active: false } },
  )
  // The first load happens even while hidden.
  await waitFor(() => expect(result.current.table).toEqual(tableOf("pods-1")))

  await tick()
  await tick()
  expect(calls).toBe(1)

  rerender({ active: true })
  await waitFor(() => expect(result.current.table).toEqual(tableOf("pods-2")))
})

it("keeps the list when a background re-read fails, and clears the error once read again", async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true })
  let calls = 0
  const api = {
    watchResources: noWatch,
    listResources: async () => {
      calls += 1
      if (calls === 2) throw "connection refused"
      return tableOf(`pods-${calls}`)
    },
  }
  const { result } = renderHook(() => useResourceList(api, "c1"))
  await waitFor(() => expect(result.current.table).toEqual(tableOf("pods-1")))

  await tick()
  await waitFor(() => expect(result.current.error).toBe("connection refused"))
  expect(result.current.table).toEqual(tableOf("pods-1"))

  await tick()
  await waitFor(() => expect(result.current.table).toEqual(tableOf("pods-3")))
  expect(result.current.error).toBe("")
})

it("with a namespace, reads with that namespace's URL, and on change shows loading in the same update and re-reads; adds no filter to the all-namespaces URL", async () => {
  // Recorded in a form close to the request path (namespace/kind?filter).
  const calls: string[] = []
  const api = {
    watchResources: noWatch,
    listResources: async (
      _connectionId: string,
      kind: ResourceKind,
      fieldSelector?: string,
      labelSelector?: string,
      namespace?: string,
    ) => {
      calls.push(
        `${namespace ? `${namespace}/` : ""}${kind.plural}?${[fieldSelector, labelSelector].filter(Boolean).join("&")}`,
      )
      return tableOf(kind.plural)
    },
  }
  const { result } = renderHook(() => useResourceList(api, "c1", true, []))
  await waitFor(() => expect(result.current.loading).toBe(false))
  // If not narrowed, reads with the all-namespaces URL as before.
  expect(calls).toEqual(["pods?"])
  expect(result.current.scope).toEqual([])

  act(() => result.current.setScope(["team-z"]))
  expect(result.current.scope).toEqual(["team-z"])
  expect(result.current.loading).toBe(true)
  await waitFor(() => expect(result.current.loading).toBe(false))
  expect(calls).toEqual(["pods?", "team-z/pods?"])

  // Passing the same namespace does not re-read.
  act(() => result.current.setScope(["team-z"]))
  expect(result.current.loading).toBe(false)

  // A kind without namespaces does not build a namespace URL and is read with the cluster-wide URL.
  act(() =>
    result.current.selectKind({
      group: "",
      version: "v1",
      plural: "nodes",
      kind: "Node",
      namespaced: false,
      label: "Nodes",
    }),
  )
  await waitFor(() => expect(calls).toHaveLength(3))
  expect(calls[2]).toBe("nodes?")
})

it("uses initialNamespace as the first namespace, and reads only once when kind and namespace change together", async () => {
  const calls: string[] = []
  const api = {
    watchResources: noWatch,
    listResources: async (
      _connectionId: string,
      kind: ResourceKind,
      _fieldSelector?: string,
      _labelSelector?: string,
      namespace?: string,
    ) => {
      calls.push(`${namespace ? `${namespace}/` : ""}${kind.plural}`)
      return tableOf(kind.plural)
    },
  }
  const { result } = renderHook(() => useResourceList(api, "c1", true, ["a"]))
  await waitFor(() => expect(result.current.loading).toBe(false))
  expect(calls).toEqual(["a/pods"])

  act(() => result.current.selectKind(SERVICES, ["b"]))
  expect(result.current.scope).toEqual(["b"])
  await waitFor(() => expect(result.current.loading).toBe(false))
  // Neither reads the new kind in the previous namespace (a/services) nor the previous kind in the
  // new namespace (b/pods).
  expect(calls).toEqual(["a/pods", "b/services"])

  // Omitting namespace keeps it as is.
  act(() => result.current.selectKind({ ...SERVICES }))
  await waitFor(() => expect(calls).toHaveLength(3))
  expect(calls[2]).toBe("b/services")
  expect(result.current.scope).toEqual(["b"])
})

it("does not re-read when the namespace changes while a kind without namespaces is shown", async () => {
  let calls = 0
  const api = {
    watchResources: noWatch,
    listResources: async (_connectionId: string, kind: ResourceKind) => {
      calls += 1
      return tableOf(kind.plural)
    },
  }
  const { result } = renderHook(() => useResourceList(api, "c1", true, []))
  act(() =>
    result.current.selectKind({
      ...SERVICES,
      plural: "nodes",
      namespaced: false,
    }),
  )
  await waitFor(() => expect(result.current.loading).toBe(false))
  const before = calls
  act(() => result.current.setScope(["team-z"]))
  expect(result.current.loading).toBe(false)
  await act(async () => undefined)
  expect(calls).toBe(before)
})
