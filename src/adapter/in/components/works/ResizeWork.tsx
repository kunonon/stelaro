import { use, useId } from "react"
import { DisabledHint } from "@/adapter/in/components/DisabledHint"
import { dayTime } from "@/adapter/in/components/date-time"
import { Loading } from "@/adapter/in/components/Loading"
import { LockReasonContext } from "@/adapter/in/components/read-only-text"
import type { ResizeWork as Work } from "@/adapter/in/hooks/useResizeWork"
import { Button } from "@/adapter/in/ui/button"
import { LockIcon } from "@/adapter/in/ui/icons"
import { Input } from "@/adapter/in/ui/input"
import {
  RESIZE_LABELS,
  type ResizeContainer,
  type ResizeKey,
  type ResizeNote,
} from "@/domain/pod-resize"
import { formatCpu, formatMemory } from "@/domain/usage"

const ROWS = [
  { label: "CPU", resource: "cpu", format: formatCpu },
  { label: "Memory", resource: "memory", format: formatMemory },
] as const

function Notes({ label, notes }: { label: string; notes: ResizeNote[] }) {
  return (
    notes.length > 0 && (
      <ul aria-label={label} className="flex flex-col gap-1">
        {notes.map(({ text }) => (
          <li key={text} className="wrap-anywhere">
            {text}
          </li>
        ))}
      </ul>
    )
  )
}

// One container's usage, 4 inputs and what happens on change. What happens would go off screen with
// many containers, so it is not gathered below the other containers.
function Fields({
  container: { name, sidecar, values },
  work: { edits, inUse, notes, problems, usage, onEdit, readOnly },
}: {
  container: ResizeContainer
  work: Work
}) {
  const id = useId()
  const used = usage.value?.containers.find((entry) => entry.name === name)
  const input = (key: ResizeKey) => {
    const problem = problems.find(
      (entry) => entry.container === name && entry.key === key,
    )
    const typed = edits[name]?.[key]
    const actual = inUse.get(name)?.[key]
    const lines: string[] = []
    // If re-read while keeping the typed value, the field alone does not show the current value
    if (typed !== undefined && typed !== values[key])
      lines.push(`Current: ${values[key] || "not set"}`)
    if (!problem && actual) lines.push(`In use: ${actual}`)
    const noteId = `${id}-${key}`
    return (
      <div className="min-w-0 space-y-1">
        <label htmlFor={`${noteId}-input`} className="block">
          {RESIZE_LABELS[key]}
        </label>
        <Input
          id={`${noteId}-input`}
          value={typed ?? values[key]}
          placeholder="Not set"
          spellCheck={false}
          autoComplete="off"
          disabled={readOnly}
          aria-invalid={problem !== undefined}
          aria-describedby={problem || lines.length > 0 ? noteId : undefined}
          onChange={(event) => onEdit(name, key, event.currentTarget.value)}
        />
        {(problem || lines.length > 0) && (
          <div id={noteId} className="wrap-anywhere text-muted-foreground">
            {problem && <p className="text-destructive">{problem.text}</p>}
            {lines.map((line) => (
              <p key={line}>{line}</p>
            ))}
          </div>
        )}
      </div>
    )
  }
  return (
    <fieldset className="@container max-w-2xl space-y-2 rounded-lg border p-3">
      <legend className="px-1 font-medium">
        {sidecar ? `${name} (sidecar)` : name}
      </legend>
      {ROWS.map(({ label, resource, format }) => {
        const amount = used?.[resource] ?? null
        return (
          // In a narrow pane, move usage to the upper row so that headings do not wrap and misalign
          // the inputs
          <div
            key={resource}
            className="grid grid-cols-2 items-start gap-3 @sm:grid-cols-3"
          >
            <div className="col-span-2 flex items-center gap-3 @sm:col-span-1 @sm:block @sm:space-y-1">
              <p>{label} usage</p>
              <p className="flex items-center tabular-nums @sm:h-8">
                {amount === null ? "—" : format(amount)}
              </p>
            </div>
            {input(`requests.${resource}`)}
            {input(`limits.${resource}`)}
          </div>
        )
      })}
      <Notes
        label={`What happens to ${name}`}
        notes={notes.filter(({ container }) => container === name)}
      />
    </fieldset>
  )
}

// The screen for changing requests and limits of a running Pod. Shows what happens before sending.
export function ResizeWork({
  work,
  busy,
}: {
  work: Work
  // Why it cannot be sent from this screen because a heading action is sending a change
  busy: string | null
}) {
  const lockReason = use(LockReasonContext)
  const { containers, usage, blocked, readOnly, unsupported } = work
  const reason = blocked ?? busy
  if (unsupported)
    return (
      <p>
        This cluster can't resize a running pod. It needs the pods/resize
        subresource (Kubernetes 1.33 or later).
      </p>
    )
  return (
    // Enter after typing a value does not send (so a running Pod is not changed before reading what
    // happens)
    <div className="flex min-h-full flex-col gap-4">
      <p className="font-medium wrap-anywhere">{work.question}</p>
      {work.error && (
        <p role="alert" className="break-words text-destructive">
          {work.error}
        </p>
      )}
      {work.supportNote && (
        <p className="break-words text-muted-foreground">{work.supportNote}</p>
      )}
      {work.notice && <p className="break-words">{work.notice}</p>}
      {containers ? (
        <>
          <p className="text-muted-foreground">
            {usage.error
              ? `Usage is not available: ${usage.error}`
              : usage.readAt === null
                ? "Reading usage…"
                : `Usage as of ${dayTime(usage.readAt, Date.now())}`}
          </p>
          {containers.map((container) => (
            <Fields key={container.name} container={container} work={work} />
          ))}
        </>
      ) : (
        !work.error && <Loading label="Reading the current values…" />
      )}
      {work.problems
        .filter(({ key }) => key === undefined)
        .map(({ text }) => (
          <p key={text} role="alert" className="text-destructive">
            {text}
          </p>
        ))}
      <Notes
        label="What happens"
        notes={work.notes.filter(({ container }) => container === undefined)}
      />
      {/* Kept at the bottom edge so that it can be pressed even with many containers */}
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
            Resize pod
          </Button>
        </DisabledHint>
        <Button variant="outline" size="sm" onClick={work.onReadAgain}>
          Read again
        </Button>
      </div>
    </div>
  )
}
