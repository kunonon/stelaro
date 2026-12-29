import { useRef } from "react"
import { useFocusFallback } from "@/adapter/in/components/focus-fallback"
import { Button } from "@/adapter/in/ui/button"
import { CloseIcon } from "@/adapter/in/ui/icons"
import type { ActiveMapFilter } from "@/domain/map-filter"

// The filters in effect from the Filter menu. Listed below the heading in the form "Node: node-3
// ×"; press to remove.
// The frame is there even when empty. It is where focus goes when the last one is removed.
export function MapFilterChips({
  filters,
  note = "",
  onRemove,
  onClear,
}: {
  filters: readonly ActiveMapFilter[]
  // Progress of filtering, or the text about what could not be determined
  note?: string
  onRemove: (id: ActiveMapFilter["id"]) => void
  onClear: () => void
}) {
  const frame = useRef<HTMLDivElement>(null)
  const chips = useRef<HTMLDivElement>(null)
  useFocusFallback(chips, filters.length > 0, frame)
  return (
    <div ref={frame} tabIndex={-1} className="shrink-0 outline-none">
      {filters.length > 0 && (
        <div
          ref={chips}
          className="flex flex-wrap items-center gap-2 border-b px-3 py-1.5"
        >
          {filters.map(({ id, label }) => (
            <Button
              key={id}
              variant="secondary"
              size="xs"
              aria-label={`Remove filter ${label}`}
              onClick={() => onRemove(id)}
            >
              <span className="max-w-64 truncate">{label}</span>
              <CloseIcon />
            </Button>
          ))}
          <Button variant="ghost" size="xs" onClick={onClear}>
            Clear all
          </Button>
          <p
            role="status"
            className="text-xs text-muted-foreground empty:hidden"
          >
            {note}
          </p>
        </div>
      )}
    </div>
  )
}
