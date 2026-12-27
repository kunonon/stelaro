import type { RowDensity } from "@/domain/resource"

// The UI names and heights (px) of row height. A Record, so that forgetting one after adding a
// value to domain fails the type check.
// The choices are ordered as ROW_DENSITIES of domain.
export const ROW_DENSITY_LABELS: Record<RowDensity, string> = {
  comfortable: "Comfortable",
  standard: "Standard",
  compact: "Compact",
}

const ROW_HEIGHTS: Record<RowDensity, number> = {
  comfortable: 40,
  standard: 32,
  compact: 22,
}

export function rowHeight(density: RowDensity): number {
  return ROW_HEIGHTS[density]
}
