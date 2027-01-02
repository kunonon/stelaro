import type { ReactNode } from "react"
import type { ResourceRow } from "@/domain/resource"

// A column added to the list that is not in the API server's table (CPU and memory of Pods).
// In the order of selectable columns it goes before Age, and sorting and column selection work the
// same as for table columns.
export interface ExtraColumn {
  // The column heading. Also the name saved in settings.
  name: string
  cell: (row: ResourceRow) => ReactNode
  // The text used when copying the table. Graphics such as bars are turned into text.
  text: (row: ResourceRow) => string
  // The value used for sorting. Rows without a value (null) go last regardless of direction.
  // The list keeps its order while this is the same function, so when values can change, pass a new
  // function.
  sortValue: (row: ResourceRow) => number | string | null
  // The text announced while the value is first being read. The heading shows "Reading…". Columns
  // with the same text are read only once.
  reading?: string
  // The value cannot be read, so the column is not shown. It is not removed from the selected
  // columns.
  unavailable?: boolean
  // Hidden by default. Shown only when chosen in Display, or while named in a search.
  hidden?: boolean
  // A column whose value is built from the row itself. Disappeared rows also show the last read
  // value.
  kept?: boolean
  // Minimum column width (in characters). Passed by text columns whose width would shift if only
  // the drawn rows were considered.
  width?: number
  // A column whose sort basis is chosen from the heading. sortValue returns the value of the chosen
  // basis.
  basis?: {
    value: string
    // short is shown in the heading while something other than usage is selected
    options: { id: string; label: string; short: string }[]
    onChange: (id: string) => void
  }
}
