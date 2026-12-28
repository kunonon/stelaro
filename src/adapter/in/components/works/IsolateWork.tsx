import { use, useId } from "react"
import { DisabledHint } from "@/adapter/in/components/DisabledHint"
import { ForecastList } from "@/adapter/in/components/ForecastList"
import { Loading } from "@/adapter/in/components/Loading"
import { LockReasonContext } from "@/adapter/in/components/read-only-text"
import type { IsolateWork as Work } from "@/adapter/in/hooks/useIsolateWork"
import { Button } from "@/adapter/in/ui/button"
import { LockIcon } from "@/adapter/in/ui/icons"
import { Radio } from "@/adapter/in/ui/radio"

// The screen for detaching a Pod from its Service and workload. Before sending, shows the labels to
// remove and what the Pod will be detached from.
export function IsolateWork({
  work,
  busy,
}: {
  work: Work
  // Why it cannot be sent from this screen because a heading action is sending a change
  busy: string | null
}) {
  const id = useId()
  const lockReason = use(LockReasonContext)
  const { choices, choice, removes, effects, notes, readOnly } = work
  const reason = work.blocked ?? busy
  return (
    <div className="flex min-h-full flex-col gap-4">
      <p className="font-medium wrap-anywhere">{work.question}</p>
      {work.error && (
        <p role="alert" className="break-words text-destructive">
          {work.error}
        </p>
      )}
      {work.loading && <Loading label="Reading what selects this pod…" />}
      {choices.length > 0 && (
        <fieldset className="space-y-2">
          <legend className="sr-only">What to leave</legend>
          {choices.map(({ id: value, label, blocked }) => (
            <div key={value}>
              {/* biome-ignore lint/a11y/noLabelWithoutControl: the input is the input element Radio draws */}
              <label className="flex items-center gap-2">
                <Radio
                  name={id}
                  checked={choice === value}
                  disabled={blocked !== null}
                  aria-describedby={blocked ? `${id}-${value}` : undefined}
                  onChange={() => work.onChoose(value)}
                />
                <span
                  className={
                    blocked
                      ? "wrap-anywhere text-muted-foreground"
                      : "wrap-anywhere"
                  }
                >
                  {label}
                </span>
              </label>
              {blocked && (
                <p
                  id={`${id}-${value}`}
                  className="pl-5.5 wrap-anywhere text-muted-foreground"
                >
                  {blocked}
                </p>
              )}
            </div>
          ))}
        </fieldset>
      )}
      {removes.length > 0 && (
        <div className="space-y-1">
          <p id={`${id}-removes`}>Labels to remove</p>
          <ul aria-labelledby={`${id}-removes`} className="pl-3">
            {removes.map((label) => (
              <li key={label} className="font-mono text-xs wrap-anywhere">
                {label}
              </li>
            ))}
          </ul>
        </div>
      )}
      {effects.length > 0 && (
        <ForecastList items={effects} label="Effects of removing the labels" />
      )}
      {notes.length > 0 && (
        <ul aria-label="What happens" className="flex flex-col gap-1">
          {notes.map((note) => (
            <li key={note} className="wrap-anywhere">
              {note}
            </li>
          ))}
        </ul>
      )}
      {/* Kept at the bottom edge so that it can be pressed even with many targets */}
      <div className="sticky -bottom-4 z-10 -mx-4 mt-auto -mb-4 flex flex-wrap items-center gap-2 border-t bg-background px-4 py-2">
        <Button variant="outline" size="sm" onClick={work.onCancel}>
          Cancel
        </Button>
        <DisabledHint
          reason={readOnly ? lockReason : reason}
          icon={readOnly && <LockIcon className="size-3" />}
        >
          <Button
            size="sm"
            disabled={readOnly || reason !== null}
            focusableWhenDisabled
            onClick={work.onConfirm}
          >
            {readOnly && <LockIcon />}
            Isolate pod
          </Button>
        </DisabledHint>
        <Button variant="outline" size="sm" onClick={work.onReadAgain}>
          Read again
        </Button>
      </div>
    </div>
  )
}
