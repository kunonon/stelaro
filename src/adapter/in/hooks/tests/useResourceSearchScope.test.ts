import { act, cleanup, renderHook, waitFor } from "@testing-library/react"
import { createElement, type ReactNode } from "react"
import { afterEach, beforeEach, expect, it, vi } from "vitest"
import { noWatch } from "@/adapter/in/hooks/tests/no-watch"
import { SEARCH_REFRESH_MS } from "@/adapter/in/hooks/useAutoRefresh"
import { RefreshModeContext } from "@/adapter/in/hooks/useRefreshMode"
import { useResourceList } from "@/adapter/in/hooks/useResourceList"
import { useResourceSearch } from "@/adapter/in/hooks/useResourceSearch"
import { RefusedError } from "@/domain/refused"
import { NAMESPACE_KIND, POD_KIND, type ResourceKind } from "@/domain/resource"
import type { ClusterApi } from "@/port/cluster-api"

beforeEach(() => vi.useFakeTimers({ shouldAdvanceTime: true }))
afterEach(() => {
  cleanup()
  vi.useRealTimers()
})

const kind = (name: string, namespaced = true): ResourceKind => ({
  group: "",
  version: "v1",
  plural: `${name.toLowerCase()}s`,
  kind: name,
  namespaced,
  label: `${name}s`,
})
const SECRET = kind("Secret")
const NODE = kind("Node", false)
const KINDS = [POD_KIND, SECRET, NODE, NAMESPACE_KIND]

// Fake port that decides what to refuse by "namespace/plural". The all-namespaces URL is "/plural".
function fakeApi(
  refuses: (call: string) => boolean,
  namespaces: string[] | null = ["a", "b"],
) {
  const calls: string[] = []
  const api: Pick<
    ClusterApi,
    "listResources" | "listNamespaces" | "watchResources"
  > = {
    watchResources: noWatch,
    listResources: async (_connectionId, kind, _field, _label, namespace) => {
      const call = `${namespace ?? ""}/${kind.plural}`
      calls.push(call)
      if (refuses(call)) throw new RefusedError(403, `${call} is forbidden`)
      const names = namespace ? [namespace] : ["a", "b", "c"]
      return {
        columns: ["Namespace", "Name"],
        rows: names.map((name) => ({
          key: `${name}-${kind.plural}`,
          name: "web",
          namespace: kind.namespaced ? name : null,
          cells: [name, "web"],
        })),
        truncated: false,
      }
    },
    listNamespaces: async () =>
      namespaces
        ? { kind: "listed", names: namespaces, truncated: false }
        : { kind: "rejected", error: "forbidden", retryable: false },
  }
  return { api, calls }
}

async function render(
  { api, calls }: ReturnType<typeof fakeApi>,
  {
    kinds = KINDS,
    wrapper,
  }: {
    kinds?: ResourceKind[]
    wrapper?: ({ children }: { children: ReactNode }) => ReactNode
  } = {},
) {
  const rendered = renderHook(
    ({ active, reloads, changes }) => {
      const list = useResourceList(api, "c1", false)
      const search = useResourceSearch(
        api,
        "c1",
        list,
        active,
        kinds,
        null,
        reloads,
        changes,
      )
      return { list, search }
    },
    { initialProps: { active: true, reloads: 0, changes: 0 }, wrapper },
  )
  await act(async () => rendered.result.current.search.loadNamespaces())
  await waitFor(() => expect(rendered.result.current.list.loading).toBe(false))
  calls.length = 0
  return rendered
}

const settled = (rendered: Awaited<ReturnType<typeof render>>) =>
  waitFor(() => expect(rendered.result.current.search.loading).toBe(false))

const rowsOf = (rendered: Awaited<ReturnType<typeof render>>) =>
  rendered.result.current.search.groups.map(
    ({ kind, table }) =>
      `${kind.kind}: ${table.rows.map((row) => row.namespace).join(",")}`,
  )

