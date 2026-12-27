import { Tooltip as TooltipPrimitive } from "@base-ui/react/tooltip"
import { cn } from "cn"
import type * as React from "react"

// A hover description shown when the pointer is over an element or it receives focus.
// When the parent passes props, as with a Popover trigger, they are forwarded to the target
// element.
// The shadcn/ui output is combined into one component that takes only the description (content) and
// the target element (children).
function Tooltip({
  content,
  className,
  disabled,
  side = "top",
  children,
  ...triggerProps
}: Omit<
  React.ComponentProps<"button">,
  "content" | "children" | "className" | "disabled"
> & {
  content: React.ReactNode
  className?: string
  // Not shown while true.
  disabled?: boolean
  // The side to show. Change it when it would cover a neighboring control.
  side?: "top" | "bottom"
  // The element to describe. Make it a single element.
  children: React.ReactElement
}) {
  return (
    <TooltipPrimitive.Root disabled={disabled}>
      <TooltipPrimitive.Trigger
        {...triggerProps}
        data-slot="tooltip-trigger"
        delay={300}
        render={children}
      />
      <TooltipPrimitive.Portal>
        <TooltipPrimitive.Positioner
          side={side}
          sideOffset={4}
          className="isolate z-50"
        >
          <TooltipPrimitive.Popup
            data-slot="tooltip-content"
            className={cn(
              "z-50 w-fit max-w-xs origin-(--transform-origin) rounded-md bg-foreground px-2 py-1 text-xs text-background data-open:animate-in data-open:fade-in-0 data-closed:animate-out data-closed:fade-out-0",
              className,
            )}
          >
            {content}
          </TooltipPrimitive.Popup>
        </TooltipPrimitive.Positioner>
      </TooltipPrimitive.Portal>
    </TooltipPrimitive.Root>
  )
}

// One is placed at the root of the screen. Moving to another Tooltip shows it immediately without
// waiting.
// (without a Provider, each move waits 300ms).
// This removes the restlessness of descriptions appearing and disappearing when going through table
// cells one by one.
function TooltipProvider({ children }: { children: React.ReactNode }) {
  return (
    <TooltipPrimitive.Provider delay={300} timeout={400}>
      {children}
    </TooltipPrimitive.Provider>
  )
}

export { Tooltip, TooltipProvider }
