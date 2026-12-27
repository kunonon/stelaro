import { isRecord, list, record, text, texts } from "@/domain/json"
import { cappedNote } from "@/domain/read-note"
import type { RelatedRef, ResourceTable } from "@/domain/resource"
import {
  labelsOf,
  type PodPort,
  podPortFor,
  podPortsOf,
  type ServicePort,
  selectorQuery,
  servicePortLabel,
  servicePortsOf,
} from "@/domain/service-ports"

// Matches EndpointSlices (discovery.k8s.io/v1) and Pods against Service ports. The ready condition
// is true even for Pods whose named targetPort could not be resolved (unresolved ports are just
// absent from the EndpointSlice ports). Never look at ready alone; always together with ports. It
// only shows whether something is an endpoint, not that traffic arrives.

export const ENDPOINT_SLICE = {
  group: "discovery.k8s.io",
  kind: "EndpointSlice",
}
// The label saying which Service an EndpointSlice belongs to.
export const SERVICE_NAME_LABEL = "kubernetes.io/service-name"

export const ENDPOINT_SLICE_FIELDS: readonly string[] = [
  "metadata/labels",
  "ports/name",
  "ports/port",
  "ports/protocol",
  "endpoints/addresses",
  "endpoints/conditions",
  "endpoints/targetRef",
  "endpoints/nodeName",
  "endpoints/hostname",
]

export interface Service {
  name: string
  namespace: string
  selector: Record<string, string>
  ports: ServicePort[]
  // The ExternalName target. null for other types.
  externalName: string | null
  // The setting that lists unready Pods as ready too.
  publishesNotReady: boolean
}

export function serviceOf(object: unknown): Service {
  const metadata = record(record(object).metadata)
  const spec = record(record(object).spec)
  return {
    name: text(metadata.name),
    namespace: text(metadata.namespace),
    selector: labelsOf(spec.selector),
    ports: servicePortsOf(spec),
    externalName: spec.type === "ExternalName" ? text(spec.externalName) : null,
    publishesNotReady: spec.publishNotReadyAddresses === true,
  }
}

interface SlicePort {
  name: string
  protocol: string
  // null when the number is not limited.
  port: number | null
}

// One endpoint in one EndpointSlice.
interface Entry {
  key: string
  addresses: string[]
  target: Record<string, unknown> | null
  ports: SlicePort[]
  ready: boolean
  serving: boolean
  terminating: boolean
  // The Node it is on. Empty if not written.
  node: string
  // The per-Pod DNS name (db-0 of a headless Service). Empty if none.
  hostname: string
}

// All endpoints. The same endpoint appears in several EndpointSlices (IPv4 and IPv6, during
// updates), so group per endpoint. hostNetwork Pods on one Node share an IP, so the key is uid, and
// only endpoints without a target are grouped by IP.
function entriesOf(slices: readonly unknown[]): Map<string, Entry[]> {
  const found = new Map<string, Entry[]>()
  for (const slice of slices) {
    const ports = list(record(slice).ports)
      .filter(isRecord)
      .map((entry) => ({
        name: text(entry.name),
        protocol: text(entry.protocol) || "TCP",
        port: typeof entry.port === "number" ? entry.port : null,
      }))
    for (const endpoint of list(record(slice).endpoints).filter(isRecord)) {
      const addresses = texts(endpoint.addresses)
      const target = isRecord(endpoint.targetRef) ? endpoint.targetRef : null
      const conditions = record(endpoint.conditions)
      const key = text(target?.uid) || `ip ${addresses[0] ?? ""}`
      const entry: Entry = {
        key,
        addresses,
        target,
        ports,
        // Unwritten conditions follow the API definition: ready and serving true, terminating
        // false.
        ready: conditions.ready !== false,
        serving: conditions.serving !== false,
        terminating: conditions.terminating === true,
        node: text(endpoint.nodeName),
        hostname: text(endpoint.hostname),
      }
      found.set(key, [...(found.get(key) ?? []), entry])
    }
  }
  // Entries left in old EndpointSlices during an update are not used if a non-terminating one
  // exists.
  for (const [key, entries] of found) {
    const current = entries.filter(({ terminating }) => !terminating)
    if (current.length > 0) found.set(key, current)
  }
  return found
}

