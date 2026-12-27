import { expect, it } from "vitest"
import { annotationKeys, keyCounts, withKeyColumns } from "@/domain/key-columns"
import type { ResourceTable } from "@/domain/resource"
import { RESOURCE_KINDS } from "@/domain/resource"
import { listFieldsOf } from "@/domain/row-fields"
import { labelsOf } from "@/domain/row-labels"

const row = (name: string, metadata?: object) => ({
  key: name,
  name,
  namespace: "default",
  cells: [name],
  ...(metadata ? { object: { metadata } } : {}),
})
const TABLE: ResourceTable = {
  columns: ["Name"],
  rows: [
    row("a", { labels: { app: "web" }, annotations: { "x/owner": "infra" } }),
    row("b", { labels: { app: "db", tier: "data" } }),
    row("c"),
  ],
  truncated: false,
}

it("adds label and annotation columns as -o wide columns, leaving rows without a value empty", () => {
  const table = withKeyColumns(TABLE, [
    "Name",
    "label:app",
    "annotation:x/owner",
  ])
  expect(table.wideColumns).toEqual(["label:app", "annotation:x/owner"])
  expect(table.rows.map((row) => row.wideCells)).toEqual([
    ["web", "infra"],
    ["db", ""],
    ["", ""],
  ])
  expect(withKeyColumns(TABLE, ["Name"])).toBe(TABLE)
})

it("requests annotation keys in JSON Pointer form, excluding last-applied", () => {
  const saved = [
    "annotation:x/a~b",
    "annotation:kubectl.kubernetes.io/last-applied-configuration",
  ]
  expect(annotationKeys(saved)).toEqual(["x/a~b"])
  expect(listFieldsOf(RESOURCE_KINDS[0], annotationKeys(saved))).toContain(
    "metadata/annotations/x~1a~0b",
  )
})

it("counts keys in order of the number of rows that have them", () => {
  expect(keyCounts(TABLE.rows, labelsOf)).toEqual([
    { key: "app", count: 2 },
    { key: "tier", count: 1 },
  ])
})

it("returns null rather than saying there are no keys when no row returns metadata", () => {
  const bare = { key: "a", name: "a", namespace: null, cells: ["a"] }
  expect(keyCounts([bare], labelsOf)).toBeNull()
  expect(keyCounts([], labelsOf)).toEqual([])
  expect(
    keyCounts([bare, { ...bare, object: { metadata: {} } }], labelsOf),
  ).toEqual([])
})
