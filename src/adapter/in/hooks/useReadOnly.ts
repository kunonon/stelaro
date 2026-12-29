import { useEffect, useRef, useState } from "react"
import { errorMessage } from "@/domain/error-text"
import { READ_ONLY, type WriteAccess } from "@/domain/write-access"
import type { ClusterApi } from "@/port/cluster-api"

// Writable scope and deadline per connection (including read-only). The owner of the value is the
// port implementation (Rust); here it only becomes values for drawing the table that arrives by
// subscription. Toggles are requested from the implementation, without changing the UI value first
// (it is redrawn from the arriving table). Only the implementation decides whether to reject
// operations that change the cluster, so it is not checked here. Called only once, at the root of
// the UI.
export function useReadOnly(
  api: Pick<ClusterApi, "watchWriteAccess" | "setWriteAccess">,
) {
  const [states, setStates] = useState<Record<string, WriteAccess>>({})
  // Reason the subscription could not be started.
  const [watchError, setWatchError] = useState("")
  // Connections whose toggle is being requested. One value for drawing, and one to stop a double
  // click even within the same render.
  const [pending, setPending] = useState<ReadonlySet<string>>(new Set())
  const asking = useRef(new Set<string>())
  // Reason of the last failed toggle per connection.
  const [errors, setErrors] = useState<Record<string, string>>({})

  useEffect(() => {
    // Tables arriving after stopping (StrictMode remounting and so on) are discarded.
    let stopped = false
    const stop = api.watchWriteAccess((incoming) => {
      if (!stopped) setStates(incoming)
    })
    stop.then(
      () => {
        if (!stopped) setWatchError("")
      },
      (cause) => {
        if (!stopped) setWatchError(errorMessage(cause))
      },
    )
    return () => {
      stopped = true
      stop.then((unwatch) => unwatch()).catch(() => {})
    }
  }, [api])

  // The state being drawn now. Read-only for connections not yet in the table and when the
  // subscription could not be started.
  const accessOf = (connectionId: string): WriteAccess =>
    (watchError === "" && states[connectionId]) || READ_ONLY

  const set = async (connectionId: string, access: WriteAccess) => {
    if (asking.current.has(connectionId)) return
    asking.current.add(connectionId)
    setPending(new Set(asking.current))
    setErrors(({ [connectionId]: _, ...rest }) => rest)
    try {
      await api.setWriteAccess(connectionId, access, accessOf(connectionId))
    } catch (cause) {
      // The implementation's value has not changed, so keeps drawing the arrived table (the value
      // before the failure).
      setErrors((current) => ({
        ...current,
        [connectionId]: errorMessage(cause),
      }))
    } finally {
      // Changing to the same value delivers no table, so removes it when the Promise finishes
      // without waiting for a table.
      asking.current.delete(connectionId)
      setPending(new Set(asking.current))
    }
  }

  return {
    accessOf,
    // Whether to draw that connection as read-only.
    isReadOnly: (connectionId: string) =>
      accessOf(connectionId).kind === "readOnly",
    // Whether a toggle is being requested.
    isPending: (connectionId: string) => pending.has(connectionId),
    // Reason of the last failed toggle on that connection. Cleared on the next request.
    errorOf: (connectionId: string) => errors[connectionId] ?? "",
    watchError,
    set,
  }
}
