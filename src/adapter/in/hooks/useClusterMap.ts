import { useEffect, useMemo, useRef, useState } from "react"
import { useRefreshLoop } from "@/adapter/in/hooks/useAutoRefresh"
import { refreshWait, useRefreshMode } from "@/adapter/in/hooks/useRefreshMode"
import {
  allRefused,
  type ClusterMapData,
  type MapStep,
  unreadableReason,
  WORKLOAD_KINDS,
} from "@/domain/cluster-map"
import { errorMessage } from "@/domain/error-text"
import type { ClusterApi, KindRefusal } from "@/port/cluster-api"

// Interval for re-reading the map. One read lists many kinds, so it is longer than the list's (10
// seconds).
export const MAP_REFRESH_MS = 15_000
// Interval on clusters where 15 seconds would exceed 90 requests a minute (the map's limit). When
// Pods are cut off at the limit, Pods alone take 10 pages per read, and EndpointSlices are also
// read to verify destinations.
export const LARGE_MAP_REFRESH_MS = 30_000

// Number of items Rust reads per request (PAGE_SIZE in cluster.rs)
const PAGE_SIZE = 500
// Number of requests per read that stays within 90 a minute even when reading every 15 seconds
const MAX_REQUESTS = 22

// Estimate of the requests the next read takes. Argo CD and Gateway API add 1 for reading the kind
// list.
function requestsOf(data: ClusterMapData): number {
  const pages = (kinds: readonly (readonly unknown[])[]) =>
    kinds.reduce(
      (total, items) =>
        total + Math.max(1, Math.ceil(items.length / PAGE_SIZE)),
      0,
    )
  const byKind = (
    objects: readonly { kind: string }[],
    kinds: readonly string[],
  ) => kinds.map((kind) => objects.filter((object) => object.kind === kind))
  const { argoCd, gatewayApi, autoscalers } = data
  return (
    // The API group list
    1 +
    pages([
      data.namespaces,
      data.pods,
      ...byKind(data.workloads, WORKLOAD_KINDS),
      data.services,
      data.ingresses,
      data.networkPolicies,
      ...(autoscalers ? [autoscalers] : []),
    ]) +
    (argoCd
      ? 1 +
        pages([argoCd.applications, argoCd.applicationSets, argoCd.appProjects])
      : 0) +
    (gatewayApi
      ? 1 +
        pages([
          ...byKind(gatewayApi.routes, ["HTTPRoute", "GRPCRoute"]),
          gatewayApi.gateways,
          gatewayApi.listenerSets,
        ])
      : 0)
  )
}

interface MapState {
  // The source of the read map. null if not read yet. During the first load, the map up to the
  // stage received (has pending).
  data: ClusterMapData | null
  loading: boolean
  // Why it could not be read. When a re-read fails, holds the reason while keeping the previous
  // data.
  error: string
  // When nothing could be read, the kinds rejected for lack of permission (403). Narrowing the
  // scope may allow reading.
  refused: string[]
  // When data was last read (milliseconds). Advances even if the content is the same. null if no
  // read has finished.
  readAt: number | null
}

const UNREAD: MapState = {
  data: null,
  loading: true,
  error: "",
  refused: [],
  readAt: null,
}

