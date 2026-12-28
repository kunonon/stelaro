import { portOf } from "@/domain/ingress-routes"
import { list, record, text } from "@/domain/json"
import { plural } from "@/domain/plural"
import { cappedNote } from "@/domain/read-note"
import type { ResourceTable } from "@/domain/resource"
import {
  type BackendLine,
  endpointsOfPort,
  type ReadSlices,
  readyNodesOfPort,
  type Service,
  serviceEndpoints,
  servingNodesOfPort,
} from "@/domain/service-endpoints"
import { type ServicePort, servicePortLabel } from "@/domain/service-ports"
import type { StageItem, StageState } from "@/domain/stages"

// Stages shared by screens that trace settings (Trace connection, Trace URL). Service ports and the
// endpoints behind them. It only shows connections in configuration, not that traffic arrives.

// The number of unresponsive endpoints listed.
const SHOWN = 5

export interface StageResult {
  state: StageState
  text: string
  reasons: string[]
}

// The result of looking up a Service.
export type ServiceRead =
  | { state: "read"; object: unknown }
  | { state: "missing" }
  | { state: "unknown"; reason: string }

export const notChecked = (text: string): StageResult => ({
  state: "unreached",
  text,
  reasons: [],
})

// One evidence resource. Used only for core group kinds.
export const resourceItem = (
  kind: "Service" | "Pod" | "Secret",
  { namespace, name }: { namespace: string; name: string },
  { state, text, reasons }: StageResult,
): StageItem => ({
  key: `${kind} ${namespace}/${name}`,
  label: `${kind} ${namespace}/${name}`,
  target: { group: "", kind, namespace, name },
  state,
  text,
  reasons,
  since: "",
  verb: "",
})

// Whether the destination port is on the Service. Only TCP ports are considered (HTTP and pasted
// destinations are TCP).
export function servicePortResult(
  service: Service,
  wanted: number | string | null,
): StageResult & { port: ServicePort | null } {
  if (service.externalName !== null)
    return {
      state: "unknown",
      text: `Points to the external name ${service.externalName}. Trace that name to check what is behind it.`,
      reasons: [],
      port: null,
    }
  const tcp = service.ports.filter(({ protocol }) => protocol === "TCP")
  const port = portOf({ port: wanted }, tcp)
  if (port) {
    const { name, targetPort } = port
    return {
      state: "done",
      text: `TCP ${port.port}${name && ` (${name})`} goes to pod port ${targetPort}`,
      reasons: [],
      port,
    }
  }
  const other = portOf({ port: wanted }, service.ports)
  const listed = service.ports.map(
    (entry) =>
      `${entry.protocol} ${entry.port}${entry.name && ` (${entry.name})`}`,
  )
  return {
    state: "failed",
    text:
      wanted === null
        ? "No Service port is set"
        : other
          ? `Port ${wanted} of this Service is ${other.protocol}, not TCP`
          : `Port ${wanted} is not in this Service`,
    reasons: [
      listed.length === 0
        ? "This Service lists no ports."
        : `Ports of this Service: ${listed.join(", ")}`,
    ],
    port: null,
  }
}

export interface EndpointsResult extends StageResult {
  // Notes among reasons that are not per endpoint.
  notes: string[]
  // Unresponsive endpoints.
  unready: BackendLine[]
  // Names of responding Pods. Non-Pod endpoints are only counted.
  pods: string[]
  others: number
}

// Note for the count of endpoints not listed.
export const moreUnready = (unready: readonly BackendLine[]): string[] =>
  unready.length > SHOWN
    ? [`${plural(unready.length - SHOWN, "more endpoint")} not ready.`]
    : []

