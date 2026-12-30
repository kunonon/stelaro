import { act, cleanup, renderHook } from "@testing-library/react"
import type { ReactNode } from "react"
import { afterEach, beforeEach, expect, it, vi } from "vitest"
import {
  AUTO_REFRESH_MS,
  SEARCH_REFRESH_MS,
} from "@/adapter/in/hooks/useAutoRefresh"
import { SavedColumnsContext } from "@/adapter/in/hooks/useListFields"
import {
  type ChosenRefreshMode,
  RefreshModeContext,
} from "@/adapter/in/hooks/useRefreshMode"
import {
  NAMESPACE_CHECK_DELAY_MS,
  useResourceSearch,
} from "@/adapter/in/hooks/useResourceSearch"
import { RefusedError } from "@/domain/refused"
import {
  POD_KIND,
  type ResourceKind,
  type ResourceRow,
  type ResourceTable,
  SERVICE_KIND,
} from "@/domain/resource"
import type { ClusterApi } from "@/port/cluster-api"

const T = Date.parse("2026-12-23T00:00:00Z")

beforeEach(() => {
  vi.useFakeTimers({ now: T })
})
afterEach(() => {
  cleanup()
  vi.useRealTimers()
})

const row = (
  name: string,
  app: string,
  { node = "n1", age = "5m", namespace = "shop" } = {},
): ResourceRow => ({
  key: name,
  name,
  namespace,
  cells: [namespace, name, age],
  wideCells: [node],
  object: { metadata: { labels: { app } } },
})
const table = (rows: ResourceRow[], truncated = false): ResourceTable => ({
  columns: ["Namespace", "Name", "Age"],
  wideColumns: ["Node"],
  rows,
  truncated,
})

// List cut off at the limit. web-9 is beyond the limit.
const FIRST = [row("web-1", "web"), row("db-1", "db")]
const BEYOND = row("web-9", "web", { node: "n9" })

type ListArgs = Parameters<ClusterApi["listResources"]>

// Fake port that records sent requests. Returns the table or exception answer returns, as is.
function renderFields(
  answer: (...args: ListArgs) => ResourceTable,
  {
    list = table(FIRST, true),
    kinds = [POD_KIND, SERVICE_KIND],
    namespace = null,
    mode = "auto",
    kind = POD_KIND,
  }: {
    list?: ResourceTable
    kinds?: ResourceKind[]
    namespace?: string | null
    mode?: ChosenRefreshMode
    kind?: ResourceKind
  } = {},
) {
  const calls: string[] = []
  const api: Pick<ClusterApi, "listResources" | "listNamespaces"> = {
    listResources: async (...args) => {
      const [, kind, field, label, inNamespace] = args
      calls.push(
        [inNamespace, kind.plural, label, field].filter(Boolean).join(" "),
      )
      return answer(...args)
    },
    listNamespaces: async () => ({
      kind: "listed",
      names: ["shop"],
      truncated: false,
    }),
  }
  const current = {
    kind,
    table: list,
    tableAt: T,
    scope: namespace ? [namespace] : [],
    selectKind: () => {},
    setScope: () => {},
  }
  let columns: Record<string, string[]> = {}
  const rendered = renderHook(
    ({ changes, now, active }) =>
      useResourceSearch(
        api,
        "c1",
        current,
        active,
        kinds,
        namespace,
        0,
        changes,
        now,
      ),
    {
      initialProps: { changes: 0, now: T, active: true },
      wrapper: ({ children }: { children: ReactNode }) => (
        <SavedColumnsContext value={columns}>
          <RefreshModeContext value={mode}>{children}</RefreshModeContext>
        </SavedColumnsContext>
      ),
    },
  )
  const type = async (text: string, wait = NAMESPACE_CHECK_DELAY_MS) => {
    act(() => rendered.result.current.setText(text))
    await act(() => vi.advanceTimersByTimeAsync(wait))
  }
  const names = () =>
    rendered.result.current.table?.rows.map(({ name }) => name)
  const setColumns = async (next: string[], active = true) => {
    columns = { "/v1/pods": next }
    rendered.rerender({ changes: 0, now: T, active })
    await act(() => vi.advanceTimersByTimeAsync(NAMESPACE_CHECK_DELAY_MS))
  }
  return { ...rendered, calls, type, names, setColumns }
}

