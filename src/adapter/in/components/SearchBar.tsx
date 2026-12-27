import { useEffect, useId, useLayoutEffect, useRef, useState } from "react"
import { useFocusFallback } from "@/adapter/in/components/focus-fallback"
import { keyText } from "@/adapter/in/components/key-text"
import { SearchAnnouncement } from "@/adapter/in/components/SearchAnnouncement"
import { SearchSyntax } from "@/adapter/in/components/SearchSyntax"
import { hintText } from "@/adapter/in/components/search-hint"
import { Button } from "@/adapter/in/ui/button"
import { CloseIcon, SearchIcon } from "@/adapter/in/ui/icons"
import { Input } from "@/adapter/in/ui/input"
import { keyTargetOf } from "@/adapter/in/ui/shortcut"
import { SuggestionList } from "@/adapter/in/ui/suggestion-list"
import { Tooltip } from "@/adapter/in/ui/tooltip"
import { matchesKey } from "@/domain/keys"
import { plural } from "@/domain/plural"
import type { QueryHint } from "@/domain/search-query"
import {
  type SuggestionCommand,
  type SuggestionField,
  type SuggestionGroup,
  type SuggestionHeading,
  type SuggestSource,
  suggest,
} from "@/domain/search-suggest"

// Names of suggestion headings. Column value suggestions use the column name as the heading.
const HEADING_LABELS: Record<
  Exclude<SuggestionHeading["type"], "column" | "label-value">,
  string
> = {
  narrow: "Narrow by",
  combine: "Combine",
  namespace: "Namespace",
  kind: "Kind",
  label: "Label key",
  owner: "IP address",
  open: "Open",
  search: "Search",
  saved: "Saved",
  "used-namespace": "Used before",
}

const headingLabel = (heading: SuggestionHeading) =>
  heading.type === "column"
    ? heading.column
    : heading.type === "label-value"
      ? `Values of ${heading.key}`
      : HEADING_LABELS[heading.type]

// Names of suggestions for fixed fields. Fields made from columns show the column name as is.
const FIELD_LABELS: Record<SuggestionField, string> = {
  namespace: "Namespace",
  kind: "Kind",
  name: "Name",
  label: "Label",
  deleting: "Being deleted",
}

// Syntax cheat sheet. Left is the notation (any of them if several), right is the meaning. The
// syntax is in domain/search-query.ts.
const SYNTAX: [string[], string][] = [
  [["nginx"], "Contains the text in any column"],
  [["namespace=kube-system"], "The field is exactly this"],
  [["name:api"], "The field contains this"],
  [["restarts>5", "age<15m"], "More or less than this (>, >=, <, <=)"],
  [["label:app=web"], "The label has exactly this value"],
  [["label:app"], "Has the label"],
  [["deleting=true"], "Is being deleted"],
  [["annotation:team=a"], "Annotation value, when it is a column"],
  [["a b", "a AND b"], "Both"],
  [["a OR b"], "Either"],
  [["NOT a", "-a"], "Not"],
  [["( … )"], "Group"],
  [['"a b"'], "One word with spaces"],
]

interface SearchBarProps {
  text: string
  // Whether it has been changed from the default state. If so, show the button to return to the
  // default.
  changed: boolean
  // Values the suggestions are based on.
  source: SuggestSource
  // composing is whether Japanese input is composing. pasted is whether it was a paste.
  onTextChange: (text: string, composing: boolean, pasted?: boolean) => void
  // Sentence shown instead of the syntax hint.
  note?: string | null
  // Show only lead. For text read as a reference, no suggestions for adding conditions are shown.
  leadOnly?: boolean
  // Groups added at the head of the suggestions, and what to do when one of them is chosen.
  lead?: SuggestionGroup[]
  // Group added at the end of the suggestions (saving the current search).
  tail?: SuggestionGroup[]
  onCommand?: (command: SuggestionCommand) => void
  // The search box was entered. Signal to re-read the values used for suggestions.
  onFocus: () => void
  // Stops searching and returns to the default state (shows the kind being viewed, unfiltered).
  onClear: () => void
  // Whether this tab is selected. While hidden, "/" does not enter it.
  tabActive: boolean
  // Enter was pressed without a pointed suggestion. Signal to move to the results table. Returns
  // "choose" when asking the user to choose from the suggestions (they are not closed).
  onSubmit?: () => "choose" | undefined
  // Notations that may not be read as written. In the order written. The first is shown at the
  // bottom of the suggestion frame.
  hints?: readonly QueryHint[]
  // Sentence with the result count. Announced only once, shortly after the text changes, with the
  // sentence at the point it becomes non-null. null while results have not caught up with the text,
  // and on screens that do not announce (such as an unfiltered list).
  resultSummary?: string | null
  // Button that switches the search scope keeping the current conditions (Search all kinds, Search
  // Pods only). Not shown if not passed.
  scope?: { label: string; onSwitch: () => void }
}

