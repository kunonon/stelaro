import { act, cleanup, renderHook, waitFor } from "@testing-library/react"
import { createElement, type ReactNode } from "react"
import { afterEach, beforeEach, expect, it, vi } from "vitest"
import { noWatch } from "@/adapter/in/hooks/tests/no-watch"
import {
  AUTO_REFRESH_MS,
  SEARCH_REFRESH_MS,
} from "@/adapter/in/hooks/useAutoRefresh"
import { RefreshModeContext } from "@/adapter/in/hooks/useRefreshMode"
import { useResourceList } from "@/adapter/in/hooks/useResourceList"
import type { NamespaceScope } from "@/domain/namespace-scope"
import { RefusedError } from "@/domain/refused"
import type { ResourceKind, ResourceTable } from "@/domain/resource"

beforeEach(() => vi.useFakeTimers({ shouldAdvanceTime: true }))
afterEach(() => {
  cleanup()
  vi.useRealTimers()
})

// Within act, re-renders are batched at the end, so advances in small steps (advancing 1 minute at
// once would cause only one re-read).
const advance = async (ms: number) => {
  for (let passed = 0; passed < ms; passed += 5_000)
    await act(() => vi.advanceTimersByTimeAsync(5_000))
}

// Fake port that can decide the answer per namespace. If the answer is a string, refuses (403) or
// fails with that reason.
function fakeApi(answer: (namespace: string) => "ok" | "forbidden" | "slow") {
  const calls: string[] = []
  const api = {
    watchResources: noWatch,
    listResources: async (
      _connectionId: string,
      kind: ResourceKind,
      _fieldSelector?: string,
      _labelSelector?: string,
      namespace = "",
    ): Promise<ResourceTable> => {
      calls.push(`${namespace}/${kind.plural}`)
      const found = answer(namespace)
      if (found === "forbidden")
        throw new RefusedError(
          403,
          `pods in ${namespace || "all"} is forbidden`,
        )
      if (found === "slow") throw new RefusedError(null, "timed out")
      return {
        columns: ["Namespace", "Name"],
        rows: [
          { key: namespace, name: "web", namespace, cells: [namespace, "web"] },
        ],
        truncated: false,
      }
    },
  }
  return { api, calls }
}

const render = (
  api: ReturnType<typeof fakeApi>["api"],
  scope: NamespaceScope = [],
  wrapper?: ({ children }: { children: ReactNode }) => ReactNode,
) =>
  renderHook(
    ({ active, reloads, changes }) =>
      useResourceList(api, "c1", active, scope, reloads, changes),
    { initialProps: { active: true, reloads: 0, changes: 0 }, wrapper },
  )

it("does not request a refused list on time passing or tab return, and requests once each on Refresh, scope change, reconnect and change", async () => {
  const { api, calls } = fakeApi(() => "forbidden")
  const { result, rerender } = render(api)
  await waitFor(() => expect(result.current.refused).toBe(true))
  expect(result.current.error).toBe("pods in all is forbidden")
  await advance(60_000)
  expect(calls).toHaveLength(1)

  // Switching to and from another tab.
  rerender({ active: false, reloads: 0, changes: 0 })
  rerender({ active: true, reloads: 0, changes: 0 })
  await advance(60_000)
  expect(calls).toHaveLength(1)

  act(() => result.current.refresh())
  await waitFor(() => expect(calls).toHaveLength(2))
  await advance(60_000)
  expect(calls).toHaveLength(2)

  rerender({ active: true, reloads: 1, changes: 0 })
  await waitFor(() => expect(calls).toHaveLength(3))
  await advance(60_000)
  expect(calls).toHaveLength(3)

  act(() => result.current.setScope(["team-a"]))
  await waitFor(() => expect(calls).toHaveLength(4))
  await advance(60_000)
  expect(calls).toHaveLength(4)

  // Returning after changing resources on another screen requests again.
  rerender({ active: false, reloads: 1, changes: 0 })
  rerender({ active: false, reloads: 1, changes: 1 })
  rerender({ active: true, reloads: 1, changes: 1 })
  await waitFor(() => expect(calls).toHaveLength(5))
  await advance(60_000)
  expect(calls).toHaveLength(5)
})

it("keeps re-reading on failures other than permission", async () => {
  const { api, calls } = fakeApi(() => "slow")
  const { result } = render(api)
  await waitFor(() => expect(result.current.error).toBe("timed out"))
  expect(result.current.refused).toBe(false)
  await advance(AUTO_REFRESH_MS)
  await waitFor(() => expect(calls).toHaveLength(2))
})