const portIn = ({ ports }: Entry, { name, protocol }: ServicePort) =>
  ports.find((port) => port.name === name && port.protocol === protocol)

// The number of endpoints for one Service port. Endpoints that did not resolve the port are not
// counted. total excludes terminating ones, and ready is the count within it.
export function endpointsOfPort(
  port: ServicePort,
  slices: readonly unknown[],
): { ready: number; total: number; terminating: number } {
  const counts = { ready: 0, total: 0, terminating: 0 }
  for (const entries of entriesOf(slices).values()) {
    const resolved = entries.filter((entry) => portIn(entry, port))
    if (resolved.length === 0) continue
    if (resolved[0].terminating) counts.terminating += 1
    else {
      counts.total += 1
      if (resolved.some(({ ready }) => ready)) counts.ready += 1
    }
  }
  return counts
}

// The endpoint address and number for one Service port.
export interface EndpointAddress {
  address: string
  port: number
  // Empty for endpoints that are not Pods.
  name: string
  uid: string
  ready: boolean
}

// Addresses receiving on that port, excluding terminating ones. If a Pod has both IPv4 and IPv6,
// returns both.
export const addressesOfPort = (
  port: ServicePort,
  slices: readonly unknown[],
): EndpointAddress[] =>
  [...entriesOf(slices).values()].flat().flatMap((entry) => {
    const at = portIn(entry, port)?.port
    const [address] = entry.addresses
    if (!at || !address || entry.terminating) return []
    const isPod = entry.target?.kind === "Pod"
    return [
      {
        address,
        port: at,
        name: isPod ? text(entry.target?.name) : "",
        uid: isPod ? text(entry.target?.uid) : "",
        ready: entry.ready,
      },
    ]
  })

// Returns the Node of each endpoint Ready on that port, one per endpoint. Endpoints with unknown
// Node are an empty string.
export function readyNodesOfPort(
  port: ServicePort,
  slices: readonly unknown[],
): string[] {
  const nodes: string[] = []
  for (const entries of entriesOf(slices).values()) {
    const ready = entries.find(
      (entry) => entry.ready && !entry.terminating && portIn(entry, port),
    )
    if (ready) nodes.push(ready.node)
  }
  return nodes
}

// Returns the Node of each endpoint still serving on that port while terminating, one per endpoint.
// While there are no Ready endpoints, kube-proxy may send here.
export const servingNodesOfPort = (
  port: ServicePort,
  slices: readonly unknown[],
): string[] =>
  [...entriesOf(slices).values()].flatMap((entries) => {
    const serving = entries.find(
      (entry) => entry.serving && entry.terminating && portIn(entry, port),
    )
    return serving ? [serving.node] : []
  })

// The endpoint matching a per-Pod DNS name (db-0, or the IP joined with -). null if none. Names of
// unready endpoints are not published, so ready is returned too.
export function endpointNamed(
  hostname: string,
  slices: readonly unknown[],
): { pod: string; ready: boolean } | null {
  const wanted = hostname.toLowerCase()
  const found = [...entriesOf(slices).values()]
    .flat()
    .filter(
      (entry) =>
        !entry.terminating &&
        (entry.hostname
          ? entry.hostname === wanted
          : entry.addresses.some(
              (address) => address.replace(/[.:]/g, "-") === wanted,
            )),
    )
  if (found.length === 0) return null
  const { target } = found[0]
  return {
    pod: target?.kind === "Pod" ? text(target.name) : "",
    ready: found.some(({ ready }) => ready),
  }
}

export type EndpointState =
  | "Ready"
  | "Not ready"
  | "No matching port"
  | "Terminating"
  | "Terminating, still serving"
  | "Not an endpoint"
  | "Unknown"

export interface PortLine {
  key: string
  port: ServicePort
  // "2 of 3", "3 of 3, 3 terminating". "—" when uncountable.
  ready: string
  // No container declares the numeric targetPort. Declaration is not required, so not necessarily
  // an error.
  undeclared: boolean
}

