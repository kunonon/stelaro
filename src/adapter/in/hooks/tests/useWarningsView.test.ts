import { act, cleanup, renderHook, waitFor } from "@testing-library/react"
import { afterEach, expect, it } from "vitest"
import type { ListViewContext } from "@/adapter/in/hooks/useListViews"
import { useWarningsView } from "@/adapter/in/hooks/useWarningsView"
import {
  EVENT_KIND,
  POD_KIND,
  type ResourceKind,
  type ResourceTable,
} from "@/domain/resource"
import type { ClusterApi } from "@/port/cluster-api"

afterEach(cleanup)

const warnings = {
  columns: ["Reason"],
  rows: [
    {
      key: "1",
      name: "web-a.1",
      namespace: "shop",
      cells: ["BackOff"],
      object: {
        reason: "BackOff",
        involvedObject: {
          apiVersion: "v1",
          kind: "Pod",
          namespace: "shop",
          name: "web-a",
          uid: "a",
        },
      },
    },
  ],
  truncated: false,
}

function fakeApi() {
  const calls: string[] = []
  const api = {
    readObjects: async (
      _id: string,
      kind: ResourceKind,
      options: { namespace?: string; fieldSelector?: string },
    ) => {
      calls.push(
        `${kind.plural} ${options.namespace ?? "*"} ${options.fieldSelector ?? ""}`.trim(),
      )
      return kind.kind === "Event"
        ? { kind: "read", readAt: 1, table: warnings }
        : {
            kind: "refused",
            code: 403,
            error: "pods is forbidden",
            retryable: false,
          }
    },
  } as unknown as ClusterApi
  return { api, calls }
}

const context = (api: ClusterApi, kind: ResourceKind): ListViewContext => ({
  api,
  connectionId: "c1",
  kind,
  kinds: [],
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
})

it("is not shown and does not read for kinds other than Events", () => {
  const { api, calls } = fakeApi()
  const given = context(api, POD_KIND)
  const { result } = renderHook(() => useWarningsView(given))
  expect(result.current).toBeNull()
  expect(calls).toEqual([])
})

it("does not read Pods until a row is opened, and shows why no names can be added when unreadable", async () => {
  const { api, calls } = fakeApi()
  const given = context(api, EVENT_KIND)
  const { result } = renderHook(() => useWarningsView(given))
  await waitFor(() => expect(result.current?.groups).toHaveLength(1))
  expect(calls).toEqual(["events * type=Warning"])

  act(() => result.current?.onDetail())
  await waitFor(() =>
    expect(result.current?.namesNotes).toEqual([
      "Workload names are not shown: pods is forbidden",
    ]),
  )
  // If the Pod Warnings are in only one namespace, read within it.
  expect(calls[1]).toBe("pods shop")
  expect(result.current?.groups).toHaveLength(1)
})

const row = (name: string, namespace: string, object: object) => ({
  key: `${namespace}/${name}`,
  name,
  namespace,
  cells: [name],
  object,
})
const warning = (name: string, namespace: string) =>
  row(name, namespace, {
    reason: "BackOff",
    involvedObject: {
      apiVersion: "v1",
      kind: "Pod",
      namespace,
      name,
      uid: name,
    },
  })
const pod = (name: string, namespace: string) =>
  row(name, namespace, {
    metadata: {
      uid: name,
      name,
      ownerReferences: [
        {
          apiVersion: "apps/v1",
          kind: "ReplicaSet",
          name: "web-7c9f",
          uid: "rs",
          controller: true,
        },
      ],
    },
  })

it("reads owners once when Refresh adds Pod Warnings in another namespace, and reports a cut-off ReplicaSet list", async () => {
  let readAt = 0
  const events = [warning("web-a", "shop")]
  const calls: string[] = []
  const api = {
    readObjects: async (
      _id: string,
      kind: ResourceKind,
      { namespace }: { namespace?: string },
    ) => {
      calls.push(`${kind.plural} ${namespace ?? "*"}`)
      const pods = [pod("web-a", "shop"), pod("api-a", "bank")]
      const rows =
        kind.kind === "Event"
          ? [...events]
          : kind.kind === "Pod"
            ? pods.filter((row) => !namespace || row.namespace === namespace)
            : []
      readAt += 1
      return {
        kind: "read",
        readAt,
        table: { columns: [], rows, truncated: kind.kind === "ReplicaSet" },
      }
    },
  } as unknown as ClusterApi
  const given = context(api, EVENT_KIND)
  const { result } = renderHook(() => useWarningsView(given))
  await waitFor(() => expect(result.current?.groups).toHaveLength(1))
  act(() => result.current?.onDetail())
  await waitFor(() => expect(result.current?.names?.size).toBe(1))
  expect(result.current?.namesNotes).toEqual([
    "Only the first 5,000 ReplicaSets were read, so some workload names stop at their ReplicaSet.",
  ])

  events.push(warning("api-a", "bank"))
  calls.length = 0
  act(() => result.current?.refresh?.())
  await waitFor(() => expect(result.current?.names?.has("api-a")).toBe(true))
  expect(calls).toEqual(["events *", "pods *", "replicasets *"])
})

