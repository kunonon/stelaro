import { createContext, use, useEffect, useRef, useState } from "react"
import {
  type ForwardPlaces,
  ForwardPlacesContext,
} from "@/adapter/in/hooks/useSavedForwards"
import { errorMessage, errorText } from "@/domain/error-text"
import {
  type ForwardRequest,
  type PortForward,
  portInUseText,
  type StartFailure,
  sameForward,
} from "@/domain/port-forward"
import type { ClusterApi } from "@/port/cluster-api"
import type { DesktopApi } from "@/port/desktop-api"

// List of running port forwards across all clusters, and subscription failures.
export interface PortForwardsState {
  forwards: PortForward[]
  error: string
}

const NO_FORWARDS: PortForwardsState = { forwards: [], error: "" }

// Distributes the result of usePortForwardList to the components that use it. The list arrives
// every time the connection count changes, so there is one subscription and only the reading
// components are re-rendered.
export const PortForwardsContext = createContext<PortForwardsState>(NO_FORWARDS)

// Subscribes to running port forwards across all clusters. Called only once, at the root of the UI.
// Subscribed the whole time it is on screen. The whole list arrives every time, so it is simply
// replaced.
export function usePortForwardList(
  api: Pick<ClusterApi, "watchPortForwards">,
): PortForwardsState {
  const [forwards, setForwards] = useState<PortForward[]>([])
  const [error, setError] = useState("")

  useEffect(() => {
    // Lists arriving after stopping (StrictMode remounting and so on) are discarded.
    let stopped = false
    const stop = api.watchPortForwards((incoming) => {
      if (!stopped) setForwards(incoming)
    })
    stop.then(
      () => setError(""),
      (cause) => {
        if (!stopped) setError(errorText(cause))
      },
    )
    return () => {
      stopped = true
      stop.then((unwatch) => unwatch()).catch(() => {})
    }
  }, [api])

  return { forwards, error }
}

// Per-row state of start operations. row is a key identifying a UI row, decided by the component
// using it. Where rows span clusters, the connection is included in the key so that the same target
// in another cluster is not mixed up.
type Attempt = {
  connectionId: string
  request: ForwardRequest
  // null while starting.
  failure: Failure | null
}

type Failure = {
  error: string
  // ids of the forwards in the list at the time of failure.
  seen: ReadonlySet<number>
  // The local port that was in use. null for other reasons.
  busyPort: number | null
  // id of the forward using that number. null if not in the list.
  blocker: number | null
}

// The reason it could not start is decided by the list and names at the time of failure. Deciding
// it again on every render would, after the causing forward is stopped, say that another program is
// using it.
function failureOf(
  failure: StartFailure,
  forwards: readonly PortForward[],
  nameOf: ForwardPlaces["nameOf"],
): Failure {
  const seen = new Set(forwards.map(({ id }) => id))
  if (failure.kind === "failed")
    return {
      error: errorText(failure.error),
      seen,
      busyPort: null,
      blocker: null,
    }
  const { localPort } = failure
  const other = forwards.find((forward) => forward.localPort === localPort)
  return {
    error: portInUseText(
      localPort,
      other ? { forward: other, cluster: nameOf(other.connectionId) } : null,
    ),
    seen,
    busyPort: localPort,
    blocker: other?.id ?? null,
  }
}

// Per-row state after the list changes. Returns the same one if unchanged. Clears failures that no
// longer apply: the forward using the number ended, or a forward to the same target started running
// later.
function revised(
  attempts: Record<string, Attempt>,
  forwards: readonly PortForward[],
  { places, nameOf }: ForwardPlaces,
): Record<string, Attempt> {
  const sameCluster = (a: string, b: string) =>
    a === b ||
    places.some(
      ({ connectionIds }) =>
        connectionIds.includes(a) && connectionIds.includes(b),
    )
  let changed = false
  const next: Record<string, Attempt> = {}
  for (const [row, attempt] of Object.entries(attempts)) {
    const { connectionId, request, failure } = attempt
    next[row] = attempt
    if (failure === null) continue
    const { seen, busyPort, blocker } = failure
    const over =
      (blocker !== null && !forwards.some(({ id }) => id === blocker)) ||
      forwards.some(
        (forward) =>
          !seen.has(forward.id) &&
          sameCluster(forward.connectionId, connectionId) &&
          sameForward(forward, request),
      )
    if (over) {
      delete next[row]
      changed = true
      continue
    }
    // When started in succession, the forward that took the number may arrive after the failure.
    if (
      busyPort !== null &&
      blocker === null &&
      forwards.some(({ localPort }) => localPort === busyPort)
    ) {
      next[row] = {
        ...attempt,
        failure: failureOf(
          { kind: "portInUse", localPort: busyPort },
          forwards,
          nameOf,
        ),
      }
      changed = true
    }
  }
  return changed ? next : attempts
}

