import { act, cleanup, renderHook, waitFor } from "@testing-library/react"
import { useMemo, useState } from "react"
import { afterEach, expect, it, vi } from "vitest"
import { SEARCH_REFRESH_MS } from "@/adapter/in/hooks/useAutoRefresh"
import {
  NAMESPACE_CHECK_DELAY_MS,
  useResourceSearch,
} from "@/adapter/in/hooks/useResourceSearch"
import { type NamespaceScope, singleNamespace } from "@/domain/namespace-scope"
import { RefusedError } from "@/domain/refused"
import {
  APPLICATION_KIND,
  ARGO_CD_KINDS,
  NAMESPACE_KIND,
  POD_KIND,
  RESOURCE_KINDS,
  type ResourceKind,
  type ResourceTable,
  type SearchGroup,
} from "@/domain/resource"
import type { ClusterApi } from "@/port/cluster-api"

afterEach(() => {
  cleanup()
  vi.useRealTimers()
})

const tableOf = (kind: ResourceKind): ResourceTable => ({
  columns: ["Name"],
  rows: ["web", "db"].map((name) => ({
    key: `${kind.plural}-${name}`,
    name: `${name}-${kind.plural}`,
    namespace: null,
    cells: [`${name}-${kind.plural}`],
  })),
  truncated: false,
})

const kindOf = (name: string) => {
  const found = RESOURCE_KINDS.find((kind) => kind.kind === name)
  if (!found) throw new Error(`unknown kind: ${name}`)
  return found
}

type SearchApi = Pick<ClusterApi, "listResources"> &
  Partial<Pick<ClusterApi, "listNamespaces">>

// A fake port that does not define listNamespaces returns the Namespace list read through
// listResources (if listResources rejects, it rejects too, as when there is no response).
const withNamespaces = (
  api: SearchApi,
): Pick<ClusterApi, "listResources" | "listNamespaces"> => ({
  listResources: (...args) => api.listResources(...args),
  listNamespaces:
    api.listNamespaces ??
    (async (connectionId) => {
      const listed = await api.listResources(connectionId, NAMESPACE_KIND)
      return {
        kind: "listed",
        names: listed.rows.map((row) => row.name),
        truncated: listed.truncated,
      }
    }),
})

// Calls it with a stand-in for the list hook. At first Pods are being viewed, and selecting a kind
// switches to that kind's list. listNamespace is the namespace the stand-in holds (the namespace
// that narrows the list).
function renderSearch(
  api: SearchApi,
  kinds?: readonly ResourceKind[],
  initialNamespace?: string | null,
) {
  // Kinds passed to selectKind.
  const selected: string[] = []
  const searchApi = withNamespaces(api)
  const rendered = renderHook(() => {
    const [kind, setKind] = useState(POD_KIND)
    const [scope, setScope] = useState<NamespaceScope>(
      initialNamespace ? [initialNamespace] : [],
    )
    const table = useMemo(() => tableOf(kind), [kind])
    const search = useResourceSearch(
      searchApi,
      "c1",
      {
        kind,
        table,
        scope,
        selectKind: (next, nextScope) => {
          selected.push(next.kind)
          setKind(next)
          if (nextScope !== undefined) setScope(nextScope)
        },
        setScope,
      },
      true,
      kinds,
      initialNamespace,
    )
    return {
      ...search,
      kind,
      current: table,
      listNamespace: singleNamespace(scope),
    }
  })
  return { ...rendered, selected }
}

// Fake port that records the kinds called.
function fakeApi() {
  const calls: string[] = []
  const api: Pick<ClusterApi, "listResources"> = {
    listResources: async (_connectionId, kind) => {
      calls.push(kind.plural)
      return tableOf(kind)
    },
  }
  return { api, calls }
}

// Reorders results grouped by kind into one by one.
const hitsOf = (search: { groups: SearchGroup[] }) =>
  search.groups.flatMap((group) =>
    group.table.rows.map((row) => ({ kind: group.kind, row })),
  )

it("has the viewed kind in by default, and reads no all-kinds lists while filtering within that kind", async () => {
  const { api, calls } = fakeApi()
  const { result } = renderSearch(api)

  expect(result.current.text).toBe("kind=Pod ")
  expect(result.current.isDefault).toBe(true)
  expect(result.current.searchingAll).toBe(false)
  // While only the kind is specified, it is the passed list itself. It is not treated as narrowed.
  expect(result.current.table).toBe(result.current.current)
  expect(result.current.totalCount).toBeNull()

  act(() => result.current.setText("kind=Pod web"))

  expect(result.current.isDefault).toBe(false)
  expect(result.current.searchingAll).toBe(false)
  expect(result.current.table?.rows.map((row) => row.name)).toEqual([
    "web-pods",
  ])
  expect(result.current.totalCount).toBe(2)
  expect(hitsOf(result.current)).toEqual([])
  expect(calls).toEqual([])
})

it("applies a leading kind= to an OR written after it too, and does not filter on a half-typed form", () => {
  const { api, calls } = fakeApi()
  const { result } = renderSearch(api)

  act(() => result.current.setText("kind=Pod web OR nothing"))
  expect(result.current.searchingAll).toBe(false)
  expect(result.current.table?.rows.map((row) => row.name)).toEqual([
    "web-pods",
  ])

  act(() => result.current.setText("kind=Pod NOT"))
  expect(result.current.table).toBe(result.current.current)
  expect(calls).toEqual([])
})

it("switches to that kind's list shortly after typing finishes when the query decides another kind, not while the value is being typed", () => {
  vi.useFakeTimers()
  const { api, calls } = fakeApi()
  const { result, selected } = renderSearch(api)

  // While the kind= value is being rewritten. Until the kind is decided, keeps showing the current
  // list unfiltered.
  act(() => result.current.setText("kind=Dep web"))
  expect(result.current.searchingAll).toBe(false)
  expect(result.current.kind).toBe(POD_KIND)
  expect(result.current.table).toBe(result.current.current)
  expect(selected).toEqual([])

  // Can also be written as the display name (Deployments) or plural (deployments). While waiting,
  // keeps showing the previous kind's list unfiltered (filtering the previous kind by the new
  // condition matches nothing).
  act(() => result.current.setText("kind=deployments web"))
  expect(selected).toEqual([])
  expect(result.current.table).toBe(result.current.current)
  expect(result.current.totalCount).toBeNull()
  act(() => vi.advanceTimersByTime(NAMESPACE_CHECK_DELAY_MS))
  expect(selected).toEqual(["Deployment"])
  expect(result.current.searchingAll).toBe(false)
  expect(result.current.table?.rows.map((row) => row.name)).toEqual([
    "web-deployments",
  ])
  // Not searched across all kinds.
  expect(calls).toEqual([])
})

