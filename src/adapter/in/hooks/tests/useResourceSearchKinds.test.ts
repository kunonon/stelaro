import { act, cleanup, renderHook, waitFor } from "@testing-library/react"
import { useMemo, useState } from "react"
import { afterEach, expect, it, vi } from "vitest"
import { READ_CONCURRENCY } from "@/adapter/in/hooks/read-scoped"
import { noWatch } from "@/adapter/in/hooks/tests/no-watch"
import { useResourceList } from "@/adapter/in/hooks/useResourceList"
import {
  NAMESPACE_CHECK_DELAY_MS,
  useResourceSearch,
} from "@/adapter/in/hooks/useResourceSearch"
import type { NamespaceScope } from "@/domain/namespace-scope"
import {
  POD_KIND,
  RESOURCE_KINDS,
  type ResourceKind,
  type ResourceTable,
} from "@/domain/resource"
import type { ClusterApi } from "@/port/cluster-api"

// Verifies kind discovery (D-036), kind= short names and unknown kinds (D-037), and the owner of
// the list's namespace (D-046).

afterEach(() => {
  cleanup()
  vi.useRealTimers()
})

const tableOf = (kind: ResourceKind): ResourceTable => ({
  columns: ["Name"],
  rows: [
    {
      key: kind.plural,
      name: `web-${kind.plural}`,
      namespace: null,
      cells: [`web-${kind.plural}`],
    },
  ],
  truncated: false,
})

const kindOf = (name: string) => {
  const found = RESOURCE_KINDS.find((kind) => kind.kind === name)
  if (!found) throw new Error(`unknown kind: ${name}`)
  return found
}

// CRD found by discovery.
const WIDGET: ResourceKind = {
  group: "example.com",
  version: "v1",
  plural: "widgets",
  kind: "Widget",
  namespaced: true,
  label: "Widget",
  shortNames: ["wd"],
}
// Two kinds in different groups with the same kind name.
const MIDDLEWARE: ResourceKind = {
  group: "traefik.io",
  version: "v1alpha1",
  plural: "middlewares",
  kind: "Middleware",
  namespaced: true,
  label: "Middleware (traefik.io)",
}
const HUB_MIDDLEWARE: ResourceKind = {
  ...MIDDLEWARE,
  group: "hub.traefik.io",
  label: "Middleware (hub.traefik.io)",
}
const DISCOVERED = [...RESOURCE_KINDS, WIDGET, MIDDLEWARE, HUB_MIDDLEWARE]

// Fake port that records the kinds called. The Namespace list is a and b.
function fakeApi() {
  const calls: string[] = []
  const api: Pick<
    ClusterApi,
    "listResources" | "listNamespaces" | "watchResources"
  > = {
    watchResources: noWatch,
    listResources: async (_connectionId, kind, _field, _label, namespace) => {
      calls.push(`${namespace ?? ""}/${kind.plural}`)
      return tableOf(kind)
    },
    listNamespaces: async () => ({
      kind: "listed",
      names: ["a", "b"],
      truncated: false,
    }),
  }
  return { api, calls }
}

// Calls it with a stand-in for the list hook. At first Pods are being viewed.
function renderSearch(
  api: Pick<ClusterApi, "listResources" | "listNamespaces">,
  kinds: readonly ResourceKind[] = DISCOVERED,
) {
  const selected: string[] = []
  const rendered = renderHook(() => {
    const [kind, setKind] = useState(POD_KIND)
    const [scope, setScope] = useState<NamespaceScope>([])
    const table = useMemo(() => tableOf(kind), [kind])
    const search = useResourceSearch(
      api,
      "c1",
      {
        kind,
        table,
        scope,
        selectKind: (next, nextScope) => {
          selected.push(`${next.group}/${next.kind}`)
          setKind(next)
          if (nextScope !== undefined) setScope(nextScope)
        },
        setScope,
      },
      true,
      kinds,
    )
    return { ...search, kind }
  })
  return { ...rendered, selected }
}

it("reads discovered kinds in all-kinds search and selects them by kind=, using kind, plural or short name", async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true })
  const { api, calls } = fakeApi()
  const { result, selected } = renderSearch(api)

  act(() => result.current.setText("web"))
  await waitFor(() => expect(result.current.loading).toBe(false))
  expect(calls).toContain("/widgets")
  expect(result.current.groups.map((group) => group.kind)).toContain(WIDGET)

  for (const text of ["kind=Widget ", "kind=widgets ", "kind=wd web"]) {
    act(() => result.current.setText("web"))
    act(() => result.current.setText(text))
    act(() => vi.advanceTimersByTime(NAMESPACE_CHECK_DELAY_MS))
    expect(result.current.kind, text).toBe(WIDGET)
    expect(result.current.unknownKind, text).toBeNull()
    act(() => result.current.selectKind(POD_KIND))
  }
  expect(selected.filter((kind) => kind === "example.com/Widget")).toHaveLength(
    3,
  )
})

