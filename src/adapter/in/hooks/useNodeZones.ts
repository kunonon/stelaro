import { useMemo, useState } from "react"
import { heldRefusals, listOf } from "@/adapter/in/hooks/held-refusals"
import type { DetailContext } from "@/adapter/in/hooks/useDetailSections"
import { useRead } from "@/adapter/in/hooks/useRead"
import type { WorkloadSections } from "@/adapter/in/hooks/useWorkload"
import { batchKindOf } from "@/domain/batch-kinds"
import { NODE_KIND } from "@/domain/resource"
import {
  NODE_ZONE_FIELDS,
  readyByZone,
  type ZoneState,
  zoneState,
} from "@/domain/zones"
import type { ClusterApi } from "@/port/cluster-api"

// Node zones. Reads Node labels every 60 seconds only while wanted and shown. If refused for lack
// of permission, does not read until reconnected (shares the memory with other sections). What was
// learned remains after reading stops. Discarded on refresh and reconnect. null if not read yet.
export function useNodeZones(
  api: Pick<ClusterApi, "readObjects">,
  connectionId: string,
  {
    wanted,
    active,
    reconnects,
    refusals,
    brief,
  }: {
    wanted: boolean
    active: boolean
    reconnects: number
    refusals: Map<string, string>
    brief: (reason: string) => string
  },
): { state: ZoneState | null; refresh: () => void } {
  const [forgotten, setForgotten] = useState(0)
  const read = useRead(
    wanted
      ? () =>
          heldRefusals(refusals, reconnects)(listOf(NODE_KIND, ""), () =>
            api.readObjects(connectionId, NODE_KIND, {
              fields: NODE_ZONE_FIELDS,
            }),
          )
      : null,
    {
      key: `${connectionId}/${reconnects}/${forgotten}`,
      every: "60s",
      active,
    },
  )
  const table = read.value?.table ?? null
  const { error, stopped, loading } = read
  const state = useMemo<ZoneState | null>(() => {
    // On a temporary failure, keeps using the zones read before (zones rarely change).
    if (error && (stopped || !table))
      return { kind: "unread", reason: brief(error) }
    if (table) return zoneState(table)
    return loading || wanted ? { kind: "reading" } : null
  }, [table, error, stopped, loading, wanted, brief])
  return {
    state,
    refresh: () => {
      refusals.clear()
      // A read in progress is re-read keeping the value. If unused, forgets and allows selecting
      // again.
      if (wanted) read.refresh()
      else setForgotten((count) => count + 1)
    },
  }
}

// Number of Ready Pods per zone shown above a workload's Pod table. null for kinds that show no
// Pod table and when there are no Pods. line is null with one zone or fewer.
export function useWorkloadZones(
  {
    api,
    connectionId,
    object,
    live,
    reconnects,
    refusals,
    isOpen,
    brief,
  }: DetailContext,
  workload: WorkloadSections | null,
  podTruncated: boolean,
) {
  const pods = workload?.pods?.pods ?? null
  const wanted =
    pods !== null &&
    pods.length > 0 &&
    // Jobs and the like show Attempts instead of the Pod table.
    !batchKindOf(object) &&
    isOpen("pods", true)
  const { state, refresh } = useNodeZones(api, connectionId, {
    wanted,
    active: live,
    reconnects,
    refusals,
    brief,
  })
  const line = useMemo(
    () =>
      pods && state ? readyByZone(state, pods, podTruncated, object) : null,
    [pods, state, podTruncated, object],
  )
  return wanted ? { line, refresh } : null
}
