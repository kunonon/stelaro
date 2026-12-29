import { availableColumns, cellText, shownColumns } from "@/domain/columns"
import { derivedColumns } from "@/domain/last-exit"
import { kindKey, type ResourceRow, type SearchGroup } from "@/domain/resource"
import { type Query, withNamedColumns } from "@/domain/search-query"

// The columns per kind of the search results and the cell text including columns added by the UI
export function groupShape(
  { kind, table }: SearchGroup,
  savedColumns: Record<string, string[]>,
  query?: Query,
) {
  const chosen = shownColumns(table, [], savedColumns[kindKey(kind)])
  // Columns added by the UI are shown only while named
  const derived = new Map(
    derivedColumns(kind).map(({ name, text }) => [name, text]),
  )
  const columns = query
    ? withNamedColumns(
        query,
        availableColumns(table, [...derived.keys()]),
        chosen,
      )
    : chosen
  const textOf = (row: ResourceRow, column: string) =>
    derived.get(column)?.(row) ?? cellText(table, row, column)
  return { columns, textOf }
}
