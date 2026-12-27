import { useMemo } from "react"
import { useAllocations } from "@/adapter/in/hooks/useAllocations"
import type { DetailContext } from "@/adapter/in/hooks/useDetailSections"
import {
  compareNodes,
  gatedNote,
  isUnscheduled,
  notEvaluated,
} from "@/domain/node-comparison"
import { uidOf } from "@/domain/overview"
import { isSameKind, POD_KIND } from "@/domain/resource"

// Pods not placed on the Node, and the unmet conditions per Node. null except for Pods that have no
// Node yet. Reads all Pods of the cluster, so reads only when clicked.
export function useNodeComparison({
  api,
  connectionId,
  target,
  object,
  live,
  reconnects,
  brief,
}: DetailContext) {
  const wanted = isSameKind(target.kind, POD_KIND) && isUnscheduled(object)
  const read = useAllocations(api, connectionId, {
    wanted,
    withUsage: false,
    every: "press",
    active: live,
    reloads: reconnects,
    slot: uidOf(object),
    brief,
  })
  const { allocations } = read
  const nodes = useMemo(
    () => allocations && compareNodes(object, allocations),
    [object, allocations],
  )
  if (!wanted) return null
  const asked = read.readAt !== null || read.error !== ""
  return {
    nodes,
    gated: gatedNote(object),
    notEvaluated: notEvaluated(object),
    truncated: read.nodeTable?.truncated ?? false,
    heldNote: read.heldNote,
    error: read.error,
    reading: read.reading,
    readAt: read.readAt,
    compare: read.refresh,
    // If never clicked, Refresh of the detail pane does not read either.
    refresh: asked ? read.refresh : undefined,
  }
}

export type NodeComparisonValue = NonNullable<
  ReturnType<typeof useNodeComparison>
>
