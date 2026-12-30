import {
  createContext,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from "react"
import type { ConnectionEntry } from "@/adapter/in/hooks/useConnectionMenu"
import type { useSavedClusters } from "@/adapter/in/hooks/useSavedClusters"
import {
  createWaitStore,
  useUnseen,
  type WaitConnection,
} from "@/adapter/in/hooks/wait-store"
import {
  createWatchStore,
  useWatches,
  WATCH,
  watchWarning,
} from "@/adapter/in/hooks/watch-store"
import type { ClusterMapData, WorkloadNode } from "@/domain/cluster-map"
import {
  isReady,
  isSteady,
  knownResourceOf,
  observeSteady,
  type Steady,
  statesAreSure,
  workloadId,
  workloadStates,
} from "@/domain/failure-watch"
import { type KnownResource, knownId } from "@/domain/saved-cluster"
import type { Tab } from "@/domain/tabs"
import type { ClusterApi } from "@/port/cluster-api"
import type { DesktopApi } from "@/port/desktop-api"

// Return the same value for the same list. Recreating it on every render would break the map's
// memo.
const NONE: ReadonlySet<string> = new Set()
const idSets = new WeakMap<readonly KnownResource[], ReadonlySet<string>>()
function idsOf(known: readonly KnownResource[] = []): ReadonlySet<string> {
  if (known.length === 0) return NONE
  const ids = idSets.get(known) ?? new Set(known.map(knownId))
  idSets.set(known, ids)
  return ids
}

// Known failures. The map reads and writes them.
export interface KnownFailures {
  // IDs of the marked things (workloadId)
  ids: ReadonlySet<string>
  mark: (workload: WorkloadNode) => void
  unmark: (workload: WorkloadNode) => void
  // Pass the read map. Removes marks from those that have stayed ready.
  observe: (data: ClusterMapData) => void
}
export const KnownFailuresContext = createContext<KnownFailures>({
  ids: NONE,
  mark: () => {},
  unmark: () => {},
  observe: () => {},
})

// App-wide waits, watches and known failures. They continue even without a tab selected, so call
// this once in App.
export function useClusterNotices(
  api: Pick<ClusterApi, "watchCluster">,
  desktop: Pick<DesktopApi, "notify">,
  {
    tabs,
    activeConnectionId,
    saved,
    nameOf,
    reconnectsOf,
  }: {
    tabs: readonly Tab[]
    // Connection of the selected tab
    activeConnectionId: string | null
    saved: Pick<ReturnType<typeof useSavedClusters>, "of" | "update">
    nameOf: (tab: Tab) => string
    // Number of successful reconnects of that connection
    reconnectsOf: (connectionId: string) => number
  },
) {
  const latest = useRef({ tabs, saved, nameOf })
  useLayoutEffect(() => {
    latest.current = { tabs, saved, nameOf }
  })
  const steady = useRef(new Map<string, Steady>())
  const [stores] = useState(() => {
    const waits = createWaitStore(desktop)
    const tabOf = (connectionId: string) =>
      latest.current.tabs.find((tab) => tab.connection?.id === connectionId)
    const knownOf = (connectionId: string) => {
      const tab = tabOf(connectionId)
      return idsOf(tab && latest.current.saved.of(tab)?.known)
    }
    const observe = (connectionId: string, data: ClusterMapData) => {
      const tab = tabOf(connectionId)
      const known = knownOf(connectionId)
      if (!tab || known.size === 0 || !statesAreSure(data)) return
      const states = workloadStates(data).filter(({ id }) => known.has(id))
      const next = observeSteady(
        steady.current.get(connectionId) ?? new Map(),
        states.map(({ id, health }) => [id, isReady(health)] as const),
        Date.now(),
      )
      const over = states.filter(({ id }) => isSteady(next, id))
      const ids = new Set(over.map(({ id }) => id))
      steady.current.set(
        connectionId,
        new Map([...next].filter(([id]) => known.has(id) && !ids.has(id))),
      )
      if (over.length === 0) return
      latest.current.saved.update(tab, (current) => ({
        ...current,
        known: current.known.filter((item) => !ids.has(knownId(item))),
      }))
      const connection = {
        id: connectionId,
        name: latest.current.nameOf(tab),
      }
      for (const { kind, namespace, name } of over)
        waits.post(
          {
            connection,
            subject: `${kind} ${name} in ${namespace}`,
            what: "Known failure",
          },
          {
            tone: "muted",
            text: "It has been ready for 10 minutes, so it is no longer marked as known",
            notice: null,
          },
          0,
        )
    }
    return {
      waits,
      watches: createWatchStore(api, waits, { knownOf, observe }),
      observe,
    }
  })
  const { waits, watches, observe } = stores
  const watching = useWatches(watches)
  const unseen = useUnseen(waits, activeConnectionId)

  // After a successful reconnect, resume stopped watches. Remove watches of closed tabs.
  const counts = useRef(new Map<string, number>())
  useEffect(() => {
    const now = new Map(
      tabs.flatMap(({ connection }) =>
        connection ? [[connection.id, reconnectsOf(connection.id)]] : [],
      ),
    )
    for (const [id, count] of now)
      if (count > (counts.current.get(id) ?? 0)) watches.resume(id)
    for (const id of counts.current.keys())
      if (!now.has(id)) {
        watches.stop(id)
        steady.current.delete(id)
      }
    counts.current = now
  })

  const connectionOf = (tab: Tab): WaitConnection => ({
    id: tab.connection?.id ?? "",
    name: nameOf(tab),
  })
  return {
    waits,
    // Distributed to hooks inside tabs
    placeOf: (tab: Tab) => ({ waits, connection: connectionOf(tab) }),
    knownOf: (tab: Tab): KnownFailures => ({
      ids: idsOf(saved.of(tab)?.known),
      mark: (workload) =>
        saved.update(tab, (current) => ({
          ...current,
          known: [...current.known, knownResourceOf(workload)],
        })),
      unmark: (workload) =>
        saved.update(tab, (current) => ({
          ...current,
          known: current.known.filter(
            (item) => knownId(item) !== workloadId(workload),
          ),
        })),
      observe: (data) => observe(connectionOf(tab).id, data),
    }),
    // The count of unseen results and watch problems shown on the tab heading
    unseenOf: (connectionId: string) => unseen.get(connectionId) ?? 0,
    warningOf: (connectionId: string) =>
      watchWarning(watching.get(connectionId)),
    watchOf: (connectionId: string) => watching.get(connectionId) ?? null,
    stopWatch: watches.stop,
    resumeWatch: watches.resume,
    // Items of the connection name menu
    watchEntries: (tab: Tab): ConnectionEntry[] => {
      const connection = connectionOf(tab)
      if (watching.has(connection.id))
        return [
          {
            id: "stop-watching",
            label: "Stop Watching",
            select: () => watches.stop(connection.id),
          },
        ]
      const namespace = tab.connection?.namespace
      return [
        {
          id: "watch",
          label: WATCH,
          select: () => watches.start(connection, null),
        },
        ...(namespace
          ? [
              {
                id: "watch-namespace",
                label: `Watch Namespace ${namespace} Only`,
                select: () => watches.start(connection, namespace),
              },
            ]
          : []),
      ]
    },
  }
}
