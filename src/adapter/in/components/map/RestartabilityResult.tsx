import { type ComponentProps, useRef } from "react"
import { daySeconds } from "@/adapter/in/components/date-time"
import { useFocusFallback } from "@/adapter/in/components/focus-fallback"
import { Loading } from "@/adapter/in/components/Loading"
import { LimitedList } from "@/adapter/in/components/map/LimitedList"
import { ResultRow } from "@/adapter/in/components/map/ResultRow"
import type { Progress } from "@/adapter/in/hooks/read-scoped"
import type { Restartability } from "@/adapter/in/hooks/useRestartability"
import { Button } from "@/adapter/in/ui/button"
import { errorText } from "@/domain/error-text"
import type { MapTarget } from "@/domain/map-locate"
import { plural } from "@/domain/plural"
import { RESTART_UNCHECKED, type RestartRow } from "@/domain/restartability"

// Number listed at once
const MAX_LISTED = 40

// Workloads that cannot start when recreated, shown in the map's right panel.
// Even if none are found, it does not say they can start, and lists what was not checked.
export function RestartabilityResult({
  loading,
  progress,
  stopped,
  run,
  stop,
  ...finished
}: {
  loading: boolean
  progress: Progress | null
  // Whether it was stopped partway
  stopped: boolean
  run: () => void
  stop: () => void
} & ComponentProps<typeof Finished>) {
  const halted = stopped && !loading
  const waiting = loading || stopped || (!finished.result && !finished.error)
  const panel = useRef<HTMLDivElement>(null)
  const button = useRef<HTMLButtonElement>(null)
  useFocusFallback(button, waiting, panel)
  return (
    <div ref={panel} tabIndex={-1} className="outline-none">
      {waiting ? (
        <div className="flex flex-col items-start gap-2 px-3 py-2 text-sm">
          {halted ? (
            <p role="status">Stopped before the check finished.</p>
          ) : (
            <Loading
              label={
                progress
                  ? "Checking ConfigMaps and Secrets…"
                  : "Checking what the workloads need…"
              }
              progress={progress}
            />
          )}
          {/* Placed on the line below so that it does not move when the progress text grows.
              Stop and retry are one button in the same place, so pressing it does not lose
              focus. */}
          <Button
            ref={button}
            variant="outline"
            size="xs"
            onClick={halted ? run : stop}
          >
            {halted ? "Check again" : "Stop"}
          </Button>
        </div>
      ) : (
        <Finished {...finished} />
      )}
    </div>
  )
}

function Finished({
  result,
  readAt,
  error,
  onShow,
}: {
  // null when it could not be read
  result: Restartability | null
  readAt: number | null
  error: string
  onShow: (target: MapTarget) => void
}) {
  if (!result || error)
    return (
      <p
        role="alert"
        className="px-3 py-2 text-sm wrap-anywhere text-destructive"
      >
        Could not check: {errorText(error)}
      </p>
    )
  const { failing, idle, unknown, notes, checked, gaps, scope } = result
  const { unchecked, refusals } = result
  const place = scope === null ? "all namespaces" : `namespace ${scope}`
  const group = (title: string, rows: RestartRow[], note?: string) =>
    rows.length > 0 && (
      <section
        aria-label={title}
        className="flex flex-col gap-1 border-t px-3 py-2"
      >
        <h4 className="text-xs font-medium text-muted-foreground">
          {title} ({rows.length})
        </h4>
        {note && <p className="text-xs text-muted-foreground">{note}</p>}
        <LimitedList
          items={rows}
          limit={MAX_LISTED}
          className="flex flex-col gap-1.5"
          noun="workload"
          of={title}
          render={(row) => (
            <ResultRow
              key={`${row.kind}/${row.namespace}/${row.name}`}
              kind={row.kind}
              namespace={row.namespace}
              name={row.name}
              onShow={() => onShow({ ...row, uid: "" })}
            >
              {row.lines.map((line) => (
                <p key={line}>{line}</p>
              ))}
            </ResultRow>
          )}
        />
      </section>
    )
  return (
    <div className="flex flex-col text-sm">
      <div className="flex flex-col gap-1 px-3 py-2 text-xs">
        <p className="text-muted-foreground">
          {checked > 0
            ? `Checked ${plural(checked, "workload")} in ${place}`
            : gaps.length > 0
              ? `Nothing was checked in ${place}`
              : `No workloads to check in ${place}`}
          {readAt !== null && ` at ${daySeconds(readAt, Date.now())}`}
        </p>
        {gaps.length > 0 && (
          <p className="wrap-anywhere text-warning">
            Could not read all workloads: {gaps.join(", ")}
          </p>
        )}
        {unchecked.length > 0 && (
          <p className="wrap-anywhere text-warning">
            Not checked for any workload: {unchecked.join(", ")}
          </p>
        )}
        {refusals.map((reason) => (
          <p key={reason} className="wrap-anywhere text-muted-foreground">
            {errorText(reason)}
          </p>
        ))}
      </div>
      {checked > 0 && failing.length + idle.length === 0 && (
        <p className="border-t px-3 py-2">
          No problems found in what was checked. This does not mean that the
          Pods will start.
        </p>
      )}
      {group("Would fail to start", failing)}
      {group(
        "Would fail to start later",
        idle,
        "These do not create Pods now.",
      )}
      {group("Cannot tell", unknown)}
      {group("No matching Nodes", notes)}
      <section
        aria-label="Not checked"
        className="flex flex-col gap-1 border-t px-3 py-2 text-xs text-muted-foreground"
      >
        <h4 className="font-medium">Not checked</h4>
        <ul className="flex flex-col gap-1">
          {RESTART_UNCHECKED.map((what) => (
            <li key={what}>{what}</li>
          ))}
        </ul>
      </section>
    </div>
  )
}
