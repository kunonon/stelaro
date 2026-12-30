import {
  type ComponentProps,
  type ReactNode,
  useEffect,
  useId,
  useRef,
} from "react"
import { CopyFactsList } from "@/adapter/in/components/CopyFactsList"
import { ForecastList } from "@/adapter/in/components/ForecastList"
import { Loading } from "@/adapter/in/components/Loading"
import { LogView } from "@/adapter/in/components/LogView"
import { StartupStages } from "@/adapter/in/components/overview/StartupStages"
import { ReadOnlyHint } from "@/adapter/in/components/ReadOnlyHint"
import type { TrialWork as Work } from "@/adapter/in/hooks/useTrialWork"
import { Button } from "@/adapter/in/ui/button"
import type { ManifestForecasts } from "@/domain/forecast"
import { toYaml } from "@/domain/manifest"

const NO_PULLS: ReadonlyMap<string, string> = new Map()

// The work screen for trying the template being edited with one Pod. Shows the save forecast, Pod
// content and cautions before creating, then shows startup stages and logs.
export function TrialWork({
  work,
  forecasts,
  denied,
  lines,
  logOptions,
}: {
  work: Work
  // Forecast of saving the YAML. null if nothing has been changed yet.
  forecasts: ManifestForecasts | null
  // Why it is known that permission is missing. null if none.
  denied: string | null
  // Rows of Pods created from this Deployment and not yet cleaned up
  lines: ReactNode
  logOptions: Pick<
    ComponentProps<typeof LogView>,
    "options" | "onOptionsChange"
  >
}) {
  const id = useId()
  const { made, trial } = work
  const blocked = work.blocked ?? denied
  // After creating, move to the stages and logs that appear at the top of the screen. The create
  // button is at the bottom, so they are not visible from there.
  const heading = useRef<HTMLHeadingElement>(null)
  const shown = useRef(made?.name)
  useEffect(() => {
    if (made && made.name !== shown.current) heading.current?.focus()
    shown.current = made?.name
  }, [made])
  return (
    <div className="space-y-4">
      {/* Overlap the row padding with the screen padding */}
      <div className="-mx-3 empty:hidden">{lines}</div>
      {made && (
        <section aria-labelledby={`${id}-made`} className="space-y-3">
          <h4
            ref={heading}
            tabIndex={-1}
            id={`${id}-made`}
            className="font-medium wrap-anywhere outline-none"
          >
            Trial pod {made.name}
          </h4>
          {made.startup && <StartupStages {...made.startup} pulls={NO_PULLS} />}
          {!made.gone && (
            <div className="flex h-80 flex-col rounded-md border">
              <LogView
                podChoice={null}
                containers={made.containers}
                container={made.container}
                onContainerChange={made.onContainerChange}
                reading={{
                  value: made.previous ? "previous" : "latest",
                  previousAvailable: made.previousAvailable,
                  withoutStart: true,
                  onChange: (reading) =>
                    made.onPreviousChange(reading === "previous"),
                  canRead: false,
                  onRead: () => {},
                }}
                session={`${made.name}/${made.container}/${made.previous}`}
                {...made.logs}
                onRetry={made.logs.retry}
                {...logOptions}
              />
            </div>
          )}
        </section>
      )}
      <form
        className="max-w-2xl space-y-4"
        onSubmit={(event) => {
          event.preventDefault()
          work.onStart()
        }}
      >
        <div className="space-y-1">
          <p className="font-medium wrap-anywhere">{work.question}</p>
          <p>
            Creates one pod from spec.template as it is in the YAML tab now,
            including changes that are not saved. The Deployment does not
            change.
          </p>
        </div>
        <div>
          <h4 className="font-medium">What saving the YAML would change</h4>
          {forecasts?.state === "ready" && forecasts.items.length > 0 ? (
            <ForecastList items={forecasts.items} />
          ) : (
            <p className="text-muted-foreground">
              {forecasts?.state === "invalid"
                ? "Cannot tell while the manifest has errors."
                : forecasts?.state === "unchanged"
                  ? "Nothing. The YAML has no unsaved changes."
                  : "No effects of saving were found."}
            </p>
          )}
        </div>
        <div>
          <h4 className="font-medium">Before you create it</h4>
          <ul className="list-disc pl-5 text-warning">
            <li>
              The pod runs with the real configuration. It can connect to
              databases and queues and start processing, for example a database
              migration.
            </li>
            <li>
              NetworkPolicies, PodDisruptionBudgets and injected sidecars that
              select pods by label do not apply to it, so it can behave
              differently from the pods of the Deployment.
            </li>
          </ul>
        </div>
        {trial && <CopyFactsList facts={trial.facts} />}
        {trial && (
          <div>
            <h4 className="font-medium">Manifest of the pod</h4>
            <pre className="overflow-x-auto rounded-md border px-3 py-2 font-mono text-xs">
              {toYaml(trial.manifest)}
            </pre>
          </div>
        )}
        <p>
          The trial pod is deleted when you close the cluster tab or quit the
          app, unless you choose to keep it. It is not deleted if you make the
          tab read-only.
        </p>
        {work.error && (
          <p role="alert" className="wrap-anywhere text-destructive">
            {work.error}
          </p>
        )}
        {work.creating && (
          <p>
            <Loading label="Creating the trial pod…" />
          </p>
        )}
        <ReadOnlyHint readOnly={work.readOnly} blocked={blocked}>
          <Button
            type="submit"
            size="sm"
            disabled={work.readOnly || blocked !== null}
            focusableWhenDisabled
          >
            {made ? "Create another trial pod" : "Create the trial pod"}
          </Button>
        </ReadOnlyHint>
      </form>
    </div>
  )
}
