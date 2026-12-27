import { Button } from "@/adapter/in/ui/button"
import { WarningIcon } from "@/adapter/in/ui/icons"
import type { MapSelection } from "@/domain/cluster-map"
import { plural } from "@/domain/plural"
import type { sharedServices } from "@/domain/service-workloads"

// For Services that select other workloads besides the selection, the number of selected workloads
// and Pods
export function SharedServices({
  services,
  selection,
  onSelect,
}: {
  services: ReturnType<typeof sharedServices>
  selection: MapSelection
  onSelect: (selection: MapSelection) => void
}) {
  return services.map(({ key, name, rows, cautions, unowned }) => (
    <div key={key} className="text-xs">
      <p className="break-words">
        Service {name} selects{" "}
        {unowned ? "the pods of:" : plural(rows.length, "workload")}
      </p>
      <ul>
        {rows.map(({ key, target, pods, facts }) => (
          <li key={key}>
            {/* The selection itself is not a button, since pressing it changes nothing */}
            {selection.type === "workload" && selection.key === key ? (
              <p className="flex h-6 items-center gap-1.5 px-1">
                <span className="truncate">
                  {target.kind} {target.name}
                </span>
                <span className="shrink-0 text-muted-foreground">
                  (selected)
                </span>
                <span className="ml-auto shrink-0 text-muted-foreground">
                  {plural(pods, "pod")}
                </span>
              </p>
            ) : (
              <Button
                variant="ghost"
                size="xs"
                className="h-6 w-full justify-start gap-1.5 px-1 font-normal"
                title={`Select ${target.kind} ${target.name}`}
                onClick={() => onSelect({ type: "workload", key })}
              >
                <span className="truncate">
                  {target.kind} {target.name}
                </span>
                <span className="ml-auto shrink-0 text-muted-foreground">
                  {plural(pods, "pod")}
                </span>
              </Button>
            )}
            {facts.map((fact) => (
              <p
                key={fact}
                className="px-1 wrap-anywhere text-muted-foreground"
              >
                {fact}
              </p>
            ))}
          </li>
        ))}
      </ul>
      {unowned && (
        <p className="mt-1 text-muted-foreground">
          ReplicaSets are shown instead of their owners, so revisions of one
          workload may be listed separately.
        </p>
      )}
      {cautions.map((caution) => (
        <p key={caution} className="mt-1 flex gap-1.5">
          <WarningIcon className="mt-0.5 size-3 shrink-0 text-warning" />
          <span className="min-w-0 wrap-anywhere">{caution}</span>
        </p>
      ))}
    </div>
  ))
}