export interface BackendLine {
  key: string
  // What to open. null for endpoints that are not Pods.
  target: RelatedRef | null
  // The Pod's STATUS and READY. Empty if the Pod was not read.
  podStatus: string
  state: EndpointState
  addresses: string[]
  // Established facts. Lists all that apply.
  reasons: string[]
}

export interface ServiceEndpoints {
  ports: PortLine[]
  backends: BackendLine[]
  notes: string[]
  // The gist shown in the heading while collapsed.
  summary: string
  // The gist when some port has no ready endpoint. Empty if none.
  problem: string
}

export interface ReadSlices {
  items: readonly unknown[]
  truncated: boolean
}

// Pods matching the Service selector.
interface ServicePod {
  uid: string
  name: string
  status: string
  object: unknown
  ports: PodPort[]
  finished: boolean
  terminating: boolean
}

function podsOf(table: ResourceTable): ServicePod[] {
  const at = ["Status", "Ready"].map((name) => table.columns.indexOf(name))
  return table.rows.map(({ name, cells, object }) => {
    const metadata = record(record(object).metadata)
    const phase = text(record(record(object).status).phase)
    return {
      uid: text(metadata.uid),
      name,
      status: at
        .map((index) => cells[index] ?? "")
        .filter((cell) => cell !== "")
        .join(" "),
      object,
      ports: podPortsOf(object),
      finished: phase === "Succeeded" || phase === "Failed",
      terminating: text(metadata.deletionTimestamp) !== "",
    }
  })
}

// The message of the Pod's Ready condition. Empty if Ready or no reason is written.
function notReadyMessage(object: unknown): string {
  const condition = list(record(record(object).status).conditions)
    .map(record)
    .find(({ type }) => type === "Ready")
  return condition && condition.status !== "True" ? text(condition.message) : ""
}

const hasIp = (object: unknown): boolean => {
  const status = record(record(object).status)
  return text(status.podIP) !== "" || list(status.podIPs).length > 0
}

const addressText = (address: string, ports: (number | null)[]): string => {
  const numbers = [...new Set(ports)].filter((port) => port !== null)
  if (numbers.length === 0) return address
  return `${address.includes(":") ? `[${address}]` : address}:${numbers.join(",")}`
}

const RANK = (line: BackendLine & { missing: boolean }) =>
  line.state !== "Ready" ? 0 : line.missing ? 1 : 2

