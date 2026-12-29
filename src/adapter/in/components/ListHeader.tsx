import { type ReactNode, use, useRef } from "react"
import {
  DisplayOptions,
  type DisplayOptionsProps,
} from "@/adapter/in/components/DisplayOptions"
import { EntryMenu } from "@/adapter/in/components/EntryMenu"
import { useFocusFallback } from "@/adapter/in/components/focus-fallback"
import { Loading } from "@/adapter/in/components/Loading"
import type { MenuEntry } from "@/adapter/in/components/menu-entry"
import { ReadOnlyHint } from "@/adapter/in/components/ReadOnlyHint"
import { LockReasonContext } from "@/adapter/in/components/read-only-text"
import { refreshHint } from "@/adapter/in/components/refresh-hint"
import type { Progress } from "@/adapter/in/hooks/read-scoped"
import type { ListViewChoice } from "@/adapter/in/hooks/useListViews"
import { Button } from "@/adapter/in/ui/button"
import {
  DropdownMenu,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
} from "@/adapter/in/ui/dropdown-menu"
import {
  ChevronDownIcon,
  LockIcon,
  MoreIcon,
  PlusIcon,
  RefreshIcon,
} from "@/adapter/in/ui/icons"
import { Tooltip } from "@/adapter/in/ui/tooltip"

export interface ListHeaderProps {
  title: string
  // Name of the view on display ("Nodes · Allocation"). Not passed while the table is shown.
  viewLabel?: string
  // What is shown instead of the count while rows are selected (SelectionBar). Adding it below the
  // heading would shift the rows the user keeps pressing. A list with selectable rows passes null
  // while nothing is selected. A list without them does not pass it.
  selection?: ReactNode
  // Count sentence. null if not read yet.
  count: string | null
  // Count of rows that need attention ("7 need attention"). Pressing it moves to those rows.
  attention?: { text: string; onSelect: () => void }
  loading: boolean
  // Text shown next to the count while reading. If not passed, only the refresh button indicates
  // it.
  progress?: string
  // Done count and total added to the progress text.
  steps?: Progress | null
  // Stops reading partway. Passed only while it can be stopped.
  onStop?: () => void
  // Another view of the same kind. No menu if there is no selectable view.
  view?: ListViewChoice
  // Adds a resource. entries are the other ways of creating. Without them, the button that opens
  // the menu is not shown.
  create?: {
    onSelect: () => void
    readOnly: boolean
    entries?: MenuEntry[]
  }
  display?: DisplayOptionsProps
  // When the list is stale, the time since it was last read ("4 min old").
  age?: string
  // Time it was last read ("14:03:12"). Shown in the Refresh description.
  lastRead?: string
  onRefresh: () => void
  // Items of the "⋯" at the right end. Not shown if none.
  more?: MenuEntry[]
  // Short notice of a copy result.
  status?: { text: string; failed: boolean } | null
}

