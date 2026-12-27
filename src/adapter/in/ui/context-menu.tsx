import { ContextMenu as ContextMenuPrimitive } from "@base-ui/react/context-menu"
import { cn } from "cn"
import type * as React from "react"

// A menu shown on right-click. Right-clicking the range wrapped by ContextMenuTrigger shows
// ContextMenuContent at that position.
// Only the parts used (range, body, items) are kept from the shadcn/ui output.
// onClosed is called after the menu has finished closing (the exit animation is over and focus is
// returned).
function ContextMenu({
  onClosed,
  children,
}: {
  onClosed?: () => void
  children: React.ReactNode
}) {
  return (
    <ContextMenuPrimitive.Root
      onOpenChangeComplete={(open) => {
        if (!open) onClosed?.()
      }}
    >
      {children}
    </ContextMenuPrimitive.Root>
  )
}

function ContextMenuTrigger(props: React.ComponentProps<"div">) {
  return (
    <ContextMenuPrimitive.Trigger data-slot="context-menu-trigger" {...props} />
  )
}

function ContextMenuContent({
  className,
  finalFocus,
  children,
}: {
  className?: string
  // Called when the menu closes and unmounts, and returns the element to move focus to.
  // null for the default (the element focused before opening), false to leave focus where it is.
  finalFocus?: () => HTMLElement | null | false
  children: React.ReactNode
}) {
  return (
    <ContextMenuPrimitive.Portal>
      <ContextMenuPrimitive.Positioner
        className="isolate z-50 outline-none"
        align="start"
        alignOffset={4}
        side="right"
      >
        <ContextMenuPrimitive.Popup
          data-slot="context-menu-content"
          finalFocus={
            finalFocus &&
            (() => {
              const element = finalFocus()
              return element === null ? true : element
            })
          }
          className={cn(
            "z-50 max-h-(--available-height) min-w-36 origin-(--transform-origin) overflow-x-hidden overflow-y-auto rounded-lg bg-popover p-1 text-popover-foreground shadow-md ring-1 ring-foreground/10 duration-100 outline-none data-[side=bottom]:slide-in-from-top-2 data-[side=inline-end]:slide-in-from-left-2 data-[side=inline-start]:slide-in-from-right-2 data-[side=left]:slide-in-from-right-2 data-[side=right]:slide-in-from-left-2 data-[side=top]:slide-in-from-bottom-2 data-open:animate-in data-open:fade-in-0 data-open:zoom-in-95 data-closed:animate-out data-closed:fade-out-0 data-closed:zoom-out-95 motion-reduce:data-open:animate-none motion-reduce:data-closed:animate-none",
            className,
          )}
        >
          {children}
        </ContextMenuPrimitive.Popup>
      </ContextMenuPrimitive.Positioner>
    </ContextMenuPrimitive.Portal>
  )
}

// A line between groups of items.
function ContextMenuSeparator() {
  return (
    <ContextMenuPrimitive.Separator
      data-slot="context-menu-separator"
      className="-mx-1 my-1 h-px bg-border"
    />
  )
}

function ContextMenuItem({
  className,
  disabled,
  "aria-keyshortcuts": keyShortcuts,
  onSelect,
  children,
}: {
  className?: string
  disabled?: boolean
  "aria-keyshortcuts"?: string
  // An item was selected (click or Enter).
  onSelect: () => void
  children: React.ReactNode
}) {
  return (
    <ContextMenuPrimitive.Item
      data-slot="context-menu-item"
      disabled={disabled}
      aria-keyshortcuts={keyShortcuts}
      className={cn(
        "relative flex cursor-pointer items-center gap-1.5 rounded-md px-1.5 py-1 text-sm outline-hidden select-none focus:bg-hover focus:text-foreground data-disabled:pointer-events-none data-disabled:opacity-50 [&_svg]:pointer-events-none [&_svg]:shrink-0 [&_svg:not([class*='size-'])]:size-4 focus:*:[svg]:text-foreground",
        className,
      )}
      onClick={onSelect}
    >
      {children}
    </ContextMenuPrimitive.Item>
  )
}

// The key for the same action. Shown at the right end of the item. Announced via the item's
// aria-keyshortcuts.
function ContextMenuShortcut({ children }: { children: React.ReactNode }) {
  return (
    <span
      aria-hidden="true"
      className="ml-auto pl-4 text-xs text-muted-foreground"
    >
      {children}
    </span>
  )
}

export {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuSeparator,
  ContextMenuShortcut,
  ContextMenuTrigger,
}
