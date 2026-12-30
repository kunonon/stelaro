import { cn } from "cn"
import type * as React from "react"

// The shape of content not yet arrived. Treated as decoration, so what is awaited is conveyed by
// the neighboring sentence or the placer.
function Skeleton({ className, ...props }: React.ComponentProps<"div">) {
  return (
    <div
      data-slot="skeleton"
      aria-hidden="true"
      className={cn("animate-pulse rounded-md bg-muted", className)}
      {...props}
    />
  )
}

export { Skeleton }