it("with a list that is not cut off, writing conditions only filters locally and adds no requests", async () => {
  const { calls, type, names, result } = renderFields(() => table([]), {
    list: table(FIRST),
  })
  await type("kind=Pod label:app=web node=n1 ")
  expect(names()).toEqual(["web-1"])
  expect(calls).toEqual([])
  expect(result.current.narrowed).toBeNull()
  expect(result.current.pending).toBe(false)
})

it("with a cut-off list, sends only finished conditions and also gets rows beyond the limit, filtering the head while typing", async () => {
  const { calls, type, names, result } = renderFields(() =>
    table([FIRST[0], BEYOND]),
  )
  for (const text of ["kind=Pod label:app=w", "kind=Pod label:app=web"])
    await type(text, 5_000)
  expect(calls).toEqual([])
  expect(names()).toEqual(["web-1"])
  expect(result.current.unfinished).toBe(true)

  // Finishes with a space. Until reading finishes, shows rows found from the head, treated as not
  // caught up.
  act(() => result.current.setText("kind=Pod label:app=web "))
  expect(names()).toEqual(["web-1"])
  expect(result.current.pending).toBe(true)
  await act(() => vi.advanceTimersByTimeAsync(NAMESPACE_CHECK_DELAY_MS))
  expect(calls).toEqual(["pods app=web"])
  expect(names()).toEqual(["web-1", "web-9"])
  expect(result.current.totalCount).toBe(2)
  expect(result.current.pending).toBe(false)
  expect(result.current.unfinished).toBe(false)

  // Candidates are built from rows before conditions were passed.
  expect(result.current.source.labelValues?.("app")).toEqual(["db", "web"])

  // Even while adding a word, filters by the finished conditions. Removing the condition returns to
  // the original list.
  await type("kind=Pod label:app=web 9")
  expect(names()).toEqual(["web-9"])
  expect(calls).toHaveLength(1)
  await type("kind=Pod ")
  expect(names()).toEqual(["web-1", "db-1"])
  expect(result.current.narrowed).toBeNull()
})

it("sends the trailing word as finished too when Enter is pressed", async () => {
  const { calls, type, names, result } = renderFields(() => table([BEYOND]))
  await type("kind=Pod node=n9")
  expect(names()).toEqual([])
  // There is something to send, so the result is not settled yet.
  let final = true
  act(() => {
    final = result.current.submit()
  })
  expect(final).toBe(false)
  await act(() => vi.advanceTimersByTimeAsync(NAMESPACE_CHECK_DELAY_MS))
  expect(calls).toEqual(["pods spec.nodeName=n9"])
  expect(names()).toEqual(["web-9"])
  act(() => {
    final = result.current.submit()
  })
  expect(final).toBe(true)
  // If typing continues, even erasing back to the same text counts as mid-typing again.
  await type("kind=Pod node=n99")
  await type("kind=Pod node=n9")
  expect(result.current.unfinished).toBe(true)
  await type("kind=Pod node=n")
  expect(result.current.narrowed).toBeNull()
})

it("does not filter or send a key being typed until it becomes a key present in the read rows", async () => {
  const { calls, type, names, result } = renderFields(() => table([]))
  await type("kind=Pod label:ap")
  expect(names()).toEqual(["web-1", "db-1"])
  expect(result.current.pending).toBe(true)
  await type("kind=Pod label:app")
  expect(result.current.pending).toBe(false)
  // If no kind is decided, the all-kinds search does not start yet either.
  await type("label:zz")
  expect(result.current.searchingAll).toBe(false)
  expect(calls).toEqual([])
  await type("label:zz ")
  expect(result.current.searchingAll).toBe(true)
})

