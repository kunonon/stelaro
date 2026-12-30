import { useLayoutEffect, useRef } from "react"
import { Loading } from "@/adapter/in/components/Loading"
import { Button } from "@/adapter/in/ui/button"

// Bar that shows the target and asks before opening an external terminal. Waiting for it to open
// and the reason for failure appear in the same bar, and the same button retries.
export function OpenTerminalBar({
  title,
  namespace,
  app,
  opening,
  error,
  onOpen,
  onCancel,
}: {
  // Name of the connection.
  title: string
  // null until decided.
  namespace: string | null
  // Name of the terminal app. null if unknown.
  app: string | null
  opening: boolean
  error: string
  onOpen: () => void
  onCancel: () => void
}) {
  const bar = useRef<HTMLDivElement>(null)
  const cancelButton = useRef<HTMLButtonElement>(null)
  // When shown, move to Cancel. When removed, return focus to the element that had it before the
  // bar was shown, but only if focus is inside the bar or has been lost.
  useLayoutEffect(() => {
    const before = document.activeElement
    cancelButton.current?.focus()
    return () => {
      const now = document.activeElement
      const lost =
        now === null || now === document.body || bar.current?.contains(now)
      if (lost && before instanceof HTMLElement && before.isConnected)
        before.focus()
    }
  }, [])
  return (
    // biome-ignore lint/a11y/noStaticElementInteractions: receives Escape pressed on a button inside the bar as cancel
    <div
      ref={bar}
      className="flex flex-wrap items-start justify-end gap-2 bg-muted px-3 py-1.5 text-sm"
      onKeyDown={(event) => {
        if (event.key === "Escape") onCancel()
      }}
    >
      <div className="min-w-0 flex-1 basis-56 wrap-anywhere">
        <div role="alert">
          <p>
            {`Open a terminal${app === null ? "" : ` (${app})`} for ${title}${namespace === null ? "" : `, namespace ${namespace}`}?`}
          </p>
          <p className="text-muted-foreground">
            kubectl and helm in it use this cluster. Read-only does not apply
            there, and its commands are not in the Operation Log.
          </p>
        </div>
        {/* Live regions inserted later are often not announced, so always render the element. */}
        <p role="alert" className="text-destructive empty:sr-only">
          {error && `Could not open the terminal: ${error}`}
        </p>
      </div>
      <div className="flex flex-wrap items-center justify-end gap-2">
        {opening && <Loading label="Opening the terminal…" />}
        <Button
          ref={cancelButton}
          variant="outline"
          size="sm"
          disabled={opening}
          focusableWhenDisabled
          onClick={onCancel}
        >
          Cancel
        </Button>
        <Button
          size="sm"
          disabled={opening || namespace === null}
          focusableWhenDisabled
          onClick={onOpen}
        >
          Open Terminal
        </Button>
      </div>
    </div>
  )
}
