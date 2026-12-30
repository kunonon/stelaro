import { useId, useLayoutEffect, useRef } from "react"
import type { PaneConfirmation } from "@/adapter/in/components/PaneHeader"
import { Button } from "@/adapter/in/ui/button"
import { Input } from "@/adapter/in/ui/input"
import { useSheetEscape } from "@/adapter/in/ui/sheet-escape"

// Asks in a bar below the tab bar. The question and two button labels take the same form as the bar
// in a pane header (PaneConfirmation). Below the question, warning lines, one input, and the reason
// confirm cannot be pressed can be placed. The appearance and order (question, cancel, confirm;
// confirm is destructive) also match the pane header bar.
export function ConfirmationBar({
  confirmation,
  onConfirm,
  onCancel,
}: {
  confirmation: PaneConfirmation
  onConfirm: () => void
  onCancel: () => void
}) {
  const bar = useRef<HTMLDivElement>(null)
  const cancelButton = useRef<HTMLButtonElement>(null)
  const inputField = useRef<HTMLInputElement>(null)
  const blockedId = useId()
  const {
    question,
    notes = [],
    input,
    blocked,
    aside,
    cancel,
    confirm,
  } = confirmation
  // Warnings change with each keystroke in number and quantity inputs. So that the whole bar is not
  // re-announced, make only the question an alert and report warnings politely.
  const numeric = input?.kind === "number" || input?.kind === "quantity"
  // Warning lines may be added later. Align to the top so that the buttons do not move and get
  // mispressed then.
  const top = numeric || notes.length > 0
  const noteLines = notes.map((note) => <p key={note}>{note}</p>)
  // When shown, move to the input if there is one, otherwise to the safe button, so that it can be
  // answered by keyboard without repeated Tab. When removed (cancel, confirm, or the question
  // withdrawn automatically), if focus is inside the bar or lost, return it to the element from
  // before it was shown. Do not steal focus that was moved elsewhere. When the whole bar is
  // removed, this cleanup runs before the element is detached, so treat focus inside the bar as
  // lost too.
  useLayoutEffect(() => {
    const focusedBefore = document.activeElement
    ;(inputField.current ?? cancelButton.current)?.focus()
    return () => {
      const lost =
        document.activeElement === null ||
        document.activeElement === document.body ||
        bar.current?.contains(document.activeElement) === true
      if (!lost) return
      if (focusedBefore instanceof HTMLElement && focusedBefore.isConnected)
        focusedBefore.focus()
      // The pressed button disappeared while asking.
      else
        bar.current
          ?.closest('[role="dialog"]')
          ?.querySelector<HTMLElement>("h2")
          ?.focus()
    }
  }, [])
  // Escape while a bar inside a pane is asking cancels only the question. Once confirmed and
  // sending starts, the question disappears, so what is being sent is not canceled.
  useSheetEscape(bar, onCancel)

  return (
    <div
      ref={bar}
      role={numeric ? undefined : "alert"}
      className={`flex flex-wrap ${top ? "items-start" : "items-center"} justify-end gap-2 border-b bg-destructive/10 px-3 py-1.5 text-sm`}
    >
      {/* The question may contain a long URL (a terminal link), so wrap anywhere. When the pane
          is narrow, move the buttons to the next line. */}
      <div className="min-w-0 flex-1 basis-56 wrap-anywhere">
        <p role={numeric ? "alert" : undefined}>{question}</p>
        {!numeric && noteLines}
        {input && (
          // biome-ignore lint/a11y/noLabelWithoutControl: the control is the input element rendered by Input
          <label className="mt-1 flex flex-wrap items-center gap-2">
            <span className="min-w-0 wrap-anywhere">{input.label}</span>
            <Input
              ref={inputField}
              type={input.kind === "number" ? "number" : "text"}
              min={input.kind === "number" ? 0 : undefined}
              value={input.value}
              aria-describedby={blocked ? blockedId : undefined}
              className="h-7 w-48 max-w-full bg-background"
              onChange={(event) => input.onChange(event.target.value)}
              onKeyDown={(event) => {
                // Numbers and quantities are confirmed only with the button, so that a typo is not
                // sent.
                if (numeric) return
                // Do not confirm on the Enter that settles a Japanese input conversion. WebKit sets
                // isComposing to false and keyCode to 229 on the confirming keydown.
                if (event.nativeEvent.isComposing || event.keyCode === 229)
                  return
                if (event.key === "Enter" && !blocked) onConfirm()
              }}
            />
          </label>
        )}
        {blocked && <p id={blockedId}>{blocked}</p>}
        {/* It grows and shrinks with each keystroke, so put it below the input so that the field
            being typed in does not move. */}
        {numeric && <div role="status">{noteLines}</div>}
      </div>
      <div className="flex flex-wrap justify-end gap-2">
        {aside && (
          <Button variant="outline" size="sm" onClick={aside.onSelect}>
            {aside.label}
          </Button>
        )}
        <Button
          ref={cancelButton}
          variant="outline"
          size="sm"
          onClick={onCancel}
        >
          {cancel}
        </Button>
        <Button
          variant="destructive"
          size="sm"
          disabled={Boolean(blocked)}
          focusableWhenDisabled={Boolean(blocked)}
          onClick={onConfirm}
        >
          {confirm}
        </Button>
      </div>
    </div>
  )
}
