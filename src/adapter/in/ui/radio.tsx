import { cn } from "cn"
import type * as React from "react"

// A round button to select one. Uses the browser's input as is, and only matches its color to the
// color scheme.
function Radio({
  className,
  ...props
}: Omit<React.ComponentProps<"input">, "type">) {
  return (
    <input
      type="radio"
      data-slot="radio"
      className={cn("size-3.5 accent-primary", className)}
      {...props}
    />
  )
}

export { Radio }
