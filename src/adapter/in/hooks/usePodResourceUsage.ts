import { useState } from "react"
import { useRefreshLoop } from "@/adapter/in/hooks/useAutoRefresh"
import { USAGE_REFRESH_MS } from "@/adapter/in/hooks/usePodUsage"
import { useShownTarget } from "@/adapter/in/hooks/useShownTarget"
import type { PodCpuMemoryUsage } from "@/domain/usage"
import type { ClusterApi } from "@/port/cluster-api"

interface ResourceUsageState {
  // null while not read yet or when unreadable.
  usage: PodCpuMemoryUsage | null
  // Reason the Pod could not be read.
  error: string
}

const EMPTY: ResourceUsageState = { usage: null, error: "" }

// Requests, limits and usage of one Pod shown in the detail pane. Re-reads at the same interval as
// list usage only while enabled (the Pod's overview is on screen). When unreadable, discards the
// previous values and keeps the reason (does not keep showing old values). Returns no values while
// not shown. When shown again, does not show the values from the last time it was shown (except
// while the refresh mode is paused). When reloads advances (on reconnect), re-reads, including
// re-reading stopped by a permanent failure. Shows the previous values during the re-read.
export function usePodResourceUsage(
  api: Pick<ClusterApi, "podResourceUsage">,
  connectionId: string,
  namespace: string | null,
  name: string,
  enabled: boolean,
  reloads = 0,
) {
  // Mark made for each shown period. Recreated when no longer shown and when switching to another
  // Pod. Values are held with this mark, and values with a different mark from the current one are
  // not returned. Even if the previous Pod's load arrives before cleanup, it is not returned as the
  // new Pod's value.
  const target =
    enabled && namespace !== null ? `${connectionId}/${namespace}/${name}` : ""
  const shown = useShownTarget(target)
  const [state, setState] = useState<{
    shown: object | null
    value: ResourceUsageState
  }>({ shown: null, value: EMPTY })

  // On a permanent usage failure (Rust set retryable to false), keeps the reason shown and does not
  // schedule the next. When the Pod itself could not be read, re-reads as usual. Reads again when
  // the returned refresh is called, it is shown again, it switches to another Pod or reloads
  // advances.
  const refresh = useRefreshLoop(
    enabled && namespace !== null
      ? (isStale) =>
          api.podResourceUsage(connectionId, namespace, name).then(
            (usage) => {
              if (!isStale()) setState({ shown, value: { usage, error: "" } })
              return usage.retryable
            },
            (cause) => {
              if (!isStale())
                setState({
                  shown,
                  value: { usage: null, error: String(cause) },
                })
            },
          )
      : null,
    [api, connectionId, namespace, name, reloads],
    USAGE_REFRESH_MS,
    state.shown === shown,
  )

  return {
    ...(target !== "" && state.shown === shown ? state.value : EMPTY),
    refresh,
  }
}