it("while composing with Japanese input, only shows the text and advances no filtering, kind switch or request", async () => {
  const { calls, type, names, result } = renderFields(() => table([]))
  await type("kind=Pod web")
  act(() => result.current.setText("へんかん", true))
  await act(() => vi.advanceTimersByTimeAsync(5_000))
  expect(result.current.text).toBe("へんかん")
  expect(result.current.appliedText).toBe("kind=Pod web")
  expect(result.current.searchingAll).toBe(false)
  expect(result.current.pending).toBe(true)
  expect(names()).toEqual(["web-1"])
  expect(calls).toEqual([])
  // Proceeds once confirmed.
  await type("変換")
  expect(result.current.searchingAll).toBe(true)
  expect(calls).toContain("pods")
})

it("keeps rows found from the head and the reason when the conditional read fails, and keeps previous results when a re-read fails", async () => {
  let fail = true
  const { type, names, result } = renderFields(() => {
    if (fail) throw new RefusedError(500, "boom")
    return table([BEYOND])
  })
  await type("kind=Pod label:app=web ")
  expect(names()).toEqual(["web-1"])
  expect(result.current.narrowed).toMatchObject({ read: null, error: "boom" })
  expect(result.current.pending).toBe(false)

  fail = false
  await act(() => vi.advanceTimersByTimeAsync(AUTO_REFRESH_MS))
  expect(names()).toEqual(["web-9"])
  fail = true
  await act(() => vi.advanceTimersByTimeAsync(AUTO_REFRESH_MS))
  expect(names()).toEqual(["web-9"])
  expect(result.current.narrowed?.error).toBe("boom")
})

it("does not request a refused (403) conditional read in the background, and requests it on Refresh and on changes in this tab", async () => {
  const { calls, type, result, rerender } = renderFields(() => {
    throw new RefusedError(403, "forbidden")
  })
  await type("kind=Pod label:app=web ", 5 * AUTO_REFRESH_MS)
  expect(calls).toHaveLength(1)
  expect(result.current.narrowed?.refused).toBe(true)
  act(() => result.current.narrowed?.refresh())
  await act(() => vi.advanceTimersByTimeAsync(5 * AUTO_REFRESH_MS))
  expect(calls).toHaveLength(2)
  rerender({ changes: 1, now: T, active: true })
  await act(() => vi.advanceTimersByTimeAsync(5 * AUTO_REFRESH_MS))
  expect(calls).toHaveLength(3)
})

it("while Paused, does not re-read on an interval and re-reads once after ↻ or a change in this tab, not while hidden", async () => {
  const { calls, type, result, rerender } = renderFields(
    () => table([BEYOND]),
    { mode: "paused" },
  )
  await type("kind=Pod label:app=web ", 10 * AUTO_REFRESH_MS)
  expect(calls).toHaveLength(1)
  act(() => result.current.narrowed?.refresh())
  expect(result.current.narrowed?.loading).toBe(true)
  await act(() => vi.advanceTimersByTimeAsync(0))
  expect(result.current.narrowed?.loading).toBe(false)
  expect(calls).toHaveLength(2)
  rerender({ changes: 1, now: T, active: true })
  await act(() => vi.advanceTimersByTimeAsync(10 * AUTO_REFRESH_MS))
  expect(calls).toHaveLength(3)
  // Hiding and showing again does not read. Changes while hidden are read on return.
  rerender({ changes: 1, now: T, active: false })
  rerender({ changes: 1, now: T, active: true })
  await act(() => vi.advanceTimersByTimeAsync(0))
  expect(calls).toHaveLength(3)
  rerender({ changes: 2, now: T, active: false })
  await act(() => vi.advanceTimersByTimeAsync(0))
  expect(calls).toHaveLength(3)
  rerender({ changes: 2, now: T, active: true })
  await act(() => vi.advanceTimersByTimeAsync(0))
  expect(calls).toHaveLength(4)
})

