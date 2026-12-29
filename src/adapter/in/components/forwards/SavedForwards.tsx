import { DisabledHint } from "@/adapter/in/components/DisabledHint"
import { ForwardFailure } from "@/adapter/in/components/forwards/ForwardFailure"
import { LeavingButton } from "@/adapter/in/components/forwards/LeavingButton"
import { Loading } from "@/adapter/in/components/Loading"
import type { SavedForwardsView } from "@/adapter/in/hooks/useSavedForwards"
import { Button } from "@/adapter/in/ui/button"
import { targetText } from "@/domain/port-forward"

// Saved forwards. They do not start automatically; start them one at a time or all together.
// Nothing is shown if there are none.
export function SavedForwards({
  rows,
  onStartAll,
  clusters = false,
  denied = null,
}: SavedForwardsView & {
  // Whether to show the cluster name too (used in the list for all clusters)
  clusters?: boolean
  // Why it is known that permission is missing. null if none.
  denied?: string | null
}) {
  if (rows.length === 0) return null
  const waiting = rows.filter(
    ({ running, starting }) => running === null && !starting,
  )
  return (
    <section aria-label="Saved forwards" className="flex flex-col gap-2">
      <div className="flex items-center gap-2">
        <h3 className="flex-1 font-medium">Saved</h3>
        {rows.length > 1 && (
          <DisabledHint reason={denied}>
            <Button
              variant="outline"
              size="xs"
              disabled={denied !== null || waiting.length === 0}
              focusableWhenDisabled
              onClick={onStartAll}
            >
              Start all
            </Button>
          </DisabledHint>
        )}
      </div>
      <ul aria-label="Saved port forwards" className="flex flex-col divide-y">
        {rows.map((row) => {
          const { forward, running } = row
          const name = clusters
            ? `${targetText(forward)} in ${row.cluster}, namespace ${forward.namespace}`
            : targetText(forward)
          return (
            <li
              key={row.key}
              tabIndex={-1}
              className="flex flex-wrap items-center gap-2 py-1.5 outline-none first:pt-0 last:pb-0"
            >
              <div className="min-w-0 flex-1">
                {clusters && (
                  <p className="text-xs wrap-anywhere text-muted-foreground">
                    {row.cluster} · {forward.namespace}
                  </p>
                )}
                <p className="font-mono wrap-anywhere">{targetText(forward)}</p>
                <p className="text-xs text-muted-foreground">
                  {running !== null
                    ? `Running on 127.0.0.1:${running}`
                    : forward.localPort === null
                      ? "Any free local port"
                      : `Local port ${forward.localPort}`}
                </p>
              </div>
              {/* Placed before the button so that the rightmost button does not move */}
              {row.starting && (
                <Loading label="Starting…" className="text-xs" />
              )}
              {running === null && (
                <DisabledHint reason={denied}>
                  <LeavingButton
                    to="row"
                    variant="outline"
                    size="xs"
                    aria-label={`Start ${name}`}
                    disabled={row.starting || denied !== null}
                    focusableWhenDisabled
                    onClick={row.onStart}
                  >
                    Start
                  </LeavingButton>
                </DisabledHint>
              )}
              <LeavingButton
                to="next"
                variant="ghost"
                size="xs"
                aria-label={`Remove saved ${name}`}
                onClick={row.onRemove}
              >
                Remove
              </LeavingButton>
              {running === null && (
                <ForwardFailure
                  error={row.error}
                  onUseFreePort={row.onUseFreePort}
                  label={name}
                />
              )}
            </li>
          )
        })}
      </ul>
    </section>
  )
}