it("keeps reading only the readable namespace when one is refused, with the refused one still at 1 request after 1 minute", async () => {
  const { api, calls } = fakeApi((name) => (name === "b" ? "forbidden" : "ok"))
  const { result } = render(api, ["a", "b"])
  await waitFor(() => expect(result.current.table).not.toBeNull())
  const gaps = [{ namespace: "b", reason: "pods in b is forbidden" }]
  expect(result.current.gaps).toEqual(gaps)
  expect(result.current.refused).toBe(false)
  expect(result.current.table?.rows.map((row) => row.namespace)).toEqual(["a"])

  await advance(60_000)
  expect(calls.filter((call) => call === "b/pods")).toHaveLength(1)
  expect(calls.filter((call) => call === "a/pods").length).toBeGreaterThan(4)
  // Even while not requesting, it keeps showing that it could not read.
  expect(result.current.gaps).toEqual(gaps)

  act(() => result.current.refresh())
  await waitFor(() =>
    expect(calls.filter((call) => call === "b/pods")).toHaveLength(2),
  )
})

it("puts a namespace that times out once into gaps for that round, and restores it on the next success", async () => {
  let slow = false
  const { api } = fakeApi((name) => (name === "b" && slow ? "slow" : "ok"))
  const { result } = render(api, ["a", "b"])
  await waitFor(() => expect(result.current.table?.rows).toHaveLength(2))
  slow = true
  await advance(AUTO_REFRESH_MS)
  await waitFor(() =>
    expect(result.current.gaps).toEqual([
      { namespace: "b", reason: "timed out" },
    ]),
  )
  slow = false
  await advance(AUTO_REFRESH_MS)
  await waitFor(() => expect(result.current.gaps).toEqual([]))
  expect(result.current.table?.rows).toHaveLength(2)
})

it("does not keep the previous scope's table when reading fails after changing scope", async () => {
  const { api } = fakeApi((name) => (name === "a" ? "ok" : "forbidden"))
  const { result } = render(api, ["a"])
  await waitFor(() => expect(result.current.table).not.toBeNull())
  act(() => result.current.setScope(["b"]))
  await waitFor(() => expect(result.current.refused).toBe(true))
  expect(result.current.table).toBeNull()
  // The same even if a Refresh clicked midway is refused later.
  act(() => result.current.setScope(["a"]))
  await waitFor(() => expect(result.current.table).not.toBeNull())
  act(() => result.current.setScope(["b"]))
  act(() => result.current.refresh())
  await waitFor(() => expect(result.current.refused).toBe(true))
  expect(result.current.table).toBeNull()
})

it("even when Paused, reads unreadable lists once after a successful reconnect, not readable ones; after a change while hidden, reads once when shown again", async () => {
  let broken = true
  const { api, calls } = fakeApi(() => (broken ? "slow" : "ok"))
  const { result, rerender } = render(api, [], ({ children }) =>
    createElement(RefreshModeContext.Provider, { value: "paused" }, children),
  )
  await waitFor(() => expect(result.current.error).toBe("timed out"))
  await advance(60_000)
  expect(calls).toHaveLength(1)
  broken = false
  rerender({ active: true, reloads: 1, changes: 0 })
  await waitFor(() => expect(result.current.table).not.toBeNull())
  expect(calls).toHaveLength(2)
  rerender({ active: true, reloads: 2, changes: 0 })
  await advance(60_000)
  expect(calls).toHaveLength(2)

  rerender({ active: false, reloads: 2, changes: 0 })
  rerender({ active: false, reloads: 2, changes: 1 })
  await advance(60_000)
  expect(calls).toHaveLength(2)
  rerender({ active: true, reloads: 2, changes: 1 })
  await advance(60_000)
  expect(calls).toHaveLength(3)
  // Without changes, showing it again does not read.
  rerender({ active: false, reloads: 2, changes: 1 })
  rerender({ active: true, reloads: 2, changes: 1 })
  await advance(60_000)
  expect(calls).toHaveLength(3)
})

it("reads once after a successful reconnect also when Paused and only some namespaces were unreadable", async () => {
  let broken = true
  const { api, calls } = fakeApi((name) =>
    name === "b" && broken ? "slow" : "ok",
  )
  const { result, rerender } = render(api, ["a", "b"], ({ children }) =>
    createElement(RefreshModeContext.Provider, { value: "paused" }, children),
  )
  await waitFor(() => expect(result.current.gaps).toHaveLength(1))
  broken = false
  rerender({ active: true, reloads: 1, changes: 0 })
  await waitFor(() => expect(result.current.gaps).toEqual([]))
  expect(calls).toHaveLength(4)
})

it("uses a 30-second interval when reading more than 6 namespaces", async () => {
  const { api, calls } = fakeApi(() => "ok")
  const names = ["a", "b", "c", "d", "e", "f", "g"]
  const { result } = render(api, names)
  await waitFor(() => expect(result.current.table).not.toBeNull())
  await advance(AUTO_REFRESH_MS * 2)
  expect(calls).toHaveLength(names.length)
  await advance(SEARCH_REFRESH_MS - AUTO_REFRESH_MS * 2)
  await waitFor(() => expect(calls).toHaveLength(names.length * 2))
})