it("reads all kinds only once when the kind is removed, not on every input", async () => {
  const { api, calls } = fakeApi()
  const { result } = renderSearch(api)

  // While nothing is written, does not read and keeps showing the list being viewed.
  act(() => result.current.setText(""))
  expect(result.current.searchingAll).toBe(false)
  expect(result.current.table).toBe(result.current.current)
  expect(calls).toEqual([])

  act(() => result.current.setText("web"))
  expect(result.current.searchingAll).toBe(true)
  await waitFor(() => expect(result.current.loading).toBe(false))
  const kinds = calls.length
  expect(kinds).toBeGreaterThan(10)
  expect(calls).not.toContain("events")
  expect(result.current.hitCount).toBe(kinds)

  act(() => result.current.setText("web-pods"))
  expect(hitsOf(result.current).map((hit) => hit.row.name)).toEqual([
    "web-pods",
  ])
  expect(hitsOf(result.current)[0].kind.kind).toBe("Pod")
  expect(calls).toHaveLength(kinds)
})

it("searches all kinds for a query that does not decide on one kind", async () => {
  const { api } = fakeApi()
  const { result, selected } = renderSearch(api)

  act(() => result.current.setText("kind=Pod OR kind=Service"))
  expect(result.current.searchingAll).toBe(true)
  await waitFor(() => expect(result.current.loading).toBe(false))

  expect(result.current.groups.map((group) => group.kind.kind)).toEqual([
    "Pod",
    "Service",
  ])
  expect(selected).toEqual([])
})

it("shows results of readable kinds even when some cannot be read, and reports the unreadable ones", async () => {
  const api: Pick<ClusterApi, "listResources"> = {
    listResources: async (_connectionId, kind) => {
      if (kind.plural === "secrets") throw "forbidden"
      return tableOf(kind)
    },
  }
  const { result } = renderSearch(api)

  act(() => result.current.setText("db"))
  await waitFor(() => expect(result.current.loading).toBe(false))

  // Also holds the reason it could not be read.
  expect(result.current.failed).toEqual([
    { kind: "Secrets", reason: "forbidden", refused: false },
  ])
  expect(hitsOf(result.current).some((hit) => hit.kind.kind === "Pod")).toBe(
    true,
  )
  expect(hitsOf(result.current).some((hit) => hit.kind.kind === "Secret")).toBe(
    false,
  )
})

it("puts every found row of an all-kinds search into groups, matching hitCount", async () => {
  // 400 rows of Pods and 300 of Services. 0 rows for other kinds.
  const rowsOf = (kind: ResourceKind, count: number): ResourceTable => ({
    columns: ["Name"],
    rows: Array.from({ length: count }, (_, at) => ({
      key: `${kind.plural}-${at}`,
      name: `web-${at}`,
      namespace: null,
      cells: [`web-${at}`],
    })),
    truncated: false,
  })
  const api: Pick<ClusterApi, "listResources"> = {
    listResources: async (_connectionId, kind) => {
      if (kind.plural === "pods") return rowsOf(kind, 400)
      if (kind.plural === "services") return rowsOf(kind, 300)
      return rowsOf(kind, 0)
    },
  }
  const { result } = renderSearch(api)

  act(() => result.current.setText("web"))
  await waitFor(() => expect(result.current.loading).toBe(false))

  expect(
    result.current.groups.map((group) => [
      group.kind.kind,
      group.table.rows.length,
    ]),
  ).toEqual([
    ["Pod", 400],
    ["Service", 300],
  ])
  expect(result.current.hitCount).toBe(700)
})

it("reads with the namespace's URL when showing a namespace's resources, adding no filter to the all-namespaces URL", async () => {
  // Recorded in a form close to the request path (namespace/kind?filter).
  const calls: string[] = []
  const api: Pick<ClusterApi, "listResources"> = {
    listResources: async (
      _connectionId,
      kind,
      fieldSelector,
      _labelSelector,
      namespace,
    ) => {
      calls.push(
        `${namespace ? `${namespace}/` : ""}${kind.plural}?${fieldSelector ?? ""}`,
      )
      return {
        columns: ["Namespace", "Name"],
        rows: [
          {
            key: kind.plural,
            name: kind.plural,
            namespace: "shop",
            cells: ["shop", kind.plural],
          },
        ],
        // Only Pods exceed the limit.
        truncated: kind.plural === "pods",
      }
    },
  }
  const { result } = renderSearch(api)

  act(() => result.current.showNamespace("shop"))
  await waitFor(() => expect(result.current.loading).toBe(false))

  expect(result.current.text).toBe("namespace=shop")
  expect(result.current.searchingAll).toBe(true)
  // Reads only namespaced kinds, with that namespace's URL. Kinds like Node are not read.
  expect(calls).toContain("shop/pods?")
  expect(calls).toContain("shop/deployments?")
  expect(calls.some((call) => call.includes("nodes"))).toBe(false)
  expect(calls.every((call) => /^shop\/[a-z]+\?$/.test(call))).toBe(true)
  expect(result.current.hitCount).toBe(calls.length)
  // Also holds the searched count.
  expect(result.current.truncated).toEqual([{ kind: "Pods" }])

  // Asking for a re-read reads once more.
  const first = calls.length
  act(() => result.current.refresh())
  await waitFor(() => expect(calls).toHaveLength(first * 2))

  // Does not go to read narrowed by a name not known to exist (mid-typing).
  act(() => result.current.setText("namespace=sho"))
  await waitFor(() => expect(result.current.loading).toBe(false))
  expect(calls.some((call) => call.startsWith("sho/"))).toBe(false)
  expect(calls.some((call) => call === "nodes?")).toBe(true)

  // Stopping returns to the default state.
  act(() => result.current.reset())
  expect(result.current.text).toBe("kind=Pod ")
  expect(result.current.isDefault).toBe(true)
  expect(result.current.searchingAll).toBe(false)
})

it("does not leave the read lists' columns in candidates after leaving the all-kinds search", async () => {
  const api: Pick<ClusterApi, "listResources"> = {
    listResources: async (_connectionId, kind) => ({
      ...tableOf(kind),
      columns: ["Name", `Only ${kind.plural}`],
    }),
  }
  const { result } = renderSearch(api)

  act(() => result.current.setText("web"))
  await waitFor(() =>
    expect(result.current.source.columns).toContain("Only services"),
  )
  // Columns found in many kinds come first.
  expect(result.current.source.columns[0]).toBe("Name")

  act(() => result.current.reset())
  await waitFor(() => expect(result.current.source.columns).toEqual(["Name"]))
})

