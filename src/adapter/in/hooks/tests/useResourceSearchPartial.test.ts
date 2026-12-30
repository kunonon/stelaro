import { act, cleanup, renderHook } from "@testing-library/react"
import { afterEach, beforeEach, expect, it, vi } from "vitest"
import {
  LATE_KIND_MS,
  useResourceSearch,
} from "@/adapter/in/hooks/useResourceSearch"
import {
  RESOURCE_KINDS,
  type ResourceKind,
  type ResourceTable,
} from "@/domain/resource"

beforeEach(() => {
  vi.useFakeTimers()
})
afterEach(() => {
  cleanup()
  vi.useRealTimers()
})

const KINDS = ["Pod", "Deployment", "Service", "ConfigMap"].map((name) => {
  const found = RESOURCE_KINDS.find(({ kind }) => kind === name)
  if (!found) throw new Error(`unknown kind: ${name}`)
  return found
})

const tableOf = (
  { kind }: ResourceKind,
  columns = ["Name"],
): ResourceTable => ({
  columns,
  rows: [
    {
      key: `uid-${kind}`,
      name: `web-${kind}`,
      namespace: "shop",
      cells: columns.map((name) => (name === "Name" ? `web-${kind}` : "Ready")),
    },
  ],
  truncated: false,
})

// Fake port where responses can be held per kind.
function start(text: string) {
  const replies = new Map<
    string,
    { resolve: (table: ResourceTable) => void; reject: (e: unknown) => void }
  >()
  const api = {
    listResources: (_id: string, kind: ResourceKind) =>
      new Promise<ResourceTable>((resolve, reject) => {
        replies.set(kind.kind, { resolve, reject })
      }),
    listNamespaces: async () => ({
      kind: "listed" as const,
      names: ["shop", "other"],
      truncated: false,
    }),
  }
  const { result } = renderHook(() =>
    useResourceSearch(
      api,
      "c1",
      {
        kind: KINDS[0],
        table: null,
        scope: [],
        selectKind: () => {},
        setScope: () => {},
      },
      true,
      KINDS,
    ),
  )
  act(() => result.current.setText(text))
  return {
    result,
    reply: (name: string, columns?: string[]) =>
      act(async () =>
        replies
          .get(name)
          ?.resolve(
            tableOf(
              KINDS.find(({ kind }) => kind === name) as ResourceKind,
              columns,
            ),
          ),
      ),
    fail: (name: string) =>
      act(async () => replies.get(name)?.reject(new Error("timed out"))),
    shown: () => result.current.groups.map(({ kind }) => kind.kind),
  }
}

it("appends read kinds only after the shown kinds, keeping the kind order", async () => {
  const { result, reply, fail, shown } = start("web")
  expect(shown()).toEqual([])
  await reply("Pod")
  expect(shown()).toEqual(["Pod"])
  expect(result.current.partial).toBe(true)
  expect(result.current.loading).toBe(true)
  expect(result.current.progress).toEqual({ done: 1, total: 4 })
  const first = result.current.groups[0].table
  // Waits so as not to be inserted in between while the previous kind is not done yet.
  await reply("Service")
  expect(shown()).toEqual(["Pod"])
  // An unreadable kind does not keep later ones waiting.
  await fail("Deployment")
  expect(shown()).toEqual(["Pod", "Service"])
  // Does not re-judge previously arrived kinds.
  expect(result.current.groups[0].table).toBe(first)
  await reply("ConfigMap")
  expect(shown()).toEqual(["Pod", "Service", "ConfigMap"])
  expect(result.current.partial).toBe(false)
  expect(result.current.loading).toBe(false)
})

it("moves a slow kind to the end to show later results, and keeps the order after reading finishes and on background re-reads", async () => {
  const { result, reply, shown } = start("web")
  await reply("Pod")
  await reply("Service")
  await act(() => vi.advanceTimersByTimeAsync(LATE_KIND_MS - 1))
  expect(shown()).toEqual(["Pod"])
  await act(() => vi.advanceTimersByTimeAsync(1))
  expect(shown()).toEqual(["Pod", "Service"])
  await reply("Deployment")
  expect(shown()).toEqual(["Pod", "Service"])
  await reply("ConfigMap")
  const order = ["Pod", "Service", "ConfigMap", "Deployment"]
  expect(shown()).toEqual(order)
  expect(result.current.loading).toBe(false)
  await act(() => vi.advanceTimersByTimeAsync(10 * 60_000))
  for (const { kind } of KINDS) await reply(kind)
  expect(shown()).toEqual(order)
})

it("also shows the held-back kinds after the shown kinds when Stop is pressed", async () => {
  const { result, reply, shown } = start("web")
  await reply("Pod")
  await reply("Service")
  await act(async () => result.current.stop?.())
  expect(shown()).toEqual(["Pod", "Service"])
  expect(result.current.stopped).toEqual({ done: 2, total: 4 })
  expect(result.current.partial).toBe(false)
})

it("shows no rows that might drop out while it is undetermined whether a NOT term is a column of some kind", async () => {
  const { reply, shown } = start("NOT status:Failed")
  await reply("Pod")
  // Until a kind with a Status column is read, it would be read as "does not contain
  // status:failed", and every row would match.
  expect(shown()).toEqual([])
  await reply("Deployment", ["Name", "Status"])
  expect(shown()).toEqual(["Deployment"])
  await reply("Service")
  await reply("ConfigMap")
  expect(shown()).toEqual(["Deployment"])
})

it("does not keep narrow-scope results when the scope is widened, and shows from the kinds as they arrive", async () => {
  const { result, reply, shown } = start("web")
  act(() => result.current.loadNamespaces())
  await act(async () => {})
  act(() => result.current.setText("web namespace=shop "))
  for (const { kind } of KINDS) await reply(kind)
  expect(shown()).toHaveLength(4)
  act(() => result.current.setText("web "))
  expect(shown()).toEqual([])
  await reply("Pod")
  expect(shown()).toEqual(["Pod"])
})

it("on a re-read, keeps showing previous results while reading and replaces them after it finishes", async () => {
  const { result, reply, shown } = start("web")
  for (const { kind } of KINDS) await reply(kind)
  act(() => result.current.refresh())
  await reply("Pod")
  expect(shown()).toHaveLength(4)
  expect(result.current.partial).toBe(false)
})

it("does not remove or reorder shown rows even when re-reading during a read", async () => {
  const { result, reply, shown } = start("web")
  await reply("Pod")
  await reply("Deployment")
  act(() => result.current.refresh())
  expect(shown()).toEqual(["Pod", "Deployment"])
  expect(result.current.progress).toEqual({ done: 0, total: 4 })
  await reply("Pod")
  expect(shown()).toEqual(["Pod", "Deployment"])
  for (const { kind } of KINDS.slice(1)) await reply(kind)
  expect(shown()).toEqual(["Pod", "Deployment", "Service", "ConfigMap"])
  expect(result.current.loading).toBe(false)
})

it("does not remove shown rows even when a read is replaced by a re-read and Stop is pressed there", async () => {
  const { result, reply, shown } = start("web")
  expect(result.current.settled).toBe(false)
  await reply("Pod")
  await reply("Deployment")
  act(() => result.current.refresh())
  await reply("Pod")
  await act(async () => result.current.stop?.())
  expect(shown()).toEqual(["Pod", "Deployment"])
  expect(result.current).toMatchObject({ loading: false, settled: true })
})
