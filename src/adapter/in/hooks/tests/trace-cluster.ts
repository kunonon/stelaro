import type { ResourceKind, ResourceRef } from "@/domain/resource"
import type { ClusterApi, ReadOutcome } from "@/port/cluster-api"

// A small cluster for route tracing tests. Bodies are placed by kind name (kind), and lists and
// single items are returned.

interface Item {
  kind: string
  metadata: { name: string; namespace?: string; labels?: object }
  [key: string]: unknown
}

export const item = (
  kind: string,
  // namespace/name. Only the name for kinds without a namespace.
  path: string,
  body: object = {},
  metadata: object = {},
): Item => {
  const [name, namespace] = path.split("/").reverse()
  return {
    ...body,
    kind,
    metadata: { ...metadata, name, ...(namespace ? { namespace } : {}) },
  }
}

export const sliceKind: ResourceKind = {
  group: "discovery.k8s.io",
  version: "v1",
  plural: "endpointslices",
  kind: "EndpointSlice",
  namespaced: true,
  label: "EndpointSlices",
}

// A running Pod. Not ready if ready is false.
export const runningPod = (
  path: string,
  labels: object,
  ip: string,
  { ready = true, ports = [8080] }: { ready?: boolean; ports?: number[] } = {},
) =>
  item(
    "Pod",
    path,
    {
      spec: {
        nodeName: "n1",
        containers: [
          {
            name: "app",
            ports: ports.map((containerPort) => ({
              name: `p${containerPort}`,
              containerPort,
            })),
          },
        ],
      },
      status: {
        phase: "Running",
        podIP: ip,
        conditions: [
          {
            type: "Ready",
            status: ready ? "True" : "False",
            message: ready ? "" : "containers with unready status: [app]",
          },
        ],
      },
    },
    { labels, uid: `uid-${path}` },
  )

// A Service and its EndpointSlice
export function service(
  path: string,
  spec: object,
  pods: Item[],
  slicePorts: object[] = [{ name: "", port: 8080, protocol: "TCP" }],
  hostnames = false,
) {
  const [namespace, name] = path.split("/")
  return [
    item("Service", path, { spec }),
    item(
      "EndpointSlice",
      `${namespace}/${name}-x`,
      {
        ports: slicePorts,
        endpoints: pods.map((pod) => {
          const { podIP, conditions } = pod.status as {
            podIP: string
            conditions: { status: string }[]
          }
          return {
            addresses: [podIP],
            conditions: { ready: conditions[0].status === "True" },
            nodeName: "n1",
            targetRef: {
              kind: "Pod",
              name: pod.metadata.name,
              uid: `uid-${namespace}/${pod.metadata.name}`,
            },
            ...(hostnames ? { hostname: pod.metadata.name } : {}),
          }
        }),
      },
      { labels: { "kubernetes.io/service-name": name } },
    ),
  ]
}

// Putting "kind" or "kind namespace" in deny rejects that read with 403.
// "kind *" rejects only the all-namespaces list.
export function traceCluster(items: Item[], deny: readonly string[] = []) {
  const sent: string[] = []
  const refused = (code: number, error: string) => ({
    kind: "refused" as const,
    code,
    error,
    retryable: false,
  })
  const denied = (kind: string, namespace: string | null | undefined) =>
    deny.includes(kind) || deny.includes(`${kind} ${namespace ?? "*"}`)
  const api = {
    readObjects: async (
      _id,
      kind,
      { namespace, labelSelector, fieldSelector },
    ) => {
      sent.push(`list ${kind.kind} ${namespace ?? "*"}`)
      if (denied(kind.kind, namespace))
        return refused(403, `${kind.plural} is forbidden`)
      const wanted = (labelSelector ?? "")
        .split(",")
        .filter(Boolean)
        .map((entry) => entry.split("="))
      const rows = items.filter(
        ({ kind: own, metadata, status }) =>
          own === kind.kind &&
          (!namespace || metadata.namespace === namespace) &&
          wanted.every(
            ([key, value]) =>
              (metadata.labels as Record<string, string>)?.[key] === value,
          ) &&
          (!fieldSelector ||
            fieldSelector ===
              `status.podIP=${(status as { podIP?: string })?.podIP}`),
      )
      return {
        kind: "read",
        readAt: 1,
        table: {
          columns: ["Name", "Ready", "Status"],
          truncated: false,
          rows: rows.map((object) => ({
            key: object.metadata.name,
            name: object.metadata.name,
            namespace: object.metadata.namespace ?? null,
            cells: [object.metadata.name, "1/1", "Running"],
            object,
          })),
        },
      }
    },
    readObject: async (_id: string, { kind, namespace, name }: ResourceRef) => {
      sent.push(`get ${kind.kind} ${namespace ?? "*"} ${name}`)
      if (denied(kind.kind, namespace))
        return refused(403, `${kind.plural} "${name}" is forbidden`)
      const object = items.find(
        ({ kind: own, metadata }) =>
          own === kind.kind &&
          metadata.name === name &&
          (metadata.namespace ?? null) === namespace,
      )
      return object
        ? ({ kind: "read", readAt: 1, object } as ReadOutcome<{
            object: unknown
          }>)
        : refused(404, "not found")
    },
  } as Pick<ClusterApi, "readObject" | "readObjects">
  return { api, sent }
}
