import { useMemo } from "react"
import type { DetailContext } from "@/adapter/in/hooks/useDetailSections"
import { useRead } from "@/adapter/in/hooks/useRead"
import type { WorkloadSections } from "@/adapter/in/hooks/useWorkload"
import { daemonNodes } from "@/domain/daemon-nodes"
import { NODE_FIT_FIELDS } from "@/domain/node-fit"
import { uidOf } from "@/domain/overview"
import { NODE_KIND } from "@/domain/resource"
import { rolloutKindOf } from "@/domain/rollout"

// A DaemonSet's Pods per Node and why Nodes fell out of its target. null for anything but a
// DaemonSet.
// Nodes are read every 60 seconds only while the section is open. Pods use the owned Pods
// (workload).
export function useDaemonNodes(
  {
    api,
    connectionId,
    object,
    podTable,
    live,
    reconnects,
    isOpen,
    brief,
  }: DetailContext,
  workload: WorkloadSections | null,
) {
  const isDaemonSet = rolloutKindOf(object) === "DaemonSet"
  const { value, readAt, error, refresh } = useRead(
    isDaemonSet && isOpen("daemonNodes")
      ? () =>
          api.readObjects(connectionId, NODE_KIND, { fields: NODE_FIT_FIELDS })
      : null,
    {
      key: `${connectionId}/${uidOf(object)}`,
      every: "60s",
      active: live,
      reloads: reconnects,
    },
  )
  const table = value?.table ?? null
  const truncatedPods = podTable?.truncated ?? false
  const pods = truncatedPods ? null : (workload?.pods?.pods ?? null)
  const nodes = useMemo(
    () => table && daemonNodes(object, table, pods),
    [object, table, pods],
  )
  if (!isDaemonSet) return null
  return {
    nodes,
    // Whether the Pod list has not been read yet
    podsUnread: podTable === null,
    truncatedPods,
    truncated: table?.truncated ?? false,
    readAt,
    error: brief(error),
    refresh,
  }
}

export type DaemonNodesValue = NonNullable<ReturnType<typeof useDaemonNodes>>
