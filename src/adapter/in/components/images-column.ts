import type { ExtraColumn } from "@/adapter/in/components/extra-column"
import { IMAGES_COLUMN, imagesOf } from "@/domain/last-exit"
import type { ResourceRow } from "@/domain/resource"

// The container image column added to the Pod list. Hidden by default; shown only when chosen in
// Display and while searching with images:.
export function imagesColumn(rows: readonly ResourceRow[]): ExtraColumn {
  const written = (row: ResourceRow) => imagesOf(row.object).join(", ")
  return {
    name: IMAGES_COLUMN,
    kept: true,
    hidden: true,
    cell: written,
    text: written,
    sortValue: written,
    width: rows.reduce(
      (widest, row) => Math.max(widest, written(row).length),
      0,
    ),
  }
}
