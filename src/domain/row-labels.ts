import { record } from "@/domain/json"
import type { ResourceRow } from "@/domain/resource"

export interface Label {
  key: string
  value: string
}

// Row labels. Only fields requested by the list (row-fields.ts) are present. Rows without metadata
// (extension APIs that do not return it) are null, since presence cannot be decided.
export const labelsOf = (row: ResourceRow) => entriesOf(row, "labels")

// Row annotations. Only keys requested by the list (those added as annotation columns) are present.
export const annotationsOf = (row: ResourceRow) => entriesOf(row, "annotations")

function entriesOf(
  row: ResourceRow,
  field: "labels" | "annotations",
): ReadonlyMap<string, string> | null {
  const { metadata } = record(row.object)
  if (typeof metadata !== "object" || metadata === null) return null
  return new Map(
    Object.entries(record(record(metadata)[field])).map(([key, value]) => [
      key,
      String(value),
    ]),
  )
}

const byCount = (counts: ReadonlyMap<string, number>) =>
  [...counts]
    .sort(([a, x], [b, y]) => y - x || a.localeCompare(b))
    .map(([name]) => name)

// Keys on rows, listed by how many rows have them.
export function labelKeys(rows: Iterable<ResourceRow>): string[] {
  const counts = new Map<string, number>()
  for (const row of rows)
    for (const key of labelsOf(row)?.keys() ?? [])
      counts.set(key, (counts.get(key) ?? 0) + 1)
  return byCount(counts)
}

// Values of that key's label, listed by how many rows have them.
export function labelValues(rows: Iterable<ResourceRow>, key: string) {
  const counts = new Map<string, number>()
  for (const row of rows) {
    const value = labelsOf(row)?.get(key)
    if (value !== undefined) counts.set(value, (counts.get(value) ?? 0) + 1)
  }
  return byCount(counts)
}

const NAME = /^[A-Za-z0-9](?:[A-Za-z0-9_.-]{0,61}[A-Za-z0-9])?$/
const PREFIX =
  /^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]*[a-z0-9])?)*$/

// Whether Kubernetes accepts the label key (example.com/name or name). Writing another shape in
// labelSelector is rejected with 400.
export function isLabelKey(key: string): boolean {
  const parts = key.split("/")
  const name = parts[parts.length - 1]
  if (parts.length > 2 || !NAME.test(name)) return false
  return parts.length === 1 || (parts[0].length <= 253 && PREFIX.test(parts[0]))
}

export const isLabelValue = (value: string) => value === "" || NAME.test(value)

const APP_LABELS = ["app.kubernetes.io/instance", "app.kubernetes.io/part-of"]

// The label that names the app the resource belongs to. null if none.
export function appLabelOf(object: unknown): Label | null {
  const labels = record(record(record(object).metadata).labels)
  for (const key of APP_LABELS) {
    const value = labels[key]
    if (typeof value === "string" && value !== "") return { key, value }
  }
  return null
}
