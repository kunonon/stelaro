import { act, cleanup, renderHook, waitFor } from "@testing-library/react"
import { createElement, type ReactNode } from "react"
import { afterEach, expect, it, vi } from "vitest"
import {
  type FullSearchTarget,
  useFullSearch,
} from "@/adapter/in/hooks/useFullSearch"
import { SavedColumnsContext } from "@/adapter/in/hooks/useListFields"
import { RefusedError } from "@/domain/refused"
import { POD_KIND, type ResourceTable } from "@/domain/resource"
import type { ClusterApi, ListPage } from "@/port/cluster-api"

afterEach(cleanup)

const tableOf = (
  names: string[],
  namespace = "a",
  truncated = false,
): ResourceTable => ({
  columns: ["Namespace", "Name"],
  rows: names.map((name) => ({
    key: `${namespace}-${name}`,
    name,
    namespace,
    cells: [namespace, name],
  })),
  truncated,
})

// Fake port that can hand over answers one page at a time, when asked.
function fakeApi() {
  const asked: { namespace?: string; next: string | null; offset: number }[] =
    []
  const waiting: {
    resolve: (page: ListPage) => void
    reject: (cause: unknown) => void
  }[] = []
  const api: Pick<ClusterApi, "listPage"> = {
    listPage: (_connectionId, _kind, page) => {
      asked.push(page)
      return new Promise((resolve, reject) => waiting.push({ resolve, reject }))
    },
  }
  const answer = (page: ListPage) =>
    act(async () => waiting.shift()?.resolve(page))
  const fail = (cause: unknown) =>
    act(async () => waiting.shift()?.reject(cause))
  return { api, asked, answer, fail }
}

const target = (over: Partial<FullSearchTarget> = {}): FullSearchTarget => ({
  key: "k",
  kind: POD_KIND,
  cappedIn: [],
  table: tableOf(["web-0"], "a", true),
  filter: (table) => ({
    ...table,
    rows: table.rows.filter((row) => row.name.startsWith("web")),
  }),
  ...over,
})

const names = (search: { table: ResourceTable } | null) =>
  search?.table.rows.map((row) => `${row.namespace}/${row.name}`)

it("reads continuously from the first page to the last, keeps only matching rows, and holds the numbers read and found", async () => {
  const { api, asked, answer } = fakeApi()
  const { result } = renderHook(() => useFullSearch(api, "c1", "k"))
  expect(result.current.search).toBeNull()
  act(() => void result.current.start(target()))
  expect(result.current.search).toMatchObject({ state: "reading", read: 0 })

  await answer({ table: tableOf(["web-1", "db-1"]), next: "n1" })
  expect(result.current.search).toMatchObject({
    state: "reading",
    read: 2,
    found: 1,
    endedAt: null,
  })
  // Makes clear that partial results cover only the range that has been read.
  expect(result.current.search?.table.truncated).toBe(true)

  await answer({ table: tableOf(["db-2", "web-2"]), next: null })
  expect(result.current.search).toMatchObject({
    state: "done",
    read: 4,
    found: 2,
  })
  expect(result.current.search?.table.truncated).toBe(false)
  expect(result.current.search?.endedAt).not.toBeNull()
  expect(names(result.current.search)).toEqual(["a/web-1", "a/web-2"])
  expect(asked).toEqual([
    { namespace: undefined, next: null, offset: 0 },
    { namespace: undefined, next: "n1", offset: 2 },
  ])
})

it("does not request the next page after cancellation, and keeps the results read so far", async () => {
  const { api, asked, answer } = fakeApi()
  const { result } = renderHook(() => useFullSearch(api, "c1", "k"))
  act(() => void result.current.start(target()))
  await answer({ table: tableOf(["web-1"]), next: "n1" })
  act(() => result.current.stop())
  await answer({ table: tableOf(["web-2"]), next: "n2" })
  expect(asked).toHaveLength(2)
  expect(result.current.search).toMatchObject({ state: "stopped", read: 1 })
  expect(names(result.current.search)).toEqual(["a/web-1"])
})

it("discards the results and stops requesting pages when the conditions change or the plain list is restored", async () => {
  const { api, asked, answer } = fakeApi()
  const { result, rerender } = renderHook(
    ({ key }) => useFullSearch(api, "c1", key),
    { initialProps: { key: "k" } },
  )
  act(() => void result.current.start(target()))
  rerender({ key: "other" })
  expect(result.current.search).toBeNull()
  await answer({ table: tableOf(["web-1"]), next: "n1" })
  expect(asked).toHaveLength(1)
  // Returning to the original conditions does not show the previous results.
  rerender({ key: "k" })
  expect(result.current.search).toBeNull()

  act(() => void result.current.start(target()))
  await answer({ table: tableOf(["web-1"]), next: null })
  act(() => result.current.clear())
  expect(result.current.search).toBeNull()
})