it("reads at most READ_CONCURRENCY kinds at once when searching all kinds", async () => {
  let open = 0
  let most = 0
  const pending: (() => void)[] = []
  const api: Pick<
    ClusterApi,
    "listResources" | "listNamespaces" | "watchResources"
  > = {
    watchResources: noWatch,
    listResources: (_connectionId, kind) => {
      open += 1
      most = Math.max(most, open)
      return new Promise((resolve) =>
        pending.push(() => {
          open -= 1
          resolve(tableOf(kind))
        }),
      )
    },
    listNamespaces: async () => ({
      kind: "listed",
      names: [],
      truncated: false,
    }),
  }
  const { result } = renderSearch(api)

  act(() => result.current.setText("web"))
  expect(pending).toHaveLength(READ_CONCURRENCY)
  // Each time one finishes, sends the next one.
  while (pending.length > 0) {
    await act(async () => pending.shift()?.())
  }
  expect(most).toBe(READ_CONCURRENCY)
  expect(result.current.loading).toBe(false)
  // Read all of the passed kinds except Events.
  expect(result.current.groups).toHaveLength(DISCOVERED.length - 1)
})

it("does not go on to read unsent kinds once the all-kinds search is stopped", async () => {
  const pending: (() => void)[] = []
  let requests = 0
  const api: Pick<
    ClusterApi,
    "listResources" | "listNamespaces" | "watchResources"
  > = {
    watchResources: noWatch,
    listResources: (_connectionId, kind) => {
      requests += 1
      return new Promise((resolve) =>
        pending.push(() => resolve(tableOf(kind))),
      )
    },
    listNamespaces: async () => ({
      kind: "listed",
      names: [],
      truncated: false,
    }),
  }
  const { result } = renderSearch(api)

  act(() => result.current.setText("web"))
  expect(requests).toBe(READ_CONCURRENCY)
  act(() => result.current.reset())
  await act(async () => {
    for (const resolve of pending.splice(0)) resolve()
  })
  await act(async () => undefined)
  expect(requests).toBe(READ_CONCURRENCY)
  expect(result.current.groups).toEqual([])
})

it("switches to that kind's list when a kubectl short name is written in kind=", () => {
  vi.useFakeTimers()
  const { api } = fakeApi()
  const { result, selected } = renderSearch(api)

  act(() => result.current.setText("kind=svc "))
  act(() => vi.advanceTimersByTime(NAMESPACE_CHECK_DELAY_MS))
  expect(selected).toEqual(["/Service"])
  expect(result.current.kind).toBe(kindOf("Service"))
})

it("puts an unknown kind finished in kind= into unknownKind after typing stops, reading no list or all-kinds search, but not while typing", () => {
  vi.useFakeTimers()
  const { api, calls } = fakeApi()
  const { result, selected } = renderSearch(api)

  // While ending in a value, it is mid-typing.
  act(() => result.current.setText("kind=fo"))
  act(() => vi.advanceTimersByTime(NAMESPACE_CHECK_DELAY_MS * 2))
  expect(result.current.unknownKind).toBeNull()

  act(() => result.current.setText("kind=foo "))
  act(() => vi.advanceTimersByTime(NAMESPACE_CHECK_DELAY_MS - 1))
  expect(result.current.unknownKind).toBeNull()
  act(() => vi.advanceTimersByTime(1))
  expect(result.current.unknownKind).toBe("foo")
  expect(result.current.searchingAll).toBe(false)

  // If another word follows the value, it is finished.
  act(() => result.current.setText('kind="Foo" web'))
  act(() => vi.advanceTimersByTime(NAMESPACE_CHECK_DELAY_MS))
  expect(result.current.unknownKind).toBe("Foo")

  // When the value is empty, nothing is written yet.
  act(() => result.current.setText("kind= web"))
  act(() => vi.advanceTimersByTime(NAMESPACE_CHECK_DELAY_MS))
  expect(result.current.unknownKind).toBeNull()

  expect(selected).toEqual([])
  expect(calls).toEqual([])
})

it("stays on the list of the one selected on the left when two groups have kinds with the same kind name", () => {
  vi.useFakeTimers()
  const { api } = fakeApi()
  const { result, selected } = renderSearch(api)

  // With kind=Middleware, which one it points to is decided by the order. Writes the display name
  // that refers only to the selected kind.
  act(() => result.current.selectKind(HUB_MIDDLEWARE))
  expect(result.current.text).toBe('kind="Middleware (hub.traefik.io)" ')
  act(() => vi.advanceTimersByTime(NAMESPACE_CHECK_DELAY_MS * 2))
  expect(result.current.kind).toBe(HUB_MIDDLEWARE)
  expect(selected).toEqual(["hub.traefik.io/Middleware"])
  expect(result.current.isDefault).toBe(true)

  // Adding a condition after it keeps the selected kind.
  act(() => result.current.setText('kind="Middleware (hub.traefik.io)" web'))
  act(() => vi.advanceTimersByTime(NAMESPACE_CHECK_DELAY_MS * 2))
  expect(result.current.kind).toBe(HUB_MIDDLEWARE)

  act(() => result.current.selectKind(MIDDLEWARE))
  expect(result.current.text).toBe('kind="Middleware (traefik.io)" web')
  act(() => vi.advanceTimersByTime(NAMESPACE_CHECK_DELAY_MS * 2))
  expect(result.current.kind).toBe(MIDDLEWARE)

  // The default text restored with × also refers only to that kind.
  act(() => result.current.reset())
  expect(result.current.text).toBe('kind="Middleware (traefik.io)" ')
  expect(result.current.isDefault).toBe(true)
})

