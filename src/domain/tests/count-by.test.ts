import { expect, it } from "vitest"
import { countableColumns, countBy, isSearchable } from "@/domain/count-by"
import type { ResourceTable } from "@/domain/resource"

const TABLE: ResourceTable = {
  columns: ["Namespace", "Name", "Status", "Restarts", "Age", "種類"],
  wideColumns: ["IP", "Node", "Nominated Node"],
  rows: [
    ["a", "Running", "0", "5d", "n1"],
    ["b", "Running", "1 (3d ago)", "5d", "n1"],
    ["c", "Failed", "0", "5d", "n2"],
    ["d", "Running", "0", "5d", "<none>"],
    ["e", "Failed", "0", "5d", "n1"],
    ["f", "", "0", "5d", "n1"],
  ].map(([name, status, restarts, age, node], at) => ({
    key: name,
    name,
    namespace: "shop",
    cells: ["shop", name, status, restarts, age, "x"],
    wideCells: [`10.0.0.${at}`, node, "<none>"],
  })),
  truncated: false,
}

it("counts only columns with repeated values", () => {
  // Name and IP differ per row, and Age and Restarts change over time. Columns without values and
  // columns that cannot be field names are also excluded.
  expect(countableColumns(TABLE)).toEqual(["Namespace", "Status", "Node"])
  expect(countableColumns({ ...TABLE, rows: [] })).toEqual([])
})

it("lists counts per value, most first", () => {
  expect(countBy(TABLE, "Status")).toEqual([
    { value: "Running", count: 3 },
    { value: "Failed", count: 2 },
    { value: "", count: 1 },
  ])
  expect(countBy(TABLE, "Node").map(({ value }) => value)).toEqual([
    "n1",
    "<none>",
    "n2",
  ])
  expect(["", 'a"b', "<none>"].map(isSearchable)).toEqual([false, false, true])
})
