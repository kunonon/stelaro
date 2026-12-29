import { Button } from "@/adapter/in/ui/button"
import { ChevronDownIcon } from "@/adapter/in/ui/icons"

// One line saying known failures are folded away during Problems only. Press to show them on the
// map or fold them again.
export function KnownFailuresLine({
  count,
  shown,
  onChange,
}: {
  count: number
  shown: boolean
  onChange: (shown: boolean) => void
}) {
  return (
    <div className="flex items-center gap-2 border-b px-3 py-1 text-xs text-muted-foreground">
      <Button
        variant="ghost"
        size="xs"
        aria-expanded={shown}
        onClick={() => onChange(!shown)}
      >
        <ChevronDownIcon className={shown ? undefined : "-rotate-90"} />
        Known ({count})
      </Button>
      {shown
        ? "Known failures are shown on the map."
        : "Known failures are not shown on the map."}
    </div>
  )
}
