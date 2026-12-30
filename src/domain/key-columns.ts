import { LAST_APPLIED } from "@/domain/manifest"
import type { ResourceRow, ResourceTable } from "@/domain/resource"
import { annotationsOf, labelsOf } from "@/domain/row-labels"

// Turns labels and annotations into list columns. The columns setting stores them by name with this
// prefix.
export const LABEL_COLUMN = "label:"
export const ANNOTATION_COLUMN = "annotation:"

export const isKeyColumn = (name: string) =>
  name.startsWith(LABEL_COLUMN) || name.startsWith(ANNOTATION_COLUMN)

// Annotation keys added as columns. last-applied-configuration is the whole manifest, so it is not
// read even if written into the settings by hand.
export const annotationKeys = (columns: readonly string[] = []): string[] =>
  columns
    .filter((name) => name.startsWith(ANNOTATION_COLUMN))
    .map((name) => name.slice(ANNOTATION_COLUMN.length))
    .filter((key) => key !== "" && key !== LAST_APPLIED)

// Adds the label and annotation columns among the saved columns to the table in the same form as -o
// wide columns, so that sorting, width, Count by, copying and naming in search treat them like
// other columns. Rows without a value get an empty string (placed last when sorting).
export function withKeyColumns(
  table: ResourceTable,
  saved: readonly string[] = [],
): ResourceTable {
  const names = [...new Set(saved.filter(isKeyColumn))]
  if (names.length === 0) return table
  const wide = table.wideColumns ?? []
  const keyValue = (row: ResourceRow, name: string) =>
    name.startsWith(LABEL_COLUMN)
      ? (labelsOf(row)?.get(name.slice(LABEL_COLUMN.length)) ?? "")
      : (annotationsOf(row)?.get(name.slice(ANNOTATION_COLUMN.length)) ?? "")
  return {
    ...table,
    wideColumns: [...wide, ...names],
    rows: table.rows.map((row) => ({
      ...row,
      wideCells: [
        ...wide.map((_, at) => row.wideCells?.[at] ?? ""),
        ...names.map((name) => keyValue(row, name)),
      ],
    })),
  }
}

export interface KeyCount {
  key: string
  // Number of rows that have the key.
  count: number
}

// Keys on the rows and the number of rows that have them, most first. Null if there are rows but
// presence cannot be decided for any of them (it cannot be said that none has any).
export function keyCounts(
  rows: readonly ResourceRow[],
  read: (row: ResourceRow) => ReadonlyMap<string, string> | null,
): KeyCount[] | null {
  const counts = new Map<string, number>()
  let known = rows.length === 0
  for (const row of rows) {
    const values = read(row)
    if (values === null) continue
    known = true
    for (const key of values.keys()) counts.set(key, (counts.get(key) ?? 0) + 1)
  }
  if (!known) return null
  return [...counts]
    .map(([key, count]) => ({ key, count }))
    .sort((a, b) => b.count - a.count || a.key.localeCompare(b.key))
}
