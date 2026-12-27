import {
  type ClusterMapData,
  type ClusterMapModel,
  type MapObject,
  type MapSelection,
  WORKLOAD_KINDS,
} from "@/domain/cluster-map"
import { mainOwner, topOwner } from "@/domain/owners"
import type { ResourceKind } from "@/domain/resource"

// What was asked to be shown where it is visible on the map. A different object is made for each
// request (the same thing is shown again).
export interface MapTarget {
  group: string
  kind: string
  // Empty if unknown. A Pod is not decided by name alone, so it must be passed.
  uid: string
  namespace: string
  name: string
}

// How the target appears on the map. select selects it. mark highlights the row without selecting,
// because the workload tied to it is not narrowed to one.
export type Located =
  | { type: "select"; selection: MapSelection }
  | { type: "mark"; rows: string[]; workloads: number }

const GROUPS: Record<string, string> = {
  Pod: "",
  Service: "",
  Ingress: "networking.k8s.io",
  Application: "argoproj.io",
  Job: "batch",
  CronJob: "batch",
}

// Whether details offers "Show on map" for the kind. Not for CRDs with the same kind name.
export const onMap = ({ group, kind }: ResourceKind): boolean =>
  group ===
  (GROUPS[kind] ?? (WORKLOAD_KINDS.includes(kind) ? "apps" : undefined))

// Reads the target as a selection or row of the current map. Null if it is not on the map.
// ReplicaSets, and Jobs of CronJobs, become the owner's row.
export function locate(
  data: ClusterMapData,
  model: ClusterMapModel,
  target: MapTarget,
): Located | null {
  const namespace = model.namespaces.find(
    ({ name }) => name === target.namespace,
  )
  const select = (selection: MapSelection): Located => ({
    type: "select",
    selection,
  })
  const workloads = namespace?.workloads ?? []
  const marked = (rows: string[], count: number): Located | null =>
    rows.length > 0 ? { type: "mark", rows, workloads: count } : null
  const loose = (namespace?.loose ?? [])
    .filter(({ kind, name }) => kind === target.kind && name === target.name)
    .map(({ key }) => `loose/${key}`)

  switch (target.kind) {
    case "Pod":
      return workloads.some(({ pods }) =>
        pods.some(({ uid }) => uid === target.uid),
      )
        ? select({ type: "pod", uid: target.uid })
        : null
    case "Application": {
      const found = model.argoCd?.applications.find(
        ({ namespace, name }) =>
          namespace === target.namespace && name === target.name,
      )
      return found ? select({ type: "application", key: found.key }) : null
    }
    case "NetworkPolicy":
      return (
        marked(loose, 0) ??
        (namespace?.policies.includes(target.name)
          ? select({ type: "namespace", name: namespace.name })
          : null)
      )
    case "Service":
    case "Ingress":
    case "HTTPRoute":
    case "GRPCRoute": {
      const same = (item: { namespace: string; name: string }) =>
        item.namespace === target.namespace && item.name === target.name
      // A Route can also send to a Service in another namespace. Route rows can be collapsed, so it
      // is shown with the Service row.
      const found = model.namespaces
        .flatMap((entry) => entry.workloads)
        .flatMap(({ key, services }) => {
          const rows = services
            .filter((service) =>
              target.kind === "Service"
                ? same(service)
                : target.kind === "Ingress"
                  ? service.ingresses.some(same)
                  : service.routes.some(
                      (route) => route.kind === target.kind && same(route),
                    ),
            )
            .map((service) => `${key}/${service.key}`)
          return rows.length > 0 ? [{ key, rows }] : []
        })
      return found.length === 1
        ? select({ type: "workload", key: found[0].key })
        : marked([...found.flatMap(({ rows }) => rows), ...loose], found.length)
    }
  }

  const objects = new Map(
    data.workloads.map((object) => [object.metadata.uid, object]),
  )
  const object = data.workloads.find(
    ({ kind, metadata }) =>
      kind === target.kind &&
      metadata.namespace === target.namespace &&
      metadata.name === target.name,
  )
  const ownerOf = ({ metadata }: MapObject) =>
    objects.get(mainOwner(metadata.ownerReferences)?.uid ?? "") ?? null
  const top = object && topOwner(object, ownerOf)
  const row = workloads.find((workload) =>
    top
      ? workload.key === top.metadata.uid
      : // Even if the object could not be read, there may be a row built from the Pod's owner.
        workload.kind === target.kind &&
        workload.group === target.group &&
        workload.name === target.name,
  )
  return row ? select({ type: "workload", key: row.key }) : null
}

const PLURALS: Record<string, string> = {
  Ingress: "Ingresses",
  NetworkPolicy: "NetworkPolicies",
}

// Why it is not on the map. If something is known to be unreadable or not fully read, it is not
// said to be gone.
export function absentReason(
  { failed, truncated, workloads }: ClusterMapData,
  { kind, namespace, name }: MapTarget,
): string {
  // The only case where there is no row despite being readable is a ReplicaSet that buildClusterMap
  // does not turn into a row.
  if (
    kind === "ReplicaSet" &&
    workloads.some(
      (object) =>
        object.kind === kind &&
        object.metadata.namespace === namespace &&
        object.metadata.name === name,
    )
  )
    return "The map does not show ReplicaSets scaled to 0 whose owner it does not read."
  // When whether Argo CD exists at all could not be checked, Argo CD or API groups is among the
  // failures.
  const kinds =
    kind === "Application" ? [kind, "Argo CD", "API groups"] : [kind]
  const failure = failed.find((entry) => kinds.includes(entry.kind))
  const what = PLURALS[kind] ?? `${kind}s`
  if (failure && !failure.partial)
    return `${what} could not be read: ${failure.reason}`
  if (failure || truncated.includes(kind))
    return `Not all ${what} could be read.`
  return "It may have been deleted, or created after the map was read."
}
