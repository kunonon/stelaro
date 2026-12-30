import { Button } from "@/adapter/in/ui/button"
import type { SharedCause, SharedCauses } from "@/domain/map-shared-causes"

const BY: Record<SharedCause["by"], string> = {
  node: "Node",
  application: "Application",
  cause: "Cause",
}

// The What they share result shown in the map's right panel. Pressing a row leaves only the
// matching Pods and workloads on the map.
export function SharedCausesResult({
  found,
  notes,
  onNarrow,
}: {
  // null when fewer than 2 workloads have problems
  found: SharedCauses | null
  // Cautions about the range read
  notes: string[]
  onNarrow: (cause: SharedCause) => void
}) {
  if (!found)
    return (
      <p className="px-2.5 py-2 text-muted-foreground">
        Fewer than two workloads have Pods that are not ready
      </p>
    )
  const unplaced =
    found.unplaced === 0
      ? []
      : [
          `${found.unplaced} not-ready ${found.unplaced === 1 ? "Pod has" : "Pods have"} no Node yet and ${found.unplaced === 1 ? "is" : "are"} not counted by Node`,
        ]
  return (
    <div className="flex flex-col gap-2 py-2">
      {[...notes, ...unplaced].map((note) => (
        <p key={note} className="px-2.5 text-muted-foreground">
          {note}
        </p>
      ))}
      {found.rows.length === 0 ? (
        <p className="px-2.5">
          No Node, Application or cause is shared by two or more workloads
        </p>
      ) : (
        <ul aria-label="Shared causes" className="flex flex-col gap-1">
          {found.rows.map((row) => (
            <li key={`${row.by} ${row.value}`}>
              <Button
                variant="ghost"
                className="h-auto w-full flex-col items-start gap-0 py-1 text-left whitespace-normal wrap-anywhere"
                onClick={() => onNarrow(row)}
              >
                <span className="text-xs text-muted-foreground">
                  {BY[row.by]}
                </span>
                <span>
                  {row.label}: {row.count} of {row.total}{" "}
                  {row.by === "cause" ? "not-ready Pods" : "Pods not ready"}
                </span>
              </Button>
            </li>
          ))}
        </ul>
      )}
    </div>
  )
}