it("returns the count before filtering even when filtered by the search condition", async () => {
  const { api } = fakeApi()
  const given = {
    ...context(api, EVENT_KIND),
    filter: (table: ResourceTable) => ({ ...table, rows: [] }),
  }
  const { result } = renderHook(() => useWarningsView(given))
  await waitFor(() => expect(result.current?.groups).toEqual([]))
  expect(result.current?.total).toBe(1)
})

it("reads and merges from each namespace when narrowed to several, and returns the unreadable namespaces", async () => {
  const calls: unknown[] = []
  const api = {
    readObjects: async (
      _id: string,
      _kind: ResourceKind,
      { namespace }: { namespace?: string },
    ) => {
      calls.push(namespace)
      return namespace === "shop"
        ? { kind: "read", readAt: 1, table: warnings }
        : { kind: "refused", code: 403, error: "forbidden", retryable: false }
    },
  } as unknown as ClusterApi
  const given = { ...context(api, EVENT_KIND), scope: ["bank", "shop"] }
  const { result } = renderHook(() => useWarningsView(given))
  await waitFor(() => expect(result.current?.groups).toHaveLength(1))
  expect(calls).toEqual(["bank", "shop"])
  expect(result.current?.gaps).toEqual([
    { namespace: "bank", reason: "forbidden" },
  ])
  expect(result.current?.error).toBe("")
})

it("reads owners per namespace with Warnings when narrowed to several, and reports if some are unreadable", async () => {
  const names = ["bank", "shop", "team"]
  const calls: string[] = []
  const refused = {
    kind: "refused",
    code: 403,
    error: "forbidden",
    retryable: false,
  }
  const api = {
    readObjects: async (
      _id: string,
      kind: ResourceKind,
      { namespace }: { namespace?: string },
    ) => {
      calls.push(`${kind.plural} ${namespace ?? "*"}`)
      // The all-namespaces URL is rejected.
      if (!namespace) return refused
      if (kind.kind === "Pod" && namespace === "shop") return refused
      const name = `web-${namespace}`
      const rows =
        kind.kind === "Event"
          ? namespace === "team"
            ? []
            : [warning(name, namespace)]
          : kind.kind === "Pod"
            ? [pod(name, namespace)]
            : []
      const table = { columns: [], rows, truncated: kind.kind === "Pod" }
      return { kind: "read", readAt: 1, table }
    },
  } as unknown as ClusterApi
  const given = { ...context(api, EVENT_KIND), scope: names }
  const { result } = renderHook(() => useWarningsView(given))
  await waitFor(() => expect(result.current?.groups).toHaveLength(1))
  calls.length = 0
  act(() => result.current?.onDetail())
  await waitFor(() => expect(result.current?.names?.has("web-bank")).toBe(true))
  // Do not read the owners in team, which has no Warnings, or in shop, whose Pods could not be
  // read.
  expect(calls).toEqual(["pods bank", "pods shop", "replicasets bank"])
  expect(result.current?.namesNotes).toEqual([
    "Only the first 5,000 Pods were read in bank, so some workload names are not shown.",
    "Could not read Pods in shop (forbidden), so some workload names are not shown.",
  ])
})

it("treats workload names as still loading until the response arrives", async () => {
  const { api } = fakeApi()
  const read = api.readObjects
  let answer = () => {}
  api.readObjects = async (...args) => {
    if (args[1].kind === "Pod")
      await new Promise<void>((resolve) => {
        answer = resolve
      })
    return read(...args)
  }
  const { result } = renderHook(() => useWarningsView(context(api, EVENT_KIND)))
  await waitFor(() => expect(result.current?.groups).toHaveLength(1))
  expect(result.current?.namesLoading).toBe(false)
  act(() => result.current?.onDetail())
  expect(result.current?.namesLoading).toBe(true)
  await act(async () => answer())
  expect(result.current?.namesLoading).toBe(false)
  expect(result.current?.namesNotes).toHaveLength(1)
})