it("rewrites only kind= when a kind is selected on the left, keeping the other conditions", () => {
  const { api } = fakeApi()
  const { result, selected } = renderSearch(api)

  // Selects from the default state.
  act(() => result.current.selectKind(kindOf("Service")))
  expect(result.current.text).toBe("kind=Service ")
  expect(result.current.isDefault).toBe(true)

  // Selects after writing conditions. Keeps the conditions and filters within the selected kind.
  act(() => result.current.setText("kind=Service web"))
  act(() => result.current.selectKind(kindOf("Deployment")))
  expect(result.current.text).toBe("kind=Deployment web")
  expect(result.current.table?.rows.map((row) => row.name)).toEqual([
    "web-deployments",
  ])

  // Selects after showing a namespace's resources (searching across all kinds).
  act(() => result.current.showNamespace("shop"))
  expect(result.current.searchingAll).toBe(true)
  act(() => result.current.selectKind(kindOf("Pod")))
  expect(result.current.text).toBe("kind=Pod namespace=shop")
  expect(result.current.searchingAll).toBe(false)

  // A query that does not limit to one kind conflicts with the selected kind, so it is discarded.
  act(() => result.current.setText("kind=Pod OR kind=Secret"))
  act(() => result.current.selectKind(kindOf("Service")))
  expect(result.current.text).toBe("kind=Service ")

  // Also tells the list when the same kind is selected again (it re-reads).
  act(() => result.current.selectKind(kindOf("Service")))
  expect(selected).toEqual([
    "Service",
    "Deployment",
    "Pod",
    "Service",
    "Service",
  ])
})

it("does not request a switch when the query's kind is the same kind, even as a different value from the viewed one", () => {
  vi.useFakeTimers()
  const searchApi = withNamespaces(fakeApi().api)
  const selectKind = vi.fn()
  // The kind being viewed is a different value with the same group / version / plural as the
  // constant.
  const browsing = { ...POD_KIND }
  const { result } = renderHook(() =>
    useResourceSearch(searchApi, "c1", {
      kind: browsing,
      table: null,
      scope: [],
      selectKind,
      setScope: () => undefined,
    }),
  )

  act(() => result.current.setText("kind=Pod web"))
  act(() => vi.advanceTimersByTime(NAMESPACE_CHECK_DELAY_MS))
  expect(selectKind).not.toHaveBeenCalled()

  act(() => result.current.setText("kind=Service web"))
  act(() => vi.advanceTimersByTime(NAMESPACE_CHECK_DELAY_MS))
  expect(selectKind).toHaveBeenCalledTimes(1)
})

it("can widen to all kinds with the current conditions", async () => {
  const { api } = fakeApi()
  const { result } = renderSearch(api)

  act(() => result.current.setText("kind=Pod web"))
  act(() => result.current.searchAll())

  expect(result.current.text).toBe("web")
  expect(result.current.searchingAll).toBe(true)
  await waitFor(() => expect(result.current.loading).toBe(false))
  expect(hitsOf(result.current).length).toBeGreaterThan(10)
})

it("returns found rows per kind with that kind's columns", async () => {
  const api: Pick<ClusterApi, "listResources"> = {
    listResources: async (_connectionId, kind) =>
      kind === POD_KIND
        ? {
            columns: ["Name", "Status"],
            rows: [
              {
                key: "p",
                name: "web",
                namespace: "shop",
                cells: ["web", "Running"],
              },
            ],
            truncated: false,
          }
        : tableOf(kind),
  }
  const { result } = renderSearch(api)

  act(() => result.current.setText("web NOT kind=Secret"))
  await waitFor(() => expect(result.current.loading).toBe(false))

  const group = (kind: string) =>
    result.current.groups.find((found) => found.kind.kind === kind)
  expect(group("Pod")?.table.columns).toEqual(["Name", "Status"])
  expect(group("Pod")?.table.rows[0].cells).toEqual(["web", "Running"])
  expect(group("Service")?.table.columns).toEqual(["Name"])
  // A kind with nothing found is not shown at all as a group.
  expect(group("Secret")).toBeUndefined()
})

it("re-reads at a fixed interval only while searching all kinds, showing no loading indicator", async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true })
  const tick = () => act(() => vi.advanceTimersByTimeAsync(SEARCH_REFRESH_MS))
  const { api, calls } = fakeApi()
  // Recreating it on every render would keep restarting the all-kinds loading, so it is created
  // only once.
  const searchApi = withNamespaces(api)
  // loading on every render.
  const seen: boolean[] = []
  const { result } = renderHook(() => {
    const search = useResourceSearch(searchApi, "c1", {
      kind: POD_KIND,
      table: null,
      scope: [],
      selectKind: () => undefined,
      setScope: () => undefined,
    })
    seen.push(search.loading)
    return search
  })

  // While filtering within the kind being viewed, does not read as time passes.
  await tick()
  expect(calls).toEqual([])

  act(() => result.current.setText("web"))
  await waitFor(() => expect(result.current.loading).toBe(false))
  const kinds = calls.length

  seen.length = 0
  await tick()
  await waitFor(() => expect(calls).toHaveLength(kinds * 2))
  expect(seen).not.toContain(true)

  // Even after background re-reads, shows loading when re-reading with changed conditions.
  act(() => result.current.showNamespace("shop"))
  expect(result.current.loading).toBe(true)
})

it("keeps the previously read rows and reports kinds unreadable on a background re-read", async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true })
  let failing = false
  const api: Pick<ClusterApi, "listResources"> = {
    listResources: async (_connectionId, kind) => {
      if (failing && kind.plural === "secrets") throw "timeout"
      return tableOf(kind)
    },
  }
  const { result } = renderSearch(api)
  const secrets = () =>
    hitsOf(result.current).filter((hit) => hit.kind.kind === "Secret")

  act(() => result.current.setText("web"))
  await waitFor(() => expect(result.current.loading).toBe(false))
  expect(secrets()).toHaveLength(1)

  const firstRead = result.current.readAt
  failing = true
  await act(() => vi.advanceTimersByTimeAsync(SEARCH_REFRESH_MS))
  await waitFor(() =>
    expect(result.current.failed).toEqual([
      {
        kind: "Secrets",
        reason: "timeout",
        refused: false,
        keptFrom: firstRead,
      },
    ]),
  )
  expect(secrets()).toHaveLength(1)
  // Other kinds could be read, so the last read time advances.
  expect(result.current.readAt).toBeGreaterThan(firstRead ?? 0)
})

