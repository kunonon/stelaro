import { Popover as PopoverPrimitive } from "@base-ui/react/popover"
import { cn } from "cn"
import type * as React from "react"

// A small box that appears below a button when pressed. Closed by pressing outside or with Esc.
// The shadcn/ui output is combined into one component that takes only the trigger button and the
// content (children).
// For things opened from a menu item, pass open, onOpenChange and anchor instead of trigger.
function Popover({
  label,
  trigger,
  open,
  onOpenChange,
  onClosed,
  anchor,
  align = "center",
  initialFocus,
  finalFocus,
  className,
  children,
}: {
  // The name of the box. The box is role="dialog", and without a name its purpose cannot be told by
  // screen reader.
  label: string
  // The button that opens and closes. Make it a single element.
  trigger?: React.ReactElement
  // Passed when the parent holds whether it is open.
  open?: boolean
  onOpenChange?: (open: boolean) => void
  // Called when the exit animation finishes.
  onClosed?: () => void
  // The reference for positioning the box. trigger if omitted.
  anchor?: React.RefObject<HTMLElement | null>
  // Which end of the button to align the box to.
  align?: "start" | "center" | "end"
  // The element to focus on open. If omitted, the first control inside.
  initialFocus?: React.RefObject<HTMLElement | null>
  // Whether to return focus to the previously focused element on close. Returns it if omitted.
  finalFocus?: () => boolean
  className?: string
  children: React.ReactNode
}) {
  return (
    <PopoverPrimitive.Root
      open={open}
      onOpenChange={(next) => onOpenChange?.(next)}
      onOpenChangeComplete={(next) => {
        if (!next) onClosed?.()
      }}
    >
      {trigger && (
        <PopoverPrimitive.Trigger
          data-slot="popover-trigger"
          render={trigger}
        />
      )}
      <PopoverPrimitive.Portal>
        <PopoverPrimitive.Positioner
          anchor={anchor}
          align={align}
          side="bottom"
          sideOffset={4}
          // A box too tall to fit below does not move to the side of the button; it scrolls inside,
          // below or above.
          collisionAvoidance={{ fallbackAxisSide: "none" }}
          className="isolate z-50"
        >
          <PopoverPrimitive.Popup
            data-slot="popover-content"
            aria-label={label}
            initialFocus={initialFocus}
            finalFocus={finalFocus}
            className={cn(
              "z-50 flex max-h-(--available-height) w-56 origin-(--transform-origin) flex-col gap-1 overflow-y-auto rounded-lg bg-popover p-2 text-sm text-popover-foreground shadow-md ring-1 ring-foreground/10 outline-hidden duration-100 data-open:animate-in data-open:fade-in-0 data-open:zoom-in-95 data-closed:animate-out data-closed:fade-out-0 data-closed:zoom-out-95 motion-reduce:data-open:animate-none motion-reduce:data-closed:animate-none",
              className,
            )}
          >
            {children}
          </PopoverPrimitive.Popup>
        </PopoverPrimitive.Positioner>
      </PopoverPrimitive.Portal>
    </PopoverPrimitive.Root>
  )
}

export { Popover }
