import { Fragment, useRef } from "react"
import type { MenuEntry } from "@/adapter/in/components/menu-entry"
import { Button } from "@/adapter/in/ui/button"
import {
  DropdownMenu,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuSub,
} from "@/adapter/in/ui/dropdown-menu"
import { ChevronDownIcon } from "@/adapter/in/ui/icons"
import { Tooltip } from "@/adapter/in/ui/tooltip"

// Menu opened from a button, built from a list of items. Renders nothing if there are no items. A
// chosen item runs after the exit animation finishes and focus has returned to the button. For
// items that open a question bar or a work screen, running first would let the closing menu take
// back to the button the focus moved there.
export function EntryMenu({
  label,
  icon,
  className,
  variant = "outline",
  align = "end",
  entries,
}: {
  label: string
  // If passed, the button is icon only instead of text. label becomes the button name and tooltip.
  icon?: React.ReactNode
  // Class added to the button.
  className?: string
  variant?: "outline" | "ghost"
  // Which end of the button the menu aligns to.
  align?: "start" | "end"
  entries: MenuEntry[]
}) {
  const trigger = useRef<HTMLButtonElement>(null)
  const chosen = useRef<string | null>(null)
  if (entries.length === 0) return null
  const item = ({ id, label, disabled, shortcut }: MenuEntry) => (
    <DropdownMenuItem
      key={id}
      disabled={Boolean(disabled)}
      className="data-disabled:text-muted-foreground data-disabled:opacity-100"
      onSelect={() => {
        chosen.current = id
      }}
    >
      <span className="min-w-0 wrap-anywhere">
        {label}
        {disabled && <span className="block text-xs">{disabled}</span>}
      </span>
      {shortcut && (
        <span className="ml-auto shrink-0 pl-4 text-xs text-muted-foreground">
          {shortcut}
        </span>
      )}
    </DropdownMenuItem>
  )
  return (
    <DropdownMenu
      align={align}
      className="max-w-80"
      trigger={
        icon ? (
          <Tooltip content={label}>
            <Button
              ref={trigger}
              variant={variant}
              size="icon-sm"
              className={className}
              aria-label={label}
            >
              {icon}
            </Button>
          </Tooltip>
        ) : (
          <Button
            ref={trigger}
            variant={variant}
            size="sm"
            className={className}
          >
            <span className="truncate">{label}</span>
            <ChevronDownIcon />
          </Button>
        )
      }
      // If reopened partway through closing, cancel the previously chosen item.
      onOpen={() => {
        chosen.current = null
      }}
      onClosed={() => {
        const id = chosen.current
        if (id === null) return
        trigger.current?.focus()
        // If the item disappeared or became disabled during the close animation, do nothing.
        const entry = entries
          .flatMap((entry) => entry.entries ?? [entry])
          .find((entry) => entry.id === id)
        if (entry && !entry.disabled) entry.select()
      }}
      // When an item was chosen, focus has already been moved above. Let the menu return it only
      // when closed without choosing.
      finalFocus={() => {
        const moved = chosen.current !== null
        chosen.current = null
        return !moved
      }}
    >
      {entries.map((entry, at) => (
        <Fragment key={entry.id}>
          {at > 0 && entry.group !== entries[at - 1].group && (
            <DropdownMenuSeparator />
          )}
          {entry.entries ? (
            <DropdownMenuSub label={entry.label}>
              {entry.entries.map(item)}
            </DropdownMenuSub>
          ) : (
            item(entry)
          )}
        </Fragment>
      ))}
    </DropdownMenu>
  )
}
