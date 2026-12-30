import type { ClusterConnection } from "@/domain/cluster"

// Colors of the marks put on clusters. The UI assigns the names and actual colors.
export const CLUSTER_COLORS = [
  "teal",
  "blue",
  "violet",
  "pink",
  "slate",
] as const
export type ClusterColor = (typeof CLUSTER_COLORS)[number]

// A registered port forward.
export interface SavedForward {
  namespace: string
  // kind is "group/kind" ("apps/Deployment"; the core group is "/Service").
  target: { kind: string; name: string }
  port: number
  // The local port. null uses a free port.
  localPort: number | null
}

// A resource marked as a known failure. kind is "group/kind". For cluster-wide kinds namespace is
// an empty string.
export interface KnownResource {
  kind: string
  namespace: string
  name: string
}

// Temporary Pods the app created. Removed once confirmed gone.
export interface TemporaryPod {
  namespace: string
  name: string
  uid: string
}

// Values remembered per cluster. All per-cluster features use this one table. The key is the
// context name and the API server URL (without credentials). The fingerprint changes just by
// replacing a token, so it is not used as the key.
export interface SavedCluster {
  context: string
  server: string
  mark: { name: string; color: ClusterColor } | null
  // Namespaces whose rows were read. Newest first, up to NAMESPACES_LIMIT.
  namespaces: string[]
  forwards: SavedForward[]
  known: KnownResource[]
  temporaryPods: TemporaryPod[]
}

export type ClusterKey = Pick<SavedCluster, "context" | "server">

export const NAMESPACES_LIMIT = 20

// The string that decides whether things are the same. Used by both the tidier (tidyCluster) and
// the reader (adapter/out/settings-file.ts). If the criteria diverge, a tidied and written value is
// rejected at the next launch.
export const clusterId = ({ context, server }: ClusterKey) =>
  JSON.stringify([context, server])
export const forwardId = (forward: SavedForward) =>
  JSON.stringify([
    forward.namespace,
    forward.target.kind,
    forward.target.name,
    forward.port,
    forward.localPort,
  ])
export const knownId = ({ kind, namespace, name }: KnownResource) =>
  JSON.stringify([kind, namespace, name])
export const temporaryPodId = (pod: TemporaryPod) => pod.uid

// If there are two or more identical items, keep only the first. If nothing is removed, return the
// given array as is (so each save does not rebuild arrays and break UI memos).
export function uniqueBy<T>(items: T[], idOf: (item: T) => string): T[] {
  const ids = new Set(items.map(idOf))
  // delete returns true only the first time the ID appears.
  return ids.size === items.length
    ? items
    : items.filter((item) => ids.delete(idOf(item)))
}

// Keeps the first limit items. If not exceeded, returns the given array as is.
export function firstOf<T>(items: T[], limit: number): T[] {
  return items.length > limit ? items.slice(0, limit) : items
}

// The key for looking up a connection's values. Built only from a connection. The server of a
// cluster picker candidate (ClusterContext) is the text written in kubeconfig and may contain
// credentials, so it is not used.
export const clusterKeyOf = ({
  context,
  server,
}: ClusterConnection): ClusterKey => ({ context, server })

export const emptyCluster = ({
  context,
  server,
}: ClusterKey): SavedCluster => ({
  context,
  server,
  mark: null,
  namespaces: [],
  forwards: [],
  known: [],
  temporaryPods: [],
})

// A cluster's values. Empty values if nothing is remembered yet.
export function clusterIn(
  list: readonly SavedCluster[],
  key: ClusterKey,
): SavedCluster {
  const id = clusterId(key)
  return list.find((entry) => clusterId(entry) === id) ?? emptyCluster(key)
}

export function isEmptyCluster(cluster: SavedCluster): boolean {
  return (
    cluster.mark === null &&
    cluster.namespaces.length === 0 &&
    cluster.forwards.length === 0 &&
    cluster.known.length === 0 &&
    cluster.temporaryPods.length === 0
  )
}

// Returns the array with one cluster's value changed. Clusters whose values are all empty are
// removed. If change returns the value it received, returns the array as is (so nothing is saved
// when unchanged).
export function withCluster(
  list: SavedCluster[],
  key: ClusterKey,
  change: (current: SavedCluster) => SavedCluster,
): SavedCluster[] {
  const current = clusterIn(list, key)
  const next = change(current)
  if (next === current) return list
  if (isEmptyCluster(next)) {
    // Writing an empty value to an unremembered cluster does not change the array.
    return list.includes(current)
      ? list.filter((entry) => entry !== current)
      : list
  }
  return list.includes(current)
    ? list.map((entry) => (entry === current ? next : entry))
    : [...list, next]
}

// Adds a namespace whose rows were read to the front, newest first. If the first is already that
// name, returns the value as is (so re-reads do not reorder and rewrite settings).
export function withReadNamespaces(
  cluster: SavedCluster,
  names: readonly string[],
): SavedCluster {
  const head = cluster.namespaces.slice(0, names.length)
  if (names.every((name) => head.includes(name))) return cluster
  return {
    ...cluster,
    namespaces: firstOf(
      [...names, ...cluster.namespaces.filter((name) => !names.includes(name))],
      NAMESPACES_LIMIT,
    ),
  }
}

// Drops duplicates and old entries over the count limit. If nothing is dropped, returns the given
// value as is.
export function tidyCluster(cluster: SavedCluster): SavedCluster {
  const namespaces = firstOf(
    uniqueBy(cluster.namespaces, String),
    NAMESPACES_LIMIT,
  )
  const forwards = uniqueBy(cluster.forwards, forwardId)
  const known = uniqueBy(cluster.known, knownId)
  const temporaryPods = uniqueBy(cluster.temporaryPods, temporaryPodId)
  return namespaces === cluster.namespaces &&
    forwards === cluster.forwards &&
    known === cluster.known &&
    temporaryPods === cluster.temporaryPods
    ? cluster
    : { ...cluster, namespaces, forwards, known, temporaryPods }
}