// Triggers re-reads one at a time.
const tick = async (times = 1) => {
  for (let round = 0; round < times; round += 1)
    await act(() => vi.advanceTimersByTimeAsync(SEARCH_REFRESH_MS))
}

it("reads a single-kind list narrowed to several namespaces with each URL", async () => {
  const fake = fakeApi(() => false)
  const { result } = await render(fake)
  act(() =>
    result.current.search.setText("kind=Pod (namespace=a OR namespace=b)"),
  )
  await waitFor(() => expect(result.current.list.scope).toEqual(["a", "b"]))
  await waitFor(() => expect(result.current.list.loading).toBe(false))
  expect(fake.calls).toEqual(["a/pods", "b/pods"])
  // There are no conditions beyond the kind and scope, so the count is not announced as filtering.
  expect(result.current.search.filtered).toBe(false)
  expect(result.current.search.table?.rows).toHaveLength(2)
})

it("does not narrow the scope while unknown names are mixed in, and trusts all finished names when the list cannot be read", async () => {
  const listed = fakeApi(() => false)
  const known = await render(listed)
  act(() =>
    known.result.current.search.setText("kind=Pod namespace=a OR namespace=x"),
  )
  await act(() => vi.advanceTimersByTimeAsync(1_000))
  expect(known.result.current.list.scope).toEqual([])

  const unlisted = fakeApi(() => false, null)
  const trusting = await render(unlisted)
  act(() =>
    trusting.result.current.search.setText(
      "kind=Pod namespace=a OR namespace=x",
    ),
  )
  expect(trusting.result.current.list.scope).toEqual([])
  await act(() => vi.advanceTimersByTimeAsync(1_000))
  await waitFor(() =>
    expect(trusting.result.current.list.scope).toEqual(["a", "x"]),
  )
})

it("all-kinds search in several namespaces reads with all-namespaces URLs and filters, reading only refused kinds per namespace", async () => {
  const fake = fakeApi((call) => ["/secrets", "b/secrets"].includes(call))
  const rendered = await render(fake)
  act(() =>
    rendered.result.current.search.setText("namespace=a OR namespace=b"),
  )
  await settled(rendered)
  expect(fake.calls).toEqual(["/pods", "/secrets", "a/secrets", "b/secrets"])
  expect(rowsOf(rendered)).toEqual(["Pod: a,b", "Secret: a"])
  // Reports, with name and reason, that only some namespaces of a kind could not be read.
  const failed = [
    {
      kind: "Secrets",
      namespace: "b",
      reason: "b/secrets is forbidden",
      refused: true,
    },
  ]
  expect(rendered.result.current.search.failed).toEqual(failed)

  // Automatic re-reads do not request refused URLs.
  fake.calls.length = 0
  await tick()
  await waitFor(() => expect(fake.calls).toEqual(["/pods", "a/secrets"]))
  expect(rendered.result.current.search.failed).toEqual(failed)

  // Refresh requests them again.
  fake.calls.length = 0
  act(() => rendered.result.current.search.refresh())
  await settled(rendered)
  expect(fake.calls).toHaveLength(4)
})

it("when all are refused, does not request on time passing or tab return, and requests again after a change or reconnect", async () => {
  const fake = fakeApi((call) => !call.startsWith("a/"))
  const rendered = await render(fake)
  act(() => rendered.result.current.search.setText("web"))
  await settled(rendered)
  expect(fake.calls).toHaveLength(4)
  expect(rendered.result.current.search.refused).toBe(true)

  const idle = { active: false, reloads: 0, changes: 0 }
  await tick(2)
  rendered.rerender(idle)
  rendered.rerender({ ...idle, active: true })
  await tick(2)
  expect(fake.calls).toHaveLength(4)

  rendered.rerender({ ...idle, changes: 1 })
  rendered.rerender({ ...idle, active: true, changes: 1 })
  await waitFor(() => expect(fake.calls).toHaveLength(8))
  rendered.rerender({ active: true, reloads: 1, changes: 1 })
  await waitFor(() => expect(fake.calls).toHaveLength(12))
  await tick(2)
  expect(fake.calls).toHaveLength(12)

  // Typing a name and opening one namespace reads only that namespace.
  fake.calls.length = 0
  act(() => rendered.result.current.search.openNamespace("a"))
  expect(rendered.result.current.search.text).toBe("web namespace=a ")
  await settled(rendered)
  expect(fake.calls).toEqual(["a/pods", "a/secrets"])
  expect(rendered.result.current.search.refused).toBe(false)
})

