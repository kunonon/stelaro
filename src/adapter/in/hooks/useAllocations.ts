import { useMemo } from "react"
import { NODE_METRICS_KIND, readMetrics } from "@/adapter/in/hooks/metrics-api"
import { type ReadEvery, useRead } from "@/adapter/in/hooks/useRead"
import {
  CAPACITY_FIELDS,
  HOLD_FIELDS,
  heldNote,
  nodeAllocations,
  nodeUsageOf,
} from "@/domain/allocation"
import { NODE_FIT_FIELDS } from "@/domain/node-fit"
import { HOLDING_PODS } from "@/domain/pod-requests"
import { NODE_KIND, POD_KIND } from "@/domain/resource"
import { listFieldsOf } from "@/domain/row-fields"
import type { ClusterApi } from "@/port/cluster-api"

// Also read the fields of list rows so it can be filtered by the same search conditions as the list
const NODE_FIELDS = [
  ...new Set([
    ...listFieldsOf(NODE_KIND),
    ...NODE_FIT_FIELDS,
    ...CAPACITY_FIELDS,
  ]),
]

// Reads the cluster's Nodes and the requests of Pods in all namespaces and turns them into per-Node
// allocation.
// Used by the Node list columns, the Allocation view and a Pod's "Compare with nodes".
// Each kind is read separately, so even if one is rejected the others keep re-reading.
export function useAllocations(
  api: Pick<ClusterApi, "readObjects" | "listApiResources">,
  connectionId: string,
  {
    wanted,
    withUsage,
    every,
    active,
    reloads,
    slot = "",
    brief,
  }: {
    // false for inapplicable kinds and while not shown
    wanted: boolean
    // Whether to also read Node usage
    withUsage: boolean
    every: ReadEvery
    active: boolean
    reloads: number
    // The name of what values are separated by, besides the connection
    slot?: string
    brief: (reason: string) => string
  },
) {
  const options = { key: `${connectionId}/${slot}`, every, active, reloads }
  const nodes = useRead(
    wanted
      ? () => api.readObjects(connectionId, NODE_KIND, { fields: NODE_FIELDS })
      : null,
    options,
  )
  const pods = useRead(
    wanted
      ? () =>
          api.readObjects(connectionId, POD_KIND, {
            fields: HOLD_FIELDS,
            fieldSelector: HOLDING_PODS,
          })
      : null,
    options,
  )
  const usage = useRead(
    wanted && withUsage
      ? () =>
          readMetrics(api, connectionId, () =>
            api.readObjects(connectionId, NODE_METRICS_KIND, {
              fields: ["usage"],
            }),
          )
      : null,
    options,
  )
  const nodeTable = nodes.value?.table ?? null
  // Once unreadable, do not present old values as current
  const podTable = pods.error ? null : (pods.value?.table ?? null)
  const usageTable = usage.error ? null : (usage.value?.table ?? null)
  // Whether any is being read for the first time. Intermediate values (only Pods still missing, for
  // example) are not presented as unreadable.
  const loading =
    (nodeTable === null && !nodes.error) ||
    (podTable === null && !pods.error) ||
    (withUsage && usageTable === null && !usage.error)
  const allocations = useMemo(
    () => (nodeTable && !loading ? nodeAllocations(nodeTable, podTable) : null),
    [nodeTable, podTable, loading],
  )
  const usages = useMemo(
    () =>
      new Map(
        (usageTable?.rows ?? []).map(({ name, object }) => [
          name,
          nodeUsageOf(object),
        ]),
      ),
    [usageTable],
  )
  const times = [nodes.readAt, pods.readAt].flatMap((time) => time ?? [])
  return {
    nodeTable,
    allocations,
    usages,
    loading,
    // Includes while re-reading
    reading: nodes.loading || pods.loading,
    error: brief(nodes.error),
    // Why requests and free capacity cannot be shown. Empty if read or not yet known.
    heldNote: pods.error
      ? heldNote(brief(pods.error))
      : podTable?.truncated
        ? heldNote("")
        : "",
    usageError: brief(usage.error),
    readAt: times.length > 0 ? Math.min(...times) : null,
    refresh: () => {
      nodes.refresh()
      pods.refresh()
      usage.refresh()
    },
  }
}
