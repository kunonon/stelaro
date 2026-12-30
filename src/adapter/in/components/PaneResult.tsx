import { useEffect, useRef } from "react"
import { DisabledHint } from "@/adapter/in/components/DisabledHint"
import { WaitedSeconds } from "@/adapter/in/components/Loading"
import type { DetailResult } from "@/adapter/in/hooks/useDetailActions"
import { Button } from "@/adapter/in/ui/button"
import { CloseIcon, WarningIcon } from "@/adapter/in/ui/icons"
import { Spinner } from "@/adapter/in/ui/spinner"
import { StatusDot } from "@/adapter/in/ui/status-dot"

// Progress and result after an operation is sent. Shown below the header, in the same place as the
// question bar. Except for failures, always render the container (role="status") so that text
// changes are announced.
export function PaneResult({ result }: { result: DetailResult | null }) {
  const failed = result?.tone === "failed"
  const status = useRef<HTMLDivElement>(null)
  // Moves focus to the pane title. For a line above the tab, moves to the tab content.
  const focusTitle = () => {
    const pane = status.current?.closest('[role="dialog"]')
    const next = pane
      ? pane.querySelector<HTMLElement>("h2")
      : status.current?.closest<HTMLElement>('[role="tabpanel"]')
    next?.focus()
  }
  // The next-step button may be removed along with focus when the result of pressing it replaces
  // the line.
  const acted = useRef(false)
  // biome-ignore lint/correctness/useExhaustiveDependencies: check when the line changes
  useEffect(() => {
    if (!acted.current || document.activeElement !== document.body) return
    acted.current = false
    focusTitle()
  }, [result])
  const actions: NonNullable<DetailResult["actions"]> = [
    ...(result?.actions ?? []),
    ...(result?.onCheckAgain
      ? [
          {
            label: "Check again",
            onSelect: () => {
              // The whole button is removed when pressed, so move focus first.
              focusTitle()
              result.onCheckAgain?.()
            },
          },
        ]
      : []),
  ]
  const row = result && (
    <div
      role={failed ? "alert" : undefined}
      className="flex items-start gap-2 border-b px-4 py-2 text-sm"
    >
      <span className="flex h-5 items-center">
        {result.tone === "progress" ? (
          <Spinner className="size-3.5" />
        ) : result.tone === "note" ? (
          <WarningIcon className="size-3.5 text-warning" />
        ) : (
          <StatusDot tone={failed ? "failing" : "ok"} />
        )}
      </span>
      {/* In a narrow pane, move the buttons to the next tier instead of narrowing the body. */}
      <div className="flex min-w-0 flex-1 flex-wrap gap-2">
        <p
          className={`min-w-0 grow basis-60 wrap-anywhere ${failed ? "text-destructive" : ""}`}
        >
          {result.text}
          {result.progress && (
            <span aria-hidden="true" className="tabular-nums">
              {` ${result.progress}`}
            </span>
          )}
          {result.tone === "progress" && <WaitedSeconds className="ml-1" />}
          {/* text is a sentence without a period, and detail may list warnings on separate
              lines. */}
          {result.detail && (
            <>
              {" "}
              <span className="block whitespace-pre-line">{result.detail}</span>
            </>
          )}
        </p>
        {actions.length > 0 && (
          <div className="flex flex-wrap gap-2">
            {actions.map(({ label, disabled = null, onSelect }) => (
              <DisabledHint key={label} reason={disabled}>
                <Button
                  variant="outline"
                  size="xs"
                  disabled={disabled !== null}
                  focusableWhenDisabled
                  onClick={() => {
                    acted.current = true
                    onSelect()
                  }}
                >
                  {label}
                </Button>
              </DisabledHint>
            ))}
          </div>
        )}
      </div>
      {result.onDismiss && (
        <Button
          variant="ghost"
          size="icon-xs"
          aria-label="Dismiss"
          onClick={() => {
            // The whole button is removed when pressed, so move focus first.
            focusTitle()
            result.onDismiss?.()
          }}
        >
          <CloseIcon />
        </Button>
      )}
    </div>
  )
  return (
    <>
      <div ref={status} role="status">
        {!failed && row}
      </div>
      {failed && row}
    </>
  )
}