// The list with Argo CD kinds added, as in the list on the left. Passes the same array across
// re-renders.
const WITH_ARGO_CD = [...RESOURCE_KINDS, ...ARGO_CD_KINDS]

it("can select kind=Application and includes it in the all-kinds search and candidates when the passed kinds include Argo CD", async () => {
  const { api, calls } = fakeApi()
  const { result, selected } = renderSearch(api, WITH_ARGO_CD)

  act(() => result.current.setText("kind=Application "))
  // selected grows first inside the timer and kind changes in the later re-render, so waits for
  // kind, which changes later.
  await waitFor(() => expect(result.current.kind).toBe(APPLICATION_KIND))
  expect(selected).toEqual(["Application"])
  expect(result.current.source.kinds).toBe(WITH_ARGO_CD)

  act(() => result.current.setText("web"))
  await waitFor(() => expect(result.current.loading).toBe(false))
  expect(calls).toContain("applications")
  expect(calls).toContain("applicationsets")
  expect(calls).toContain("appprojects")
  expect(calls).not.toContain("events")
})

it("does not include Argo CD in the default kinds, and reports a finished kind=Application as unknown without switching or searching all kinds", async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true })
  const { api, calls } = fakeApi()
  const { result, selected } = renderSearch(api)

  act(() => result.current.setText("kind=Application "))
  // Does not report until typing stops.
  expect(result.current.unknownKind).toBeNull()
  act(() => vi.advanceTimersByTime(NAMESPACE_CHECK_DELAY_MS))
  expect(result.current.unknownKind).toBe("Application")
  expect(selected).toEqual([])
  expect(result.current.searchingAll).toBe(false)
  expect(calls).toEqual([])

  act(() => result.current.setText("web"))
  expect(result.current.unknownKind).toBeNull()
  await waitFor(() => expect(result.current.loading).toBe(false))
  expect(calls).not.toContain("applications")
})

// Fake port that returns names in the Namespace list and records the kinds and filters called. When
// read with metadata.name=, returns only names in exists.
function namespacedApi(
  names: string[],
  truncated: boolean,
  exists: string[] = [],
) {
  const calls: string[] = []
  const api: Pick<ClusterApi, "listResources"> = {
    listResources: async (
      _connectionId,
      kind,
      fieldSelector,
      _labelSelector,
      namespace,
    ) => {
      calls.push(
        `${namespace ? `${namespace}/` : ""}${kind.plural}?${fieldSelector ?? ""}`,
      )
      if (kind.plural !== "namespaces") return tableOf(kind)
      const named = fieldSelector?.replace("metadata.name=", "")
      return {
        columns: ["Name"],
        rows: (named === undefined
          ? names
          : exists.filter((name) => name === named)
        ).map((name) => ({ key: name, name, namespace: null, cells: [name] })),
        truncated: named === undefined && truncated,
      }
    },
  }
  return { api, calls }
}

it("asks to read the list narrowed to a namespace when a kind-specific search is limited to an existing namespace", async () => {
  const { api, calls } = namespacedApi(["shop", "infra"], false)
  const { result } = renderSearch(api)
  act(() => result.current.loadNamespaces())
  // Candidates are shown in name order.
  await waitFor(() =>
    expect(result.current.source.namespaces).toEqual(["infra", "shop"]),
  )

  act(() => result.current.setText("kind=Pod namespace=shop"))
  expect(result.current.listNamespace).toBe("shop")

  // Does not filter by a half-typed name. If the Namespace list is not cut off, does not go to
  // check by name either.
  act(() => result.current.setText("kind=Pod namespace=sho"))
  expect(result.current.listNamespace).toBeNull()
  expect(calls.some((call) => call.includes("metadata.name="))).toBe(false)

  // While searching across all kinds, the list being viewed is not filtered. All kinds' lists are
  // read with that namespace's URL.
  act(() => result.current.setText("namespace=shop"))
  expect(result.current.searchingAll).toBe(true)
  expect(result.current.listNamespace).toBeNull()
  await waitFor(() => expect(calls).toContain("shop/pods?"))
  expect(calls.some((call) => call.includes("metadata.namespace"))).toBe(false)
})

it("reads a name not in a cut-off Namespace list by name to verify it exists before filtering", async () => {
  const { api, calls } = namespacedApi(["default"], true, ["team-z"])
  const { result } = renderSearch(api)
  act(() => result.current.loadNamespaces())
  await waitFor(() =>
    expect(result.current.source.namespaces).toEqual(["default"]),
  )

  // Does not filter by a name that does not exist.
  act(() => result.current.setText("kind=Pod namespace=team-y"))
  await waitFor(() =>
    expect(calls).toContain("namespaces?metadata.name=team-y"),
  )
  expect(result.current.listNamespace).toBeNull()

  act(() => result.current.setText("kind=Pod namespace=team-z"))
  await waitFor(() => expect(result.current.listNamespace).toBe("team-z"))

  // Also reads with that namespace's URL when searching across all kinds.
  act(() => result.current.setText("namespace=team-z"))
  await waitFor(() => expect(calls).toContain("team-z/pods?"))
})

it("reads to verify existence only once after typing finishes when the Namespace list is cut off, keeping verified names across list re-reads", async () => {
  const { api, calls } = namespacedApi(["default"], true, ["team-z"])
  const { result } = renderSearch(api)
  act(() => result.current.loadNamespaces())
  await waitFor(() =>
    expect(result.current.source.namespaces).toEqual(["default"]),
  )
  const checks = () => calls.filter((call) => call.includes("metadata.name="))

  // Does not read with a half-typed name.
  act(() => result.current.setText("kind=Pod namespace=team-"))
  act(() => result.current.setText("kind=Pod namespace=team-z"))
  await waitFor(() => expect(result.current.listNamespace).toBe("team-z"))
  expect(checks()).toEqual(["namespaces?metadata.name=team-z"])

  // Re-entering the search box and re-reading the list neither loses nor re-checks checked names.
  act(() => result.current.loadNamespaces())
  await waitFor(() =>
    expect(calls.filter((call) => call === "namespaces?").length).toBe(2),
  )
  // If it goes to check, it reads after the wait time. Waits until past it.
  await act(
    () =>
      new Promise((resolve) =>
        setTimeout(resolve, NAMESPACE_CHECK_DELAY_MS * 2),
      ),
  )
  expect(result.current.source.namespaces).toEqual(["default", "team-z"])
  expect(result.current.listNamespace).toBe("team-z")
  expect(checks()).toEqual(["namespaces?metadata.name=team-z"])
})