it("advances elapsed times from when read with conditions, and judges age< by the advanced values", async () => {
  const { type, names, result, rerender } = renderFields(
    () => table([row("web-9", "web", { age: "10m" })]),
    { mode: "paused" },
  )
  // Reads with conditions 1 hour after reading the original list.
  vi.setSystemTime(T + 3_600_000)
  await type("kind=Pod label:app=web age<15m")
  const readAt = result.current.narrowed?.read?.readAt ?? 0
  rerender({ changes: 0, now: readAt + 60_000, active: true })
  expect(result.current.table?.rows[0].cells[2]).toBe("11m")
  rerender({ changes: 0, now: readAt + 600_000, active: true })
  expect(names()).toEqual([])
})

it("in an all-kinds search, re-reads only cut-off kinds with conditions, adding spec.nodeName only to Pods", async () => {
  let fail = false
  const { calls, type, result } = renderFields((_id, kind, field, label) => {
    if (!field && !label) return table(FIRST, kind.kind === "Pod")
    if (fail) throw new RefusedError(500, "boom")
    return table([FIRST[0], BEYOND])
  })
  await type("label:app=web ")
  await act(() => vi.advanceTimersByTimeAsync(NAMESPACE_CHECK_DELAY_MS))
  expect(calls).toEqual(["pods", "services", "pods app=web"])
  expect(
    result.current.groups.map(({ kind, table }) => [
      kind.kind,
      table.rows.map(({ name }) => name),
    ]),
  ).toEqual([
    ["Pod", ["web-1", "web-9"]],
    ["Service", ["web-1"]],
  ])
  expect(result.current.truncated).toEqual([])

  // Even on failure, keeps the results and adds the reason.
  fail = true
  await act(() => vi.advanceTimersByTimeAsync(SEARCH_REFRESH_MS))
  expect(result.current.hitCount).toBe(3)
  expect(result.current.failed).toMatchObject([
    { kind: "Pods", reason: "boom", refused: false },
  ])
})

it("with namespace-limited permissions, a search from a label also reads only that namespace's URL", async () => {
  const { calls, result } = renderFields(() => table(FIRST), {
    namespace: "dev",
  })
  act(() => result.current.showNamespace("shop", { key: "app", value: "web" }))
  await act(() => vi.advanceTimersByTimeAsync(NAMESPACE_CHECK_DELAY_MS))
  expect(result.current.text).toBe("namespace=shop label:app=web ")
  expect(calls).toEqual(["shop pods", "shop services"])
  // From a resource without namespaces, puts in only the label condition.
  act(() => result.current.showNamespace(null, { key: "app", value: "" }))
  expect(result.current.text).toBe('label:app="" ')
})

it("adds a column value to the conditions", async () => {
  const { result } = renderFields(() => table([]))
  act(() => result.current.setText("kind=Pod a OR b"))
  act(() => result.current.narrowBy("node", "<none>"))
  expect(result.current.text).toBe("kind=Pod (a OR b) node=<none> ")
})

it("keeps a condition finished with Enter as finished when widening to all kinds or selecting a kind again", async () => {
  const { calls, result, type } = renderFields((_id, kind, _field, label) =>
    label ? table([FIRST[0], BEYOND]) : table(FIRST, kind.kind === "Pod"),
  )
  const settle = () =>
    act(() => vi.advanceTimersByTimeAsync(2 * NAMESPACE_CHECK_DELAY_MS))
  await type("kind=Pod label:app=web")
  act(() => {
    result.current.submit()
  })
  await settle()
  expect(calls).toEqual(["pods app=web"])
  act(() => result.current.searchAll())
  expect(result.current.text).toBe("label:app=web ")
  await settle()
  expect(calls).toContain("services")
  expect(result.current.unfinished).toBe(false)
  expect(result.current.groups[0].table.rows.map(({ name }) => name)).toEqual([
    "web-1",
    "web-9",
  ])
  act(() => result.current.selectKind(POD_KIND))
  expect(result.current.text).toBe("kind=Pod label:app=web ")

  // A later kind term is removed, and a finished condition ends up at the end.
  await type("label:app=web kind=Pod")
  act(() => result.current.searchAll())
  expect(result.current.text).toBe("label:app=web ")
  // Unfinished conditions are left as they are.
  await type("kind=Pod label:app=we")
  act(() => result.current.searchAll())
  expect(result.current.text).toBe("label:app=we")
})