// Heading of the list and of all-kinds search results. Fits on one line. If width is short, shrink
// in the order of loading text, count, title. The order is set by the flex-shrink ratio. If the
// ratio is small, the ones shrunk later also shrink by less than 1px and an ellipsis appears.
export function ListHeader({
  title,
  viewLabel,
  selection,
  count,
  attention,
  loading,
  progress,
  steps = null,
  onStop,
  view,
  create,
  display,
  age,
  lastRead,
  onRefresh,
  more = [],
  status = null,
}: ListHeaderProps) {
  const heading = useRef<HTMLHeadingElement>(null)
  const attentionButton = useRef<HTMLButtonElement>(null)
  // When re-reading leaves no rows needing attention, the button is removed.
  useFocusFallback(
    attentionButton,
    attention !== undefined && !selection,
    heading,
  )
  // It is removed when reading finishes or when pressed.
  const stopButton = useRef<HTMLButtonElement>(null)
  useFocusFallback(stopButton, onStop !== undefined, heading)
  // While the main part of New is disabled, the other ways of creating are also unselectable,
  // except items that decide for themselves whether they can be pressed (those that pass null for
  // disabled).
  const lockReason = use(LockReasonContext)
  const createEntries = (create?.entries ?? []).map((entry) =>
    create?.readOnly && entry.disabled === undefined
      ? { ...entry, disabled: lockReason }
      : entry,
  )
  // If width is short, the title, View, and New give up their place to the selected row count and
  // actions.
  const yields = selection ? "max-[75rem]:hidden" : ""
  return (
    // At the minimum window width (960px) it falls below this width only when the overall zoom is
    // set above 125%. Wrap so that the actions on the right are not cut off.
    <header className="flex items-center gap-3 border-b px-3 py-2 max-[48rem]:flex-wrap">
      {/* When wrapping, always use two tiers, the title side and the actions side. If the number
          of tiers changed with content length, the table would move when a row is selected.
          While rows are selected, generate no box (contents) and draw the selection next to the
          title. */}
      <div
        className={
          selection
            ? "contents"
            : `flex min-w-0 flex-auto items-center gap-3 ${selection === undefined ? "" : "max-[48rem]:min-h-7 max-[48rem]:basis-full"}`
        }
      >
        {/* When arriving by the button that switches the search scope and the button is not
            there yet, App moves focus here. */}
        <h2
          ref={heading}
          tabIndex={-1}
          className={`-mx-1 flex min-w-0 px-1 font-heading text-base font-semibold outline-none focus-visible:ring-3 focus-visible:ring-inset focus-visible:ring-ring ${selection ? "shrink-[1000000] max-[48rem]:sr-only" : ""}`}
        >
          <span className="truncate">{title}</span>
          {viewLabel && (
            // Keep the view name even if the kind name is long. The space is for screen readers (it
            // is not rendered inside flex).
            <>
              {" "}
              <span className="ml-1 shrink-0">· {viewLabel}</span>
            </>
          )}
        </h2>
        {!selection && count !== null && (
          <span className="min-w-0 shrink-[10000] truncate text-sm text-muted-foreground">
            {count}
          </span>
        )}
        {!selection && attention && (
          <Button
            ref={attentionButton}
            variant="ghost"
            size="sm"
            className="shrink-0"
            onClick={attention.onSelect}
          >
            {attention.text}
          </Button>
        )}
        {/* While re-reading with the refresh button. Keep showing the current list until it
            finishes. */}
        {/* Keep the progress numbers so that it is clear more remains even if a row is selected
            from partial results. */}
        {(!selection || steps) && loading && progress && (
          <Loading
            // Even when shrunk, keep the spinner (size-3.5).
            className={`min-w-3.5 shrink-[100000000] overflow-hidden text-sm whitespace-nowrap ${selection ? "order-2" : ""}`}
            label={progress}
            progress={steps}
          />
        )}
        {/* Render it even while empty so that the announcement starts. */}
        <span
          role="status"
          className={
            status
              ? `min-w-0 truncate text-sm ${selection ? "order-2" : ""} ${status.failed ? "text-destructive" : "text-muted-foreground"}`
              : "sr-only"
          }
          title={status?.text}
        >
          {status?.text}
        </span>
      </div>
      <div
        className={`ml-auto flex shrink-0 items-center gap-2 ${selection ? "order-3" : ""}`}
      >
        {/* Placed next to the progress text, it would move every time the numbers and seconds
            grow and be hard to press. */}
        {onStop && (
          <Button ref={stopButton} variant="outline" size="sm" onClick={onStop}>
            Stop
          </Button>
        )}
        {view && view.options.length > 0 && (
          <DropdownMenu
            align="end"
            className="max-w-80"
            trigger={
              <Button variant="outline" size="sm" className={yields}>
                View
                <ChevronDownIcon />
              </Button>
            }
          >
            <DropdownMenuRadioGroup
              aria-label="View"
              value={view.value}
              onValueChange={view.onChange}
            >
              {view.options.map(({ id, label, disabled }) => (
                <DropdownMenuRadioItem
                  key={id}
                  value={id}
                  disabled={Boolean(disabled)}
                  className="data-disabled:text-muted-foreground data-disabled:opacity-100"
                >
                  <span className="min-w-0 wrap-anywhere">
                    {label}
                    {disabled && (
                      <span className="block text-xs">{disabled}</span>
                    )}
                  </span>
                </DropdownMenuRadioItem>
              ))}
            </DropdownMenuRadioGroup>
          </DropdownMenu>
        )}
        {create && (
          <div className={`flex ${yields}`}>
            <ReadOnlyHint readOnly={create.readOnly}>
              <Button
                variant="outline"
                size="sm"
                className={
                  createEntries.length > 0 ? "rounded-r-none" : undefined
                }
                disabled={create.readOnly}
                focusableWhenDisabled
                onClick={create.onSelect}
              >
                {/* While disabled by readonly, show a lock instead of the plus. */}
                {create.readOnly ? <LockIcon /> : <PlusIcon />}
                New
              </Button>
            </ReadOnlyHint>
            <EntryMenu
              label="More ways to create"
              icon={<ChevronDownIcon />}
              className="w-6 rounded-l-none border-l-0"
              entries={createEntries}
            />
          </div>
        )}
        {display && <DisplayOptions {...display} />}
        {age && (
          <span className="text-sm whitespace-nowrap text-warning">{age}</span>
        )}
        <Tooltip content={refreshHint(lastRead)}>
          <Button
            variant="outline"
            size="icon-sm"
            aria-label="Refresh"
            disabled={loading}
            focusableWhenDisabled
            onClick={onRefresh}
          >
            <RefreshIcon
              className={
                loading
                  ? "motion-safe:animate-spin motion-reduce:animate-pulse"
                  : undefined
              }
            />
          </Button>
        </Tooltip>
        <EntryMenu label="More" icon={<MoreIcon />} entries={more} />
      </div>
      {/* Placed in the DOM right before the table so that Shift+Tab from a selected row reaches
          it at once. */}
      {selection && (
        <div className="order-1 flex min-w-0 max-[48rem]:min-h-7 max-[48rem]:basis-full">
          {selection}
        </div>
      )}
    </header>
  )
}
