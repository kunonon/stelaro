import { Meter } from "@/adapter/in/ui/meter"
import { Tooltip } from "@/adapter/in/ui/tooltip"
import { type AllocationCell, shareText } from "@/domain/allocation"

// One bar for a Node resource. The width is allocatable, the fill is usage, and the vertical line
// is the sum of requests. Resources without usage are not filled and get only the vertical line
// (one fill never carries two meanings).
export function AllocationGauge({
  label,
  cell,
}: {
  // What the bar is for ("CPU of node-1").
  label: string
  cell: AllocationCell | null
}) {
  if (!cell) return <span className="text-muted-foreground">—</span>
  return (
    <Tooltip content={cell.detail}>
      <span className="inline-flex items-center gap-2">
        <Meter
          {...cell.gauge}
          aria-label={label}
          aria-valuetext={cell.detail}
        />
        <span aria-hidden="true" className="text-xs tabular-nums">
          {shareText(cell)}
        </span>
      </span>
    </Tooltip>
  )
}
