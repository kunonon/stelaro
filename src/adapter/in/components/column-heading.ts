import { isKeyColumn } from "@/domain/key-columns"

const short = (column: string) =>
  isKeyColumn(column)
    ? column.slice(column.indexOf(":") + 1).replace(/^.*\//, "")
    : column

// List column heading. For label and annotation columns, only the part after the last / of the key
// is shown. If that gives the same name as another column, the whole key is shown.
export function columnHeading(
  column: string,
  columns: readonly string[],
): string {
  const name = short(column).toLowerCase()
  const clash = columns.some(
    (other) => other !== column && short(other).toLowerCase() === name,
  )
  return clash ? column : short(column)
}
