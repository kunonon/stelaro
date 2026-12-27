import { sendAlways } from "@/adapter/in/hooks/held-refusals"
import { listedKind } from "@/adapter/in/hooks/listed-kind"
import {
  readServiceBackend,
  type ServiceBackend,
} from "@/adapter/in/hooks/service-backend"
import type { KindListState } from "@/adapter/in/hooks/useManagedBy"
import { useRead } from "@/adapter/in/hooks/useRead"
import {
  API_SERVICE_KIND,
  type ApiService,
  apiServiceName,
  apiServiceOf,
} from "@/domain/api-service"
import type { ResourceKind } from "@/domain/resource"
import { ENDPOINT_SLICE } from "@/domain/service-endpoints"
import type { ClusterApi } from "@/port/cluster-api"

export interface ApiServiceReport {
  name: string
  // null if there is no APIService
  apiService: ApiService | null
  // null if there is no Service behind it
  backend: ServiceBackend | null
}

// The APIService serving an unreadable API group, and the Service and Pods behind it.
// Read once on open and re-read with Refresh. The user opens it by pressing, so the memory of
// rejections is not used.
export function useApiService(
  api: Pick<ClusterApi, "readObject" | "readObjects">,
  connectionId: string,
  groupVersion: string,
  kinds: readonly ResourceKind[],
  kindList: KindListState,
  active: boolean,
  reconnects: number,
) {
  const name = apiServiceName(groupVersion)
  const slice = listedKind(kinds, kindList, ENDPOINT_SLICE)
  return useRead<{ report: ApiServiceReport }>(
    slice.waiting
      ? null
      : async () => {
          const found = await api.readObject(connectionId, {
            kind: API_SERVICE_KIND,
            namespace: null,
            name,
          })
          // Absence is an answer, not a failure
          if (found.kind === "refused" && found.code !== 404) return found
          const apiService =
            found.kind === "read" ? apiServiceOf(found.object) : null
          return {
            kind: "read",
            readAt: Date.now(),
            report: {
              name,
              apiService,
              backend: apiService?.service
                ? await readServiceBackend(
                    api,
                    sendAlways,
                    connectionId,
                    slice,
                    apiService.service,
                    { withPods: true },
                  )
                : null,
            },
          }
        },
    {
      key: `${connectionId}/${name}`,
      every: "open",
      active,
      reloads: reconnects,
    },
  )
}
