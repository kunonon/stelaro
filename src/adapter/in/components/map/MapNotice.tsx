import { type ReactNode, useId } from "react"
import { Button } from "@/adapter/in/ui/button"
import { CloseIcon } from "@/adapter/in/ui/icons"

// A one-line notice above the map with a next-step button
export function MapNotice({
  children,
  actions,
  onDismiss,
}: {
  children: ReactNode
  // The next-step button. Tied to the notice text by the given id, so that it makes sense even when
  // only the focus arrives.
  actions?: (describedBy: string) => ReactNode
  onDismiss: () => void
}) {
  const textId = useId()
  return (
    <div
      data-slot="map-notice"
      className="flex shrink-0 flex-wrap items-center gap-x-3 gap-y-1 border-b px-3 py-1.5 text-sm"
    >
      <p id={textId} role="status" className="min-w-0 wrap-anywhere">
        {children}
      </p>
      {actions?.(textId)}
      <Button
        variant="ghost"
        size="icon-sm"
        className="ml-auto"
        aria-label="Dismiss"
        aria-describedby={textId}
        onClick={onDismiss}
      >
        <CloseIcon />
      </Button>
    </div>
  )
}
