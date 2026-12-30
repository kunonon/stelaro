import { useRef, useState } from "react"
import { settleLimited } from "@/adapter/in/hooks/read-scoped"
import {
  SEARCH_REFRESH_MS,
  useRefreshLoop,
} from "@/adapter/in/hooks/useAutoRefresh"
import { useShownTarget } from "@/adapter/in/hooks/useShownTarget"
import {
  ALL_NAMESPACES,
  type NamespaceGap,
  type NamespaceScope,
  scopeKey,
} from "@/domain/namespace-scope"
import { type PodUsage, podKey } from "@/domain/usage"
import type { ClusterApi } from "@/port/cluster-api"

// Interval for re-reading usage. Matched to the interval at which metrics-server updates values (15
// seconds by default).
export const USAGE_REFRESH_MS = 15_000

// Two requests are sent per namespace (group list and usage), so with more than this the interval
// is extended.
const MANY_NAMESPACES = 3

interface UsageState {
  // Usage per Pod. Keys are podKey. null while not read yet or when unreadable.
  byPod: Map<string, PodUsage> | null
  // Reason it could not be read. On a cluster without metrics-server, a reason stays here.
  error: string
  // When narrowed to several namespaces, the namespaces that could not be read and why.
  gaps: NamespaceGap[]
}

const EMPTY: UsageState = { byPod: null, error: "", gaps: [] }

// Holds Pod usage. Re-reads at a fixed interval only while active (the list is on screen). When
// unreadable, discards usage and keeps the reason (does not keep showing old values). Recovers once
// read again. Returns no values while not shown. When shown again, does not show the values from
// the last time it was shown (except while the refresh mode is paused). If scope has names, reads
// only the usage of Pods in those namespaces (as the list does, for users who have permissions only
// within namespaces). With two or more, reads per namespace and combines what was read. Permanent
// failures (Rust set retryable to false; such as missing permissions) are remembered per namespace
// and not re-read in the background. Reads again when the returned refresh is called, the scope
// changes or reloads advances (reconnect, changes in this tab). Shows the previous values during
// the re-read.
//
// ponytail: while not narrowed by namespace, reads the usage of every Pod in all namespaces each
// time. If this gets heavy on clusters with many Pods, read only the namespaces of the rows on
// screen, or lengthen the re-read interval.
export function usePodUsage(
  api: Pick<ClusterApi, "podMetrics">,
  connectionId: string,
  active: boolean,
  // Scope to read. null while a kind other than Pod is shown (usage is not needed).
  wantedScope: NamespaceScope | null = ALL_NAMESPACES,
  reloads = 0,
) {
  const enabled = active && wantedScope !== null
  const scope = wantedScope ?? ALL_NAMESPACES
  const key = scopeKey(scope)
  // Mark made for each shown period. Recreated when no longer shown, when the connection changes
  // and when the scope changes. Values are held with this mark, and values with a different mark
  // from the current one are not returned. Even if a load of the previous connection or scope
  // arrives before cleanup, it is not returned as a value of the new connection or scope. So that
  // re-selecting the kind re-reads even while the refresh mode is paused, that case is kept apart
  // from merely going off screen.
  const target =
    wantedScope === null ? "not pods" : enabled ? `${connectionId}/${key}` : ""
  const shown = useShownTarget(target)
  const [state, setState] = useState<{
    shown: object | null
    value: UsageState
  }>({ shown: null, value: EMPTY })
  // Permanent failures and their reasons. Keys are namespaces, or the empty string when reading
  // all. Discarded when what is requested changes.
  const refreshes = useRef(0)
  const stopped = useRef({ asked: "", reasons: new Map<string, string>() })

  const read = async (isStale: () => boolean) => {
    const asked = `${connectionId}/${key}/${reloads}/${refreshes.current}`
    if (stopped.current.asked !== asked)
      stopped.current = { asked, reasons: new Map() }
    const { reasons } = stopped.current
    const wanted = scope.length > 0 ? scope : [""]
    const reading = wanted.filter((namespace) => !reasons.has(namespace))
    const results = await settleLimited(
      reading.map(
        (namespace) => () =>
          api.podMetrics(connectionId, namespace || undefined),
      ),
      isStale,
    )
    if (isStale()) return
    const byPod = new Map<string, PodUsage>()
    const failures = new Map(reasons)
    results.forEach((result, at) => {
      const namespace = reading[at]
      if (result.status === "rejected") {
        failures.set(namespace, String(result.reason))
        return
      }
      const { pods, usageError, retryable } = result.value
      if (usageError !== null) {
        failures.set(namespace, usageError)
        if (!retryable) reasons.set(namespace, usageError)
        return
      }
      for (const pod of pods) byPod.set(podKey(pod.namespace, pod.name), pod)
    })
    const gaps = wanted.flatMap((namespace) => {
      const reason = failures.get(namespace)
      return reason === undefined ? [] : [{ namespace, reason }]
    })
    setState({
      shown,
      value:
        gaps.length === wanted.length
          ? { byPod: null, error: gaps[0].reason, gaps: [] }
          : { byPod, error: "", gaps },
    })
    return reasons.size < wanted.length
  }
  const refresh = useRefreshLoop(
    enabled ? read : null,
    [api, connectionId, key, reloads],
    scope.length > MANY_NAMESPACES ? SEARCH_REFRESH_MS : USAGE_REFRESH_MS,
    state.shown === shown,
  )

  return {
    ...(enabled && state.shown === shown ? state.value : EMPTY),
    refresh: () => {
      refreshes.current += 1
      refresh()
    },
  }
}
