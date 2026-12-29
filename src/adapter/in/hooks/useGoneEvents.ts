import { useRead } from "@/adapter/in/hooks/useRead"
import { EVENT_KIND } from "@/domain/resource"
import { fieldSelector } from "@/domain/search-query"
import type { ClusterApi } from "@/port/cluster-api"

// Events still left in the cluster for a resource that is gone. Reads once when opened. Filters by
// uid so that events of a resource recreated under the same name are not mixed in.
export function useGoneEvents(
  api: Pick<ClusterApi, "readObjects">,
  connectionId: string,
  { uid, namespace }: { uid: string; namespace: string | null },
  active: boolean,
  reconnects: number,
) {
  return useRead(
    () =>
      api.readObjects(connectionId, EVENT_KIND, {
        namespace: namespace ?? undefined,
        fieldSelector: fieldSelector("involvedObject.uid", uid),
        fields: [],
      }),
    {
      key: `${connectionId}/${uid}`,
      every: "open",
      active,
      reloads: reconnects,
    },
  )
}