it("ends keeping the range read and the reason when the continuation key expires or fails", async () => {
  const { api, answer, fail } = fakeApi()
  const { result } = renderHook(() => useFullSearch(api, "c1", "k"))
  act(() => void result.current.start(target()))
  await answer({ table: tableOf(["web-1"]), next: "n1" })
  await fail(new RefusedError(410, "too old"))
  expect(result.current.search).toMatchObject({
    state: "failed",
    read: 1,
    found: 1,
    reason: "the cluster no longer keeps the state this search started from",
  })
  expect(result.current.search?.table.truncated).toBe(true)

  act(() => void result.current.start(target()))
  await fail("connection refused")
  await waitFor(() =>
    expect(result.current.search).toMatchObject({
      state: "failed",
      reason: "connection refused",
    }),
  )
})

it("reads to the end only the cut-off namespaces, in order, in a list read from several namespaces, and takes the other rows from the current list", async () => {
  const { api, asked, answer } = fakeApi()
  const { result } = renderHook(() => useFullSearch(api, "c1", "k"))
  const whole = tableOf(["web-0", "db-0"], "a")
  const capped = tableOf(["web-9"], "b", true)
  act(
    () =>
      void result.current.start(
        target({
          cappedIn: ["b", "c"],
          table: { ...whole, rows: [...whole.rows, ...capped.rows] },
        }),
      ),
  )
  await answer({ table: tableOf(["web-1"], "b"), next: "n1" })
  await answer({ table: tableOf(["web-2"], "b"), next: null })
  await answer({ table: tableOf(["web-3"], "c"), next: null })
  expect(asked).toEqual([
    { namespace: "b", next: null, offset: 0 },
    { namespace: "b", next: "n1", offset: 1 },
    { namespace: "c", next: null, offset: 0 },
  ])
  expect(names(result.current.search)).toEqual([
    "a/web-0",
    "b/web-1",
    "b/web-2",
    "c/web-3",
  ])
  expect(result.current.search).toMatchObject({
    state: "done",
    read: 5,
    found: 4,
  })
})

it("waits without requesting the next page while off screen, continues on return, and requests nothing if discarded while waiting", async () => {
  const { api, asked, answer } = fakeApi()
  const hidden = vi.spyOn(document, "hidden", "get").mockReturnValue(false)
  const { result, rerender } = renderHook(
    ({ active }) => useFullSearch(api, "c1", "k", active),
    { initialProps: { active: true } },
  )
  act(() => void result.current.start(target()))
  rerender({ active: false })
  await answer({ table: tableOf(["web-1"]), next: "n1" })
  expect(asked).toHaveLength(1)
  expect(result.current.search?.state).toBe("reading")
  await act(async () => rerender({ active: true }))
  expect(asked).toHaveLength(2)

  // The same applies when the window is hidden.
  hidden.mockReturnValue(true)
  await answer({ table: tableOf(["web-2"]), next: "n2" })
  expect(asked).toHaveLength(2)
  hidden.mockReturnValue(false)
  await act(async () => document.dispatchEvent(new Event("visibilitychange")))
  expect(asked).toHaveLength(3)

  rerender({ active: false })
  await answer({ table: tableOf(["web-3"]), next: "n3" })
  act(() => result.current.clear())
  await act(async () => rerender({ active: true }))
  expect(asked).toHaveLength(3)
  expect(result.current.search).toBeNull()
  hidden.mockRestore()
})

it("stops reading and discards results that lack the values when an annotation column is added after starting, but not when one is only removed", async () => {
  const { api, asked, answer } = fakeApi()
  let columns = ["Name", "annotation:old"]
  const { result, rerender } = renderHook(() => useFullSearch(api, "c1", "k"), {
    wrapper: ({ children }: { children: ReactNode }) =>
      createElement(
        SavedColumnsContext,
        { value: { "/v1/pods": columns } },
        children,
      ),
  })
  act(() => void result.current.start(target()))
  await answer({ table: tableOf(["web-1"]), next: "2" })
  columns = ["Name"]
  rerender()
  expect(names(result.current.search)).toEqual(["a/web-1"])

  columns = ["Name", "annotation:team/owner"]
  rerender()
  expect(result.current.search).toBeNull()
  await answer({ table: tableOf(["web-2"]), next: "3" })
  expect(asked).toHaveLength(2)
  expect(result.current.search).toBeNull()
})
