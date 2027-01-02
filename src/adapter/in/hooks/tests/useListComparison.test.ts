import { cleanup, renderHook } from "@testing-library/react"
import { afterEach, expect, it } from "vitest"
import type { ReadList } from "@/adapter/in/hooks/useListChanges"
import { useListComparison } from "@/adapter/in/hooks/useListComparison"
import {
  POD_KIND,
  type ResourceRow,
  type ResourceTable,
} from "@/domain/resource"

afterEach(cleanup)

const T = 1_700_000_000_000

const row = (name: string): ResourceRow => ({
  key: `uid-${name}`,
  name,
  namespace: "a",
  cells: [name],
})

const tableOf = (rows: ResourceRow[]): ResourceTable => ({
  columns: ["Name"],
  rows,
  truncated: false,
})

const read = (table: ResourceTable, at: number): ReadList => ({
  tableKey: "pods|",
  table,
  removed: [],
  gaps: [],
  cappedIn: [],
  readAt: T + at,
  tableAt: T,
})

const everything = (table: ResourceTable) => table

it("returns the same array of disappeared rows while the list and the search stay the same", () => {
  const first = tableOf([row("x"), row("y")])
  const second = tableOf([row("x")])
  const { result, rerender } = renderHook(
    ({ list, filter }) =>
      useListComparison(
        { ...list, kind: POD_KIND },
        { shown: list.table, filter, paused: false },
      ),
    { initialProps: { list: read(first, 0), filter: everything } },
  )
  rerender({ list: read(second, 10_000), filter: everything })
  const kept = result.current.keptGone
  expect(kept).toEqual([row("y")])

  // Only known to be fresh: the same table, read later.
  rerender({ list: read(second, 20_000), filter: everything })
  expect(result.current.keptGone).toBe(kept)

  // Another search is applied to the disappeared rows.
  rerender({
    list: read(second, 20_000),
    filter: (table) => ({ ...table, rows: [] }),
  })
  expect(result.current.keptGone).toEqual([])
})
