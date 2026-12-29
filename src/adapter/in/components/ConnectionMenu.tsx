import { type ReactNode, useRef } from "react"

import { ConnectionDetails } from "@/adapter/in/components/ConnectionDetails"
import { EntryMenu } from "@/adapter/in/components/EntryMenu"
import type { MenuEntry } from "@/adapter/in/components/menu-entry"
import type { ConnectionDetail } from "@/adapter/in/hooks/useConnectionMenu"

import type { IdentityState } from "@/adapter/in/hooks/useIdentity"

import { Button } from "@/adapter/in/ui/button"
import { WarningIcon } from "@/adapter/in/ui/icons"
import { Tooltip } from "@/adapter/in/ui/tooltip"

// What the connection name menu shows.
export interface ConnectionMenuContent {
  entries: MenuEntry[]
  // Rows of Connection Details.
  details: ConnectionDetail[]
  // Whether the identity is being read, or why it could not be read.
  identity: IdentityState
  // Whether Connection Details is open. It also opens from under a 403 reason, so the parent holds
  // it.
  open: boolean
  onOpenChange: (open: boolean) => void
  // What is placed after the Connection Details rows (mark editing).
  extra?: ReactNode
  // Notice shown next to the connection name. Pressing it opens Connection Details.
  notice?: string
  onCopy: (text: string) => Promise<void>
}

// Connection name. Pressing it opens a menu of actions and Connection Details.
export function ConnectionMenu({
  title,
  connectionId,
  entries,
  details,
  identity,
  open,
  onOpenChange,
  extra,
  notice,
  onCopy,
}: ConnectionMenuContent & {
  // Connection name (full text).
  title: string
  connectionId: string
}) {
  const name = useRef<HTMLDivElement>(null)
  return (
    // Do not attach a full-text title. The pointer stays over it after pressing, so it would
    // overlap the opened menu (the full text can be read in the tab heading).
    <div ref={name} className="flex min-w-0">
      <EntryMenu
        label={title}
        variant="ghost"
        align="start"
        // Align the left edge of the text with the other rows.
        className="-ml-2.5 min-w-0 shrink"
        entries={[
          {
            id: "details",
            label: "Connection Details…",
            select: () => onOpenChange(true),
          },
          ...entries,
        ]}
      />
      {notice && (
        // Even when shrunk so that the text cannot be read, make the description say what the
        // notice is. Not shown while the popover is open, as it would overlap.
        <Tooltip content={notice} disabled={open} side="bottom">
          <Button
            variant="ghost"
            size="sm"
            aria-label={notice}
            // When narrow, shrink this before the connection name and keep the icon. At widths
            // where only a few characters of the text fit, wrap the text to the next line and hide
            // it.
            className="min-w-9 shrink-[9999] flex-wrap content-start justify-start overflow-hidden text-warning"
            onClick={() => {
              // Adding a mark in the popover removes this button, so place on the connection name
              // the focus to return to after closing.
              name.current?.querySelector("button")?.focus()
              onOpenChange(true)
            }}
          >
            <WarningIcon className="my-1.5" />
            <span className="min-w-16 flex-1 truncate text-left">{notice}</span>
          </Button>
        </Tooltip>
      )}
      <ConnectionDetails
        // There is one row in App, and switching tabs puts another connection's value into it.
        key={connectionId}
        open={open}
        anchor={name}
        details={details}
        identity={identity}
        onCopy={onCopy}
        onClose={() => onOpenChange(false)}
      >
        {extra}
      </ConnectionDetails>
    </div>
  )
}
