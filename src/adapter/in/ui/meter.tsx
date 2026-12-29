import { cn } from "cn"
import type * as React from "react"

// A horizontal bar indicator. The full bar width is the limit; it fills up to fill and draws a
// vertical line at mark.
// Drawn with HTML elements only, without a drawing library. What is announced is passed with
// aria-label and aria-valuetext.
function Meter({
  fill,
  mark = null,
  open = false,
  over = false,
  level = "normal",
  className,
  ...props
}: Omit<React.ComponentProps<"span">, "children" | "aria-label"> & {
  // The accessible name of what the bar is. The type prevents forgetting it.
  "aria-label": string
  // The filled width (0 to 1). null when there is nothing to compare with and no bar can be drawn
  // (only a dotted frame).
  fill: number | null
  // The position of the vertical line (0 to 1). null if not drawn.
  mark?: number | null
  // No upper limit. The right end is faded to show that it continues.
  open?: boolean
  // Did not fit in the width. Shows › on the right.
  over?: boolean
  // How close to the limit. Changes the fill color.
  level?: "normal" | "warning" | "critical"
}) {
  // Keeps aria-valuenow and the width from becoming invalid with out-of-range values or NaN (NaN is
  // pulled to 0).
  const shown =
    fill === null
      ? null
      : Number.isNaN(fill)
        ? 0
        : Math.min(Math.max(fill, 0), 1)
  const track =
    "absolute inset-x-0 top-1/2 h-1.5 -translate-y-1/2 overflow-hidden rounded-xs"
  if (shown === null) {
    return (
      <span
        data-slot="meter"
        aria-hidden="true"
        className={cn("relative inline-block h-3 w-16 shrink-0", className)}
      >
        <span
          className={cn(track, "border border-dashed border-foreground/25")}
        />
      </span>
    )
  }
  return (
    // biome-ignore lint/a11y/useSemanticElements: the meter element cannot draw an overlaid vertical line and open right end
    <span
      data-slot="meter"
      role="meter"
      aria-valuemin={0}
      aria-valuemax={100}
      // For an open bar without limits, 100 is twice requests (the actual value is written in
      // aria-valuetext).
      aria-valuenow={Math.round(shown * 100)}
      className={cn("relative inline-block h-3 w-16 shrink-0", className)}
      {...props}
    >
      <span
        className={cn(
          track,
          "bg-foreground/15",
          open && "rounded-r-none mask-r-from-60%",
        )}
      >
        <span
          data-level={level}
          className="block h-full bg-success data-[level=critical]:bg-destructive data-[level=warning]:bg-warning"
          style={{ width: `${shown * 100}%` }}
        />
      </span>
      {mark !== null && (
        <span
          data-slot="meter-mark"
          className="absolute inset-y-0 w-px bg-foreground"
          style={{ left: `${mark * 100}%` }}
        />
      )}
      {over && (
        <span
          aria-hidden="true"
          className="absolute top-1/2 left-full -translate-y-1/2 pl-px leading-none"
        >
          ›
        </span>
      )}
    </span>
  )
}

export { Meter }
