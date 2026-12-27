import { Fragment } from "react"
import { keyLabel, keyText } from "@/adapter/in/components/key-text"
import type { MenuEntry } from "@/adapter/in/components/menu-entry"
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuSeparator,
  ContextMenuShortcut,
  ContextMenuTrigger,
} from "@/adapter/in/ui/context-menu"

interface RowMenuProps {
  // Items for the right-clicked row. Empty if no row has been right-clicked yet.
  entries: MenuEntry[]
  className?: string
  // The table. The row side sets entries to the items of the right-clicked row.
  children: React.ReactNode
}

// A table that renders only visible rows fills the space of unrendered rows with blank rows
// (aria-hidden). Blank rows do not count as rows.
const inRow = (target: EventTarget) =>
  target instanceof Element &&
  target.closest('tbody tr:not([aria-hidden="true"])') !== null

// Menu shown when a list row is right-clicked.
export function RowMenu({ entries, className, children }: RowMenuProps) {
  return (
    <ContextMenu>
      <ContextMenuTrigger
        className={className}
        // Does not open outside rows (headings, space below rows). Opening there would target the
        // previously right-clicked row. It is stopped in the capture phase, so it does not reach
        // the menu opening handler. A touch long press opens without going through contextmenu, so
        // touchstart is stopped by the same check.
        onContextMenuCapture={(event) => {
          if (inRow(event.target)) return
          event.preventDefault()
          event.stopPropagation()
        }}
        onTouchStartCapture={(event) => {
          if (!inRow(event.target)) event.stopPropagation()
        }}
      >
        {children}
      </ContextMenuTrigger>
      <ContextMenuContent>
        {entries.map(({ id, label, group, disabled, key, select }, at) => (
          <Fragment key={id}>
            {at > 0 && group !== entries[at - 1].group && (
              <ContextMenuSeparator />
            )}
            <ContextMenuItem
              disabled={Boolean(disabled)}
              aria-keyshortcuts={key && keyText(key)}
              className="data-disabled:text-muted-foreground data-disabled:opacity-100"
              onSelect={select}
            >
              <span className="min-w-0 wrap-anywhere">
                {label}
                {disabled && <span className="block text-xs">{disabled}</span>}
              </span>
              {key && (
                <ContextMenuShortcut>{keyLabel(key)}</ContextMenuShortcut>
              )}
            </ContextMenuItem>
          </Fragment>
        ))}
      </ContextMenuContent>
    </ContextMenu>
  )
}
