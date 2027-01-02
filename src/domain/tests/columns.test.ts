import { expect, it } from "vitest"
import {
  availableColumns,
  cellText,
  columnWidths,
  moveColumn,
  nextSort,
  shownColumns,
  sortRows,
  sortValue,
  toggleColumn,
  withUnavailableColumns,
} from "@/domain/columns"
import type { ResourceTable } from "@/domain/resource"

const PODS: ResourceTable = {
  columns: ["Namespace", "Name", "Status", "Age"],
  wideColumns: ["IP", "Node"],
  rows: [
    {
      key: "u1",
      name: "web",
      namespace: "default",
      cells: ["default", "web", "Running", "5d"],
      wideCells: ["10.0.0.1", "node-1"],
    },
  ],
  truncated: false,
}

it("selectable columns are ordered standard, ones added before Age, then wide", () => {
  expect(availableColumns(PODS, ["CPU", "Memory"])).toEqual([
    "Namespace",
    "Name",
    "Status",
    "CPU",
    "Memory",
    "Age",
    "IP",
    "Node",
  ])
  // In a table without Age, added after the standard columns.
  expect(
    availableColumns({ ...PODS, columns: ["Name"], wideColumns: [] }, ["CPU"]),
  ).toEqual(["Name", "CPU"])
})

it("with nothing saved, shows the default columns without wide ones", () => {
  expect(shownColumns(PODS, ["CPU"])).toEqual([
    "Namespace",
    "Name",
    "Status",
    "CPU",
    "Age",
  ])
})

it("shows saved columns in the saved order, skipping ones not in the table", () => {
  expect(shownColumns(PODS, ["CPU"], ["Node", "Name", "Gone", "CPU"])).toEqual([
    "Node",
    "Name",
    "CPU",
  ])
  // If none remain, return to the default.
  expect(shownColumns(PODS, [], ["Gone", "CPU"])).toEqual([
    "Namespace",
    "Name",
    "Status",
    "Age",
  ])
})

it("if saved columns are duplicated, keeps only the first", () => {
  expect(shownColumns(PODS, [], ["Name", "Node", "Name"])).toEqual([
    "Name",
    "Node",
  ])
})

it("changing and saving columns keeps saved columns absent from the current table in place", () => {
  const available = ["Name", "Status", "Age"]
  const saved = ["Namespace", "Name", "Gone", "Age"]

  // Add a column.
  expect(
    withUnavailableColumns(saved, available, ["Name", "Age", "Status"]),
  ).toEqual(["Namespace", "Name", "Gone", "Age", "Status"])
  // Move it. Put it back after the column that preceded it at save time.
  expect(withUnavailableColumns(saved, available, ["Age", "Name"])).toEqual([
    "Namespace",
    "Age",
    "Name",
    "Gone",
  ])
  // Hidden columns (present in the table) are not restored.
  expect(
    withUnavailableColumns(["Name", "Status"], available, ["Name"]),
  ).toEqual(["Name"])
  // When the preceding column is hidden, put it after an even earlier remaining column. It does not
  // jump to the start.
  expect(
    withUnavailableColumns(["Name", "Status", "Gone"], available, ["Name"]),
  ).toEqual(["Name", "Gone"])
})

it("shows and hides columns. The last one cannot be hidden", () => {
  expect(toggleColumn(["Name", "Age"], "Node")).toEqual(["Name", "Age", "Node"])
  expect(toggleColumn(["Name", "Age"], "Name")).toEqual(["Age"])
  expect(toggleColumn(["Age"], "Age")).toEqual(["Age"])
})

it("moves columns left and right, not past the ends", () => {
  expect(moveColumn(["A", "B", "C"], "B", -1)).toEqual(["B", "A", "C"])
  expect(moveColumn(["A", "B", "C"], "B", 1)).toEqual(["A", "C", "B"])
  expect(moveColumn(["A", "B", "C"], "A", -1)).toEqual(["A", "B", "C"])
  expect(moveColumn(["A", "B", "C"], "C", 1)).toEqual(["A", "B", "C"])
})

it("looks up cell text from both standard and wide columns", () => {
  const [row] = PODS.rows
  expect(cellText(PODS, row, "Status")).toBe("Running")
  expect(cellText(PODS, row, "Node")).toBe("node-1")
  expect(cellText(PODS, row, "CPU")).toBe("")
})

it("the sort value turns durations into seconds and others into lowercase text", () => {
  expect(sortValue("19m")).toBe(19 * 60)
  expect(sortValue("5d3h")).toBe(5 * 86400 + 3 * 3600)
  expect(sortValue("2y")).toBe(2 * 365 * 86400)
  expect(sortValue("Running")).toBe("running")
  expect(sortValue("8 (2m ago)")).toBe("8 (2m ago)")
  expect(sortValue("")).toBe("")
})

it("numbers within text are compared as numbers", () => {
  const sorted = (texts: string[]) => sortRows(texts, sortValue, false)

  expect(sorted(["web-10", "web-2", "api"])).toEqual(["api", "web-2", "web-10"])
  expect(sorted(["13 (3m ago)", "2", "0"])).toEqual(["0", "2", "13 (3m ago)"])
  expect(sorted(["10/10", "2/3"])).toEqual(["2/3", "10/10"])
})

