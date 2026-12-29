import { act, cleanup, renderHook } from "@testing-library/react"
import { createElement, type ReactNode } from "react"
import { afterEach, beforeEach, expect, it, vi } from "vitest"
import {
  type RefreshMode,
  RefreshModeContext,
} from "@/adapter/in/hooks/useRefreshMode"
import { useResourceList } from "@/adapter/in/hooks/useResourceList"
import { NODE_KIND, POD_KIND } from "@/domain/resource"
import type { ClusterApi, ListChange } from "@/port/cluster-api"

beforeEach(() => vi.useFakeTimers({ shouldAdvanceTime: true }))
afterEach(() => {
  setHidden(false)
  cleanup()
  vi.useRealTimers()
})

const advance = async (ms: number) => {
  for (let passed = 0; passed < ms; passed += 1_000)
    await act(() => vi.advanceTimersByTimeAsync(1_000))
}

function setHidden(hidden: boolean) {
  Object.defineProperty(document, "hidden", {
    configurable: true,
    value: hidden,
  })
  document.dispatchEvent(new Event("visibilitychange"))
}

const row = (name: string, status = "Running") => ({
  key: `uid-${name}`,
  name,
  namespace: "app",
  cells: ["app", name, status],
})

// Fake port that records the number of reads and the open watches. The cursor version is the number
// of reads.
function fakeApi() {
  const watches: {
    version: string
    namespace?: string
    kind: string
    open: boolean
    send: (change: ListChange) => void
  }[] = []
  const calls = { lists: 0 }
  const api: Pick<ClusterApi, "listResources" | "watchResources"> = {
    listResources: async (_id, kind) => {
      calls.lists += 1
      return {
        columns: ["Namespace", "Name", "Status"],
        rows: [row("a"), row("c")].map((entry) => ({
          ...entry,
          key: `${kind.plural}-${entry.key}`,
        })),
        truncated: false,
        cursor: { resourceVersion: String(calls.lists), columns: [] },
      }
    },
    watchResources: async (_id, kind, { cursor, namespace }, onChange) => {
      const watch = {
        version: cursor.resourceVersion,
        namespace,
        kind: kind.plural,
        open: true,
        send: onChange,
      }
      watches.push(watch)
      return () => {
        watch.open = false
      }
    },
  }
  return { api, calls, watches }
}

function render(
  api: ReturnType<typeof fakeApi>["api"],
  scope: string[] = [],
  first: RefreshMode = "auto",
) {
  let mode = first
  const rendered = renderHook(
    ({ active, reloads }) =>
      useResourceList(api, "c1", active, scope, reloads, 0),
    {
      initialProps: { active: true, reloads: 0 },
      wrapper: ({ children }: { children: ReactNode }) =>
        createElement(RefreshModeContext, { value: mode }, children),
    },
  )
  return {
    ...rendered,
    // wrapper reads mode on every re-render.
    setMode: (next: RefreshMode) => {
      mode = next
      rendered.rerender({ active: true, reloads: 0 })
    },
  }
}

const names = (list: { table: { rows: { name: string }[] } | null }) =>
  list.table?.rows.map(({ name }) => name)

it("receives changes by watch after reading the list once, and does not re-read on an interval", async () => {
  const { api, calls, watches } = fakeApi()
  const { result } = render(api, ["app"])
  await advance(1_000)
  expect(calls.lists).toBe(1)
  expect(watches).toMatchObject([
    { version: "1", namespace: "app", open: true },
  ])
  expect(result.current.live).toBe(true)
  expect(result.current.wait).toBe(60_000)

  const readAt = result.current.readAt ?? 0
  await advance(5_000)
  act(() =>
    watches[0].send({
      kind: "changes",
      rows: [row("b"), { ...row("a", "Error"), key: "pods-uid-a" }],
      removed: [{ ...row("c", "Completed"), key: "pods-uid-c" }],
    }),
  )
  // Added rows go to their position in the API order. Disappeared rows keep their contents just
  // before disappearing.
  expect(names(result.current)).toEqual(["a", "b"])
  expect(result.current.table?.rows[0].cells[2]).toBe("Error")
  expect(result.current.removed.map(({ cells }) => cells[2])).toEqual([
    "Completed",
  ])
  expect(result.current.readAt).toBeGreaterThanOrEqual(readAt + 5_000)

  await advance(40_000)
  const before = result.current.readAt ?? 0
  act(() => watches[0].send({ kind: "alive" }))
  expect(result.current.readAt).toBeGreaterThan(before)
  expect(calls.lists).toBe(1)
  expect(watches).toHaveLength(1)
})

