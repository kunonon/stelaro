import type { ReactNode } from "react"

// A column of the Pod table (PodGrid)
export interface PodColumn<Row> {
  name: string
  cell: (row: Row) => ReactNode
  sortValue: (row: Row) => number | string | null
  // Character count of the cell. Sized to the longest cell across all rows, so that column width
  // does not shift as drawn rows change.
  width: (row: Row) => number
}

// Character count of a 2-level cell (TwoLines). The lower text is smaller (12px and 14px).
export const twoLineWidth = (first: string, second: string) =>
  Math.max(first.length, (second.length * 12) / 14)
