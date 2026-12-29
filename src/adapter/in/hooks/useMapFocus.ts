import { useCallback, useRef, useState } from "react"
import type { ClusterMapData } from "@/domain/cluster-map"

// Requested result shown in the right panel of the map. id changes every time it is opened.
export interface OpenedMapResult {
  id: string
  kind: "changes" | "node-impact" | "restartability"
}

export interface MapBaseline {
  data: ClusterMapData
  // Time the map used as the baseline was read.
  at: number
}

// Ways of looking at the map. Holds the baseline for comparing changes (Set baseline) and the open
// result until the tab is closed. Sends no requests to the cluster.
export function useMapFocus(map: {
  data: ClusterMapData | null
  readAt: number | null
}) {
  const [baseline, setBaseline] = useState<MapBaseline | null>(null)
  const [opened, setOpened] = useState<OpenedMapResult | null>(null)
  const count = useRef(0)
  const open = (kind: OpenedMapResult["kind"]) => {
    count.current += 1
    setOpened({ kind, id: `${kind}-${count.current}` })
  }
  // It is in the dependencies of a useCallback in the map components, so it is not recreated.
  const close = useCallback(() => setOpened(null), [])
  // A partial map arriving stage by stage is used neither as a baseline nor as a comparison target
  // until fully read.
  const settled = map.data !== null && !map.data.pending
  return {
    baseline,
    // Reason a baseline cannot be taken or compared now. null if it can.
    blocked: settled ? null : "The map has not been read yet",
    setBaseline: () => {
      if (!map.data || !settled || map.readAt === null) return
      setBaseline({ data: map.data, at: map.readAt })
      // Shows where changes will be listed from now on, so that the click is visibly registered.
      open("changes")
    },
    clearBaseline: () => {
      setBaseline(null)
      setOpened((now) => (now?.kind === "changes" ? null : now))
    },
    opened,
    open,
    close,
  }
}
