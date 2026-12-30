import { useEffect, useLayoutEffect, useRef, useState } from "react"
import { dayTime } from "@/adapter/in/components/date-time"
import { Loading } from "@/adapter/in/components/Loading"
import type { WaitItem } from "@/adapter/in/hooks/wait-store"
import { Button } from "@/adapter/in/ui/button"
import { BellIcon } from "@/adapter/in/ui/icons"
import { Popover } from "@/adapter/in/ui/popover"
import { plural } from "@/domain/plural"

const isWaiting = ({ state }: WaitItem) => state.status === "waiting"

// The status bar button with the number of pending waits and their results. Press it to show the
// list for all clusters.
// OS notifications may not appear, so results stay here until Dismiss. Not shown when there is
// none.
export function WaitsButton({
  items,
  onCancel,
  onDismiss,
  onGone,
}: {
  items: readonly WaitItem[]
  onCancel: (id: number) => void
  onDismiss: (ids: number[]) => void
  // The item disappeared while it had focus. The caller decides where focus goes.
  onGone: () => void
}) {
  const [open, setOpen] = useState(false)
  // From opening until the closing animation ends. Keeps the base of the open list even after the
  // last item is removed.
  const [kept, setKept] = useState(false)
  const waiting = items.filter(isWaiting)
  const ended = items.filter((item) => !isWaiting(item))
  // Announces completion once, even while the list is closed
  const [told, setTold] = useState<WaitItem | null>(null)
  const seen = useRef<ReadonlySet<number>>(new Set())
  useEffect(() => {
    const over = items.filter((item) => !isWaiting(item))
    const fresh = over.filter(({ id }) => !seen.current.has(id))
    seen.current = new Set(over.map(({ id }) => id))
    if (fresh.length > 0) setTold(fresh[fresh.length - 1])
  }, [items])
  const count = items.length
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
  // Pressing Cancel or Dismiss removes the button along with its row. Move focus to the list
  // heading so that the next Escape does not close the detail pane behind.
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
        {told?.state.status === "ended" && (
          <span key={told.id}>
            {`${told.connection.name}: ${told.state.text}`}
          </span>
        )}
      </span>
      {shown && (
        <Popover
          label="Notifications"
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
              <BellIcon />
              {[
                waiting.length > 0 && `Waiting for ${waiting.length}`,
                ended.length > 0 && plural(ended.length, "notification"),
              ]
                .filter(Boolean)
                .join(", ") || "Notifications"}
            </Button>
          }
        >
          <div className="flex items-start gap-2">
            <p
              ref={heading}
              tabIndex={-1}
              className="min-w-0 flex-1 text-xs text-muted-foreground outline-none"
            >
              {count > 0
                ? "Results stay here until you dismiss them. Closing a cluster tab stops what it is waiting for."
                : "No notifications"}
            </p>
            {ended.length > 1 && (
              <Button
                variant="ghost"
                size="xs"
                onClick={() => onDismiss(ended.map(({ id }) => id))}
              >
                Dismiss all
              </Button>
            )}
          </div>
          {count > 0 && (
            <ul
              aria-label="Notifications"
              className="flex max-h-80 flex-col divide-y overflow-y-auto"
            >
              {items.map((item) => (
                <WaitRow
                  key={item.id}
                  item={item}
                  onCancel={() => onCancel(item.id)}
                  onDismiss={() => onDismiss([item.id])}
                />
              ))}
            </ul>
          )}
        </Popover>
      )}
    </span>
  )
}

function WaitRow({
  item: { connection, subject, what, state },
  onCancel,
  onDismiss,
}: {
  item: WaitItem
  onCancel: () => void
  onDismiss: () => void
}) {
  return (
    <li className="flex items-start gap-2 py-1.5 text-sm first:pt-0 last:pb-0">
      <div className="min-w-0 flex-1 space-y-0.5 wrap-anywhere">
        <p className="text-xs text-muted-foreground">
          {connection.name} · {what}
          {state.status === "ended" && ` · ${dayTime(state.at, Date.now())}`}
        </p>
        <p className="font-mono text-xs">{subject}</p>
        {state.status === "waiting" ? (
          state.text === null ? (
            <Loading label="Starting…" className="text-xs" />
          ) : (
            <p className="text-xs">{state.text}</p>
          )
        ) : (
          <>
            {/* Completion is announced by the live region outside the list */}
            <p
              data-tone={state.tone}
              className="text-xs whitespace-pre-line data-[tone=failed]:text-destructive data-[tone=muted]:text-muted-foreground"
            >
              {state.text}
            </p>
            {state.line && (
              <p className="font-mono text-xs break-all">{state.line.text}</p>
            )}
          </>
        )}
      </div>
      {state.status === "waiting" ? (
        <Button
          variant="ghost"
          size="xs"
          aria-label={`Stop waiting for ${subject}`}
          onClick={onCancel}
        >
          Cancel
        </Button>
      ) : (
        <Button
          variant="ghost"
          size="xs"
          aria-label={`Dismiss ${subject}`}
          onClick={onDismiss}
        >
          Dismiss
        </Button>
      )}
    </li>
  )
}
