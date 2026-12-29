import { Meter } from "@/adapter/in/ui/meter"
import { NEARLY_FULL, type QuotaItem, usedText } from "@/domain/resource-quota"

// Bar for one ResourceQuota item. The width is the limit and the fill is the usage. An item with a
// limit of 0 has no ratio, so it is not filled.
export function QuotaGauge({ item }: { item: QuotaItem }) {
  const { share } = item
  return (
    <Meter
      fill={share}
      over={share !== null && share > 1}
      level={
        share === null || share < NEARLY_FULL
          ? "normal"
          : share < 1
            ? "warning"
            : "critical"
      }
      aria-label={item.item}
      aria-valuetext={usedText(item)}
    />
  )
}
