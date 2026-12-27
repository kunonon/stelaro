import { useEffect, useRef, useState } from "react"
import { errorMessage } from "@/domain/error-text"
import { LAST_LINES, type TailLine, tailLines } from "@/domain/last-lines"
import type { ClusterApi } from "@/port/cluster-api"

export type LastLinesRead =
  | { state: "reading" }
  | { state: "read"; lines: TailLine[] }
  | { state: "failed"; reason: string }

export interface LastLines {
  // undefined for a container that was not requested or was closed.
  of: (container: string) => LastLinesRead | undefined
  // Called only on a click. previous is whether it is the run that ended just before.
  read: (container: string, previous: boolean) => void
  hide: (container: string) => void
}

// Tail of the logs of the ended run of a container that is not ready. Read only once when clicked,
// and held only in the UI.
export function useLastLines(
  api: Pick<ClusterApi, "readLogTail">,
  connectionId: string,
  pod: { namespace: string; name: string; uid: string },
): LastLines {
  // Which Pod it belongs to. A recreated Pod of the same name does not show the lines of the
  // previous Pod.
  const place = JSON.stringify([connectionId, pod.namespace, pod.name, pod.uid])
  const [held, setHeld] = useState<{
    place: string
    reads: Record<string, LastLinesRead>
  }>({ place, reads: {} })
  const reads = held.place === place ? held.reads : {}
  // Number of the last request per container. Earlier results arriving after closing or
  // re-requesting are discarded.
  const asked = useRef<Record<string, number>>({})
  const latest = useRef(place)
  useEffect(() => {
    latest.current = place
  })
  const put = (container: string, read: LastLinesRead | null) =>
    setHeld((before) => {
      const { [container]: _, ...rest } =
        before.place === place ? before.reads : {}
      return { place, reads: read ? { ...rest, [container]: read } : rest }
    })
  const next = (container: string) => {
    asked.current[container] = (asked.current[container] ?? 0) + 1
    return asked.current[container]
  }
  return {
    of: (container) => reads[container],
    read: (container, previous) => {
      if (reads[container]?.state === "reading") return
      const number = next(container)
      const settle = (read: LastLinesRead) => {
        if (latest.current === place && asked.current[container] === number)
          put(container, read)
      }
      put(container, { state: "reading" })
      api
        .readLogTail(
          connectionId,
          {
            namespace: pod.namespace,
            pod: pod.name,
            uid: pod.uid || null,
            container,
            previous,
          },
          LAST_LINES,
        )
        .then(
          (log) => settle({ state: "read", lines: tailLines(log) }),
          (cause) => settle({ state: "failed", reason: errorMessage(cause) }),
        )
    },
    hide: (container) => {
      next(container)
      put(container, null)
    },
  }
}
