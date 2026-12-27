import { useEffect, useRef, useState } from "react"
import { notSentLine, outcomeLine, type ResultLine } from "@/domain/change"
import { POD_KIND } from "@/domain/resource"
import type { ClusterApi } from "@/port/cluster-api"

// Deletes a Pod (Delete) or deletes it immediately (Kill). Calls onDeleted once deleted. While
// deleting, pending holds the kind; if it could not be deleted or deletion could not be verified,
// failure holds that row. uid is that of the Pod seen in the UI. Passed so that a different Pod
// recreated under the same name is not deleted. null if unknown, such as before the object has
// finished loading. Rust rejects without sending anything, and the reason goes into failure.
export function usePodDeletion(
  api: Pick<ClusterApi, "deleteObject">,
  connectionId: string,
  namespace: string,
  name: string,
  uid: string | null,
  onDeleted: () => void,
) {
  const [pending, setPending] = useState<"delete" | "kill" | null>(null)
  // The rejection reason belongs to the Pod being viewed at the time. Not returned once a re-read
  // replaces it with a different Pod.
  const [failure, setFailed] = useState<{
    uid: string | null
    line: ResultLine
  } | null>(null)
  const setFailure = (line: ResultLine) => setFailed({ uid, line })

  // Held in order to know, when deletion finishes, whether the pane was closed mid-delete.
  // onDeleted closes the pane, so calling it after closing would close another pane opened later.
  const mounted = useRef(true)
  useEffect(() => {
    mounted.current = true
    return () => {
      mounted.current = false
    }
  }, [])

  const remove = async (force: boolean) => {
    setPending(force ? "kill" : "delete")
    setFailed(null)
    try {
      const outcome = await api.deleteObject(
        connectionId,
        { kind: POD_KIND, namespace, name, uid: uid ?? "" },
        force
          ? { gracePeriodSeconds: 0, purpose: "kill" }
          : { purpose: "delete" },
      )
      setPending(null)
      // When deleted, the pane closes or returns to the previous resource, so no done row is shown.
      if (outcome.kind !== "done") setFailure(outcomeLine(outcome, ""))
      else if (mounted.current) onDeleted()
    } catch (cause) {
      setPending(null)
      setFailure(notSentLine(cause))
    }
  }

  return {
    pending,
    failure: failure?.uid === uid ? failure.line : null,
    remove,
  }
}
