import { DisabledHint } from "@/adapter/in/components/DisabledHint"
import { daySeconds } from "@/adapter/in/components/date-time"
import { LeavingButton } from "@/adapter/in/components/forwards/LeavingButton"
import { Loading } from "@/adapter/in/components/Loading"
import type { RelayEntry, Relays } from "@/adapter/in/hooks/useRelays"
import { hostPort } from "@/domain/connection-test"
import { errorText } from "@/domain/error-text"

function lineText(entry: RelayEntry, connection: string): string {
  const { state, name, namespace, host, port, localPort, goneAt } = entry
  const to = hostPort(host, port)
  const job = `Job ${name} in namespace ${namespace} on ${connection}`
  const gone = `at about ${daySeconds(goneAt, Date.now())}`
  switch (state) {
    case "creating":
      return `Creating ${job} to reach ${to}…`
    case "starting":
      return entry.error
        ? `The relay to ${to} is not ready. It runs as ${job}.`
        : `Waiting for the relay to ${to} to start as ${job}…`
    case "ready":
      return `127.0.0.1:${localPort} reaches ${to} through ${job}. The Job stops and is removed ${gone}, or when you disconnect or make this tab read-only.`
    case "stopping":
      return `Deleting ${job}…`
    case "checking":
      return `The relay was stopped, and ${job} is being deleted…`
    case "left":
      return `Could not confirm that ${job} was deleted. If it still exists, it stops and is removed ${gone}.`
    case "unconfirmed":
      return `Could not confirm whether ${job} was created. If it exists, it stops and is removed ${gone}.`
    case "failed":
      return `${job} was not created.`
  }
}

const BUSY: readonly RelayEntry["state"][] = [
  "creating",
  "stopping",
  "checking",
]

// Lines of relays started in this tab. Kept until they are stopped and the Job has been deleted.
export function RelayLines({
  relays,
  connection,
  lockOf,
}: {
  relays: Relays
  // Name of the connection target.
  connection: string
  // Why things in that namespace cannot be changed. null if they can.
  lockOf: (namespace: string) => string | null
}) {
  return relays.relays.map((entry) => {
    const { id, state, error, waiting, host, name } = entry
    const locked = lockOf(entry.namespace)
    const working = BUSY.includes(state) || (state === "starting" && !error)
    const text = lineText(entry, connection)
    return (
      <div
        key={id}
        className="flex flex-wrap items-center gap-2 border-b px-3 py-1.5 text-sm"
      >
        <div className="min-w-60 flex-1 wrap-anywhere">
          {working ? (
            // When the state changes, restart counting the waited seconds.
            <Loading key={state} label={text} />
          ) : (
            <p role="status">{text}</p>
          )}
          {waiting && <p className="text-muted-foreground">{waiting}</p>}
          {error && (
            <p role="alert" className="text-destructive">
              {errorText(error)}
            </p>
          )}
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {entry.portInUse && state === "starting" && (
            <LeavingButton
              to="next"
              variant="outline"
              size="sm"
              aria-label={`Use a free port for the relay to ${host}`}
              onClick={() => relays.onFreePort(id)}
            >
              Use a free port
            </LeavingButton>
          )}
          {["starting", "ready", "stopping", "left"].includes(state) && (
            <DisabledHint reason={locked}>
              <LeavingButton
                to="next"
                variant="outline"
                size="sm"
                aria-label={`${state === "left" ? "Delete" : "Stop"} the relay to ${host}`}
                disabled={locked !== null || state === "stopping"}
                focusableWhenDisabled
                onClick={() => relays.stop(id)}
              >
                {state === "left" ? "Delete the Job" : "Stop"}
              </LeavingButton>
            </DisabledHint>
          )}
          {["left", "unconfirmed", "failed"].includes(state) && (
            <LeavingButton
              to="next"
              variant="outline"
              size="sm"
              aria-label={`Dismiss ${name}`}
              onClick={() => relays.dismiss(id)}
            >
              Dismiss
            </LeavingButton>
          )}
        </div>
      </div>
    )
  })
}
