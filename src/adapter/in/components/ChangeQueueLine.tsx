import { useId } from "react"
import type { ChangeQueue, QueueItem } from "@/adapter/in/hooks/useChangeQueue"
import type { DetailResult } from "@/adapter/in/hooks/useDetailActions"
import { Button } from "@/adapter/in/ui/button"
import { WarningIcon } from "@/adapter/in/ui/icons"
import { Spinner } from "@/adapter/in/ui/spinner"
import { StatusDot } from "@/adapter/in/ui/status-dot"
import { plural } from "@/domain/plural"

const itemText = ({ target, line }: QueueItem) =>
  `${target.kind.kind} ${target.name}${target.namespace ? ` in ${target.namespace}` : ""}${line?.text ? `: ${line.text}` : ""}${line?.detail ? ` (${line.detail})` : ""}`

function Items({
  label,
  items,
  className,
}: {
  label: string
  items: QueueItem[]
  className: string
}) {
  const id = useId()
  return (
    <>
      {/* Do not rely on color alone to tell waiting from failed. */}
      <p id={id} className="mt-1 font-medium">
        {label}
      </p>
      <ul aria-labelledby={id} className={className}>
        {items.map((item) => (
          <li
            key={`${item.target.kind.kind}/${item.target.uid}/${item.target.name}`}
          >
            {itemText(item)}
          </li>
        ))}
      </ul>
    </>
  )
}

// Progress and result of consecutive changes. Shown above the tab and kept after the pane is
// closed. Renders nothing before starting. Targets are listed one per line under a heading for what
// happened to them. The list height is limited, so finished ones go last. task is the line watched
// by whatever started this operation. If present, it is shown instead of the count (it may continue
// after everything is sent). In that case, leave the finished and unsent ones to the text of task
// and list only the watched targets.
export function ChangeQueueLine({
  queue: { items, label, remaining, waiting, stop, clear },
  task = null,
}: {
  queue: ChangeQueue
  task?: DetailResult | null
}) {
  if (items.length === 0) return null
  const sending = remaining > 0
  const failed = items.filter(({ state }) => state === "failed")
  const skipped = items.filter(({ state }) => state === "notSent")
  const notSent = skipped.length
  const done = items.filter(({ state }) => state === "done").length
  const following = items.filter(({ state }) => state === "following")
  const unchecked = items.filter(({ state }) => state === "unchecked")
  const groups = [
    { label: "In progress", items: following, className: "" },
    {
      label: "Waiting",
      items: sending
        ? items.filter(({ state, line }) => state === "waiting" && line)
        : [],
      className: "text-muted-foreground",
    },
    { label: "Failed", items: failed, className: "text-destructive" },
    { label: "Not checked to the end", items: unchecked, className: "" },
    {
      label: "Not sent",
      items: task ? [] : skipped,
      className: "text-muted-foreground",
    },
    {
      label: "Done",
      items: items.filter(
        ({ state, followed }) => state === "done" && (followed || !task),
      ),
      className: "text-muted-foreground",
    },
  ].filter(({ items }) => items.length > 0)
  const gone = items.filter(({ state }) => state === "gone").length
  const parts = [
    label
      ? `${label}: ${done} of ${items.length} done`
      : `${done} of ${plural(items.length, "change")} done`,
    ...(gone > 0 ? [`${gone} already gone`] : []),
    ...(failed.length > 0 ? [`${failed.length} failed`] : []),
    ...(unchecked.length > 0
      ? [`${unchecked.length} sent but not checked to the end`]
      : []),
    ...(notSent > 0 ? [`${notSent} not sent`] : []),
  ]
  // If the initiator's line does not report a failure, add the failure count.
  const text = !task
    ? parts.join(", ")
    : failed.length > 0 && task.tone !== "failed"
      ? `${task.text.replace(/\.$/, "")}. ${failed.length} failed`
      : task.text
  const tone =
    task?.tone ??
    (sending
      ? "progress"
      : failed.length > 0
        ? "failed"
        : notSent + unchecked.length > 0
          ? "stopped"
          : "done")
  return (
    <div className="flex items-start gap-2 border-b px-4 py-2 text-sm">
      <span className="flex h-5 items-center">
        {tone === "progress" ? (
          <Spinner className="size-3.5" />
        ) : tone === "note" ? (
          <WarningIcon className="size-3.5 text-warning" />
        ) : (
          <StatusDot
            tone={
              tone === "failed" ? "failing" : tone === "stopped" ? "idle" : "ok"
            }
          />
        )}
      </span>
      <div className="min-w-0 flex-1 wrap-anywhere">
        {/* Put the reason lines outside so that it is announced only when the numbers change. */}
        <p role="status">{text}</p>
        {task?.detail && <p>{task.detail}</p>}
        {groups.length > 0 && (
          // Make it scrollable with keys too. The heading of the list inside provides the name.
          <div
            // biome-ignore lint/a11y/noNoninteractiveTabindex: scrollable region
            tabIndex={0}
            className="max-h-32 overflow-y-auto rounded-sm outline-none focus-visible:ring-2 focus-visible:ring-ring"
          >
            {groups.map((group) => (
              <Items key={group.label} {...group} />
            ))}
          </div>
        )}
      </div>
      {task?.onCheckAgain && (
        <Button
          variant="outline"
          size="sm"
          onClick={(event) => {
            // It is removed when pressed, so move focus first.
            focusTab(event.currentTarget)
            task.onCheckAgain?.()
          }}
        >
          Check again
        </Button>
      )}
      {sending ? (
        <Button
          variant="outline"
          size="sm"
          disabled={waiting === 0 && following.length === 0}
          focusableWhenDisabled
          onClick={stop}
        >
          Stop
        </Button>
      ) : (
        <Button
          variant="outline"
          size="sm"
          onClick={(event) => {
            focusTab(event.currentTarget)
            task?.onDismiss?.()
            clear()
          }}
        >
          Dismiss
        </Button>
      )}
    </div>
  )
}

// Move the focus of a button that is removed with its whole line when pressed to the content of the
// cluster tab.
const focusTab = (button: HTMLElement) =>
  button.closest<HTMLElement>('[role="tabpanel"]')?.focus()
