import { useEffect, useId, useRef, useState } from "react"
import { keyLabel, keyText } from "@/adapter/in/components/key-text"
import { SearchAnnouncement } from "@/adapter/in/components/SearchAnnouncement"
import { SearchSyntax } from "@/adapter/in/components/SearchSyntax"
import { hintText } from "@/adapter/in/components/search-hint"
import { Button } from "@/adapter/in/ui/button"
import {
  ArrowDownIcon,
  ArrowUpIcon,
  CloseIcon,
  SearchIcon,
} from "@/adapter/in/ui/icons"
import { Input } from "@/adapter/in/ui/input"
import { Tooltip } from "@/adapter/in/ui/tooltip"
import { matchesKey } from "@/domain/keys"
import type { QueryHint } from "@/domain/search-query"
import type { DesktopOs } from "@/port/desktop-api"

// Cheat sheet of the syntax. The syntax is under "log" in domain/search-query.ts.
const SYNTAX: [string[], string][] = [
  [["timeout"], "Contains the text"],
  [["a b", "a AND b"], "Both"],
  [["a OR b"], "Either"],
  [["NOT a", "-a"], "Not"],
  [["( … )"], "Group"],
  [['"a b"', '"f(x)"'], "One word with spaces or parentheses"],
]

// Number of matching lines and number of lines searched.
export interface LogMatchCount {
  // Position of the current line among the matching lines, from the top. null if there is no
  // current line.
  position: number | null
  matches: number
  searched: number
}

// Count sentence. Only the lines kept locally are searched, so always include the number of lines
// searched.
function countText({ position, matches, searched }: LogMatchCount): string {
  const number = (value: number) => value.toLocaleString("en-US")
  const found =
    matches === 0
      ? "No matches"
      : position !== null
        ? `${number(position)} of ${number(matches)}`
        : `${number(matches)} ${matches === 1 ? "match" : "matches"}`
  return `${found} · ${number(searched)} ${searched === 1 ? "line" : "lines"} searched`
}

// When narrow, make the only wrap point the one in the middle, so that it wraps into two lines: the
// match side and the searched-lines side.
const breakable = (summary: string) =>
  summary
    .split(" · ")
    .map((part) => part.replace(/ /g, "\u00a0"))
    .join("\u00a0· ")

// Which search box receives a pressed key when logs are shown both in the detail pane and in the
// bottom area. If there is a search box on the side that was pressed (the bottom area or
// elsewhere), that one; otherwise the other.
function receives(input: HTMLInputElement, target: EventTarget | null) {
  const inDock = (element: EventTarget | null) =>
    element instanceof Element && element.closest("[data-bottom-dock]") !== null
  const side = inDock(target)
  if (inDock(input) === side) return true
  return !Array.from(document.querySelectorAll("[data-log-find]")).some(
    (other) =>
      inDock(other) === side &&
      !other.closest('[aria-hidden="true"], [inert], [hidden]'),
  )
}