it("does not throw and lists no namespace candidates when the Namespace list cannot be read", async () => {
  let asked = 0
  const api: Pick<ClusterApi, "listResources"> = {
    listResources: async (_connectionId, kind) => {
      if (kind.plural !== "namespaces") return tableOf(kind)
      asked += 1
      throw "forbidden"
    },
  }
  const { result } = renderSearch(api)

  act(() => result.current.loadNamespaces())
  await waitFor(() => expect(asked).toBe(1))
  await act(() => Promise.resolve())
  expect(result.current.source.namespaces).toEqual([])

  // Even after a failed read, re-entering reads again.
  act(() => result.current.loadNamespaces())
  expect(asked).toBe(2)
})

it("does not read again on re-entering while the Namespace list is being read, and re-reads on re-entering after it finishes", async () => {
  const pending: ((table: ResourceTable) => void)[] = []
  const api: Pick<ClusterApi, "listResources"> = {
    listResources: (_connectionId, kind) =>
      kind.plural === "namespaces"
        ? new Promise((resolve) => pending.push(resolve))
        : Promise.resolve(tableOf(kind)),
  }
  const { result } = renderSearch(api)
  const namespaces = (names: string[]): ResourceTable => ({
    columns: ["Name"],
    rows: names.map((name) => ({
      key: name,
      name,
      namespace: null,
      cells: [name],
    })),
    truncated: false,
  })

  act(() => result.current.loadNamespaces())
  act(() => result.current.loadNamespaces())
  expect(pending).toHaveLength(1)

  await act(async () => pending[0](namespaces(["shop"])))
  expect(result.current.source.namespaces).toEqual(["shop"])

  act(() => result.current.loadNamespaces())
  expect(pending).toHaveLength(2)
})

it("does not keep results arriving later when the search is stopped while reading all kinds", async () => {
  const pending: ((table: ResourceTable) => void)[] = []
  const api: Pick<ClusterApi, "listResources"> = {
    listResources: () => new Promise((resolve) => pending.push(resolve)),
  }
  const { result } = renderSearch(api)

  act(() => result.current.setText("web"))
  expect(result.current.loading).toBe(true)
  act(() => result.current.reset())

  // A list cut off at the limit arriving does not appear in the notice of searched counts.
  await act(async () => {
    for (const resolve of pending) {
      resolve({ ...tableOf(POD_KIND), truncated: true })
    }
  })
  expect(result.current.truncated).toEqual([])
  expect(result.current.failed).toEqual([])
  expect(result.current.loading).toBe(false)
})

it("does not repeat loading all kinds when a column name not in the viewed table is typed without a value", async () => {
  const calls: string[] = []
  // Only the Services table has a Status column. The viewed Pods table (tableOf) has only Name.
  const api: Pick<ClusterApi, "listResources"> = {
    listResources: async (_connectionId, kind) => {
      calls.push(kind.plural)
      return kind.plural === "services"
        ? { ...tableOf(kind), columns: ["Name", "Status"] }
        : tableOf(kind)
    },
  }
  const { result } = renderSearch(api)

  act(() => result.current.setText("status:"))
  await waitFor(() => expect(result.current.loading).toBe(false))
  const kinds = calls.length
  await act(() => new Promise((resolve) => setTimeout(resolve, 50)))

  expect(calls).toHaveLength(kinds)
  expect(result.current.searchingAll).toBe(true)
})

it("does not re-read all kinds in a hidden tab, and re-reads in the background right on return", async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true })
  const { api, calls } = fakeApi()
  const searchApi = withNamespaces(api)
  // loading on every render.
  const seen: boolean[] = []
  const { result, rerender } = renderHook(
    ({ active }) => {
      const search = useResourceSearch(
        searchApi,
        "c1",
        {
          kind: POD_KIND,
          table: null,
          scope: [],
          selectKind: () => undefined,
          setScope: () => undefined,
        },
        active,
      )
      seen.push(search.loading)
      return search
    },
    { initialProps: { active: true } },
  )

  act(() => result.current.setText("web"))
  await waitFor(() => expect(result.current.loading).toBe(false))
  const kinds = calls.length

  rerender({ active: false })
  await act(() => vi.advanceTimersByTimeAsync(SEARCH_REFRESH_MS * 2))
  expect(calls).toHaveLength(kinds)

  seen.length = 0
  rerender({ active: true })
  await waitFor(() => expect(calls).toHaveLength(kinds * 2))
  expect(seen).not.toContain(true)
})

it("when the connected context has a namespace, starts with kind=Pod namespace=x and asks to read with that namespace's URL from the start", () => {
  vi.useFakeTimers()
  const { api } = fakeApi()
  const { result } = renderSearch(api, undefined, "team-a")

  // Narrows from the first render. Reading once with the all-namespaces URL would be refused for
  // users with permission only in that namespace.
  expect(result.current.text).toBe("kind=Pod namespace=team-a ")
  expect(result.current.listNamespace).toBe("team-a")
  // Also listed in candidates without checking.
  expect(result.current.source.namespaces).toEqual(["team-a"])
  // It is narrowed, so it is not treated as the default (kind=Pod only).
  expect(result.current.isDefault).toBe(false)

  // Selecting another kind on the same connection keeps namespace=.
  act(() => result.current.selectKind(kindOf("Deployment")))
  expect(result.current.text).toBe("kind=Deployment namespace=team-a ")
  expect(result.current.listNamespace).toBe("team-a")

  // Returning to the default with × removes namespace=, and it does not come back even after
  // waiting.
  act(() => result.current.reset())
  act(() => vi.advanceTimersByTime(NAMESPACE_CHECK_DELAY_MS * 2))
  expect(result.current.text).toBe("kind=Deployment ")
  expect(result.current.listNamespace).toBeNull()
})

it("stays with just kind=Pod as before when the context has no namespace", () => {
  const { api } = fakeApi()
  const { result } = renderSearch(api, undefined, null)
  expect(result.current.text).toBe("kind=Pod ")
  expect(result.current.isDefault).toBe(true)
  expect(result.current.listNamespace).toBeNull()
})

