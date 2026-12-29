import { type IpSearch, readIpOwner } from "@/adapter/in/hooks/read-ip-owner"
import { useRead } from "@/adapter/in/hooks/useRead"
import type { ClusterApi } from "@/port/cluster-api"

export type { IpSearch } from "@/adapter/in/hooks/read-ip-owner"

// Owner of that IP. Reads once when opened. namespaces is the search scope or the namespace of the
// context.
export function useIpOwner(
  api: Pick<ClusterApi, "readObjects">,
  connectionId: string,
  ip: string,
  namespaces: readonly string[],
  active: boolean,
  reconnects: number,
) {
  return useRead<IpSearch>(
    () => readIpOwner(api, connectionId, ip, namespaces),
    {
      key: [connectionId, ip, ...namespaces].join("/"),
      every: "open",
      active,
      reloads: reconnects,
    },
  )
}