// Full-width search box placed above the tab's two panes. By default it contains the kind being
// viewed, like kind=Pod. The filter is entirely the text written here. Entering the field shows
// suggestions, and conditions can be stacked just by choosing a field and then a value. The query
// syntax is in domain/search-query.ts.
export function SearchBar({
  text,
  changed,
  source,
  onTextChange,
  lead = [],
  tail = [],
  onCommand,
  onFocus,
  onClear,
  tabActive,
  onSubmit,
  hints = [],
  note = null,
  leadOnly = false,
  resultSummary = null,
  scope,
}: SearchBarProps) {
  const listId = useId()
  const hintId = useId()
  const input = useRef<HTMLInputElement>(null)
  const [open, setOpen] = useState(false)
  const [cursor, setCursor] = useState(0)
  // Index of the suggestion pointed at by key. -1 if none.
  const [active, setActive] = useState(-1)
  // Where to put the field's cursor after choosing a suggestion.
  const pendingCursor = useRef<number | null>(null)

  // Whether Japanese input is composing. In some environments the input on committing composition
  // arrives after compositionend, so count by event order.
  const composing = useRef(false)
  // Whether the next input is from a paste.
  const pasting = useRef(false)

  // When a re-read no longer finds it, the scope button is removed. If it has focus, move to the
  // search box.
  const scopeButton = useRef<HTMLButtonElement>(null)
  useFocusFallback(scopeButton, scope !== undefined, input)

  const groups = !open
    ? []
    : leadOnly
      ? lead
      : [...lead, ...suggest(text, cursor, source), ...tail]
  const items = groups.flatMap((group) => group.items)
  // If the list changes and the index goes out of range, treat it as pointing at nothing.
  const pointed = active < items.length ? active : -1
  const optionId = (index: number) => `${listId}-${index}`
  const hint = note ?? (hints.length > 0 ? hintText(hints[0]) : null)
  // The hint appears with the suggestion frame. If there are no suggestions, show a hint-only
  // frame.
  const hintShown = open && hint !== null

  // When the text or cursor position changes, the list becomes suggestions for another word, and
  // the pointed index would point at a different suggestion. Rewrites from outside the field
  // (choosing a kind, returning to the default) also reset it here.
  // biome-ignore lint/correctness/useExhaustiveDependencies: only watches that the values changed
  useEffect(() => setActive(-1), [text, cursor])

  // biome-ignore lint/correctness/useExhaustiveDependencies: place the cursor after the chosen suggestion's string is in
  useLayoutEffect(() => {
    if (pendingCursor.current === null || !input.current) return
    input.current.setSelectionRange(
      pendingCursor.current,
      pendingCursor.current,
    )
    pendingCursor.current = null
  }, [text])

  // "/" enters the search box (same as k9s and GitHub). It does not work while typing text, while
  // the detail pane is shown, or in a hidden tab.
  useEffect(() => {
    if (!tabActive) return
    const onKey = (event: KeyboardEvent) => {
      if (!matchesKey("list.search", event)) return
      if (keyTargetOf(event) !== null || !input.current) return
      // While a modal is open, the screen behind is hidden from assistive technology. Even if focus
      // is outside the modal, do not enter what is behind it.
      if (input.current.closest('[aria-hidden="true"], [inert]')) return
      event.preventDefault()
      input.current.focus()
      // Put the cursor at the end so that typing can start after the default kind=….
      const end = input.current.value.length
      input.current.setSelectionRange(end, end)
      setCursor(end)
    }
    document.addEventListener("keydown", onKey)
    return () => document.removeEventListener("keydown", onKey)
  }, [tabActive])

  // Decides the cursor position after changing the text to next. If the text does not change, the
  // text effect does not run, so place it immediately (leaving the position would move the cursor
  // back on the next typed character).
  const placeCursor = (next: string, at: number) => {
    if (next === text) input.current?.setSelectionRange(at, at)
    else pendingCursor.current = at
    setCursor(at)
  }

  const pick = (index: number) => {
    const chosen = items[index]
    if (!chosen) return
    setActive(-1)
    // Items that open the save and manage frames do not change the search (rewriting would turn a
    // condition finished with Enter back into a partial one).
    const opensPanel =
      chosen.command?.type === "save-search" ||
      chosen.command?.type === "manage-searches"
    if (!opensPanel) {
      placeCursor(chosen.text, chosen.cursor)
      onTextChange(chosen.text, false)
    }
    if (chosen.command) onCommand?.(chosen.command)
  }

  let offset = 0
  const listGroups = groups.map((group) => {
    const options = group.items.map((entry, at) => ({
      id: optionId(offset + at),
      label:
        typeof entry.label === "string"
          ? entry.label
          : FIELD_LABELS[entry.label.field],
      full: group.heading.type === "open",
    }))
    offset += group.items.length
    const { heading } = group
    return {
      label: headingLabel(heading),
      options,
      more: group.more,
    }
  })

  return (
    <search className="flex items-center gap-2 border-b px-3 py-1.5">
      <div className="group/search relative min-w-0 flex-1">
        <SearchIcon className="pointer-events-none absolute top-1/2 left-2 size-4 -translate-y-1/2 text-muted-foreground" />
        <Input
          ref={input}
          type="text"
          role="combobox"
          aria-label="Search resources"
          aria-autocomplete="list"
          aria-expanded={items.length > 0}
          aria-controls={items.length > 0 ? listId : undefined}
          aria-activedescendant={pointed >= 0 ? optionId(pointed) : undefined}
          aria-describedby={hintShown ? hintId : undefined}
          aria-keyshortcuts={keyText("list.search")}
          autoComplete="off"
          spellCheck={false}
          placeholder="Search all kinds, or pick a filter"
          value={text}
          // Leave room on the left for the magnifier and on the right for × and the "/" mark. The
          // right uses the same width even without ×, so that long text does not slide under the
          // mark. Input's default px-2.5 also remains, but Tailwind outputs px before pl and pr, so
          // pl and pr win.
          className="h-7 pr-14 pl-7"
          onFocus={(event) => {
            setOpen(true)
            // The text may have been rewritten from outside the field (a kind was chosen, returned
            // to default), so re-read the current position.
            setCursor(event.currentTarget.selectionStart ?? text.length)
            onFocus()
          }}
          // Even after closing with Escape, pressing shows the suggestions again.
          onClick={() => setOpen(true)}
          onBlur={() => {
            setOpen(false)
            setActive(-1)
          }}
          onChange={(event) => {
            setOpen(true)
            setActive(-1)
            // Do not move the cursor for characters typed by the user.
            pendingCursor.current = null
            setCursor(event.currentTarget.selectionStart ?? 0)
            onTextChange(
              event.currentTarget.value,
              composing.current,
              pasting.current,
            )
            pasting.current = false
          }}
          onPaste={(event) => {
            const written = event.clipboardData.getData("text")
            if (!/[\r\n]/.test(written)) {
              pasting.current = true
              return
            }
            // A single-line field drops newlines and joins surrounding words, so replace them with
            // spaces and insert it ourselves.
            event.preventDefault()
            const flat = written.trim().replace(/\s*[\r\n]+\s*/g, " ")
            const { value, selectionStart, selectionEnd } = event.currentTarget
            const start = selectionStart ?? value.length
            const next =
              value.slice(0, start) + flat + value.slice(selectionEnd ?? start)
            placeCursor(next, start + flat.length)
            setOpen(true)
            setActive(-1)
            onTextChange(next, false, true)
          }}
          onCompositionStart={() => {
            composing.current = true
          }}
          onCompositionEnd={(event) => {
            composing.current = false
            onTextChange(event.currentTarget.value, false)
          }}
          // When the cursor moves by click or arrow keys, change to suggestions for the word at
          // that position.
          onSelect={(event) =>
            setCursor(event.currentTarget.selectionStart ?? 0)
          }
          onKeyDown={(event) => {
            // Keys during Japanese input composition (the committing Enter, arrows and Tab during
            // composition) are used neither for suggestion operations nor to move to the results.
            // WebKit may set isComposing to false and keyCode to 229 on the committing keydown, so
            // check both.
            if (event.nativeEvent.isComposing || event.keyCode === 229) return
            // Do not leave the mark set when a paste did not change the text and no input came, so
            // that it does not carry over to the next typed character.
            pasting.current = false
            if (event.key === "Escape") {
              setOpen(false)
              setActive(-1)
            } else if (event.key === "ArrowDown" || event.key === "ArrowUp") {
              event.preventDefault()
              if (!open) return setOpen(true)
              if (items.length === 0) return
              const step = event.key === "ArrowDown" ? 1 : -1
              // At an end, wrap to the opposite end.
              setActive(
                pointed < 0 && step < 0
                  ? items.length - 1
                  : (pointed + step + items.length) % items.length,
              )
            } else if (
              (event.key === "Enter" || event.key === "Tab") &&
              pointed >= 0
            ) {
              event.preventDefault()
              pick(pointed)
            } else if (event.key === "Enter" && !event.repeat) {
              // If no suggestion is pointed at, close the suggestions and move to the results. Do
              // not move on a held-down key (so as not to open details on the row moved to).
              if (onSubmit?.() !== "choose") setOpen(false)
            }
          }}
        />
        {/* It overlaps the field, so let presses pass through (pressing the marks and gaps
            enters the field). Only × can be pressed. */}
        <div className="pointer-events-none absolute inset-y-0 right-1 flex items-center gap-1">
          {/* Only while outside the field, show that "/" enters it. Conveyed to screen readers
              with aria-keyshortcuts. */}
          {/* biome-ignore lint/a11y/noAriaHiddenOnFocusable: kbd is a text element with no tabIndex and never receives focus */}
          <kbd
            aria-hidden="true"
            className="rounded border px-1 text-xs text-muted-foreground group-focus-within/search:hidden"
          >
            {keyText("list.search")}
          </kbd>
          {changed && (
            <Tooltip content="Clear the search and show this kind only">
              <Button
                size="icon-xs"
                variant="ghost"
                aria-label="Clear search"
                className="pointer-events-auto"
                onClick={onClear}
              >
                <CloseIcon />
              </Button>
            </Tooltip>
          )}
        </div>
        {/* The suggestion count goes in an always-rendered region so that it is announced while
            input continues. */}
        <div aria-live="polite" className="sr-only">
          {items.length > 0 ? plural(items.length, "suggestion") : ""}
        </div>
        {/* The result count also goes in a separate always-rendered region. Unlike the
            suggestion count, it is written after typing stops. */}
        <div role="status" className="sr-only">
          <SearchAnnouncement text={text} summary={resultSummary} hint={hint} />
        </div>
        {items.length > 0 ? (
          <SuggestionList
            id={listId}
            aria-label="Search suggestions"
            className="absolute top-full left-0 z-30 mt-1 w-full max-w-2xl"
            groups={listGroups}
            activeId={pointed >= 0 ? optionId(pointed) : null}
            onPick={(id) =>
              pick(items.findIndex((_, at) => optionId(at) === id))
            }
            // If there is a hint, show it instead of the syntax sentence.
            footer={
              hint === null ? (
                "Combine with AND, OR, NOT and ( ). field=value matches exactly, field:value matches part of it."
              ) : (
                <span id={hintId}>{hint}</span>
              )
            }
          />
        ) : (
          // Show the hint even without suggestions. Do not render a listbox (do not point to an
          // empty listbox).
          hintShown && (
            // biome-ignore lint/a11y/noStaticElementInteractions: handling to keep focus on the input field when pressed, not an interactive component
            <div
              className="absolute top-full left-0 z-30 mt-1 w-full max-w-2xl rounded-lg border bg-popover px-3 py-2 text-xs text-muted-foreground shadow-md"
              // If the field lost focus on press, the whole frame would disappear (same as the
              // suggestion frame).
              onMouseDown={(event) => event.preventDefault()}
            >
              <span id={hintId}>{hint}</span>
            </div>
          )
        )}
      </div>
      {scope && (
        <Button
          ref={scopeButton}
          // Make it a different button when the name changes. After a press, App moves focus and
          // the new name is announced.
          key={scope.label}
          variant="ghost"
          size="sm"
          className="shrink-0"
          data-scope-switch
          onClick={scope.onSwitch}
        >
          {scope.label}
        </Button>
      )}
      <SearchSyntax rows={SYNTAX}>
        <p className="mt-1 text-xs text-muted-foreground">
          Fields: kind, namespace (ns), name, label, deleting, and the columns
          of the list, including the ones that are not shown (node, ip, images).
        </p>
        <p className="mt-1 text-xs text-muted-foreground">
          Labels are case-sensitive. Everything else ignores case.
        </p>
      </SearchSyntax>
    </search>
  )
}
