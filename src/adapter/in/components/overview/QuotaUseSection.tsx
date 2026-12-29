import { OverviewSection } from "@/adapter/in/components/overview/OverviewSection"
import { SectionTable } from "@/adapter/in/components/overview/SectionTable"
import { QuotaGauge } from "@/adapter/in/components/QuotaGauge"
import type { QuotaUseValue } from "@/adapter/in/hooks/useQuotaUse"
import {
  type QuotaItem,
  quotaAmount,
  shareOf,
  usedText,
} from "@/domain/resource-quota"

// Used, hard limit and remaining per ResourceQuota item, fullest first
export function QuotaUseSection({ items, scope, counted }: QuotaUseValue) {
  const fullest = items[0]
  const amount = (name: string, key: "used" | "hard" | "left") => ({
    name,
    cell: (row: QuotaItem) =>
      // Lowering a limit later leaves usage above it and a negative remainder
      quotaAmount(row.item, key === "left" ? Math.max(0, row.left) : row[key]),
  })
  return (
    <OverviewSection
      id="quota-use"
      title="Used"
      summary={fullest && `${fullest.item} ${usedText(fullest)}`}
      initiallyOpen
    >
      {scope && <p className="mb-1.5 break-words">{scope}</p>}
      {!counted && (
        <p className="text-muted-foreground">Usage is not calculated yet.</p>
      )}
      {items.length > 0 && (
        <SectionTable
          label="Used"
          columns={[
            { name: "Item", cell: ({ item }) => item, wrap: "wide" },
            {
              name: "Used of limit",
              cell: (item) => (
                <span className="inline-flex items-center gap-2 tabular-nums">
                  <QuotaGauge item={item} />
                  {shareOf(item)}
                </span>
              ),
            },
            amount("Used", "used"),
            amount("Limit", "hard"),
            amount("Left", "left"),
          ]}
          rows={items}
          rowKey={({ item }) => item}
        />
      )}
    </OverviewSection>
  )
}