// Fake port that refuses the Namespace list. retryable is the flag Rust decides from the status
// code on whether it may be re-read. If null, rejects with a string as when there is no response.
// For other kinds, records whether it was a namespace URL.
function refusedNamespacesApi(retryable: boolean | null) {
  const calls: string[] = []
  const api: SearchApi = {
    listResources: async (
      _connectionId,
      kind,
      fieldSelector,
      _labelSelector,
      namespace,
    ) => {
      calls.push(
        `${namespace ? `${namespace}/` : ""}${kind.plural}?${fieldSelector ?? ""}`,
      )
      return tableOf(kind)
    },
    listNamespaces: async () => {
      calls.push("namespaces?")
      if (retryable === null) throw "connection refused"
      // Does not rely on the contents of the reason text (such as is forbidden).
      return { kind: "rejected", error: "the cluster said no", retryable }
    },
  }
  return { api, calls }
}

it("trusts the namespace= name and filters shortly after typing finishes when the Namespace list could not be read, without adding it to candidates", async () => {
  vi.useFakeTimers()
  const { api, calls } = refusedNamespacesApi(false)
  const { result } = renderSearch(api, undefined, "team-a")
  act(() => result.current.loadNamespaces())
  await act(async () => {})
  expect(calls).toEqual(["namespaces?"])

  // While typing, stays with the previous filter (does not re-read with the all-namespaces URL).
  act(() => result.current.setText("kind=Pod namespace=team-"))
  expect(result.current.listNamespace).toBe("team-a")
  act(() => vi.advanceTimersByTime(NAMESPACE_CHECK_DELAY_MS - 1))
  act(() => result.current.setText("kind=Pod namespace=team-b"))
  expect(result.current.listNamespace).toBe("team-a")
  act(() => vi.advanceTimersByTime(NAMESPACE_CHECK_DELAY_MS))
  expect(result.current.listNamespace).toBe("team-b")
  // Names that may be mistyped are not listed in candidates.
  expect(result.current.source.namespaces).toEqual(["team-a"])

  // When searching across all kinds too, reads with the trusted name's URL and does not go to check
  // existence by name.
  act(() => result.current.setText("namespace=team-b"))
  await act(async () => {})
  expect(calls).toContain("team-b/pods?")

  // Even if another name is typed while searching across all kinds, stays with the previous
  // namespace until trusted (does not read with the all-namespaces URL).
  act(() => result.current.setText("namespace=team-c"))
  await act(async () => {})
  expect(calls.some((call) => call.startsWith("team-c/"))).toBe(false)
  act(() => vi.advanceTimersByTime(NAMESPACE_CHECK_DELAY_MS))
  await act(async () => {})
  expect(calls).toContain("team-c/pods?")
  expect(calls.some((call) => call.includes("metadata."))).toBe(false)
  expect(
    calls.some((call) => !call.includes("/") && call !== "namespaces?"),
  ).toBe(false)
})

it("does not re-read on re-entering the search box on a connection where the Namespace list was refused unretryably (retryable is false)", async () => {
  const { api, calls } = refusedNamespacesApi(false)
  const { result } = renderSearch(api)

  act(() => result.current.loadNamespaces())
  await waitFor(() => expect(calls).toEqual(["namespaces?"]))
  await act(() => Promise.resolve())
  act(() => result.current.loadNamespaces())
  act(() => result.current.loadNamespaces())
  expect(calls).toEqual(["namespaces?"])
})

it("re-reads the Namespace list on the next entry after a successful reconnect, even after deciding not to re-read", async () => {
  const { api, calls } = refusedNamespacesApi(false)
  const searchApi = withNamespaces(api)
  const { result, rerender } = renderHook(
    ({ reloads }) =>
      useResourceSearch(
        searchApi,
        "c1",
        {
          kind: POD_KIND,
          table: null,
          scope: [],
          selectKind: () => undefined,
          setScope: () => undefined,
        },
        true,
        undefined,
        null,
        reloads,
      ),
    { initialProps: { reloads: 0 } },
  )
  act(() => result.current.loadNamespaces())
  await waitFor(() => expect(calls).toEqual(["namespaces?"]))
  await act(() => Promise.resolve())
  act(() => result.current.loadNamespaces())
  expect(calls).toEqual(["namespaces?"])

  // A connection refused with 401 passes after reconnecting.
  rerender({ reloads: 1 })
  act(() => result.current.loadNamespaces())
  expect(calls).toEqual(["namespaces?", "namespaces?"])
})

it("reads again on the next entry when the Namespace list failed retryably (retryable is true) or got no response", async () => {
  for (const retryable of [true, null]) {
    const { api, calls } = refusedNamespacesApi(retryable)
    const { result, unmount } = renderSearch(api)

    act(() => result.current.loadNamespaces())
    await waitFor(() => expect(calls).toEqual(["namespaces?"]))
    await act(() => Promise.resolve())
    act(() => result.current.loadNamespaces())
    expect(calls, String(retryable)).toEqual(["namespaces?", "namespaces?"])
    unmount()
  }
})

it("does not switch to a kind matched midway while the kind= value keeps being typed, and switches once after typing finishes", () => {
  vi.useFakeTimers()
  const { api } = fakeApi()
  const { result, selected } = renderSearch(api)

  for (const text of [
    "kind=PersistentVolume",
    "kind=PersistentVolumeC",
    "kind=PersistentVolumeClaim web",
  ]) {
    act(() => result.current.setText(text))
    act(() => vi.advanceTimersByTime(NAMESPACE_CHECK_DELAY_MS - 1))
    // While waiting, shows the previous kind's list unfiltered. Does not show "nothing" from
    // filtering the previous kind by the new condition.
    expect(result.current.table).toBe(result.current.current)
    expect(result.current.totalCount).toBeNull()
  }
  expect(selected).toEqual([])

  // The wait time is counted from when the kind= value changed.
  act(() => vi.advanceTimersByTime(1))
  expect(selected).toEqual(["PersistentVolumeClaim"])
  expect(result.current.table?.rows.map((row) => row.name)).toEqual([
    "web-persistentvolumeclaims",
  ])
})

it("is pending until the list catches up with the search text, while waiting for a kind switch or the unknown kind message", () => {
  vi.useFakeTimers()
  const { api } = fakeApi()
  const { result } = renderSearch(api)
  expect(result.current.pending).toBe(false)

  act(() => result.current.setText("kind=Deployment web"))
  expect(result.current.pending).toBe(true)
  act(() => vi.advanceTimersByTime(NAMESPACE_CHECK_DELAY_MS))
  expect(result.current.kind.kind).toBe("Deployment")
  expect(result.current.pending).toBe(false)

  act(() => result.current.setText("kind=Nothing web"))
  expect(result.current.pending).toBe(true)
  act(() => vi.advanceTimersByTime(NAMESPACE_CHECK_DELAY_MS))
  expect(result.current.unknownKind).toBe("Nothing")
  expect(result.current.pending).toBe(false)
})