it("re-reads the list and resubscribes when it closes on time or cannot continue, waiting 10 seconds if it ended immediately", async () => {
  const { api, calls, watches } = fakeApi()
  const { result } = render(api)
  for (let minute = 0; minute < 4; minute += 1) {
    await advance(60_000)
    act(() => watches[0].send({ kind: "alive" }))
  }
  await advance(50_000)
  expect(calls.lists).toBe(1)
  const before = result.current.readAt ?? 0
  act(() => watches[0].send({ kind: "end", reason: "closed", error: null }))
  // It was connected until closing.
  expect(result.current.readAt).toBeGreaterThan(before)
  await advance(1_000)
  expect(calls.lists).toBe(2)
  expect(watches[1]).toMatchObject({ version: "2", open: true })

  // 410 right after starting. Does not re-read repeatedly.
  act(() =>
    watches[1].send({ kind: "end", reason: "expired", error: "too old" }),
  )
  await advance(5_000)
  expect(calls.lists).toBe(2)
  await advance(6_000)
  expect(calls.lists).toBe(3)
  expect(watches).toHaveLength(3)

  // Communication failures also wait 10 seconds.
  await advance(60_000)
  act(() =>
    watches[2].send({
      kind: "end",
      reason: "failed",
      error: "connection lost",
    }),
  )
  await advance(5_000)
  expect(calls.lists).toBe(3)
  await advance(6_000)
  expect(calls.lists).toBe(4)
  expect(watches[3].open).toBe(true)
})

it("ends and re-reads when nothing arrives for 3 minutes, not treating what arrives after sleep as proof of freshness in between", async () => {
  const { api, calls, watches } = fakeApi()
  const { result } = render(api)
  await advance(170_000)
  expect(calls.lists).toBe(1)
  await advance(25_000)
  expect(calls.lists).toBe(2)
  expect(watches.map(({ open }) => open)).toEqual([false, true])

  // When the machine sleeps, only the clock advances.
  await advance(5_000)
  const readAt = result.current.readAt
  vi.setSystemTime(Date.now() + 3_600_000)
  act(() => watches[1].send({ kind: "alive" }))
  expect(result.current.readAt).toBe(readAt)
  await advance(1_000)
  expect(calls.lists).toBe(3)
  expect(watches.map(({ open }) => open)).toEqual([false, false, true])
})

it("does not retry that kind and scope until a reconnect when rejected, and keeps the reason while reading every 10 seconds", async () => {
  const { api, calls, watches } = fakeApi()
  const { result, rerender } = render(api)
  await advance(1_000)
  act(() =>
    watches[0].send({
      kind: "end",
      reason: "refused",
      error: "cannot watch pods",
    }),
  )
  await advance(35_000)
  expect(watches).toHaveLength(1)
  expect(calls.lists).toBeGreaterThanOrEqual(4)
  expect(result.current.watchRefusal).toBe("cannot watch pods")
  expect(result.current.live).toBe(false)

  // Tries for other kinds.
  act(() => result.current.selectKind(NODE_KIND))
  await advance(1_000)
  expect(watches).toHaveLength(2)
  expect(result.current.watchRefusal).toBeNull()

  // After reconnecting, tries just once more.
  act(() => watches[1].send({ kind: "end", reason: "refused", error: "no" }))
  rerender({ active: true, reloads: 1 })
  await advance(12_000)
  expect(watches).toHaveLength(3)
})

it("closes the open watch on reconnect, re-reads the list and resubscribes", async () => {
  const { api, calls, watches } = fakeApi()
  const { result, rerender } = render(api)
  await advance(1_000)
  rerender({ active: true, reloads: 1 })
  await advance(1_000)
  expect(calls.lists).toBe(2)
  expect(watches.map(({ version, open }) => [version, open])).toEqual([
    ["1", false],
    ["2", true],
  ])
  expect(result.current.live).toBe(true)
})

it("closes when removed from the UI, re-reads and resubscribes on return, and does not apply changes arriving after closing", async () => {
  const { api, calls, watches } = fakeApi()
  const { result, rerender } = render(api)
  await advance(2_000)
  rerender({ active: false, reloads: 0 })
  await advance(1_000)
  expect(watches[0].open).toBe(false)
  act(() =>
    watches[0].send({ kind: "changes", rows: [row("late")], removed: [] }),
  )
  expect(names(result.current)).toEqual(["a", "c"])
  await advance(60_000)
  expect(calls.lists).toBe(1)

  rerender({ active: true, reloads: 0 })
  await advance(1_000)
  expect(calls.lists).toBe(2)
  expect(watches).toHaveLength(2)
  expect(watches[1]).toMatchObject({ version: "2", open: true })
})

