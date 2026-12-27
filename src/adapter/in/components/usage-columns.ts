import { createElement } from "react"
import type { ExtraColumn } from "@/adapter/in/components/extra-column"
import { UsageGauge } from "@/adapter/in/components/UsageGauge"
import type { ResourceRow } from "@/domain/resource"
import {
  CPU_COLUMN,
  MEMORY_COLUMN,
  type RowUsage,
  type UsageBasis,
  type UsageCell,
} from "@/domain/usage"

// The sort basis per column
export type UsageBases = Record<"cpu" | "memory", UsageBasis>

const BASES: { id: UsageBasis; label: string; short: string }[] = [
  { id: "usage", label: "Usage", short: "" },
  { id: "limits", label: "% of limits", short: "% lim" },
  { id: "requests", label: "% of requests", short: "% req" },
]

const BASIS_VALUE: Record<UsageBasis, (cell: UsageCell) => number | null> = {
  usage: (cell) => cell.value,
  limits: (cell) => cell.limitRatio,
  requests: (cell) => cell.requestRatio,
}

// Width of the Memory column (characters) when some row adds "app 98%". 0 otherwise.
// The bar and gaps (64px and two 8px) are about 10 characters in the compact table font (12px).
// Latin letters in container names are narrower than digits, so trim a little.
export const memoryWidth = (
  rows: readonly ResourceRow[],
  of: (row: ResourceRow) => RowUsage | null,
) =>
  rows.reduce((widest, row) => {
    const cell = of(row)?.memory
    return cell?.gauge && cell.closest
      ? Math.max(
          widest,
          10 + cell.text.length + Math.ceil(cell.closest.length * 0.85),
        )
      : widest
  }, 0)

// The CPU and memory usage columns added to the Pod list
export function usageColumns({
  of,
  loading,
  unavailable,
  bases,
  memoryWidth: width,
  onBasisChange,
}: {
  // The row's usage. null for rows not read yet and Pods not running.
  of: (row: ResourceRow) => RowUsage | null
  // During the first load. Shown to tell whether a "—" row is before loading or unmeasured.
  loading: boolean
  unavailable: boolean
  bases: UsageBases
  // Minimum width of the Memory column (memoryWidth)
  memoryWidth: number
  onBasisChange: (
    column: string,
    resource: "cpu" | "memory",
    basis: UsageBasis,
  ) => void
}): ExtraColumn[] {
  const column = (name: string, resource: "cpu" | "memory"): ExtraColumn => ({
    name,
    cell: (row) =>
      createElement(UsageGauge, {
        label: name,
        cell: of(row)?.[resource] ?? null,
      }),
    // Instead of a bar, write usage, limits and ratio (440Mi of 512Mi (86% of limits))
    text: (row) => {
      const found = of(row)?.[resource]
      if (!found) return "—"
      return [
        found.text,
        found.limit && `of ${found.limit}`,
        found.share && `(${found.share})`,
      ]
        .filter(Boolean)
        .join(" ")
    },
    sortValue: (row) => {
      const found = of(row)?.[resource]
      return found ? BASIS_VALUE[bases[resource]](found) : null
    },
    basis: {
      value: bases[resource],
      options: BASES,
      onChange: (id) => onBasisChange(name, resource, id as UsageBasis),
    },
    reading: loading ? "Reading CPU and memory usage…" : undefined,
    unavailable,
    width: resource === "memory" ? width : undefined,
  })
  return [column(CPU_COLUMN, "cpu"), column(MEMORY_COLUMN, "memory")]
}
