import { useEffect, useState } from "react"
import { mergeOperations, type Operation } from "@/domain/operation"
import type { ClusterApi } from "@/port/cluster-api"

// Holds the records of operations the backend performed. Subscribed the whole time the UI is open.
export function useOperationLog(api: Pick<ClusterApi, "watchOperations">) {
  const [operations, setOperations] = useState<Operation[]>([])
  const [error, setError] = useState("")

  useEffect(() => {
    // Records arriving after stopping (StrictMode remounting and so on) are discarded.
    let stopped = false
    const stop = api.watchOperations((incoming) => {
      if (!stopped)
        setOperations((current) => mergeOperations(current, incoming))
    })
    stop.then(
      () => setError(""),
      (cause) => {
        if (!stopped) setError(String(cause))
      },
    )
    return () => {
      stopped = true
      stop.then((unwatch) => unwatch()).catch(() => {})
    }
  }, [api])

  return { operations, error }
}
