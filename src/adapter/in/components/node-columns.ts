import { createElement } from "react"
import { AllocationGauge } from "@/adapter/in/components/AllocationGauge"
import type { ExtraColumn } from "@/adapter/in/components/extra-column"
import type { NodeColumns } from "@/adapter/in/hooks/useNodeColumns"
import { allocationCell } from "@/domain/allocation"
import type { ResourceRow } from "@/domain/resource"
import { CPU_COLUMN, MEMORY_COLUMN } from "@/domain/usage"

// The CPU and Memory allocation columns added to the Node list
export function nodeColumns({
  allocations,
  usages,
  loading,
  error,
  heldNote,
  usageError,
}: NodeColumns): ExtraColumn[] {
  const byName = new Map((allocations ?? []).map((node) => [node.name, node]))
  const column = (name: string, resource: "cpu" | "memory"): ExtraColumn => {
    const cellOf = (row: ResourceRow) => {
      const node = byName.get(row.name)
      return node
        ? allocationCell(
            resource,
            node,
            usages.get(row.name)?.get(resource) ?? null,
          )
        : null
    }
    return {
      name,
      cell: (row) =>
        createElement(AllocationGauge, {
          label: `${name} of ${row.name}`,
          cell: cellOf(row),
        }),
      text: (row) => cellOf(row)?.detail ?? "—",
      // Sorts by the requests ratio. Only when requests are not read, by the usage ratio.
      sortValue: (row) => {
        const cell = cellOf(row)
        return cell?.requestShare ?? cell?.usageShare ?? null
      },
      reading: loading ? "Reading CPU and memory of nodes…" : undefined,
      unavailable: error !== "" || (heldNote !== "" && usageError !== ""),
      // The bar (64px and spacing) and "req 100% · used 100%". Keeps the width from shifting on a
      // refresh.
      width: 22,
    }
  }
  return [column(CPU_COLUMN, "cpu"), column(MEMORY_COLUMN, "memory")]
}
