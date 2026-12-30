// The Ready endpoints and Nodes behind one Service port (webhooks and aggregated APIs)
import { listOf, type Send } from "@/adapter/in/hooks/held-refusals"
import {
  POD_KIND,
  type RelatedRef,
  type ResourceKind,
  type ResourceTable,
  SERVICE_KIND,
} from "@/domain/resource"
import { SERVICE_POD_FIELDS } from "@/domain/row-fields"
import {
  ENDPOINT_SLICE_FIELDS,
  endpointsOfPort,
  type ReadSlices,
  readyNodesOfPort,
  SERVICE_NAME_LABEL,
  type Service,
  type ServiceEndpoints,
  serviceEndpoints,
  serviceOf,
} from "@/domain/service-endpoints"
import { selectorQuery } from "@/domain/service-ports"
import type { ClusterApi } from "@/port/cluster-api"

export interface ServiceBackend {
  service: RelatedRef
  // missing means the Service does not exist. no-port means the Service lacks that port. unknown
  // means unreadable.
  state: "found" | "missing" | "no-port" | "unknown"
  reason: string
  // null if unreadable
  ready: number | null
  // Nodes of Ready endpoints. Empty string for unknown endpoints.
  nodes: string[]
  // Endpoint and Pod rows when withPods is passed. If only one side is readable, only that goes in.
  // null if the Service is unreadable.
  endpoints: ServiceEndpoints | null
}

export interface EndpointReads {
  // null if unreadable. The reason goes in slicesError.
  slices: ReadSlices | null
  slicesError: string
  // Pods matching the Service selector. null if not read or unreadable.
  pods: ResourceTable | null
  podsError: string
}

// Reads the Service's EndpointSlices and the Pods matching its selector
export async function readEndpoints(
  api: Pick<ClusterApi, "readObjects">,
  send: Send,
  connectionId: string,
  { kind, error }: { kind: ResourceKind | null; error: string },
  {
    namespace,
    name,
    selector,
  }: Pick<Service, "namespace" | "name" | "selector">,
  { withPods }: { withPods: boolean },
): Promise<EndpointReads> {
  const query = selectorQuery(selector)
  const readSlices = () =>
    kind &&
    send(listOf(kind, namespace), () =>
      api.readObjects(connectionId, kind, {
        namespace,
        labelSelector: `${SERVICE_NAME_LABEL}=${name}`,
        fields: ENDPOINT_SLICE_FIELDS,
      }),
    )
  const readPods = () =>
    withPods && query !== ""
      ? send(listOf(POD_KIND, namespace), () =>
          api.readObjects(connectionId, POD_KIND, {
            namespace,
            labelSelector: query,
            fields: SERVICE_POD_FIELDS,
          }),
        )
      : null
  const [slices, pods] = await Promise.all([readSlices(), readPods()])
  return {
    slices:
      slices?.kind === "read"
        ? {
            items: slices.table.rows.map((row) => row.object),
            truncated: slices.table.truncated,
          }
        : null,
    slicesError: slices
      ? slices.kind === "refused"
        ? slices.error
        : ""
      : error,
    pods: pods?.kind === "read" ? pods.table : null,
    podsError: pods?.kind === "refused" ? pods.error : "",
  }
}

export async function readServiceBackend(
  api: Pick<ClusterApi, "readObject" | "readObjects">,
  send: Send,
  connectionId: string,
  sliceKind: { kind: ResourceKind | null; error: string },
  ref: { namespace: string; name: string; port: number },
  { withPods = false }: { withPods?: boolean } = {},
): Promise<ServiceBackend> {
  const { namespace, name } = ref
  const backend: ServiceBackend = {
    service: { group: "", kind: "Service", namespace, name },
    state: "unknown",
    reason: "",
    ready: null,
    nodes: [],
    endpoints: null,
  }
  const service = await send(`get Service ${namespace} ${name}`, () =>
    api.readObject(connectionId, { kind: SERVICE_KIND, namespace, name }),
  )
  if (service.kind === "refused")
    return service.code === 404
      ? { ...backend, state: "missing", ready: 0 }
      : { ...backend, reason: service.error }
  const parsed = serviceOf(service.object)
  // When what is behind does not appear in EndpointSlices or cannot be matched to the port, it
  // cannot be said there is no endpoint
  if (parsed.externalName !== null)
    return {
      ...backend,
      state: "found",
      reason: `the Service points to the external name ${parsed.externalName}, so what is behind it can't be checked`,
    }
  if (parsed.ports.length === 0)
    return {
      ...backend,
      state: "found",
      reason: `the Service lists no ports, so port ${ref.port} can't be matched to its endpoints`,
    }
  const port = parsed.ports.find((entry) => entry.port === ref.port)
  if (!port) return { ...backend, state: "no-port", ready: 0 }
  const { slices, slicesError, pods, podsError } = await readEndpoints(
    api,
    send,
    connectionId,
    sliceKind,
    parsed,
    { withPods },
  )
  const ready = slices ? endpointsOfPort(port, slices.items).ready : null
  return {
    ...backend,
    state: "found",
    reason: [slicesError, podsError].filter((error) => error !== "").join("; "),
    // 0 in a cut-off list cannot be said to mean none
    ready: ready === 0 && slices?.truncated ? null : ready,
    nodes: slices ? readyNodesOfPort(port, slices.items) : [],
    endpoints: withPods
      ? serviceEndpoints(
          parsed,
          // Even if EndpointSlices are unreadable, show the Pods matching the selector
          slices,
          pods,
        )
      : null,
  }
}
