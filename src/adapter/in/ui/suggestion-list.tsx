import { cn } from "cn"
import type * as React from "react"
import { useEffect, useRef } from "react"

export interface SuggestionListOption {
  id: string
  label: string
  // Shows all, wrapping without cutting (the name and namespace of the resource to open).
  full?: boolean
  // The identifying text shown on the second line. Used only by stacked lists.
  detail?: string
}

export interface SuggestionListGroup {
  label: string
  options: SuggestionListOption[]
  // The number of suggestions that did not fit.
  more?: number
}

// A list of suggestions shown below an input. Each heading gets one row with its suggestions side
// by side (to hide as little of the content below as possible).
// If stacked, suggestions are listed one per line under the heading (a list for comparing long
// names with the second-line text).
// It does not take focus from the input (pressing lets the user keep typing). Keyboard movement is
// indicated by the input through activeId.
// Since the children of a listbox are only option and group, the note for the number that did not
// fit and the footer are placed in the same box outside the listbox.
// id and aria-label are put on the listbox.
function SuggestionList({
  groups,
  activeId,
  onPick,
  footer,
  stacked = false,
  id,
  "aria-label": label,
  className,
  ...props
}: Omit<React.ComponentProps<"div">, "children"> & {
  groups: SuggestionListGroup[]
  activeId: string | null
  onPick: (id: string) => void
  footer?: React.ReactNode
  stacked?: boolean
}) {
  // When the pointed suggestion goes into a part of the list not visible, scroll it into view.
  // It does not scroll to the suggestion pointed at when opened (the selected destination) but
  // shows from the first section (recent ones).
  const shown = useRef(activeId)
  useEffect(() => {
    const moved = activeId !== shown.current
    shown.current = activeId
    if (activeId && moved) {
      // jsdom has no scrollIntoView.
      document.getElementById(activeId)?.scrollIntoView?.({ block: "nearest" })
    }
  }, [activeId])
  const notes = groups.filter((group) => !!group.more)

  return (
    // biome-ignore lint/a11y/noStaticElementInteractions: this keeps the input from losing focus on press and is not an operable component
    <div
      data-slot="suggestion-list"
      className={cn(
        "rounded-lg border bg-popover p-1 text-sm text-popover-foreground shadow-md",
        className,
      )}
      // If the input loses focus on press, the whole list disappears.
      onMouseDown={(event) => event.preventDefault()}
      {...props}
    >
      <div
        id={id}
        role="listbox"
        aria-label={label}
        className="max-h-80 overflow-auto"
      >
        {groups.map((group) => (
          // biome-ignore lint/a11y/useSemanticElements: a group of suggestions, not an input component (fieldset)
          <div
            key={group.label}
            role="group"
            aria-label={group.label}
            className={cn("px-1 py-1", !stacked && "flex items-baseline gap-2")}
          >
            <div
              aria-hidden="true"
              className={cn(
                "text-xs font-medium text-muted-foreground",
                // File names may differ only at the end, so do not cut them.
                stacked ? "px-2 py-1 wrap-anywhere" : "w-24 shrink-0 truncate",
              )}
            >
              {group.label}
            </div>
            <div
              className={
                stacked
                  ? "flex flex-col"
                  : "flex min-w-0 flex-wrap items-center gap-1"
              }
            >
              {group.options.map((option) => (
                // biome-ignore lint/a11y/useKeyWithClickEvents: keyboard operation is handled by the input that holds focus
                <div
                  key={option.id}
                  id={option.id}
                  role="option"
                  tabIndex={-1}
                  aria-selected={option.id === activeId}
                  title={stacked ? undefined : option.label}
                  className={cn(
                    "group/option cursor-pointer rounded-md border px-2 py-0.5 hover:bg-hover hover:text-foreground aria-selected:border-ring aria-selected:bg-selected aria-selected:text-foreground",
                    stacked
                      ? "border-transparent wrap-anywhere"
                      : option.full
                        ? "max-w-full break-all"
                        : "max-w-64 truncate",
                  )}
                  onClick={() => onPick(option.id)}
                >
                  {option.label}
                  {/* The subdued text color lacks contrast on the background of the pointed row,
                      so use the body color. */}
                  {option.detail && (
                    <span className="block text-xs text-muted-foreground group-hover/option:text-foreground group-aria-selected/option:text-foreground">
                      {option.detail}
                    </span>
                  )}
                </div>
              ))}
            </div>
          </div>
        ))}
      </div>
      {notes.map((group) => (
        <div
          key={group.label}
          className="mt-1 border-t px-2 pt-1.5 text-xs text-muted-foreground"
        >
          {group.label}: +{group.more} more, type to narrow
        </div>
      ))}
      {footer && (
        <div className="mt-1 border-t px-2 pt-1.5 pb-1 text-xs text-muted-foreground">
          {footer}
        </div>
      )}
    </div>
  )
}

export { SuggestionList }
