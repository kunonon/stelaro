import { act, cleanup, renderHook } from "@testing-library/react"
import { afterEach, expect, it } from "vitest"
import {
  AWAY_MS,
  type ReadList,
  useListChanges,
} from "@/adapter/in/hooks/useListChanges"
import type { ResourceRow, ResourceTable } from "@/domain/resource"

afterEach(cleanup)

const T = 1_700_000_000_000

const row = (
  name: string,
  status = "Running",
  namespace = "a",
): ResourceRow => ({
  key: `uid-${name}`,
  name,
  namespace,
  cells: [namespace, name, status],
})

const table = (rows: ResourceRow[], truncated = false): ResourceTable => ({
  columns: ["Namespace", "Name", "Status"],
  rows,
  truncated,
})

const read = (
  rows: ResourceRow[],
  at: number,
  more: Partial<ReadList> = {},
): ReadList => ({
  tableKey: "pods|",
  table: table(rows),
  removed: [],
  gaps: [],
  cappedIn: [],
  readAt: T + at,
  tableAt: T + at,
  ...more,
})

const start = (first: ReadList) => {
  const rendered = renderHook((list: ReadList) => useListChanges(list), {
    initialProps: first,
  })
  return {
    ...rendered,
    gone: () => [...rendered.result.current.gone.values()],
    diff: () => {
      const { baseline } = rendered.result.current
      return (
        baseline && {
          kind: baseline.kind,
          at: baseline.at - T,
          changed: [...baseline.diff.changed.keys()],
          added: [...baseline.diff.added],
          gone: baseline.diff.gone.map(({ key }) => key),
        }
      )
    },
  }
}

it("keeps rows that disappeared while watching, with their last contents and the time range of disappearance, and removes them when found again", () => {
  const { rerender, gone } = start(read([row("x"), row("y")], 0))
  rerender(read([row("x")], 10_000))
  expect(gone()).toEqual([
    { row: row("y"), readAt: T, after: T, by: T + 10_000 },
  ])
  rerender(read([row("x"), row("y")], 20_000))
  expect(gone()).toEqual([])
})

it("keeps rows known from the watch to have disappeared with their contents just before, and does not add a discarded row again on the next change", () => {
  const { rerender, gone, result } = start(read([row("x"), row("y")], 0))
  const removed = [row("y", "Error"), row("brief", "Completed")]
  rerender(read([row("x")], 1_000, { removed }))
  expect(gone().map(({ row }) => [row.name, row.cells[2]])).toEqual([
    ["y", "Error"],
    // Rows that disappear before showing in the list.
    ["brief", "Completed"],
  ])
  act(() => result.current.clearGone())
  expect(gone()).toEqual([])
  rerender(read([row("x", "Error")], 2_000, { removed: [...removed] }))
  expect(gone()).toEqual([])
})

it("counts neither disappearance nor addition when only one namespace times out and returns the next time", () => {
  const both = [row("x"), row("z", "Running", "b")]
  const { rerender, gone, diff, result } = start(read(both, 0))
  act(() => result.current.setBaseline())
  const gaps = [{ namespace: "b", reason: "timed out" }]
  rerender(read([row("x")], 10_000, { gaps }))
  expect(gone()).toEqual([])
  expect(diff()).toMatchObject({ changed: [], added: [], gone: [] })
  rerender(read(both, 20_000))
  expect(gone()).toEqual([])
  expect(diff()).toMatchObject({ changed: [], added: [], gone: [] })
  // What actually disappeared while unreadable is found on the next successful read.
  rerender(read([row("x")], 30_000, { gaps }))
  rerender(read([row("x")], 40_000))
  expect(gone().map(({ row }) => row.name)).toEqual(["z"])
})

it("does not count rows of a namespace unreadable from the start as added when read later", () => {
  const gaps = [{ namespace: "b", reason: "timed out" }]
  const { rerender, diff, result } = start(read([row("x")], 0, { gaps }))
  act(() => result.current.setBaseline())
  rerender(read([row("x"), row("new"), row("z", "Running", "b")], 10_000))
  expect(diff()).toMatchObject({ added: ["uid-new"], gone: [] })
  expect(result.current.baseline?.diff.unsure).toEqual(["b"])
})

it("makes the previous list the automatic baseline when 5 minutes or more separate two successful reads, without keeping rows that disappeared in between", () => {
  const { rerender, diff, gone, result } = start(read([row("x"), row("y")], 0))
  rerender(read([row("x"), row("y")], AWAY_MS - 1))
  expect(diff()).toBeNull()
  rerender(read([row("x", "Error"), row("n")], AWAY_MS * 2))
  expect(diff()).toEqual({
    kind: "auto",
    at: AWAY_MS - 1,
    changed: ["uid-x"],
    added: ["uid-n"],
    gone: ["uid-y"],
  })
  expect(gone()).toEqual([])
  act(() => result.current.clearBaseline())
  expect(diff()).toBeNull()
})

it("does not create an automatic baseline even if the watch reconnects 3 times, 5 minutes apart", () => {
  const { rerender, diff } = start(read([row("x")], 0))
  let same = read([row("x")], 0)
  for (let round = 1; round <= 3; round += 1) {
    // While connected, the time it was known to be fresh advances even if the contents are the
    // same.
    for (let minute = 1; minute < 5; minute += 1)
      rerender({ ...same, readAt: T + (round - 1) * AWAY_MS + minute * 60_000 })
    same = read([row("x")], round * AWAY_MS)
    rerender(same)
  }
  expect(diff()).toBeNull()
})

it("prefers a manual baseline over the automatic one, remembers it per kind and scope, and does not count a scope switch as disappearance", () => {
  const { rerender, diff, gone, result } = start(read([row("x"), row("y")], 0))
  act(() => result.current.setBaseline())
  rerender(read([row("x")], 1_000, { tableKey: "pods|a" }))
  expect(gone()).toEqual([])
  expect(diff()).toBeNull()
  rerender(read([row("x", "Error"), row("y")], AWAY_MS * 3))
  expect(diff()).toMatchObject({ kind: "manual", at: 0, changed: ["uid-x"] })
})

it("does not count additions or removals in a list cut off at the limit, nor decide that rows no longer visible disappeared", () => {
  const cut = (rows: ResourceRow[], at: number) => ({
    ...read(rows, at),
    table: table(rows, true),
  })
  const { rerender, diff, gone, result } = start(cut([row("x"), row("y")], 0))
  act(() => result.current.setBaseline())
  rerender(cut([row("x", "Error"), row("z")], 1_000))
  expect(gone()).toEqual([])
  expect(diff()).toMatchObject({ changed: ["uid-x"], added: [], gone: [] })
  expect(result.current.baseline?.diff.unsure).toBe("all")
})

it("cannot set a baseline or keep disappeared rows for a list without uids (keys are positions)", () => {
  const numbered = (names: string[]) =>
    names.map((name, at) => ({ ...row(name), key: String(at) }))
  const { rerender, gone, result } = start(read(numbered(["x", "y"]), 0))
  expect(result.current.canSet).toBe(false)
  rerender(read(numbered(["y"]), 1_000))
  expect(gone()).toEqual([])
})