// Holds the resources the map is made from. Re-reads at a fixed interval only while enabled (the
// map is on screen).
// changes is the number of times resources were changed elsewhere. When it advances, re-reads in
// the background without waiting for the interval.
// namespace is the scope to read; null reads the whole cluster. Changing it clears the previous map
// and starts reading the new scope at once.
// Created per tab, assuming connectionId does not change for the same hook (hasData, lastJson and
// reads are not kept per connection).
// The map is kept hidden after moving to a list or another tab, so hiding does not stop loading,
// and results that arrive are kept.
//
// Kinds rejected for lack of permission (403) are remembered and not requested in background
// re-reads. If all are rejected, re-reading stops.
// They are requested again on Refresh, a scope change, a reconnect (reconnects advances) or
// changes.
// ponytail: re-reads the whole scope every time. Replace with watch if it gets heavy.
export function useClusterMap(
  api: Pick<ClusterApi, "clusterMap">,
  connectionId: string,
  enabled: boolean,
  changes = 0,
  namespace: string | null = null,
  reconnects = 0,
) {
  const [state, setState] = useState(UNREAD)
  // Progress until the first read finishes. Not held during re-reads (the map is not redrawn).
  const [progress, setProgress] = useState<MapStep[] | null>(null)
  // Whether it is reading. Includes background re-reads.
  const [reading, setReading] = useState(false)
  // When the scope changes, clear the previous scope's map in the same render
  const [shown, setShown] = useState(namespace)
  if (shown !== namespace) {
    setShown(namespace)
    setState(UNREAD)
    setProgress(null)
    setReading(false)
  }
  const hasData = useRef(false)
  // The source of the last read map as a string. Used to compare whether the content changed.
  const lastJson = useRef("")
  // Number of times Refresh was pressed. Together with changes, tells whether a re-read was
  // requested.
  const refreshes = useRef(0)
  // Per scope, the current load and the re-reads requested when it started (counts of changes,
  // Refresh and reconnects).
  // The load on the Rust side cannot be stopped midway, so results are not discarded even when
  // hidden. If only shown again (switching to a list or another tab and back, or StrictMode
  // remounting), wait for the same load to finish (do not restart the first load from the
  // beginning).
  // If a re-read is requested after that, read once the current load finishes (do not stack loads
  // of the same scope).
  // When the scope changes, start reading without waiting for the previous scope's load, and
  // discard the previous scope's result. If returning before it finishes, use that result.
  const reads = useRef(
    new Map<string | null, { done: Promise<unknown>; asked: string }>(),
  )
  // Memory of rejected kinds. Discarded when what was requested (asked) changes. all means nothing
  // is readable.
  const refusals = useRef<{
    asked: string
    kinds: KindRefusal[]
    all: boolean
  }>({ asked: "", kinds: [], all: false })
  // The scope shown on screen
  const current = useRef(namespace)
  // Results arriving after the tab closed are discarded
  const mounted = useRef(true)
  useEffect(() => {
    mounted.current = true
    return () => {
      mounted.current = false
    }
  }, [])
  // Placed before useRefreshLoop so that it runs before the load below
  useEffect(() => {
    if (current.current === namespace) return
    current.current = namespace
    hasData.current = false
    lastJson.current = ""
    refusals.current = { asked: "", kinds: [], all: false }
  }, [namespace])

  const read = () => {
    const asked = `${changes}/${refreshes.current}/${reconnects}`
    if (refusals.current.asked !== asked)
      refusals.current = { asked, kinds: [], all: false }
    const previous = reads.current.get(namespace)
    if (previous?.asked === asked) {
      setReading(true)
      return previous.done
    }
    // It is known there is nothing readable. Even when shown again, do not request until asked.
    if (refusals.current.all) return Promise.resolve(false)
    setReading(true)
    const wanted = () => mounted.current && current.current === namespace
    // If the next load is queued behind, do not clear the reading flag
    const latest = () => reads.current.get(namespace)?.done === done
    const fail = (error: string, refused: string[]) => {
      // Keep the previously read map. Once connected again, the next re-read refreshes it.
      // Do not keep the intermediate map received during the first load (do not stay stuck as a
      // skeleton).
      setState((current) => ({
        data: hasData.current ? current.data : null,
        loading: false,
        // For a re-read failure, the UI appends this text after "...: ", so do not capitalize the
        // first letter
        error,
        refused,
        readAt: current.readAt,
      }))
    }
    const finish = () => {
      setProgress(null)
      if (latest()) setReading(false)
    }
    const done: Promise<unknown> = (previous?.done ?? Promise.resolve())
      .then(() =>
        wanted()
          ? api.clusterMap(
              connectionId,
              (steps) => {
                if (wanted() && !hasData.current) setProgress(steps)
              },
              // Request intermediate maps only on the first load, with nothing drawn yet. A re-read
              // does not revert the map to a skeleton.
              hasData.current
                ? undefined
                : (part) => {
                    if (!wanted() || hasData.current) return
                    setState({ ...UNREAD, data: part })
                  },
              namespace ?? undefined,
              refusals.current.kinds,
            )
          : null,
      )
      .then(
        (data) => {
          if (!wanted() || !data) return
          if (refusals.current.asked === asked)
            refusals.current = {
              asked,
              kinds: data.failed.flatMap(({ kind, reason, refused }) =>
                refused ? [{ kind, reason }] : [],
              ),
              all: allRefused(data),
            }
          if (data.unreadable) {
            fail(
              unreadableReason(data, hasData.current),
              data.failed.flatMap(({ kind, refused }) =>
                refused ? [kind] : [],
              ),
            )
            finish()
            return !allRefused(data)
          }
          hasData.current = true
          // If the content equals the previous one, pass the previous reference, so the map is not
          // rebuilt and reachability not recomputed.
          // ponytail: a difference in even one place rebuilds the whole. Rust does not send values
          // that change on every read (the elapsed time of Restarts, and times such as reconciledAt
          // that change each time Argo CD reviews).
          // If that is not effective, exclude those fields when comparing, or receive only changes
          // with watch.
          const json = JSON.stringify(data)
          const same = json === lastJson.current
          lastJson.current = json
          setState((current) => ({
            ...UNREAD,
            data: same ? current.data : data,
            loading: false,
            readAt: Date.now(),
          }))
          finish()
        },
        (cause) => {
          if (!wanted()) return
          fail(errorMessage(cause), [])
          finish()
        },
      )
      .then((result) => {
        if (latest()) reads.current.delete(namespace)
        return result
      })
    reads.current.set(namespace, { done, asked })
    return done
  }
  const large = useMemo(
    () =>
      state.data !== null &&
      (state.data.truncated.includes("Pod") ||
        requestsOf(state.data) > MAX_REQUESTS),
    [state.data],
  )
  const interval = large ? LARGE_MAP_REFRESH_MS : MAP_REFRESH_MS
  // When changes advances, re-read without waiting for the interval
  const refresh = useRefreshLoop(
    enabled ? read : null,
    [api, connectionId, changes, namespace, reconnects],
    interval,
    // An intermediate map does not count as a read value
    state.data !== null && !state.data.pending,
  )

  const mode = useRefreshMode()

  return {
    ...state,
    // How long to wait until it refreshes automatically. Infinity while not re-reading
    // automatically.
    wait: refreshWait(mode, interval),
    progress,
    // Do not show the loading indicator while hidden. When shown again, show the indicator of the
    // ongoing load again.
    reading: enabled && reading,
    refresh: () => {
      refreshes.current += 1
      setState((current) => ({ ...current, loading: true }))
      refresh()
    },
  }
}
