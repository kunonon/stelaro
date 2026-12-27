import type * as React from "react"
import { Fragment } from "react"
import { Button } from "@/adapter/in/ui/button"
import { LogIcon } from "@/adapter/in/ui/icons"
import { Spinner } from "@/adapter/in/ui/spinner"

const ITEM_ORDER = [
  "mcp",
  "waiting",
  "transfers",
  "forwards",
  "docked",
] as const

// Status bar items. mcp is the MCP server, waiting is waiting work, transfers is file transfers,
// forwards is port forwards, and docked is terminals and logs moved to the lower area. An item
// whose count is 0 renders nothing (when it cannot be read, it says so).
export type StatusItems = Partial<
  Record<(typeof ITEM_ORDER)[number], React.ReactNode>
>

// Band at the bottom of the window. Shows the number of running operations on the left and the
// button that opens the Operation Log on the right. In between, lists what is active app-wide
// (items) in a fixed order.
export function StatusBar({
  running,
  logOpen,
  logId,
  onToggleLog,
  toggleRef,
  items = {},
}: {
  // Number of unfinished operations (log following is not counted).
  running: number
  logOpen: boolean
  // id of the open log panel (aria-controls points to it).
  logId: string
  onToggleLog: () => void
  // Operation Log button. Received by the parent to return focus when the log is closed.
  toggleRef?: React.Ref<HTMLButtonElement>
  items?: StatusItems
}) {
  return (
    <footer className="flex h-7 shrink-0 items-center gap-3 border-t bg-muted/40 px-2 text-xs text-muted-foreground">
      {/* Live regions inserted later are often not announced, so always render the element and
          switch only its content. */}
      <span role="status" className="flex items-center gap-1.5">
        {running > 0 && (
          <>
            <Spinner className="size-3" />
            {running === 1
              ? "1 operation in progress"
              : `${running} operations in progress`}
          </>
        )}
      </span>
      <span className="ml-auto" />
      {ITEM_ORDER.map((item) => (
        <Fragment key={item}>{items[item]}</Fragment>
      ))}
      <Button
        ref={toggleRef}
        variant={logOpen ? "secondary" : "ghost"}
        size="xs"
        aria-expanded={logOpen}
        // While closed, the target element does not exist.
        aria-controls={logOpen ? logId : undefined}
        onClick={onToggleLog}
      >
        <LogIcon />
        Operation Log
      </Button>
    </footer>
  )
}