it("is also pending while the namespace the search text decided has not been passed to the list yet", () => {
  const searchApi = withNamespaces(fakeApi().api)
  const table = tableOf(POD_KIND)
  // The list stand-in does not change even when it receives namespace (keeps the state until the
  // next render after passing it).
  const { result } = renderHook(() =>
    useResourceSearch(
      searchApi,
      "c1",
      {
        kind: POD_KIND,
        table,
        scope: [],
        selectKind: () => undefined,
        setScope: () => undefined,
      },
      true,
      RESOURCE_KINDS,
      "shop",
    ),
  )
  expect(result.current.text).toBe("kind=Pod namespace=shop ")
  expect(result.current.namespacePending).toBe(true)
  expect(result.current.pending).toBe(true)
})

it("shows the message for a non-field x=y only when it can be judged by the viewed kind's columns, and always for connecting words", async () => {
  vi.useFakeTimers()
  const { api } = fakeApi()
  const { result } = renderSearch(api)
  const unknown = {
    type: "unknown-field",
    field: "stauts",
    word: "stauts=Running",
  }
  const lowercase = { type: "lowercase-operator", word: "or" }

  act(() => result.current.setText("kind=Pod stauts=Running"))
  expect(result.current.hints).toEqual([unknown])
  act(() => result.current.setText("kind=Pod name=web"))
  expect(result.current.hints).toEqual([])

  // While switching kinds, does not judge by the previous kind's columns.
  act(() => result.current.setText("kind=Deployment stauts=Running web or db"))
  expect(result.current.hints).toEqual([lowercase])
  act(() => vi.advanceTimersByTime(NAMESPACE_CHECK_DELAY_MS))
  expect(result.current.kind.kind).toBe("Deployment")
  expect(result.current.hints).toEqual([unknown, lowercase])

  // Not shown while searching across all kinds.
  act(() => result.current.setText("stauts=Running web or db"))
  expect(result.current.searchingAll).toBe(true)
  expect(result.current.hints).toEqual([lowercase])
  // Not shown even after all kinds' lists have been read.
  await act(() => vi.advanceTimersByTimeAsync(0))
  expect(result.current.loading).toBe(false)
  expect(result.current.hints).toEqual([lowercase])
})

it("shows no non-field x=y message while there is no table of the viewed kind yet", () => {
  const searchApi = withNamespaces(fakeApi().api)
  const { result } = renderHook(() =>
    useResourceSearch(searchApi, "c1", {
      kind: POD_KIND,
      table: null,
      scope: [],
      selectKind: () => undefined,
      setScope: () => undefined,
    }),
  )
  act(() => result.current.setText("kind=Pod stauts=Running"))
  expect(result.current.hints).toEqual([])
})

it("is also pending while a trailing kind= value has not decided a kind, not for an empty kind= or a decided kind", () => {
  const { api } = fakeApi()
  const { result } = renderSearch(api)

  // Half-typed, mistyped and unknown kinds. There is no trailing space, so the unknown kind message
  // is not shown yet either.
  for (const text of ["kind=Dep", "kind=Deploymnet", "kind=Foo"]) {
    act(() => result.current.setText(text))
    expect(result.current.unknownKind, text).toBeNull()
    expect(result.current.pending, text).toBe(true)
  }
  // kind= with no value shows the list being viewed as is.
  act(() => result.current.setText("kind="))
  expect(result.current.pending).toBe(false)
  act(() => result.current.setText("kind=Pod web"))
  expect(result.current.pending).toBe(false)
})

it("has filtered true only when there are conditions beyond the kind and the namespaces the list was read in", () => {
  vi.useFakeTimers()
  const { api } = fakeApi()
  // The context's namespace (shop) goes into the default search.
  const { result } = renderSearch(api, undefined, "shop")
  expect(result.current.text).toBe("kind=Pod namespace=shop ")
  expect(result.current.totalCount).toBe(2)
  expect(result.current.filtered).toBe(false)

  act(() => result.current.setText("kind=Pod namespace=shop web"))
  expect(result.current.filtered).toBe(true)
  // A name not verified to exist is not narrowed by URL, so reads the count filtered locally.
  act(() => result.current.setText("kind=Pod namespace=other"))
  expect(result.current.filtered).toBe(true)

  // namespace= is not applied to kinds without namespaces.
  act(() => result.current.setText("kind=Node namespace=other"))
  act(() => vi.advanceTimersByTime(NAMESPACE_CHECK_DELAY_MS))
  expect(result.current.kind.kind).toBe("Node")
  expect(result.current.totalCount).toBe(2)
  expect(result.current.filtered).toBe(false)
})

it("is pending until a name not in a cut-off Namespace list is verified, and stops waiting whether it does not exist or cannot be checked", async () => {
  vi.useFakeTimers()
  // The loading that checks by name does not finish until the test answers.
  const checks = new Map<
    string,
    {
      resolve: (table: ResourceTable) => void
      reject: (cause: unknown) => void
    }
  >()
  const api: Pick<ClusterApi, "listResources"> = {
    listResources: (_connectionId, kind, fieldSelector) => {
      if (kind.plural !== "namespaces") return Promise.resolve(tableOf(kind))
      const named = fieldSelector?.replace("metadata.name=", "")
      if (named === undefined) {
        return Promise.resolve({
          columns: ["Name"],
          rows: [
            {
              key: "default",
              name: "default",
              namespace: null,
              cells: ["default"],
            },
          ],
          truncated: true,
        })
      }
      return new Promise((resolve, reject) =>
        checks.set(named, { resolve, reject }),
      )
    },
  }
  const { result } = renderSearch(api)
  act(() => result.current.loadNamespaces())
  await act(() => vi.advanceTimersByTimeAsync(0))
  expect(result.current.source.namespaces).toEqual(["default"])

  act(() => result.current.setText("kind=Pod namespace=late "))
  expect(result.current.pending).toBe(true)
  await act(() => vi.advanceTimersByTimeAsync(NAMESPACE_CHECK_DELAY_MS))
  expect(checks.has("late")).toBe(true)
  expect(result.current.pending).toBe(true)
  await act(async () =>
    checks.get("late")?.resolve({
      columns: ["Name"],
      rows: [{ key: "late", name: "late", namespace: null, cells: ["late"] }],
      truncated: false,
    }),
  )
  expect(result.current.listNamespace).toBe("late")
  expect(result.current.pending).toBe(false)

  // It did not exist.
  act(() => result.current.setText("kind=Pod namespace=ghost "))
  expect(result.current.pending).toBe(true)
  await act(() => vi.advanceTimersByTimeAsync(NAMESPACE_CHECK_DELAY_MS))
  await act(async () =>
    checks
      .get("ghost")
      ?.resolve({ columns: ["Name"], rows: [], truncated: false }),
  )
  expect(result.current.pending).toBe(false)

  // It could not be checked.
  act(() => result.current.setText("kind=Pod namespace=down "))
  await act(() => vi.advanceTimersByTimeAsync(NAMESPACE_CHECK_DELAY_MS))
  expect(result.current.pending).toBe(true)
  await act(async () => checks.get("down")?.reject(new Error("timeout")))
  expect(result.current.pending).toBe(false)
})