// slices and pods are null when not read (unreadable or not sent).
export function serviceEndpoints(
  service: Service,
  slices: ReadSlices | null,
  pods: ResourceTable | null,
): ServiceEndpoints {
  const { selector, ports, namespace } = service
  const selected = pods && podsOf(pods)
  const byUid = new Map((selected ?? []).map((pod) => [pod.uid, pod]))
  const live = (selected ?? []).filter(({ finished }) => !finished)
  const entries = entriesOf(slices?.items ?? [])
  const hasSelector = Object.keys(selector).length > 0
  // Whether unlisted endpoints can be said to be "none".
  const slicesWhole = slices !== null && !slices.truncated
  const podsWhole = !hasSelector || (pods !== null && !pods.truncated)

  const lineOf = (key: string, found: Entry[], pod: ServicePod | undefined) => {
    const target = found[0]?.target ?? null
    const missing = ports.filter(
      (port) => !found.some((entry) => portIn(entry, port)),
    )
    const [first] = found
    const state: EndpointState = !first
      ? slicesWhole
        ? "Not an endpoint"
        : "Unknown"
      : first.terminating
        ? found.some(({ serving }) => serving)
          ? "Terminating, still serving"
          : "Terminating"
        : // For a headless Service without ports, it is normal to have no port to resolve.
          ports.length > 0 && missing.length === ports.length
          ? slicesWhole
            ? "No matching port"
            : "Unknown"
          : found.some(({ ready }) => ready)
            ? "Ready"
            : "Not ready"
    const portReasons = missing.flatMap((port) =>
      pod && podPortFor(port, pod.ports) === null
        ? [`No container port named ${port.targetPort} (${port.protocol})`]
        : first
          ? [
              `Service port ${servicePortLabel(port)} is not in the EndpointSlice`,
            ]
          : [],
    )
    const name = pod?.name ?? (target?.kind === "Pod" ? text(target.name) : "")
    return {
      key,
      // No uid. The uid-mismatch notice is text for owner references and event objects
      // (RelatedRef).
      target: name === "" ? null : { group: "", kind: "Pod", namespace, name },
      podStatus: pod?.status ?? "",
      state,
      addresses: [
        ...new Set(
          found.flatMap((entry) =>
            entry.addresses.map((address) =>
              addressText(
                address,
                ports.map((port) => portIn(entry, port)?.port ?? null),
              ),
            ),
          ),
        ),
      ],
      reasons: [
        ...new Set([
          ...(pod ? [notReadyMessage(pod.object)] : []),
          ...(pod && !hasIp(pod.object) ? ["No pod IP yet"] : []),
          ...(!first && slicesWhole ? ["Not in any EndpointSlice"] : []),
          ...portReasons,
        ]),
      ].filter((reason) => reason !== ""),
      missing: missing.length > 0,
    }
  }
  const lines = [
    ...[...entries].map(([key, found]) => lineOf(key, found, byUid.get(key))),
    ...live
      .filter(({ uid }) => !entries.has(uid))
      .map((pod) => lineOf(pod.uid, [], pod)),
  ]
  // The count combining endpoints and Pods. Terminating ones are separate.
  const unlisted = live.filter(({ uid }) => !entries.has(uid))
  const ending =
    [...entries.values()].filter(([entry]) => entry.terminating).length +
    unlisted.filter(({ terminating }) => terminating).length
  const total = lines.length - ending
  const counted = ports.map((port) => ({
    port,
    ready: endpointsOfPort(port, slices?.items ?? []).ready,
  }))
  const portLines = counted.map(({ port, ready }): PortLine => {
    const { targetPort, protocol } = port
    return {
      key: `${port.port}/${protocol}`,
      port,
      ready: !slicesWhole
        ? "—"
        : `${podsWhole ? `${ready} of ${total}` : ready}${ending > 0 ? `, ${ending} terminating` : ""}`,
      undeclared:
        typeof targetPort === "number" &&
        hasSelector &&
        podsWhole &&
        live.length > 0 &&
        !live.some((pod) =>
          pod.ports.some(
            (entry) => entry.port === targetPort && entry.protocol === protocol,
          ),
        ),
    }
  })

  const query = selectorQuery(selector)
  const notes = [
    ...(service.publishesNotReady
      ? ["Not ready pods are published as ready (publishNotReadyAddresses)"]
      : []),
    ...(hasSelector ? [] : ["This service has no selector"]),
    ...(slicesWhole && slices.items.length === 0
      ? ["No EndpointSlices found for this service"]
      : []),
    ...(hasSelector && podsWhole && live.length === 0
      ? [
          byUid.size > 0
            ? `Only finished pods match ${query}`
            : `No pods match ${query}`,
        ]
      : []),
    ...(slices?.truncated ? [cappedNote("EndpointSlices")] : []),
    ...(pods?.truncated ? [cappedNote("pods")] : []),
  ]
  const readyLines = lines.filter(({ state }) => state === "Ready").length
  const empty = slicesWhole ? counted.filter(({ ready }) => ready === 0) : []
  return {
    ports: portLines,
    backends: lines
      .sort(
        (a, b) =>
          RANK(a) - RANK(b) ||
          (a.target?.name ?? "").localeCompare(b.target?.name ?? ""),
      )
      .map(({ missing: _, ...line }) => line),
    notes,
    summary: slicesWhole ? `${readyLines} ready` : "",
    problem:
      empty.length === 0
        ? ""
        : empty.length === ports.length
          ? "No ready endpoints"
          : `No ready endpoints for port ${empty.map(({ port }) => servicePortLabel(port)).join(", ")}`,
  }
}
