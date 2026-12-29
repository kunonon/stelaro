import { Menu as MenuPrimitive } from "@base-ui/react/menu"
import { cn } from "cn"
import type * as React from "react"
import { CheckIcon, ChevronRightIcon } from "@/adapter/in/ui/icons"

// A list of choices that appears below a button when pressed. Closed by choosing an item, pressing
// outside, or Esc.
// Only the trigger button, body and items are kept from the shadcn/ui output (dropdown-menu), and
// like Popover they are combined into one component that takes the trigger button and contents.
function DropdownMenu({
  trigger,
  align = "start",
  className,
  onOpen,
  onClosed,
  finalFocus,
  children,
}: {
  // The button that opens and closes. Make it a single element.
  trigger: React.ReactElement
  // Which end of the button to align the list to.
  align?: "start" | "center" | "end"
  className?: string
  // Called when opening. Also called when reopened in the middle of closing.
  onOpen?: () => void
  // Called when the exit animation finishes. Focus returns to the trigger button after this.
  onClosed?: () => void
  // Called when the menu closes and unmounts. If it returns false, focus is not moved.
  finalFocus?: () => boolean
  children: React.ReactNode
}) {
  return (
    <MenuPrimitive.Root
      onOpenChange={(open) => {
        if (open) onOpen?.()
      }}
      onOpenChangeComplete={(open) => {
        if (!open) onClosed?.()
      }}
    >
      <MenuPrimitive.Trigger
        data-slot="dropdown-menu-trigger"
        render={trigger}
      />
      <MenuPrimitive.Portal>
        <MenuPrimitive.Positioner
          className="isolate z-50 outline-none"
          align={align}
          side="bottom"
          sideOffset={4}
          // Even for a button near the screen edge, do not flip the aligned end; shift by the
          // overflow only (for long buttons it would move away from where it was pressed).
          collisionAvoidance={{
            side: "flip",
            align: "shift",
            fallbackAxisSide: "none",
          }}
        >
          <MenuPrimitive.Popup
            data-slot="dropdown-menu-content"
            finalFocus={finalFocus}
            className={cn(
              "z-50 max-h-(--available-height) min-w-32 origin-(--transform-origin) overflow-x-hidden overflow-y-auto rounded-lg bg-popover p-1 text-popover-foreground shadow-md ring-1 ring-foreground/10 duration-100 outline-none data-[side=bottom]:slide-in-from-top-2 data-[side=inline-end]:slide-in-from-left-2 data-[side=inline-start]:slide-in-from-right-2 data-[side=left]:slide-in-from-right-2 data-[side=right]:slide-in-from-left-2 data-[side=top]:slide-in-from-bottom-2 data-open:animate-in data-open:fade-in-0 data-open:zoom-in-95 data-closed:animate-out data-closed:overflow-hidden data-closed:fade-out-0 data-closed:zoom-out-95 motion-reduce:data-open:animate-none motion-reduce:data-closed:animate-none",
              className,
            )}
          >
            {children}
          </MenuPrimitive.Popup>
        </MenuPrimitive.Positioner>
      </MenuPrimitive.Portal>
    </MenuPrimitive.Root>
  )
}

function DropdownMenuItem({
  className,
  disabled,
  onSelect,
  children,
}: {
  className?: string
  disabled?: boolean
  // An item was selected (click or Enter).
  onSelect: () => void
  children: React.ReactNode
}) {
  return (
    <MenuPrimitive.Item
      data-slot="dropdown-menu-item"
      disabled={disabled}
      className={cn(
        "relative flex cursor-default items-center gap-1.5 rounded-md px-1.5 py-1 text-sm outline-hidden select-none focus:bg-hover focus:text-foreground data-disabled:pointer-events-none data-disabled:opacity-50 [&_svg]:pointer-events-none [&_svg]:shrink-0 [&_svg:not([class*='size-'])]:size-4 focus:*:[svg]:text-foreground",
        className,
      )}
      onClick={onSelect}
    >
      {children}
    </MenuPrimitive.Item>
  )
}

// An item that opens a submenu. Opened with → or Enter and returned from with ← or Esc. Selecting
// an item inside closes the whole menu.
function DropdownMenuSub({
  label,
  children,
}: {
  label: string
  children: React.ReactNode
}) {
  return (
    <MenuPrimitive.SubmenuRoot>
      <MenuPrimitive.SubmenuTrigger
        data-slot="dropdown-menu-sub-trigger"
        className="relative flex cursor-default items-center gap-1.5 rounded-md px-1.5 py-1 text-sm outline-hidden select-none focus:bg-hover focus:text-foreground data-popup-open:bg-selected"
      >
        <span className="min-w-0 flex-1 wrap-anywhere">{label}</span>
        <ChevronRightIcon className="size-4 shrink-0" />
      </MenuPrimitive.SubmenuTrigger>
      <MenuPrimitive.Portal>
        <MenuPrimitive.Positioner className="isolate z-50 outline-none">
          <MenuPrimitive.Popup
            data-slot="dropdown-menu-sub-content"
            className="z-50 max-h-(--available-height) max-w-80 min-w-32 overflow-x-hidden overflow-y-auto rounded-lg bg-popover p-1 text-popover-foreground shadow-md ring-1 ring-foreground/10 outline-none"
          >
            {children}
          </MenuPrimitive.Popup>
        </MenuPrimitive.Positioner>
      </MenuPrimitive.Portal>
    </MenuPrimitive.SubmenuRoot>
  )
}

// A line between groups of items.
function DropdownMenuSeparator() {
  return (
    <MenuPrimitive.Separator
      data-slot="dropdown-menu-separator"
      className="-mx-1 my-1 h-px bg-border"
    />
  )
}

// A group of items where only one is selected (the selected one is announced).
function DropdownMenuRadioGroup({
  value,
  onValueChange,
  "aria-label": label,
  "aria-describedby": describedBy,
  children,
}: {
  value: string
  onValueChange: (value: string) => void
  "aria-label"?: string
  "aria-describedby"?: string
  children: React.ReactNode
}) {
  return (
    <MenuPrimitive.RadioGroup
      value={value}
      onValueChange={(next) => onValueChange(String(next))}
      aria-label={label}
      aria-describedby={describedBy}
    >
      {children}
    </MenuPrimitive.RadioGroup>
  )
}

// One item in a group. A mark appears at the right end of the selected item. Selecting closes the
// menu.
function DropdownMenuRadioItem({
  value,
  className,
  disabled,
  children,
}: {
  value: string
  className?: string
  disabled?: boolean
  children: React.ReactNode
}) {
  return (
    <MenuPrimitive.RadioItem
      data-slot="dropdown-menu-radio-item"
      value={value}
      disabled={disabled}
      closeOnClick
      className={cn(
        "relative flex cursor-default items-center gap-1.5 rounded-md py-1 pr-7 pl-1.5 text-sm outline-hidden select-none focus:bg-hover focus:text-foreground data-disabled:pointer-events-none data-disabled:opacity-50 [&_svg]:pointer-events-none [&_svg]:shrink-0 [&_svg:not([class*='size-'])]:size-4",
        className,
      )}
    >
      {children}
      <MenuPrimitive.RadioItemIndicator className="absolute right-1.5 flex items-center">
        <CheckIcon />
      </MenuPrimitive.RadioItemIndicator>
    </MenuPrimitive.RadioItem>
  )
}

export {
  DropdownMenu,
  DropdownMenuItem,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuSub,
}
