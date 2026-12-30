import { cn } from "cn"
import type * as React from "react"

// A checkbox. Uses the browser's input as is, and only matches its color to the color scheme.
function Checkbox({
  className,
  ...props
}: Omit<React.ComponentProps<"input">, "type">) {
  return (
    <input
      type="checkbox"
      data-slot="checkbox"
      className={cn("size-3.5 accent-primary", className)}
      {...props}
    />
  )
}

export { Checkbox }