it("keeps an unchanged search as default even when a kind with the same kind name is found later", () => {
  const { api } = fakeApi()
  const service = kindOf("Service")
  const table = tableOf(service)
  const knative: ResourceKind = {
    group: "serving.knative.dev",
    version: "v1",
    plural: "services",
    kind: "Service",
    namespaced: true,
    label: "Service (serving.knative.dev)",
  }
  const { result, rerender } = renderHook(
    ({ kinds }: { kinds: readonly ResourceKind[] }) =>
      useResourceSearch(
        api,
        "c1",
        {
          kind: service,
          table,
          scope: [],
          selectKind: () => {},
          setScope: () => {},
        },
        true,
        kinds,
      ),
    { initialProps: { kinds: RESOURCE_KINDS } },
  )
  expect(result.current.text).toBe("kind=Service ")
  expect(result.current.isDefault).toBe(true)

  // discovery found Knative's Service. The written kind=Service still points to the viewed kind.
  rerender({ kinds: [...RESOURCE_KINDS, knative] })
  expect(result.current.text).toBe("kind=Service ")
  expect(result.current.isDefault).toBe(true)

  act(() => result.current.setText("kind=Service web"))
  expect(result.current.isDefault).toBe(false)
  // Restoring with × writes the display name that refers only to the viewed kind.
  act(() => result.current.reset())
  expect(result.current.text).toBe("kind=Services ")
  expect(result.current.isDefault).toBe(true)
})

// Calls it together with the real list hook. List loads are recorded as "namespace/plural".
function renderWithList(
  api: Pick<ClusterApi, "listResources" | "listNamespaces" | "watchResources">,
  initialNamespace: string | null,
) {
  return renderHook(() => {
    const list = useResourceList(
      api,
      "c1",
      false,
      initialNamespace ? [initialNamespace] : [],
    )
    const search = useResourceSearch(
      api,
      "c1",
      list,
      false,
      RESOURCE_KINDS,
      initialNamespace,
    )
    return { list, search }
  })
}

it("reads the list only once with the new kind and namespace when both are changed by pasting", async () => {
  vi.useFakeTimers()
  const { api, calls } = fakeApi()
  const { result } = renderWithList(api, "a")
  await act(async () => undefined)
  act(() => result.current.search.loadNamespaces())
  await act(async () => undefined)
  expect(calls).toEqual(["a/pods"])

  act(() => result.current.search.setText("kind=Service namespace=b"))
  // While waiting for the kind switch, does not change the list's namespace first (does not read
  // Pods in b).
  expect(result.current.list.scope).toEqual(["a"])
  expect(result.current.search.namespacePending).toBe(false)
  act(() => vi.advanceTimersByTime(NAMESPACE_CHECK_DELAY_MS))
  await act(async () => undefined)
  expect(calls).toEqual(["a/pods", "b/services"])
  expect(result.current.list.scope).toEqual(["b"])
})

it("passes the namespace left in the search text to the list together when a kind is selected on the left, reading only once", async () => {
  vi.useFakeTimers()
  const { api, calls } = fakeApi()
  const { result } = renderWithList(api, null)
  await act(async () => undefined)
  act(() => result.current.search.loadNamespaces())
  await act(async () => undefined)

  // A search that writes the kind in another form also keeps the namespace condition (D-038).
  act(() => result.current.search.setText("kind:pod namespace=a"))
  await act(async () => undefined)
  calls.length = 0
  act(() => result.current.search.selectKind(kindOf("Service")))
  expect(result.current.search.text).toBe("kind=Service namespace=a")
  await act(async () => undefined)
  act(() => vi.advanceTimersByTime(NAMESPACE_CHECK_DELAY_MS * 2))
  await act(async () => undefined)
  expect(calls).toEqual(["a/services"])
})

it("changes the list's namespace when only the namespace changes, but not the hidden list's namespace while searching all kinds", async () => {
  vi.useFakeTimers()
  const { api, calls } = fakeApi()
  const { result } = renderWithList(api, null)
  await act(async () => undefined)
  act(() => result.current.search.loadNamespaces())
  await act(async () => undefined)

  act(() => result.current.search.setText("kind=Pod namespace=a"))
  expect(result.current.list.scope).toEqual(["a"])
  await act(async () => undefined)
  expect(calls).toEqual(["/pods", "a/pods"])

  act(() => result.current.search.setText("namespace=b"))
  expect(result.current.search.searchingAll).toBe(true)
  await act(async () => undefined)
  expect(result.current.list.scope).toEqual(["a"])
})