// Does not respond to the held kind until release is called.
function heldApi(held: string) {
  const calls: string[] = []
  let release = () => {}
  const waiting = new Promise<void>((resolve) => {
    release = resolve
  })
  const api: SearchApi = {
    listResources: async (_connectionId, kind) => {
      calls.push(kind.plural)
      if (kind.plural === held) await waiting
      return tableOf(kind)
    },
  }
  return { api, calls, release: () => act(async () => release()) }
}

it("returns the number of kinds searched while searching all kinds, and clears it once read", async () => {
  const { api, release } = heldApi("services")
  const { result } = renderSearch(api)
  act(() => result.current.setText("web"))
  const { total } = result.current.progress ?? { total: 0 }
  expect(result.current.progress).toEqual({ done: 0, total })
  await waitFor(() =>
    expect(result.current.progress).toEqual({ done: total - 1, total }),
  )
  expect(result.current.loading).toBe(true)
  await release()
  await waitFor(() => expect(result.current.loading).toBe(false))
  expect(result.current).toMatchObject({ progress: null, stopped: null })
  expect(result.current.stop).toBeUndefined()
})

it("on stopping midway, shows results of finished kinds only without waiting and does not re-read automatically; Refresh searches all again", async () => {
  const { api, calls, release } = heldApi("services")
  const { result } = renderSearch(api)
  act(() => result.current.setText("web"))
  const total = result.current.progress?.total ?? 0
  await waitFor(() => expect(result.current.progress?.done).toBe(total - 1))
  vi.useFakeTimers()
  await act(async () => result.current.stop?.())
  expect(result.current).toMatchObject({
    loading: false,
    progress: null,
    stopped: { done: total - 1, total },
    manual: true,
    failed: [],
  })
  const kinds = result.current.groups.map(({ kind }) => kind.plural)
  expect(kinds).toHaveLength(total - 1)
  expect(kinds).not.toContain("services")

  // Responses arriving later are not mixed into the results.
  await release()
  expect(result.current.groups).toHaveLength(total - 1)
  calls.length = 0
  await act(() => vi.advanceTimersByTimeAsync(SEARCH_REFRESH_MS * 3))
  expect(calls).toEqual([])

  act(() => result.current.refresh())
  await act(() => vi.advanceTimersByTimeAsync(0))
  expect(result.current).toMatchObject({ stopped: null, manual: false })
  expect(result.current.groups).toHaveLength(total)
})

it("does not count a kind read per namespace after a refusal as searched until all its namespaces are read", async () => {
  const sent: string[] = []
  let release = () => {}
  const waiting = new Promise<void>((resolve) => {
    release = resolve
  })
  const { result } = renderSearch({
    listResources: async (_connectionId, kind, ...rest) => {
      const namespace = rest[2]
      if (kind.plural !== "services") return tableOf(kind)
      sent.push(namespace ?? "*")
      if (namespace === undefined) throw new RefusedError(403, "no")
      if (namespace === "b") await waiting
      return tableOf(kind)
    },
    listNamespaces: async () => ({
      kind: "listed",
      names: ["a", "b"],
      truncated: false,
    }),
  })
  act(() => result.current.loadNamespaces())
  await act(async () => {})
  act(() => result.current.setText("web (namespace=a OR namespace=b) "))
  const total = result.current.progress?.total ?? 0
  await waitFor(() => expect(sent).toEqual(["*", "a", "b"]))
  await act(async () => {})
  expect(result.current.progress).toEqual({ done: total - 1, total })
  await act(async () => release())
  await waitFor(() => expect(result.current.loading).toBe(false))
  expect(result.current.failed).toEqual([])
})

it("does not clear results of kinds read before in the same scope even when stopped mid re-read", async () => {
  let hold = false
  const { result } = renderSearch({
    listResources: async (_connectionId, kind) => {
      if (hold) await new Promise(() => {})
      return tableOf(kind)
    },
  })
  act(() => result.current.setText("web"))
  await waitFor(() => expect(result.current.loading).toBe(false))
  const { readAt } = result.current
  const found = result.current.groups.length
  hold = true
  act(() => result.current.refresh())
  await act(async () => result.current.stop?.())
  // There are results for all kinds, so it does not say only some were searched. The time stays as
  // of the earlier read.
  expect(result.current).toMatchObject({
    loading: false,
    stopped: null,
    manual: true,
    readAt,
  })
  expect(result.current.groups).toHaveLength(found)
})

it("does not search again when the list of kinds changes after stopping; Refresh searches the new kinds too", async () => {
  const { api, calls } = heldApi("services")
  const port = withNamespaces(api)
  const current = {
    kind: POD_KIND,
    table: tableOf(POD_KIND),
    scope: [],
    selectKind: () => {},
    setScope: () => {},
  }
  const { result, rerender } = renderHook(
    ({ kinds }: { kinds: readonly ResourceKind[] }) =>
      useResourceSearch(port, "c1", current, true, kinds),
    { initialProps: { kinds: RESOURCE_KINDS } },
  )
  act(() => result.current.setText("web"))
  const total = result.current.progress?.total ?? 0
  await waitFor(() => expect(result.current.progress?.done).toBe(total - 1))
  await act(async () => result.current.stop?.())
  calls.length = 0
  rerender({ kinds: [...RESOURCE_KINDS, APPLICATION_KIND] })
  await act(async () => {})
  expect(calls).toEqual([])
  expect(result.current.stopped).toEqual({ done: total - 1, total })
  act(() => result.current.refresh())
  await waitFor(() => expect(calls).toContain(APPLICATION_KIND.plural))
})
