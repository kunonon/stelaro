import { useId } from "react"
import type {
  ChosenRefreshMode,
  RefreshMode,
} from "@/adapter/in/hooks/useRefreshMode"
import { Button } from "@/adapter/in/ui/button"
import {
  DropdownMenu,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
} from "@/adapter/in/ui/dropdown-menu"
import { AutoRefreshIcon, AutoRefreshPausedIcon } from "@/adapter/in/ui/icons"
import { Tooltip } from "@/adapter/in/ui/tooltip"

const MODES: Record<ChosenRefreshMode, { label: string; note: string }> = {
  auto: {
    label: "Auto",
    note: "Lists show changes as they happen when the cluster allows it.",
  },
  "60s": {
    label: "Every 60s",
    note: "Screens that refresh on their own do so every 60 seconds.",
  },
  paused: {
    label: "Paused",
    note: "Reads again only when you use Refresh, open something, or change a resource in this tab.",
  },
}

// This tab's automatic refresh mode, placed in the connection row. While Auto it is only an icon;
// in other modes, and while the interval is stretched because of congestion, the current state is
// added in text (if it is left stopped and forgotten, an old list would be taken for the current
// state).
export function RefreshModeMenu({
  chosen,
  mode,
  busy,
  lastRead,
  onChange,
}: {
  chosen: ChosenRefreshMode
  // The mode actually in effect.
  mode: RefreshMode
  // The API server is busy and keeps rejecting (429). Requested re-reads are slow too, so report it
  // in every mode.
  busy: boolean
  // Display of when the shown screen was last read. null if not read yet.
  lastRead: string | null
  onChange: (mode: ChosenRefreshMode) => void
}) {
  const logsNote = useId()
  const warning = !busy
    ? ""
    : mode === "slowed"
      ? "API server is busy. Refreshing less often."
      : "API server is busy."
  const status = {
    auto: "",
    slowed: "",
    "60s": "Refreshing every 60s",
    paused: `Auto-refresh paused${lastRead === null ? "" : ` · last read ${lastRead}`}`,
  }[mode]
  return (
    <>
      {/* Live regions inserted later are often not announced, so always render the element. The
          last read time goes in a separate element so that it is not announced on every re-read. */}
      <span aria-live="polite" className="sr-only">
        {warning}
      </span>
      {warning !== "" && (
        <p
          aria-hidden="true"
          title={warning}
          className="min-w-0 shrink-[100] truncate text-sm text-warning"
        >
          {warning}
        </p>
      )}
      {status !== "" && (
        <p
          title={status}
          className="min-w-0 shrink-[100] truncate text-sm text-muted-foreground"
        >
          {status}
        </p>
      )}
      <DropdownMenu
        align="end"
        className="max-w-72"
        trigger={
          <Tooltip content={`Auto-refresh: ${MODES[chosen].label}`}>
            <Button
              variant={chosen === "auto" ? "ghost" : "outline"}
              size="icon-sm"
              aria-label={`Auto-refresh: ${MODES[chosen].label}`}
              className={
                chosen === "auto" ? "text-muted-foreground" : undefined
              }
            >
              {chosen === "paused" ? (
                <AutoRefreshPausedIcon />
              ) : (
                <AutoRefreshIcon />
              )}
            </Button>
          </Tooltip>
        }
      >
        <DropdownMenuRadioGroup
          aria-label="Auto-refresh"
          // Text that is not an item is not read by arrow-key screen reader navigation, so make it
          // the description of the group.
          aria-describedby={logsNote}
          value={chosen}
          onValueChange={(value) => onChange(value as ChosenRefreshMode)}
        >
          {(Object.keys(MODES) as ChosenRefreshMode[]).map((value) => (
            <DropdownMenuRadioItem key={value} value={value}>
              <span className="min-w-0 wrap-anywhere">
                {MODES[value].label}
                <span className="block text-xs text-muted-foreground">
                  {MODES[value].note}
                </span>
              </span>
            </DropdownMenuRadioItem>
          ))}
        </DropdownMenuRadioGroup>
        <p
          id={logsNote}
          className="border-t px-2 pt-1.5 pb-1 text-xs text-muted-foreground"
        >
          Logs, terminals, and Watch This Cluster are not affected.
        </p>
      </DropdownMenu>
    </>
  )
}