it("sorts text in the same order as localeCompare with numeric, keeping the order of equal values", () => {
  const texts = [
    "web-10",
    "web-2",
    "",
    "Web-2",
    "web-02",
    "api",
    "API",
    "web-2",
    "éclair",
    "eclair",
    "a_b",
    "a-b",
    "",
    "10.0.0.10",
    "10.0.0.9",
  ]
  // Each row remembers where it was, so that rows with equal values can be told apart.
  const rows = texts.map((text, at) => ({ text, at }))
  const expected = (descending: boolean) => [
    ...rows
      .filter(({ text }) => text !== "")
      .sort((a, b) => {
        const order = a.text.localeCompare(b.text, undefined, { numeric: true })
        return descending ? -order : order
      }),
    ...rows.filter(({ text }) => text === ""),
  ]

  for (const descending of [false, true])
    expect(sortRows(rows, ({ text }) => text, descending)).toEqual(
      expected(descending),
    )
})

it("each press of a header cycles ascending, descending, unsorted", () => {
  const ascending = nextSort(null, "Age")
  expect(ascending).toEqual({ column: "Age", descending: false })
  const descending = nextSort(ascending, "Age")
  expect(descending).toEqual({ column: "Age", descending: true })
  expect(nextSort(descending, "Age")).toBeNull()
  // Pressing another column starts from ascending of that column.
  expect(nextSort(descending, "Name")).toEqual({
    column: "Name",
    descending: false,
  })
})

it("sorts rows, putting rows without a value last regardless of direction", () => {
  const rows = [
    { name: "b", age: "5d" },
    { name: "none", age: null },
    { name: "a", age: "19m" },
    { name: "c", age: "3h" },
  ]
  const byAge = (row: { age: string | null }) =>
    row.age === null ? null : sortValue(row.age)

  expect(sortRows(rows, byAge, false).map((row) => row.name)).toEqual([
    "a",
    "c",
    "b",
    "none",
  ])
  expect(sortRows(rows, byAge, true).map((row) => row.name)).toEqual([
    "b",
    "c",
    "a",
    "none",
  ])
  // The original order is not changed.
  expect(rows[0].name).toBe("b")
})

it("puts numbers before text, reversed when descending. Empty strings go last regardless of direction", () => {
  const texts = ["", "b", "5d", "a", "19m"]

  expect(sortRows(texts, sortValue, false)).toEqual(["19m", "5d", "a", "b", ""])
  expect(sortRows(texts, sortValue, true)).toEqual(["b", "a", "5d", "19m", ""])
})

it("sorts <invalid> (negative age) as newer than any duration", () => {
  const texts = ["5m", "<invalid>", "0s"]
  expect(sortRows(texts, sortValue, false)).toEqual(["<invalid>", "0s", "5m"])
  expect(sortRows(texts, sortValue, true)).toEqual(["5m", "0s", "<invalid>"])
})

it("<none> goes last regardless of direction, like empty", () => {
  const texts = ["<none>", "b", "5d", "a"]

  expect(sortValue("<none>")).toBe("")
  expect(sortRows(texts, sortValue, false)).toEqual(["5d", "a", "b", "<none>"])
  expect(sortRows(texts, sortValue, true)).toEqual(["b", "a", "5d", "<none>"])
})

it("columnWidths returns the max characters of header and cells per column, header length for added or absent ones", () => {
  const table: ResourceTable = {
    ...PODS,
    rows: [
      ...PODS.rows,
      {
        key: "u2",
        name: "a-much-longer-name",
        namespace: "kube-system",
        cells: ["kube-system", "a-much-longer-name", "Pending", "12d"],
        wideCells: ["10.0.0.200", "n"],
      },
    ],
  }
  expect(
    columnWidths(table, ["Name", "Age", "Node", "IP", "CPU", "Missing"]),
  ).toEqual([18, 3, 6, 10, 3, 7])
})

it("ResourceQuota Used goes before the long Request; other added columns go before Age in the order passed", () => {
  const quotas = {
    columns: ["Namespace", "Name", "Request", "Limit", "Age"],
    rows: [],
    truncated: false,
  }
  expect(availableColumns(quotas, ["Used"])).toEqual([
    "Namespace",
    "Name",
    "Used",
    "Request",
    "Limit",
    "Age",
  ])
  expect(
    availableColumns({ ...quotas, columns: ["Name", "Age"] }, ["A", "B"]),
  ).toEqual(["Name", "A", "B", "Age"])
})

it("PersistentVolumeClaim Used by goes before the long-named Volume. The saved order is unchanged", () => {
  const claims = {
    columns: ["Namespace", "Name", "Status", "Volume", "Capacity", "Age"],
    rows: [],
    truncated: false,
  }
  expect(shownColumns(claims, ["Used by"])).toEqual([
    "Namespace",
    "Name",
    "Status",
    "Used by",
    "Volume",
    "Capacity",
    "Age",
  ])
  const saved = ["Name", "Volume", "Used by"]
  expect(shownColumns(claims, ["Used by"], saved)).toEqual(saved)
})
