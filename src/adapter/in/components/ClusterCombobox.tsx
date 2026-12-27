import { useId, useRef, useState } from "react"
import { clusterOptions } from "@/adapter/in/components/cluster-options"
import { Input } from "@/adapter/in/ui/input"
import { SuggestionList } from "@/adapter/in/ui/suggestion-list"
import type { ClusterChoice } from "@/domain/cluster-choices"
import type { ConnectionTarget } from "@/domain/tabs"

// Connection field. Candidates are filtered by the typed word and chosen from the list. Choosing
// does not connect. The parent holds the half-typed text (query). While text remains, the selected
// connection is not visible, so the parent disables Connect.
export function ClusterCombobox({
  id,
  choices,
  recent,
  chosen,
  query,
  placeholder,
  disabled,
  describedBy,
  onQueryChange,
  onSelect,
  onRecent,
}: {
  id: string
  choices: ClusterChoice[]
  // Recently connected targets, newest first.
  recent: readonly ConnectionTarget[]
  chosen: ClusterChoice | null
  // Text being typed. null when not typing, in which case the name of the selected connection is
  // shown.
  query: string | null
  placeholder: string
  disabled: boolean
  describedBy?: string
  onQueryChange: (query: string | null) => void
  onSelect: (id: string) => void
  onRecent: (target: ConnectionTarget) => void
}) {
  const listId = useId()
  const input = useRef<HTMLInputElement>(null)
  const [open, setOpen] = useState(false)
  // Index of the row pointed at by keys. -1 if none.
  const [active, setActive] = useState(-1)

  const groups = open ? clusterOptions(choices, recent, query ?? "") : []
  const options = groups.flatMap((group) => group.options)
  const pointed = active < options.length ? active : -1
  const optionId = (index: number) => `${listId}-${index}`

  const show = () => {
    if (open) return
    setOpen(true)
    // When opened, allow moving from the selected connection.
    const all = clusterOptions(choices, recent, query ?? "").flatMap(
      (group) => group.options,
    )
    setActive(
      all.findIndex(
        ({ value }) =>
          value.kind === "choice" && value.choice.id === chosen?.id,
      ),
    )
  }
  const hide = () => {
    setOpen(false)
    setActive(-1)
  }

  const pick = (index: number) => {
    const option = options[index]
    if (!option) return
    hide()
    onQueryChange(null)
    if (option.value.kind === "choice") onSelect(option.value.choice.id)
    else onRecent(option.value.target)
  }

  let offset = 0
  const listGroups = groups.map((group) => {
    const first = offset
    offset += group.options.length
    return {
      label: group.label,
      options: group.options.map((option, at) => ({
        id: optionId(first + at),
        label: option.label,
        detail: option.detail,
      })),
    }
  })

  return (
    <div className="relative">
      <Input
        id={id}
        ref={input}
        type="text"
        role="combobox"
        aria-autocomplete="list"
        aria-expanded={options.length > 0}
        aria-controls={options.length > 0 ? listId : undefined}
        aria-activedescendant={pointed >= 0 ? optionId(pointed) : undefined}
        aria-describedby={describedBy}
        autoComplete="off"
        spellCheck={false}
        disabled={disabled}
        placeholder={placeholder}
        value={query ?? chosen?.context.name ?? ""}
        // Allow typing straight over the selected name.
        onFocus={(event) => {
          if (query === null) event.currentTarget.select()
        }}
        // The browser repositions the cursor after a press and clears the selection. Stop that only
        // on the first press that opens the candidates, and select ourselves.
        onMouseDown={(event) => {
          if (open || query !== null || event.button !== 0) return
          event.preventDefault()
          event.currentTarget.focus()
          event.currentTarget.select()
        }}
        onClick={show}
        onBlur={hide}
        onChange={(event) => {
          setOpen(true)
          setActive(0)
          onQueryChange(event.currentTarget.value)
        }}
        onKeyDown={(event) => {
          // Keys pressed during Japanese input conversion are not used to operate the candidates
          // (same as SearchBar).
          if (event.nativeEvent.isComposing || event.keyCode === 229) return
          if (event.key === "Escape" && (open || query !== null)) {
            hide()
            onQueryChange(null)
          } else if (event.key === "ArrowDown" || event.key === "ArrowUp") {
            event.preventDefault()
            if (!open) return show()
            if (options.length === 0) return
            const step = event.key === "ArrowDown" ? 1 : -1
            setActive(
              pointed < 0 && step < 0
                ? options.length - 1
                : (pointed + step + options.length) % options.length,
            )
          } else if (event.key === "Enter") {
            // Enter only selects. Form submission (connecting) happens only through the Connect
            // button.
            event.preventDefault()
            pick(pointed)
          }
        }}
      />
      <div aria-live="polite" className="sr-only">
        {open && query !== null
          ? `${options.length} ${options.length === 1 ? "match" : "matches"}`
          : ""}
      </div>
      {open && (
        <SuggestionList
          id={listId}
          aria-label="Clusters"
          className="absolute top-full left-0 z-30 mt-1 w-full"
          stacked
          groups={listGroups}
          activeId={pointed >= 0 ? optionId(pointed) : null}
          onPick={(id) =>
            pick(options.findIndex((_, at) => optionId(at) === id))
          }
          footer={options.length === 0 ? "No clusters match" : undefined}
        />
      )}
    </div>
  )
}
