import { expect, it } from "vitest"
import { diffLists, diffText, isComparable } from "@/domain/list-diff"
import type { ResourceTable } from "@/domain/resource"

const list = (
  rows: [key: string, namespace: string, ...cells: string[]][],
  { truncated = false, unsure = [] as string[] } = {},
) => ({
  table: {
    columns: ["Name", "Status", "Restarts", "Age"],
    wideColumns: ["Images"],
    rows: rows.map(([key, namespace, ...cells]) => ({
      key,
      name: cells[0],
      namespace,
      cells: cells.slice(0, 4),
      wideCells: cells.slice(4),
    })),
    truncated,
  } satisfies ResourceTable,
  at: 0,
  unsure,
})

it("compares values excluding elapsed time, and returns the previous values of changed columns", () => {
  const before = list([
    ["1", "a", "same", "Running", "3 (10s ago)", "5m", "v1"],
    ["2", "a", "crash", "Running", "3 (10s ago)", "5m", "v1"],
    ["3", "a", "image", "Running", "0", "<none>", "v1"],
  ])
  const after = list([
    ["1", "a", "same", "Running", "3 (4m ago)", "9m", "v1"],
    ["2", "a", "crash", "Error", "4 (1s ago)", "9m", "v1"],
    ["3", "a", "image", "Running", "0", "4s", "v2"],
  ])
  const { changed, added, gone, unsure } = diffLists(before, after)
  expect([...changed].map(([key, was]) => [key, [...was]])).toEqual([
    [
      "2",
      [
        ["Status", "Running"],
        ["Restarts", "3"],
      ],
    ],
    // Gaining a period during which there was no value counts as a change.
    [
      "3",
      [
        ["Age", "<none>"],
        ["Images", "v1"],
      ],
    ],
  ])
  expect(added.size).toBe(0)
  expect(gone).toEqual([])
  expect(unsure).toBeNull()
})

it("counts as a change even a value readable as a duration if it is not an elapsed-time column", () => {
  const vpa = (cpu: string, backup: string, duration: string) => ({
    table: {
      columns: ["Name", "CPU", "Last Backup", "Duration"],
      elapsedColumns: ["Last Backup"],
      rows: [
        {
          key: "1",
          name: "x",
          namespace: "a",
          cells: ["x", cpu, backup, duration],
        },
      ],
      truncated: false,
    },
    at: 0,
    unsure: [],
  })
  const { changed } = diffLists(vpa("25m", "5m", "3s"), vpa("587m", "9m", "8s"))
  expect([...(changed.get("1") ?? [])]).toEqual([["CPU", "25m"]])
})

it("identifies a Pod recreated with the same name by uid, splitting it into a gone row and a new row", () => {
  const { changed, added, gone } = diffLists(
    list([["old", "a", "db-0", "Running", "0", "5m", ""]]),
    list([["new", "a", "db-0", "Running", "0", "5s", ""]]),
  )
  expect(changed.size).toBe(0)
  expect([...added]).toEqual(["new"])
  expect(gone.map(({ key }) => key)).toEqual(["old"])
})

it("when cut off or unreadable per namespace, leaves only that namespace's additions and removals uncounted", () => {
  const { added, gone, unsure } = diffLists(
    list([
      ["1", "a", "x", "Running", "0", "5m", ""],
      ["2", "b", "y", "Running", "0", "5m", ""],
    ]),
    list(
      [
        ["3", "a", "p", "Running", "0", "5m", ""],
        ["4", "b", "q", "Running", "0", "5m", ""],
      ],
      { truncated: true, unsure: ["b"] },
    ),
  )
  expect([...added]).toEqual(["3"])
  expect(gone.map(({ key }) => key)).toEqual(["1"])
  expect(unsure).toEqual(["b"])
})

it("omits zero counts from the count sentence and writes the range that cannot be decided", () => {
  const none = { changed: 0, added: 0, gone: 0 }
  expect(diffText("14:05", { changed: 3, added: 2, gone: 1 }, null)).toBe(
    "Since 14:05: 3 changed, 2 new, 1 gone.",
  )
  expect(diffText("14:05", none, null)).toBe("Since 14:05: no changes found.")
  expect(diffText("14:05", { ...none, changed: 1 }, "all")).toBe(
    "Since 14:05: 1 changed. Can't tell which rows are new or gone, because the list was cut at its limit.",
  )
  expect(diffText("14:05", none, ["b", "c"])).toBe(
    "Since 14:05: no changes found. Can't tell which rows are new or gone in b, c.",
  )
})

it("cannot compare lists with rows whose key is a position", () => {
  const { table } = list([["uid", "a", "x", "", "", "", ""]])
  expect(isComparable(table)).toBe(true)
  for (const key of ["0", "team-a/12"])
    expect(isComparable({ ...table, rows: [{ ...table.rows[0], key }] })).toBe(
      false,
    )
})