it("does not show the namespace entry field for a search where only some kinds were refused", async () => {
  const rendered = await render(fakeApi((call) => call === "/secrets"))
  act(() => rendered.result.current.search.setText("web"))
  await settled(rendered)
  expect(rendered.result.current.search.failed).toHaveLength(1)
  expect(rendered.result.current.search.refused).toBe(false)
})

it("does not re-read on time or tab switching when per-namespace requests exceed 100, and reads on Refresh", async () => {
  const kinds = Array.from({ length: 51 }, (_, at) => kind(`Kind${at}`))
  const fake = fakeApi((call) => call.startsWith("/"))
  const rendered = await render(fake, { kinds })
  act(() =>
    rendered.result.current.search.setText("namespace=a OR namespace=b"),
  )
  await settled(rendered)
  expect(fake.calls).toHaveLength(51 * 3)
  expect(rendered.result.current.search.manual).toBe(true)

  await tick(2)
  rendered.rerender({ active: false, reloads: 0, changes: 0 })
  rendered.rerender({ active: true, reloads: 0, changes: 0 })
  await tick(2)
  expect(fake.calls).toHaveLength(51 * 3)
  act(() => rendered.result.current.search.refresh())
  await waitFor(() => expect(fake.calls).toHaveLength(51 * 6))
})

it("even Paused, re-reads an unreadable search once after reconnect, not a readable one; after a change while hidden, once when shown again", async () => {
  let broken = true
  const fake = fakeApi(() => false)
  const listResources = fake.api.listResources
  fake.api.listResources = async (...args) => {
    const table = await listResources(...args)
    if (broken) throw "unauthorized"
    return table
  }
  const rendered = await render(fake, {
    wrapper: ({ children }) =>
      createElement(RefreshModeContext.Provider, { value: "paused" }, children),
  })
  act(() => rendered.result.current.search.setText("web"))
  await settled(rendered)
  expect(rendered.result.current.search.failed).toHaveLength(4)
  await tick(2)
  expect(fake.calls).toHaveLength(4)
  broken = false
  rendered.rerender({ active: true, reloads: 1, changes: 0 })
  await waitFor(() => expect(rendered.result.current.search.failed).toEqual([]))
  expect(fake.calls).toHaveLength(8)
  await tick(2)
  expect(fake.calls).toHaveLength(8)
  rendered.rerender({ active: true, reloads: 2, changes: 0 })
  await tick(2)
  expect(fake.calls).toHaveLength(8)

  rendered.rerender({ active: false, reloads: 2, changes: 1 })
  await tick(2)
  expect(fake.calls).toHaveLength(8)
  rendered.rerender({ active: true, reloads: 2, changes: 1 })
  await tick(2)
  expect(fake.calls).toHaveLength(12)
})

it("for cut-off kinds, returns only the cut-off namespaces when read per namespace, and just the kind when read with one URL", async () => {
  const fake = fakeApi((call) => call === "/pods")
  const listResources = fake.api.listResources
  fake.api.listResources = async (...args) => {
    const table = await listResources(...args)
    const [, { plural }, , , namespace] = args
    const truncated =
      (plural === "pods" && namespace === "a") || plural === "secrets"
    return { ...table, truncated }
  }
  const rendered = await render(fake)
  act(() =>
    rendered.result.current.search.setText("namespace=a OR namespace=b"),
  )
  await settled(rendered)
  expect(rendered.result.current.search.truncated).toEqual([
    { kind: "Pods", namespace: "a" },
    { kind: "Secrets" },
  ])
})
