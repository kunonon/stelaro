import { useState } from "react"
import {
  AUTO_REFRESH_MS,
  useRefreshLoop,
} from "@/adapter/in/hooks/useAutoRefresh"
import { useRefreshMode } from "@/adapter/in/hooks/useRefreshMode"
import { useShownTarget } from "@/adapter/in/hooks/useShownTarget"
import { errorMessage } from "@/domain/error-text"
import { leaseRenewTime } from "@/domain/overview"
import { LEASE_KIND } from "@/domain/resource"
import type { ClusterApi } from "@/port/cluster-api"

// Namespace where the kubelet puts its Lease.
const LEASE_NAMESPACE = "kube-node-lease"

export interface NodeLeaseState {
  // Whether it was ever read. false until read, and when it failed without ever being read.
  read: boolean
  // Time last renewed. Kept as the API's string. Empty if the Lease has no time.
  renewTime: string
  // Time read (milliseconds). null if not read yet.
  readAt: number | null
  // Reason it could not be read.
  error: string
}

const EMPTY: NodeLeaseState = {
  read: false,
  renewTime: "",
  readAt: null,
  error: "",
}

// Time of the Lease the Node's kubelet renews to signal it is alive. Re-reads at the same interval
// as the list only while enabled (the Node's overview is on screen). If it fails without ever being
// read, shows the reason and stops (so that users without permission do not keep adding failure
// records). On a failure after a successful read, discards the previous time, shows the reason and
// keeps re-reading (so as not to keep showing an old time). While the refresh mode is paused,
// showing it again does not re-read if it was read (the UI adds from readAt when the value is
// from). Reads again when the returned refresh is called, it is shown again, it switches to another
// Node or reloads (number of reconnects) advances.
export function useNodeLease(
  api: Pick<ClusterApi, "getResource">,
  connectionId: string,
  name: string,
  enabled: boolean,
  reloads = 0,
) {
  // The value is held with a mark made for each shown period. As in usePodResourceUsage, this
  // avoids returning the value from before being shown again, or a late value of another Node.
  const target = enabled ? `${connectionId}/${name}` : ""
  const shown = useShownTarget(target)
  const [state, setState] = useState<{
    shown: object | null
    value: NodeLeaseState
  }>({ shown: null, value: EMPTY })
  const current = enabled && state.shown === shown ? state.value : EMPTY
  const paused = useRefreshMode() === "paused"

  const refresh = useRefreshLoop(
    enabled
      ? (isStale) =>
          api
            .getResource(connectionId, {
              kind: LEASE_KIND,
              namespace: LEASE_NAMESPACE,
              name,
            })
            .then(
              (lease) => {
                if (isStale()) return
                const renewTime = leaseRenewTime(lease)
                const readAt = Date.now()
                setState({
                  shown,
                  value: { read: true, renewTime, readAt, error: "" },
                })
              },
              (cause) => {
                if (isStale()) return
                const error = errorMessage(cause)
                setState({
                  shown,
                  value: { ...EMPTY, read: current.read, error },
                })
                return current.read
              },
            )
      : null,
    [api, connectionId, name, reloads],
    AUTO_REFRESH_MS,
    state.shown === shown && state.value.read,
  )

  // paused means it will not update automatically. Passed so that when the value is from can be
  // added.
  return { ...current, paused, refresh }
}
