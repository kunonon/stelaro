import { useEffect, useId, useRef } from "react"
import { daySeconds } from "@/adapter/in/components/date-time"
import type { ChangeRecordView } from "@/adapter/in/hooks/useChangeRecord"
import { Button } from "@/adapter/in/ui/button"
import {
  type ChangeEntry,
  RECORD_LIMIT,
  type RecordedField,
} from "@/domain/change-record"

// If nothing has been read for longer than this, state that there was a period not watched. Longer
// than the refresh interval (60 seconds at most).
const GAP_MS = 90_000

// Change record of the open resource. Placed at the top of the Events tab.
export function ChangeRecord({
  record: { recording, interval, lost, start, clear },
}: {
  record: ChangeRecordView
}) {
  const now = Date.now()
  const title = useId()
  // The pressed button is removed with its whole section, so move focus to the button that appears
  // instead.
  const toggle = useRef<HTMLButtonElement>(null)
  const pressed = useRef(false)
  const started = recording !== null
  // biome-ignore lint/correctness/useExhaustiveDependencies: move when the section is swapped
  useEffect(() => {
    if (!pressed.current) return
    pressed.current = false
    toggle.current?.focus()
  }, [started])
  const press = (act: () => void) => () => {
    pressed.current = true
    act()
  }
  if (!recording)
    return (
      <div className="flex shrink-0 items-center gap-3 border-b px-2 py-2 text-sm">
        <Button ref={toggle} variant="outline" size="sm" onClick={press(start)}>
          Record changes
        </Button>
        <p className="text-muted-foreground">
          Lists what changes in this resource from now on. Kept only in memory.
        </p>
      </div>
    )
  const { entries, startedAt, dropped } = recording
  return (
    <section
      aria-labelledby={title}
      className="flex max-h-3/5 shrink-0 flex-col border-b text-sm"
    >
      <div className="flex items-start gap-3 px-2 py-2">
        <div className="min-w-0 flex-1">
          <h3 id={title} className="font-medium">
            Recording changes since {daySeconds(startedAt, now)}
          </h3>
          <p className="text-muted-foreground">
            {lost
              ? "This resource is gone or was replaced, so no more changes are recorded."
              : `${
                  interval === null
                    ? "Updates are paused, so changes are recorded only when you press Refresh."
                    : `Reads every ${interval / 1000} seconds while Overview, Events or YAML is shown.`
                } Changes between two reads may be missing. Status-only changes are not listed.`}
          </p>
        </div>
        <Button ref={toggle} variant="outline" size="sm" onClick={press(clear)}>
          Stop and clear
        </Button>
      </div>
      {entries.length === 0 ? (
        <p role="status" className="px-2 pb-2">
          No changes yet
        </p>
      ) : (
        <section
          aria-label="Recorded changes"
          // biome-ignore lint/a11y/noNoninteractiveTabindex: a scroll region with no focusable element inside cannot be read through by keyboard alone (WKWebView)
          tabIndex={0}
          className="min-h-0 overflow-auto px-2 pb-2 outline-none focus-visible:ring-3 focus-visible:ring-inset focus-visible:ring-ring"
        >
          <ol className="divide-y">
            {entries.map((entry) => (
              <Entry key={entry.at} entry={entry} now={now} />
            ))}
          </ol>
          {dropped && (
            <p className="text-muted-foreground">
              Only the latest {RECORD_LIMIT} entries are kept.
            </p>
          )}
        </section>
      )}
    </section>
  )
}

function Entry({ entry, now }: { entry: ChangeEntry; now: number }) {
  const { at, since, writers, fields, several } = entry
  const notes = [
    ...(at - since > GAP_MS
      ? [
          "This resource was not read for a while before this, so several changes may be combined here.",
        ]
      : []),
    ...(several
      ? [
          "It changed more than once between these reads. Only the total difference is listed.",
        ]
      : []),
  ]
  return (
    <li className="space-y-1 py-2">
      <p>
        <span className="font-medium">{daySeconds(at, now)}</span>
        <span className="text-muted-foreground">
          {` (previous read ${daySeconds(since, now)}). `}
          {writers.length === 0
            ? "The cluster has no record of who changed it."
            : `Last writers: ${writers.join(", ")}`}
        </span>
      </p>
      {notes.map((note) => (
        <p key={note}>{note}</p>
      ))}
      <ul className="space-y-1 text-xs">
        {fields.map((field) => (
          <Field key={field.label} field={field} />
        ))}
      </ul>
    </li>
  )
}

function Field({
  field: { label, before, after, diff },
}: {
  field: RecordedField
}) {
  const change =
    before === null
      ? "added"
      : after === null
        ? "removed"
        : diff
          ? "changed"
          : `changed from ${before} to ${after}`
  const value = before === null ? after : after === null ? before : null
  return (
    <li className="wrap-anywhere">
      <span className="font-mono">{label}</span>: {change}
      {!diff && value !== null && ` (${value})`}
      {diff && (
        <pre className="mt-1 border-l-2 pl-2 font-mono whitespace-pre-wrap">
          {diff}
        </pre>
      )}
    </li>
  )
}
