import { createElement } from "react"
import type { ExtraColumn } from "@/adapter/in/components/extra-column"
import { QuotaGauge } from "@/adapter/in/components/QuotaGauge"
import type { QuotaColumns } from "@/adapter/in/hooks/useQuotaUse"
import type { ResourceRow } from "@/domain/resource"
import {
  isQuotaCounted,
  quotaItems,
  shareOf,
  usedText,
} from "@/domain/resource-quota"

// The fullest-item column added to the ResourceQuota list. Sorted by ratio.
export function quotaColumns({ rows }: QuotaColumns): ExtraColumn[] {
  const fullest = (row: ResourceRow) => quotaItems(row.object)[0]
  const written = (row: ResourceRow) => {
    const item = fullest(row)
    return item
      ? `${item.item} ${shareOf(item)}`
      : isQuotaCounted(row.object)
        ? ""
        : "Not calculated yet"
  }
  return [
    {
      name: "Used",
      kept: true,
      text: written,
      cell: (row) => {
        const item = fullest(row)
        return createElement(
          "span",
          {
            className: "inline-flex items-center gap-2 whitespace-nowrap",
            title: item && usedText(item),
          },
          item && createElement(QuotaGauge, { item }),
          written(row),
        )
      },
      sortValue: (row) => fullest(row)?.share ?? null,
      // Add room for the bar (64px and spacing)
      width: rows.reduce(
        (widest, row) => Math.max(widest, written(row).length + 11),
        0,
      ),
    },
  ]
}
