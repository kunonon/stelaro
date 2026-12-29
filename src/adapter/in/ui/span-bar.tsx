import { cn } from "cn"
import type * as React from "react"

const STATES = {
  // A finished interval.
  done: "bg-primary",
  // An interval in progress. A frame open at the right end shows that there is no end yet.
  running: "border border-r-0 border-primary bg-primary/30",
}

// Pulls out-of-range values and NaN to the ends.
const clamp = (value: number) =>
  Number.isNaN(value) ? 0 : Math.min(Math.max(value, 0), 1)

// A horizontal bar that fills the interval from start to end within the whole. A separate component
// from the amount filled from 0 (Meter) and progress (Progress).
// from and to are 0 to 1. If the start is unknown, only the end position is drawn. If state is
// unknown, only a dotted line is drawn.
function SpanBar({
  from,
  to,
  state,
  className,
  ...props
}: Omit<React.ComponentProps<"span">, "children" | "role" | "aria-label"> & {
  // The accessible name of the interval. The type prevents forgetting it.
  "aria-label": string
  from: number | null
  to: number
  state: keyof typeof STATES | "unknown"
}) {
  const end = clamp(to)
  const start = Math.min(clamp(from ?? end), end)
  return (
    <span
      role="img"
      data-slot="span-bar"
      data-state={state}
      className={cn("relative block h-2 w-40 rounded-sm bg-muted", className)}
      {...props}
    >
      {state === "unknown" ? (
        <span className="absolute inset-x-0 top-1/2 border-t border-dashed border-muted-foreground" />
      ) : (
        <span
          data-slot="span-bar-range"
          // Gives a minimum width so that even a zero-length interval is visible. At the right end,
          // it does not stick out of the bar.
          className={cn("absolute inset-y-0 min-w-0.5", STATES[state])}
          style={{
            left: `min(${start * 100}%, 100% - 0.125rem)`,
            width: `${(end - start) * 100}%`,
          }}
        />
      )}
    </span>
  )
}

export { SpanBar }
