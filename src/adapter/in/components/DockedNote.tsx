import { Button } from "@/adapter/in/ui/button"

// Shows at the original place that something was moved from the detail pane to the bottom area.
export function DockedNote({
  text,
  showLabel = "Show it",
  onShow,
  onResume,
}: {
  text: string
  showLabel?: string
  onShow: () => void
  // Also restarts here. Not shown if absent.
  onResume?: () => void
}) {
  return (
    <div className="flex flex-wrap items-center gap-2 border-b px-3 py-1.5 text-sm">
      <p role="status" className="min-w-60 flex-1">
        {text}
      </p>
      <Button variant="outline" size="sm" onClick={onShow}>
        {showLabel}
      </Button>
      {onResume && (
        <Button variant="outline" size="sm" onClick={onResume}>
          Follow here too
        </Button>
      )}
    </div>
  )
}
