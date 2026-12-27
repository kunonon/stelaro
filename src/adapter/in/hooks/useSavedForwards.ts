import { createContext, use } from "react"
import type { PortForwards } from "@/adapter/in/hooks/usePortForwards"
import type { useSavedClusters } from "@/adapter/in/hooks/useSavedClusters"
import {
  type ForwardRequest,
  forwardHost,
  type PortForward,
  sameForward,
} from "@/domain/port-forward"
import {
  type ClusterKey,
  clusterId,
  clusterKeyOf,
  forwardId,
  type SavedForward,
} from "@/domain/saved-cluster"
import { isPasted, type Tab } from "@/domain/tabs"

// One connected cluster and the forwards saved there. Even with 2 tabs of the same cluster, they
// are merged into one.
export interface ForwardPlace {
  // Identifying key.
  id: string
  // Connection used to start saved forwards. If the selected tab is this cluster, that tab.
  connectionId: string
  // All connections to this cluster. Forwards of any of them are treated as running.
  connectionIds: readonly string[]
  // Cluster name shown in the UI.
  name: string
  forwards: readonly SavedForward[]
}

// Per-target values used by where forwards are started and listed. App distributes them.
export interface ForwardPlaces {
  places: readonly ForwardPlace[]
  // Changes the list of saved forwards.
  change: (
    connectionId: string,
    make: (forwards: SavedForward[]) => SavedForward[],
  ) => void
  nameOf: (connectionId: string) => string
  // Per-environment host name for opening in the browser. null if there is no connection.
  hostOf: (forward: PortForward) => string | null
}

export const ForwardPlacesContext = createContext<ForwardPlaces>({
  places: [],
  change: () => {},
  nameOf: (connectionId) => connectionId,
  hostOf: () => null,
})

export function forwardPlacesOf(
  tabs: readonly Tab[],
  activeId: string,
  {
    saved,
    known,
    nameOf,
  }: {
    saved: ReturnType<typeof useSavedClusters>
    // Connection targets remembered in settings.
    known: readonly ClusterKey[]
    nameOf: (connectionId: string) => string
  },
): ForwardPlaces {
  const connected = tabs.flatMap((tab) =>
    tab.connection
      ? [{ tab, id: tab.connection.id, key: clusterKeyOf(tab.connection) }]
      : [],
  )
  // Pasted kubeconfig tabs have different save locations per tab, so they are not merged.
  const placeId = ({ tab, id, key }: (typeof connected)[number]) =>
    isPasted(tab) ? `tab/${id}` : clusterId(key)
  const groups = new Map<string, typeof connected>()
  for (const entry of connected)
    groups.set(placeId(entry), [...(groups.get(placeId(entry)) ?? []), entry])
  const clusters = [...connected.map(({ key }) => key), ...known]
  const entryOf = (connectionId: string) =>
    connected.find(({ id }) => id === connectionId)
  return {
    places: [...groups].map(([id, entries]) => {
      const start = entries.find(({ tab }) => tab.id === activeId) ?? entries[0]
      return {
        id,
        connectionId: start.id,
        connectionIds: entries.map((entry) => entry.id),
        name: nameOf(start.id),
        forwards: saved.of(start.tab)?.forwards ?? [],
      }
    }),
    change: (connectionId, make) => {
      const entry = entryOf(connectionId)
      if (entry)
        saved.update(entry.tab, (current) => {
          const forwards = make(current.forwards)
          return forwards === current.forwards
            ? current
            : { ...current, forwards }
        })
    },
    nameOf,
    hostOf: (forward) => {
      const entry = entryOf(forward.connectionId)
      return entry ? forwardHost(forward, entry.key, clusters) : null
    },
  }
}

// One row of saved forwards.
export interface SavedForwardRow {
  key: string
  // Cluster name shown in the all-clusters list.
  cluster: string
  forward: SavedForward
  // If running, the local port in use (may differ from the saved port). null if not running.
  running: number | null
  starting: boolean
  error: string
  onUseFreePort?: () => void
  onStart: () => void
  onRemove: () => void
}

export interface SavedForwardsView {
  rows: SavedForwardRow[]
  onStartAll: () => void
}

// Saved forwards. If only is passed, limits to that target and starts with that connection.
export function useSavedForwards(
  portForwards: PortForwards,
  only?: { connectionId: string } & Omit<ForwardRequest, "port" | "localPort">,
): SavedForwardsView & {
  // Whether a running forward is remembered with its saved port as is.
  isSaved: (forward: PortForward) => boolean
  save: (forward: PortForward) => void
  // Running forwards. Like rows, includes those started in other tabs of the same cluster.
  active: PortForward[]
} {
  const { places, change } = use(ForwardPlacesContext)
  const shown = only
    ? places.filter(({ connectionIds }) =>
        connectionIds.includes(only.connectionId),
      )
    : places
  const rows = shown.flatMap((place) => {
    const connectionId = only?.connectionId ?? place.connectionId
    return place.forwards
      .filter(
        (forward) => !only || sameForward(forward, { ...forward, ...only }),
      )
      .map((forward): SavedForwardRow => {
        // Even with the same target and port, rows of another cluster are kept apart.
        const key = JSON.stringify(["saved", place.id, forwardId(forward)])
        const runningPorts = portForwards.forwards
          .filter(
            ({ connectionId, ...running }) =>
              place.connectionIds.includes(connectionId) &&
              sameForward(running, forward),
          )
          .map(({ localPort }) => localPort)
        return {
          key,
          cluster: place.name,
          forward,
          // If 2 or more are running to the same target, shows the one with the saved port.
          running: runningPorts.includes(forward.localPort ?? 0)
            ? forward.localPort
            : (runningPorts[0] ?? null),
          ...portForwards.attemptOf(key),
          onStart: () => void portForwards.start(key, connectionId, forward),
          onRemove: () =>
            change(connectionId, (forwards) =>
              forwards.filter(
                (other) => forwardId(other) !== forwardId(forward),
              ),
            ),
        }
      })
  })
  const here = only && [
    only.connectionId,
    ...shown.flatMap(({ connectionIds }) => connectionIds),
  ]
  return {
    rows,
    active: portForwards.forwards.filter(
      (forward) =>
        !only ||
        (here?.includes(forward.connectionId) &&
          sameForward(forward, { ...forward, ...only })),
    ),
    // Starts all of them. Reasons appear only on rows that could not start.
    onStartAll: () => {
      for (const { running, starting, onStart } of rows)
        if (running === null && !starting) onStart()
    },
    isSaved: ({ connectionId, ...forward }) =>
      places.some(
        (place) =>
          place.connectionIds.includes(connectionId) &&
          place.forwards.some(
            (saved) => forwardId(saved) === forwardId(forward),
          ),
      ),
    // If the same port of the same target exists, replaces the local port with the current one.
    save: ({ connectionId, namespace, target, port, localPort }) => {
      const next = { namespace, target, port, localPort }
      change(connectionId, (forwards) => [
        ...forwards.filter((saved) => !sameForward(saved, next)),
        next,
      ])
    },
  }
}