it("closes even when the window is hidden for only 3 seconds, and on return re-reads right away before resubscribing", async () => {
  const { api, calls, watches } = fakeApi()
  render(api)
  await advance(2_000)
  act(() => setHidden(true))
  await advance(3_000)
  expect(watches[0].open).toBe(false)
  expect(calls.lists).toBe(1)
  act(() => setHidden(false))
  await advance(1_000)
  expect(calls.lists).toBe(2)
  expect(watches[1]).toMatchObject({ version: "2", open: true })
})

it("does not use watch outside Auto; does not read while Paused, and re-reads before resubscribing on return", async () => {
  const { api, calls, watches } = fakeApi()
  const { result, setMode } = render(api)
  await advance(2_000)
  setMode("paused")
  await advance(120_000)
  expect(watches.map(({ open }) => open)).toEqual([false])
  expect(calls.lists).toBe(1)
  expect(result.current.wait).toBe(Number.POSITIVE_INFINITY)

  setMode("auto")
  await advance(1_000)
  expect(calls.lists).toBe(2)
  expect(watches.map(({ open }) => open)).toEqual([false, true])

  setMode("60s")
  await advance(55_000)
  expect(calls.lists).toBe(2)
  await advance(7_000)
  expect(calls.lists).toBe(3)
  expect(watches.map(({ open }) => open)).toEqual([false, false])
})

it("does not close open watches while congested, and starts no new ones", async () => {
  const { api, calls, watches } = fakeApi()
  const { result, setMode } = render(api)
  await advance(2_000)
  setMode("slowed")
  await advance(90_000)
  expect(watches[0].open).toBe(true)
  expect(calls.lists).toBe(1)

  act(() => watches[0].send({ kind: "end", reason: "closed", error: null }))
  await advance(1_000)
  expect(calls.lists).toBe(2)
  expect(watches).toHaveLength(1)
  expect(result.current.wait).toBe(60_000)
  await advance(62_000)
  expect(calls.lists).toBe(3)

  setMode("auto")
  await advance(12_000)
  expect(watches).toHaveLength(2)
})

it("keeps reading on an interval, as before, for lists cut off at the limit (no cursor) and lists of two or more namespaces", async () => {
  const many = fakeApi()
  render(many.api, ["a", "b"])
  await advance(12_000)
  expect(many.watches).toHaveLength(0)
  expect(many.calls.lists).toBe(4)

  const capped = fakeApi()
  const listResources: typeof capped.api.listResources = async (...args) => ({
    ...(await capped.api.listResources(...args)),
    truncated: true,
    cursor: undefined,
  })
  render({ ...capped.api, listResources })
  await advance(12_000)
  expect(capped.watches).toHaveLength(0)
  expect(capped.calls.lists).toBe(2)
})

it("closes the previous kind's watch when another kind is selected, and does not apply changes that arrive late", async () => {
  const { api, watches } = fakeApi()
  const { result } = render(api)
  await advance(2_000)
  act(() => result.current.selectKind(NODE_KIND))
  await advance(1_000)
  expect(watches.map(({ kind, open }) => [kind, open])).toEqual([
    ["pods", false],
    ["nodes", true],
  ])
  act(() =>
    watches[0].send({ kind: "changes", rows: [row("late")], removed: [] }),
  )
  expect(names(result.current)).toEqual(["a", "c"])
})

// A kind whose read scope does not change (a namespaced kind).
const CONFIG_MAP_KIND = {
  ...POD_KIND,
  plural: "configmaps",
  kind: "ConfigMap",
  label: "ConfigMaps",
}

it("reads only once when a kind is selected while returning to the list", async () => {
  const { api, calls, watches } = fakeApi()
  const { result, rerender } = render(api)
  await advance(2_000)
  rerender({ active: false, reloads: 0 })
  await advance(1_000)
  act(() => {
    result.current.selectKind(CONFIG_MAP_KIND)
    rerender({ active: true, reloads: 0 })
  })
  await advance(2_000)
  expect(calls.lists).toBe(2)
  expect(watches.map(({ kind, open }) => [kind, open])).toEqual([
    ["pods", false],
    ["configmaps", true],
  ])
})
