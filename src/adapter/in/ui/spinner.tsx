import { cn } from "cn"
import { Loader2Icon } from "lucide-react"
import type * as React from "react"

// A spinning ring. Treated as decoration, so what is awaited is conveyed by the neighboring
// sentence or the placer's aria-label.
// When reduced motion is set, it blinks slowly without spinning, keeping only the signal of
// waiting.
function Spinner({ className, ...props }: React.ComponentProps<"svg">) {
  return (
    <Loader2Icon
      data-slot="spinner"
      aria-hidden="true"
      className={cn(
        "size-4 shrink-0 motion-safe:animate-spin motion-reduce:animate-pulse",
        className,
      )}
      {...props}
    />
  )
}

export { Spinner }
