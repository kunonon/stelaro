import { useEffect, useId, useRef, useState } from "react"
import type { GoToGroup, GoToOption } from "@/adapter/in/components/go-to"
import { Loading } from "@/adapter/in/components/Loading"
import { Button } from "@/adapter/in/ui/button"
import { Input } from "@/adapter/in/ui/input"
import { SuggestionList } from "@/adapter/in/ui/suggestion-list"

// Box for typing where to go. It is overlaid on the screen and can be opened from any screen. It
// does no filtering and only moves to the chosen place. It closes when focus moves elsewhere.
// Closing with Escape returns focus to the element from before it opened.
export function GoToBox({
  text,
  groups,
  note,
  reading,
  held,
  failure,
  onTextChange,
  onPick,
  onClose,
}: {
  text: string
  groups: readonly GoToGroup[]
  // Text shown below the candidates. null if none.
  note: string | null
  // List being read ("Reading Pods…"). null if not reading.
  reading: string | null
  // The candidates are not all in yet, so do not choose the first one with Enter (a candidate
  // pointed at with the arrows can be chosen).
  held: boolean
  // Why the list could not be read, and the action to re-read it.
  failure: { text: string; onRetry: () => void } | null
  onTextChange: (text: string) => void
  onPick: (option: GoToOption) => void
  onClose: () => void
}) {
  const listId = useId()
  const input = useRef<HTMLInputElement>(null)
  // Candidate pointed at by keys. If none is pointed at, or it disappeared from the candidates, the
  // first one.
  const [pointedId, setPointedId] = useState<string | null>(null)
  const options = groups.flatMap((group) => group.options)
  const found = options.findIndex(({ id }) => id === pointedId)
  const pointed = options.length === 0 ? -1 : Math.max(found, 0)
  const optionId = (option: GoToOption) => `${listId}-${option.id}`

  const [opener] = useState(() => document.activeElement)
  useEffect(() => input.current?.focus(), [])
  const giveBack = () => {
    if (opener instanceof HTMLElement && opener.isConnected) opener.focus()
  }
  // Return focus before moving, so that it can go back to the original element when the destination
  // (the detail pane) closes.
  const pick = (option: GoToOption) => {
    giveBack()
    onClose()
    onPick(option)
  }

  const footer = (reading !== null || failure || note !== null) && (
    <div className="flex flex-col items-start gap-1.5">
      {reading !== null && <Loading key={reading} label={reading} />}
      {failure && (
        <div className="flex w-full items-start gap-2">
          <p
            role="alert"
            className="min-w-0 flex-1 wrap-anywhere text-destructive"
          >
            {failure.text}
          </p>
          <Button
            variant="outline"
            size="xs"
            onClick={() => {
              // The pressed button is gone while reading.
              input.current?.focus()
              failure.onRetry()
            }}
          >
            Retry
          </Button>
        </div>
      )}
      {note !== null && <p>{note}</p>}
    </div>
  )

  return (
    <div
      role="dialog"
      aria-label="Go To"
      className="fixed top-20 left-1/2 z-60 w-[min(40rem,90vw)] -translate-x-1/2 rounded-lg border bg-popover p-2 shadow-lg"
      onBlur={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget)) onClose()
      }}
    >
      <Input
        ref={input}
        type="text"
        role="combobox"
        aria-label="Go to a resource, list, screen, or cluster"
        aria-autocomplete="list"
        aria-expanded={options.length > 0}
        aria-controls={options.length > 0 ? listId : undefined}
        aria-activedescendant={
          pointed >= 0 ? optionId(options[pointed]) : undefined
        }
        autoComplete="off"
        spellCheck={false}
        placeholder="Kind, then name, namespace, and tab. For example: po payments api logs"
        value={text}
        onChange={(event) => {
          setPointedId(null)
          onTextChange(event.currentTarget.value)
        }}
        onKeyDown={(event) => {
          // Keys pressed during Japanese input conversion are not used to operate the candidates.
          if (event.nativeEvent.isComposing || event.keyCode === 229) return
          if (event.key === "Escape") {
            event.preventDefault()
            giveBack()
            onClose()
          } else if (event.key === "ArrowDown" || event.key === "ArrowUp") {
            event.preventDefault()
            if (options.length === 0) return
            const step = event.key === "ArrowDown" ? 1 : -1
            setPointedId(
              options[(pointed + step + options.length) % options.length].id,
            )
          } else if (event.key === "Enter") {
            event.preventDefault()
            if (event.repeat || pointed < 0 || (held && found < 0)) return
            pick(options[pointed])
          }
        }}
      />
      <div aria-live="polite" className="sr-only">
        {reading !== null || text.trim() === ""
          ? ""
          : `${options.length} ${options.length === 1 ? "match" : "matches"}`}
      </div>
      {(options.length > 0 || footer) && (
        <SuggestionList
          id={listId}
          aria-label="Places"
          className="mt-2 border-0 p-0 shadow-none"
          stacked
          groups={groups.map(({ label, options, more }) => ({
            label,
            more,
            options: options.map((option) => ({
              id: optionId(option),
              label: option.label,
              detail: option.detail,
            })),
          }))}
          activeId={pointed >= 0 ? optionId(options[pointed]) : null}
          onPick={(id) => {
            const option = options.find((one) => optionId(one) === id)
            if (option) pick(option)
          }}
          footer={footer}
        />
      )}
    </div>
  )
}