// Log search box, count, previous and next movement, and the toggle for showing only matching
// lines.
export function LogSearchBar({
  text,
  hints,
  count,
  settled,
  moved,
  onlyMatching,
  active,
  os,
  onTextChange,
  onMove,
  onOnlyMatchingChange,
  onFocus,
}: {
  text: string
  // Syntax that may not be read as written. Only the first is shown, and only while in the search
  // box.
  hints: readonly QueryHint[]
  // null when not searching and when there are no lines locally.
  count: LogMatchCount | null
  // Whether count is the result for the current text.
  settled: boolean
  // Text announced when the current line is selected. Empty if none.
  moved: string
  onlyMatching: boolean
  // Whether the cluster tab is selected. While hidden, keys do not enter the search box.
  active: boolean
  // Decides the key that enters the search box (Cmd+F on macOS, Ctrl+F elsewhere). null until read.
  os: DesktopOs | null
  onTextChange: (text: string) => void
  // Move to the next (1) or previous (-1) matching line.
  onMove: (step: 1 | -1) => void
  onOnlyMatchingChange: (onlyMatching: boolean) => void
  // The search box was entered.
  onFocus: () => void
}) {
  const hintId = useId()
  const input = useRef<HTMLInputElement>(null)
  const [focused, setFocused] = useState(false)
  const hint = hints.length > 0 ? hintText(hints[0]) : null
  const hintShown = focused && hint !== null
  const summary = count && countText(count)
  const canMove = count !== null && count.matches > 0

  // Ctrl+F (Cmd+F on macOS) enters the search box and selects its text. The WebView's find in page
  // is not allowed to open. Not accepted on a hidden tab or while a confirmation dialog or the like
  // is on top (the search box is hidden from assistive technology).
  useEffect(() => {
    if (!active || os === null) return
    const onKey = (event: KeyboardEvent) => {
      if (!matchesKey("logs.find", event, os) || !input.current) return
      if (input.current.closest('[aria-hidden="true"], [inert]')) return
      if (!receives(input.current, event.target)) return
      event.preventDefault()
      input.current.focus()
      input.current.select()
    }
    document.addEventListener("keydown", onKey)
    return () => document.removeEventListener("keydown", onKey)
  }, [active, os])

  return (
    // Placed on the second line of the log bar with the other controls. When width is short, wrap
    // the count into two lines, and if still not enough, shrink the search box. The count is never
    // cut off.
    <search className="flex min-w-[21rem] flex-1 basis-0 flex-wrap items-center gap-2">
      <div className="flex min-w-min flex-1 basis-0 items-center gap-2">
        <div className="group/search relative min-w-32 flex-[1_1_10rem]">
          <SearchIcon className="pointer-events-none absolute top-1/2 left-2 size-4 -translate-y-1/2 text-muted-foreground" />
          <Input
            ref={input}
            type="text"
            aria-label="Find in logs"
            // Those on hidden tabs are not counted as key receivers.
            data-log-find={active ? "" : undefined}
            aria-describedby={hintShown ? hintId : undefined}
            aria-keyshortcuts={keyText("logs.find", os) || undefined}
            autoComplete="off"
            spellCheck={false}
            placeholder="Find in logs"
            value={text}
            // Leave space for the magnifier on the left and for × and the key hint on the right.
            // The key hint disappears while in the input and when the log frame is narrow.
            className="h-7 pr-20 pl-7 focus:pr-8 @max-[30rem]:pr-8"
            onFocus={() => {
              setFocused(true)
              onFocus()
            }}
            onBlur={() => setFocused(false)}
            onChange={(event) => onTextChange(event.currentTarget.value)}
            onKeyDown={(event) => {
              // Keys pressed during Japanese input conversion (the confirming Enter, the canceling
              // Escape) are not used. WebKit may set isComposing to false and keyCode to 229 on the
              // confirming keydown, so check both.
              if (event.nativeEvent.isComposing || event.keyCode === 229) return
              if (event.key === "Enter") {
                event.preventDefault()
                onMove(event.shiftKey ? -1 : 1)
              } else if (event.key === "Escape" && text !== "") {
                // Only clear the text, and do not propagate to the handler that closes the detail
                // pane (listening on document). With data-captures-escape alone, it is removed by
                // the re-render after clearing before the check, and the pane closes too.
                event.preventDefault()
                event.stopPropagation()
                onTextChange("")
              }
            }}
          />
          {/* It is overlaid on the input, so let presses pass through. Only × can be pressed. */}
          <div className="pointer-events-none absolute inset-y-0 right-1 flex items-center gap-1">
            {/* Show the key that enters only while outside the input. Screen readers are told
                with aria-keyshortcuts. */}
            {os !== null && (
              // biome-ignore lint/a11y/noAriaHiddenOnFocusable: kbd is a text element with no tabIndex and never receives focus
              <kbd
                aria-hidden="true"
                className="rounded border px-1 text-xs text-muted-foreground group-focus-within/search:hidden @max-[30rem]:hidden"
              >
                {keyLabel("logs.find", os)}
              </kbd>
            )}
            {text !== "" && (
              <Tooltip content="Clear search">
                <Button
                  size="icon-xs"
                  variant="ghost"
                  aria-label="Clear search"
                  className="pointer-events-auto"
                  onClick={() => {
                    // Pressing removes this button, so move focus to the search box.
                    onTextChange("")
                    input.current?.focus()
                  }}
                >
                  <CloseIcon />
                </Button>
              </Tooltip>
            )}
          </div>
          {hintShown && (
            <div className="absolute top-full left-0 z-30 mt-1 w-full max-w-2xl rounded-lg border bg-popover px-3 py-2 text-xs text-muted-foreground shadow-md">
              <span id={hintId}>{hint}</span>
            </div>
          )}
          {/* Announce the count after typing stops. role="status" is used by the description
              text above the log. */}
          <div aria-live="polite" className="sr-only">
            <SearchAnnouncement
              text={text}
              summary={settled ? summary : null}
              hint={hint}
            />
          </div>
          {/* Line moved to. A region separate from the count announcement, so that only the one
              that changed is read. */}
          <div aria-live="polite" className="sr-only">
            {moved}
          </div>
        </div>
        {/* The count is placed inside the same frame as the search box, changing only the width
            of the search box. The buttons do not move when typing starts or digits increase. */}
        {summary && (
          <span
            title={summary}
            className="min-w-min shrink-99 text-xs leading-3.5 text-muted-foreground tabular-nums"
          >
            {breakable(summary)}
          </span>
        )}
      </div>
      <div className="flex items-center gap-1">
        <Tooltip content="Previous match (Shift+Enter)">
          <Button
            size="icon-xs"
            variant="outline"
            aria-label="Previous match (Shift+Enter)"
            disabled={!canMove}
            onClick={() => onMove(-1)}
          >
            <ArrowUpIcon />
          </Button>
        </Tooltip>
        <Tooltip content="Next match (Enter)">
          <Button
            size="icon-xs"
            variant="outline"
            aria-label="Next match (Enter)"
            disabled={!canMove}
            onClick={() => onMove(1)}
          >
            <ArrowDownIcon />
          </Button>
        </Tooltip>
        <Button
          size="xs"
          variant={onlyMatching ? "secondary" : "outline"}
          aria-pressed={onlyMatching}
          title="Show only the lines that match, container restarts, and changes made from this app"
          className={onlyMatching ? undefined : "text-muted-foreground"}
          onClick={() => onOnlyMatchingChange(!onlyMatching)}
        >
          Only matching lines
        </Button>
        <SearchSyntax rows={SYNTAX} />
      </div>
    </search>
  )
}
