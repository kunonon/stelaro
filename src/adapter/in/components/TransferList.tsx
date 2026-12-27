import { useEffect, useLayoutEffect, useRef, useState } from "react"
import { WaitedSeconds } from "@/adapter/in/components/Loading"
import {
  transferCounts,
  transferSubject,
  transferText,
} from "@/adapter/in/components/transfer-text"
import type { TransferItem } from "@/adapter/in/hooks/transfer-store"
import { Button } from "@/adapter/in/ui/button"
import { TransferIcon } from "@/adapter/in/ui/icons"
import { Popover } from "@/adapter/in/ui/popover"
import { Progress } from "@/adapter/in/ui/progress"
import { Spinner } from "@/adapter/in/ui/spinner"

// The status bar button with the number of transfers still running (or finished) in the background.
// Press it to show the list for all clusters.
// Finished results stay until Dismiss. Not shown when there is none.
export function TransfersButton({
  transfers,
  onCancel,
  onReveal,
  onDismiss,
  onGone,
}: {
  transfers: readonly TransferItem[]
  onCancel: (id: number) => void
  // Shows what was copied out in the OS file manager
  onReveal: (id: number) => void
  onDismiss: (id: number) => void
  // The item disappeared while it had focus. The caller decides where focus goes.
  onGone: () => void
}) {
  const [open, setOpen] = useState(false)
  // From opening until the closing animation ends. Keeps the base of the open list even after the
  // last item is removed.
  const [kept, setKept] = useState(false)
  const count = transfers.length
  // Announces once that something finished in the background, even while the list is closed
  const [endedId, setEndedId] = useState<number | null>(null)
  const ended = transfers.find(({ id }) => id === endedId)
  const running = useRef<ReadonlySet<number>>(new Set())
  useEffect(() => {
    const done = transfers.filter(
      ({ id, state }) => state.status !== "running" && running.current.has(id),
    )
    running.current = new Set(
      transfers.flatMap(({ id, state }) =>
        state.status === "running" ? [id] : [],
      ),
    )
    if (done.length > 0) setEndedId(done[done.length - 1].id)
  }, [transfers])
  const shown = count > 0 || kept
  // Whether focus is in the list or on the button that opens it (the list is drawn in a Portal, but
  // React events reach here)
  const focused = useRef(false)
  const latestOnGone = useRef(onGone)
  latestOnGone.current = onGone
  useLayoutEffect(() => {
    if (shown || !focused.current) return
    focused.current = false
    latestOnGone.current()
  }, [shown])
  // Pressing Dismiss removes the button along with its row. Move focus to the list heading so that
  // the next Escape does not close the detail pane behind.
  const heading = useRef<HTMLParagraphElement>(null)
  // biome-ignore lint/correctness/useExhaustiveDependencies: check when rows decrease
  useEffect(() => {
    if (focused.current && document.activeElement === document.body)
      heading.current?.focus()
  }, [count])
  return (
    // biome-ignore lint/a11y/noStaticElementInteractions: takes no interaction; only watches focus entering and leaving its content
    <span
      className="contents"
      onFocus={() => {
        focused.current = true
      }}
      onBlur={() => {
        focused.current = false
      }}
    >
      <span role="status" className="sr-only">
        {ended && (
          <span key={ended.id}>
            {`${transferSubject(ended)} (${ended.target?.pod}): ${transferText(ended.state, ended.path)}`}
            {ended.state.status === "done" && ended.state.warning}
          </span>
        )}
      </span>
      {shown && (
        <Popover
          label="File transfers"
          align="end"
          className="w-96"
          open={open}
          onOpenChange={(next) => {
            setOpen(next)
            if (next) setKept(true)
          }}
          onClosed={() => setKept(false)}
          trigger={
            <Button variant="ghost" size="xs">
              <TransferIcon />
              {transferCounts(transfers)}
            </Button>
          }
        >
          <p
            ref={heading}
            tabIndex={-1}
            className="text-xs text-muted-foreground outline-none"
          >
            {count > 0
              ? "Results stay here until you dismiss them."
              : "No file transfers"}
          </p>
          {count > 0 && (
            <ul
              aria-label="File transfers"
              className="flex max-h-80 flex-col divide-y overflow-y-auto"
            >
              {transfers.map((transfer) => (
                <TransferRow
                  key={transfer.id}
                  transfer={transfer}
                  onCancel={() => onCancel(transfer.id)}
                  onReveal={() => onReveal(transfer.id)}
                  onDismiss={() => onDismiss(transfer.id)}
                />
              ))}
            </ul>
          )}
        </Popover>
      )}
    </span>
  )
}

function TransferRow({
  transfer,
  onCancel,
  onReveal,
  onDismiss,
}: {
  transfer: TransferItem
  onCancel: () => void
  onReveal: () => void
  onDismiss: () => void
}) {
  const { connection, target, path, state } = transfer
  const upload = state.direction === "upload"
  const running = state.status === "running"
  const failed = state.status === "failed"
  const text = transferText(state, path)
  const subject = transferSubject(transfer)
  const what = subject[0].toLowerCase() + subject.slice(1)
  return (
    <li className="flex items-start gap-2 py-1.5 text-sm first:pt-0 last:pb-0">
      <div className="min-w-0 flex-1 space-y-0.5 wrap-anywhere">
        <p className="text-xs text-muted-foreground">
          {connection.name} · {target?.namespace}/{target?.pod} ·{" "}
          {target?.container}
        </p>
        <p className="font-mono text-xs">{subject}</p>
        {/* Completion is announced by the live region outside the list */}
        <p
          className={`text-xs whitespace-pre-line ${failed ? "text-destructive" : ""}`}
        >
          {running && <Spinner className="mr-1.5 inline size-3" />}
          {text}
          {running && (
            <WaitedSeconds since={state.startedAt} className="ml-1.5" />
          )}
        </p>
        {running && state.total !== null && (
          <Progress
            aria-label={`Progress of the ${what}`}
            value={state.bytes}
            max={state.total}
          />
        )}
        {state.status === "done" && state.warning && (
          <p className="text-xs whitespace-pre-line text-warning">
            {state.warning}
          </p>
        )}
        {/* Why the reveal operation failed */}
        {state.status === "done" && state.error && (
          <p role="alert" className="text-xs text-destructive">
            {state.error}
          </p>
        )}
      </div>
      <div className="flex shrink-0 flex-col items-end gap-1">
        {state.status === "done" && !upload && state.path && (
          <Button variant="outline" size="xs" onClick={onReveal}>
            Show in folder
          </Button>
        )}
        {running ? (
          <Button
            variant="ghost"
            size="xs"
            aria-label={`Cancel the ${what}`}
            onClick={onCancel}
          >
            Cancel
          </Button>
        ) : (
          <Button
            variant="ghost"
            size="xs"
            aria-label={`Dismiss the ${what}`}
            onClick={onDismiss}
          >
            Dismiss
          </Button>
        )}
      </div>
    </li>
  )
}
