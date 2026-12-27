import { useMemo } from "react"
import { useAllocations } from "@/adapter/in/hooks/useAllocations"
import type { OpenRelated } from "@/adapter/in/hooks/useDetailSections"
import type { ListViewContext } from "@/adapter/in/hooks/useListViews"
import { extendedResources } from "@/domain/allocation"
import { isSameKind, NODE_KIND, resourceRefOf } from "@/domain/resource"

// The "Allocation" view of the Node list: allocation and free capacity per Node. Read every 60
// seconds while shown.
export function useAllocationView({
  api,
  connectionId,
  kind,
  kinds,
  filter,
  live,
  reconnects,
  isShown,
  openDetail,
  brief,
}: ListViewContext) {
  const offered = isSameKind(kind, NODE_KIND)
  const read = useAllocations(api, connectionId, {
    wanted: offered && isShown("allocation"),
    withUsage: true,
    every: "60s",
    active: live,
    reloads: reconnects,
    brief,
  })
  const { nodeTable, allocations } = read
  const nodes = useMemo(() => {
    if (!nodeTable || !allocations) return null
    const names = new Set(filter(nodeTable).rows.map(({ name }) => name))
    return allocations.filter(({ name }) => names.has(name))
  }, [nodeTable, allocations, filter])
  if (!offered) return null
  const openRelated: OpenRelated = (related) => {
    const target = resourceRefOf(kinds, related)
    return target && (() => openDetail(target))
  }
  return {
    label: "Allocation",
    // Nodes matching the search conditions
    nodes,
    // Number of Nodes before filtering by conditions
    total: allocations?.length ?? 0,
    truncated: nodeTable?.truncated ?? false,
    resources: ["cpu", "memory", ...extendedResources(allocations ?? [])],
    // DRA devices do not appear in requests
    hasClaims: kinds.some(
      ({ group, kind }) =>
        group === "resource.k8s.io" && kind === "ResourceClaim",
    ),
    usages: read.usages,
    heldNote: read.heldNote,
    usageError: read.usageError,
    error: read.error,
    readAt: read.readAt,
    refresh: read.refresh,
    openRelated,
  }
}

export type AllocationViewValue = NonNullable<
  ReturnType<typeof useAllocationView>
>
