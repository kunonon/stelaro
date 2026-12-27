import { Progress as ProgressPrimitive } from "@base-ui/react/progress"
import { cn } from "cn"
import type * as React from "react"

// A horizontal progress bar (role="progressbar"). Fills up to value / max.
// Its announcement role differs from Meter, which represents an amount, so it is a separate
// component. The width is passed with className.
function Progress({
  value,
  max,
  className,
  ...props
}: Omit<React.ComponentProps<"div">, "children" | "role" | "aria-label"> & {
  // The accessible name of what is progressing. The type prevents forgetting it.
  "aria-label": string
  value: number
  max: number
}) {
  // Pulls values so that aria-valuenow and the width do not become invalid even when max is 0 or
  // less or NaN, or value is NaN or out of range
  // (a NaN value is pulled to 0. Passing NaN to Base UI makes a bar of unknown progress).
  const top = Number.isFinite(max) && max > 0 ? max : 1
  const now = Number.isNaN(value) ? 0 : Math.min(Math.max(value, 0), top)
  return (
    <ProgressPrimitive.Root
      data-slot="progress"
      value={now}
      max={top}
      className={cn("h-1.5 overflow-hidden rounded-full bg-muted", className)}
      {...props}
    >
      <ProgressPrimitive.Indicator
        data-slot="progress-indicator"
        className="h-full bg-primary transition-[width]"
      />
    </ProgressPrimitive.Root>
  )
}

export { Progress }