it("does not make an unapplied label:<key> a condition even when a column value is added", async () => {
  const { result, type } = renderFields(() => table([]), {
    list: table(FIRST),
  })
  await type("kind=Pod label:ap")
  act(() => result.current.narrowBy("node", "n1"))
  expect(result.current.text).toBe("kind=Pod node=n1 ")
})

it("treats a condition sent with Enter with an unclosed quote as finished", async () => {
  const { calls, result, type } = renderFields(() => table([BEYOND]))
  await type('kind=Pod label:app="web')
  expect(result.current.unfinished).toBe(true)
  act(() => {
    result.current.submit()
  })
  await act(() => vi.advanceTimersByTimeAsync(NAMESPACE_CHECK_DELAY_MS))
  expect(calls).toEqual(["pods app=web"])
  expect(result.current.unfinished).toBe(false)
})

it("in an all-kinds search, reads an annotation column that any kind shows as a field, even if the viewed kind lacks it", async () => {
  const annotated = (name: string, team: string) => ({
    ...row(name, "web"),
    object: { metadata: { annotations: { team } } },
  })
  const { result, type, setColumns } = renderFields(
    (_id, kind) =>
      table(
        kind.kind === "Pod"
          ? [annotated("web-1", "web"), annotated("db-1", "db")]
          : [annotated("svc", "db")],
      ),
    { kind: SERVICE_KIND, list: table([]) },
  )
  await setColumns(["Name", "annotation:team"])
  await type("annotation:team=web ")
  expect(
    result.current.groups.map(({ kind, table }) => [
      kind.kind,
      table.rows.map(({ name }) => name),
    ]),
  ).toEqual([["Pod", ["web-1"]]])
})

it("reads columns the UI adds as fields only for kinds that have them", async () => {
  const { result, type } = renderFields(() => table([]), {
    list: table(FIRST),
    kind: SERVICE_KIND,
  })
  await type("kind=Service images=nginx ")
  expect(result.current.hints).toMatchObject([
    { type: "unknown-field", field: "images" },
  ])
})

it.each([
  ["a table read with conditions", "kind=Pod label:app=web ", "pods app=web"],
  ["the all-kinds search", "web ", "pods"],
])(
  "re-reads %s exactly once to request values when an annotation column is added, even with the refresh mode Paused",
  async (_, text, url) => {
    const fields: (readonly string[] | undefined)[] = []
    const { calls, type, setColumns } = renderFields(
      (...args) => {
        if (args[1].kind === "Pod") fields.push(args[5])
        return table(FIRST)
      },
      { mode: "paused", list: table(FIRST, true) },
    )
    await type(text)
    const pods = () => calls.filter((call) => call === url)
    expect(pods()).toHaveLength(1)

    // The label column can be built from the rows already read.
    await setColumns(["Name", "label:app"])
    expect(pods()).toHaveLength(1)
    await setColumns(["Name", "annotation:team/owner"])
    expect(pods()).toHaveLength(2)
    expect(fields[1]).toContain("metadata/annotations/team~1owner")
    await act(() => vi.advanceTimersByTimeAsync(5_000))
    expect(pods()).toHaveLength(2)
  },
)

it("does not re-read the all-kinds search in a hidden tab, even with an added annotation column, until back on screen", async () => {
  const { calls, type, setColumns, rerender } = renderFields(
    () => table(FIRST),
    { mode: "paused" },
  )
  await type("web ")
  const before = calls.length
  rerender({ changes: 0, now: T, active: false })
  await setColumns(["annotation:team/owner"], false)
  expect(calls).toHaveLength(before)
  await setColumns(["annotation:team/owner"])
  expect(calls).toHaveLength(before * 2)
})
