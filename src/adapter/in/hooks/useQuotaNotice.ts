import { useMemo } from "react"
import { heldKey, heldRefusals, listOf } from "@/adapter/in/hooks/held-refusals"
import { useRead } from "@/adapter/in/hooks/useRead"
import {
  quotaNotice,
  RESOURCE_QUOTA_FIELDS,
  RESOURCE_QUOTA_KIND,
} from "@/domain/resource-quota"
import type { ClusterApi } from "@/port/cluster-api"

// Notice above a list narrowed to one namespace that a ResourceQuota is filling up. Reads every 60
// seconds only while the list is shown. Does not read while namespace is null. Returns null when
// unreadable (this differs from having nothing to report, but the row appears on every list, so
// unreadability is left to the ResourceQuota list and the save forecast).
export function useQuotaNotice(
  api: Pick<ClusterApi, "readObjects">,
  connectionId: string,
  {
    namespace,
    active,
    reconnects,
    changes,
    refusals,
  }: {
    namespace: string | null
    active: boolean
    reconnects: number
    // Number of changes in this tab. Re-reads when it advances.
    changes: number
    refusals: Map<string, string>
  },
) {
  const { value, error, refresh } = useRead(
    namespace !== null
      ? () =>
          heldRefusals(refusals, reconnects)(
            listOf(RESOURCE_QUOTA_KIND, namespace),
            () =>
              api.readObjects(connectionId, RESOURCE_QUOTA_KIND, {
                namespace,
                fields: RESOURCE_QUOTA_FIELDS,
              }),
          )
      : null,
    {
      key: `${connectionId}/${namespace ?? ""}`,
      every: "60s",
      active,
      reloads: reconnects + changes,
    },
  )
  const table = error || namespace === null ? undefined : value?.table
  const notice = useMemo(
    () => (table ? quotaNotice(table.rows.map((row) => row.object)) : null),
    [table],
  )
  return {
    notice,
    // On click, clears remembered refusals and resends. Unreadability does not appear on this
    // screen, so keeping them remembered would go unnoticed.
    refresh: () => {
      if (namespace !== null)
        refusals.delete(
          heldKey(reconnects, listOf(RESOURCE_QUOTA_KIND, namespace)),
        )
      refresh()
    },
  }
}