// Values shown in one row of a start operation.
export interface ForwardAttempt {
  starting: boolean
  // Reason it could not start. Empty if none.
  error: string
  // Target port of the request that could not start.
  failedPort?: number
  // Action to restart with a free number, only when the local port was in use.
  onUseFreePort?: () => void
}

const IDLE: ForwardAttempt = { starting: false, error: "" }

// Returns the list of port forwards (read from PortForwardsContext) and the operations to start,
// stop and open in the browser. Operation failures are shown only where the operation was done. The
// reason it could not start is held per row. While reading is false, does not read the list and
// does not re-render when the list changes.
export function usePortForwards(
  api: Pick<ClusterApi, "startPortForward" | "stopPortForward">,
  desktop: Pick<DesktopApi, "openUrl">,
  reading = true,
) {
  // Unlike useContext, use can be called conditionally.
  const list = reading ? use(PortForwardsContext) : NO_FORWARDS
  const places = use(ForwardPlacesContext)
  // Reason of the last failed operation (stop, open).
  const [error, setError] = useState("")
  const [attempts, setAttempts] = useState<Record<string, Attempt>>({})
  // Decides the reason with the values at the time the start response arrives.
  const latest = useRef({ forwards: list.forwards, places })
  latest.current = { forwards: list.forwards, places }

  useEffect(() => {
    setAttempts((current) =>
      revised(current, list.forwards, latest.current.places),
    )
  }, [list.forwards])

  const attempt = async (action: () => Promise<unknown>) => {
    setError("")
    try {
      await action()
    } catch (cause) {
      setError(errorText(cause))
    }
  }

  // The started forward arrives in the subscribed list.
  const start = async (
    row: string,
    connectionId: string,
    request: ForwardRequest,
  ) => {
    const settle = (failure: Failure | null | undefined) =>
      setAttempts(({ [row]: _, ...rest }) =>
        failure === undefined
          ? rest
          : { ...rest, [row]: { connectionId, request, failure } },
      )
    const fail = (failure: StartFailure) => {
      const { forwards, places } = latest.current
      settle(failureOf(failure, forwards, places.nameOf))
    }
    settle(null)
    try {
      const outcome = await api.startPortForward(connectionId, request)
      if (outcome.kind === "started") settle(undefined)
      else fail(outcome)
    } catch (cause) {
      fail({ kind: "failed", error: errorMessage(cause) })
    }
  }

  return {
    forwards: list.forwards,
    error: error || list.error,
    // Whether the list cannot be read. Kept apart from operation failures so it is not mistaken for
    // 0 entries.
    unreadable: list.error !== "",
    start,
    attemptOf: (row: string): ForwardAttempt => {
      const found = attempts[row]
      if (!found) return IDLE
      const { failure, connectionId, request } = found
      if (failure === null) return { starting: true, error: "" }
      return {
        starting: false,
        error: failure.error,
        failedPort: request.port,
        // Pressing again shows the reason and result on the original row.
        onUseFreePort:
          failure.busyPort !== null
            ? () =>
                void start(row, connectionId, { ...request, localPort: null })
            : undefined,
      }
    },
    stop: (forward: PortForward) =>
      attempt(() => api.stopPortForward(forward.id)),
    open: (url: string) => attempt(() => desktop.openUrl(url)),
  }
}

export type PortForwards = ReturnType<typeof usePortForwards>
