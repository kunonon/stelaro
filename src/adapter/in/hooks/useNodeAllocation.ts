import { useMemo } from "react"
import { NODE_METRICS_KIND, readMetrics } from "@/adapter/in/hooks/metrics-api"
import type { DetailContext } from "@/adapter/in/hooks/useDetailSections"
import { usePodUsage } from "@/adapter/in/hooks/usePodUsage"
import { useRead } from "@/adapter/in/hooks/useRead"
import { nodeAllocation, nodeUsageOf, podHolds } from "@/domain/allocation"
import { uidOf } from "@/domain/overview"
import { isSameKind, NODE_KIND } from "@/domain/resource"

// Allocation and usage in Node details. null for non-Node kinds and until loaded. The object and
// Pods are those read by the detail pane (every 10 seconds). Node usage is read every 15 seconds
// only during the overview and Pods tabs, and per-Pod usage only during the Pods tab.
export function useNodeAllocation({
  api,
  connectionId,
  target,
  object,
  podTable,
  live,
  lost,
  tab,
  visible,
  reconnects,
  brief,
  openTab,
}: DetailContext) {
  const isNode = isSameKind(target.kind, NODE_KIND)
  const podsShown = isNode && visible && tab === "pods" && !lost
  const usage = useRead(
    // The key changes when the object arrives. Reading before that would send the same request
    // twice.
    isNode && object
      ? () =>
          readMetrics(api, connectionId, () =>
            api.readObject(
              connectionId,
              { kind: NODE_METRICS_KIND, namespace: null, name: target.name },
              ["usage"],
            ),
          )
      : null,
    {
      key: `${connectionId}/${uidOf(object)}`,
      every: "15s",
      active: live || podsShown,
      reloads: reconnects,
    },
  )
  // ponytail: metrics-server cannot filter by Node, so reads the usage of Pods in all namespaces.
  const podUsage = usePodUsage(
    api,
    connectionId,
    podsShown,
    undefined,
    reconnects,
  )
  const allocation = useMemo(
    () =>
      isNode && object ? nodeAllocation(object, podHolds(podTable)) : null,
    [isNode, object, podTable],
  )
  if (!allocation) return null
  return {
    allocation,
    // Once unreadable, does not keep showing old usage.
    usage: usage.error || !usage.value ? null : nodeUsageOf(usage.value.object),
    usageError: brief(usage.error),
    podUsages: podUsage.byPod,
    podUsageError: brief(podUsage.error),
    truncated: podTable?.truncated ?? false,
    showPods: () => openTab("pods"),
    refresh: () => {
      usage.refresh()
      podUsage.refresh()
    },
  }
}

export type NodeAllocationValue = NonNullable<
  ReturnType<typeof useNodeAllocation>
>