// Whether there is a responding endpoint. If port is null, any port (a headless Service name
// resolves for any port).
export function endpointsResult(
  service: Service,
  port: ServicePort | null,
  {
    slices,
    slicesError,
    pods,
  }: {
    slices: ReadSlices | null
    slicesError: string
    pods: ResourceTable | null
  },
): EndpointsResult {
  const none = { pods: [], others: 0, notes: [], unready: [] }
  if (slices === null)
    return {
      state: "unknown",
      text: "EndpointSlices could not be read",
      reasons: [slicesError],
      ...none,
    }
  const { backends, notes: found } = serviceEndpoints(
    { ...service, ports: port ? [port] : [] },
    slices,
    pods,
  )
  const ready = backends.filter(({ state }) => state === "Ready")
  const count = port ? endpointsOfPort(port, slices.items).ready : ready.length
  const rest = backends.filter(
    ({ state }) => state !== "Ready" && !state.startsWith("Terminating"),
  )
  // A headless name returns only Ready endpoints, so count terminating endpoints that still serve
  // only for Services with a port.
  const serving =
    port && count === 0 ? servingNodesOfPort(port, slices.items).length : 0
  const notes = [
    ...found,
    ...(serving > 0
      ? [
          `${plural(serving, "endpoint")} ${serving === 1 ? "is" : "are"} terminating but still serving. Traffic may still go there until ${serving === 1 ? "it stops" : "they stop"}.`,
        ]
      : []),
  ]
  const reasons = [
    ...notes,
    ...rest
      .slice(0, SHOWN)
      .map(({ target, addresses, state, reasons }) =>
        [
          `${target?.name || addresses[0] || "Endpoint"}: ${state}`,
          ...reasons,
        ].join(". "),
      ),
    ...moreUnready(rest),
  ]
  const what = port ? ` for port ${servicePortLabel(port)}` : ""
  if (count === 0)
    return {
      state: slices.truncated || serving > 0 ? "unknown" : "failed",
      text: slices.truncated
        ? cappedNote("EndpointSlices")
        : `No ready endpoints${what}`,
      reasons,
      ...none,
      notes,
      unready: rest,
    }
  return {
    state: "done",
    text: `${plural(count, "ready endpoint")}${what}`,
    reasons,
    notes,
    unready: rest,
    pods: ready.flatMap(({ target }) => (target ? [target.name] : [])),
    others: ready.filter(({ target }) => !target).length,
  }
}

// Items listing unresponsive Pods with reasons. Waiting may make them respond, so Not ready is kept
// separate from Broken.
export const unreadyItems = (
  { unready }: EndpointsResult,
  namespace: string,
): StageItem[] =>
  unready.slice(0, SHOWN).map(({ target, addresses, state, reasons }) => {
    const result: StageResult = {
      state:
        state === "Not ready"
          ? "waiting"
          : state === "Unknown"
            ? "unknown"
            : "failed",
      text: state === "Not ready" ? "" : state,
      reasons,
    }
    const item = resourceItem(
      "Pod",
      { namespace, name: target?.name ?? "" },
      result,
    )
    return target
      ? item
      : {
          ...item,
          key: addresses.join(),
          label: addresses.join(", "),
          target: null,
        }
  })

// A Service with internalTrafficPolicy: Local routes only to endpoints on the sending Pod's Node.
// The result when that Node has no responding endpoint. null if not applicable or undecidable.
export function localTrafficProblem(
  service: unknown,
  port: ServicePort,
  slices: ReadSlices | null,
  sender: unknown,
): StageResult | null {
  const { internalTrafficPolicy } = record(record(service).spec)
  const node = text(record(record(sender).spec).nodeName)
  if (internalTrafficPolicy !== "Local" || !slices || slices.truncated || !node)
    return null
  const nodes = readyNodesOfPort(port, slices.items)
  if (nodes.includes(node) || nodes.includes("")) return null
  const serving = servingNodesOfPort(port, slices.items)
  const ending = serving.includes(node) || serving.includes("")
  return {
    state: ending ? "unknown" : "failed",
    text: `No ready endpoint on node ${node}, and this Service sends traffic only to its own node (internalTrafficPolicy: Local)`,
    reasons: ending
      ? ["An endpoint there may be terminating but still serving."]
      : [],
  }
}

// ClusterIP addresses. Empty for headless and not-yet-assigned.
export const clusterIpsOf = (service: unknown): string[] => {
  const { clusterIP, clusterIPs } = record(record(service).spec)
  return [...new Set([text(clusterIP), ...list(clusterIPs).map(text)])].filter(
    (ip) => ip !== "" && ip !== "None",
  )
}
