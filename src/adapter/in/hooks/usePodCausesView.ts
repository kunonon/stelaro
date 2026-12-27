import { useMemo } from "react"
import type { ListViewContext } from "@/adapter/in/hooks/useListViews"
import { stuckPodGroups } from "@/domain/pod-cause"
import { isSameKind, POD_KIND, type ResourceRow } from "@/domain/resource"

// The "By cause" view of the Pod list. Groups Pods that have not started by cause. It reads only
// the list on the left.
export function usePodCausesView({
  kind,
  table,
  isShown,
  openDetail,
}: ListViewContext) {
  const rows = isShown("causes") ? table?.rows : undefined
  const groups = useMemo(() => stuckPodGroups(rows ?? []), [rows])
  if (!isSameKind(kind, POD_KIND)) return null
  return {
    label: "By cause",
    groups,
    open: (row: ResourceRow) =>
      openDetail({ kind, namespace: row.namespace, name: row.name }),
  }
}
