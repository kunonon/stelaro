import { coversHost } from "@/domain/certificate"
import { list, record, text, texts } from "@/domain/json"
import { cappedNote } from "@/domain/read-note"
import {
  endpointsOfPort,
  type ReadSlices,
  SERVICE_NAME_LABEL,
  serviceOf,
} from "@/domain/service-endpoints"
import type { ServicePort } from "@/domain/service-ports"

// Ingress (networking.k8s.io/v1) routes and the state of their targets.

export interface IngressBackend {
  // Name of the target Service. Empty if not a Service.
  service: string
  // A number or the name of a Service port. Null if none.
  port: number | string | null
  // Name of a non-Service target (StorageBucket static-assets). Empty if none.
  resource: string
}

export interface IngressRoute {
  key: string
  // default is the row for requests that match no rule.
  kind: "path" | "default"
  host: string
  path: string
  pathType: string
  // Null if no target is written in the rule.
  backend: IngressBackend | null
  // The base of a URL to send to this route. Null for rows that cannot be narrowed to one URL, such
  // as wildcards.
  target: { scheme: "http" | "https"; host: string; path: string } | null
}

const backendOf = (value: unknown): IngressBackend | null => {
  const { service, resource } = record(value)
  const name = text(record(service).name)
  const { number, name: portName } = record(record(service).port)
  const other = record(resource)
  if (name === "" && text(other.name) === "") return null
  return {
    service: name,
    port: typeof number === "number" ? number : text(portName) || null,
    resource: name === "" ? `${text(other.kind)} ${text(other.name)}` : "",
  }
}

// A path written as a regular expression (a controller-specific extension). It cannot be used as a
// URL as is.
const PATTERN = /[\\^$*()[\]{}|+?]/

export function ingressRoutes(ingress: unknown): IngressRoute[] {
  const spec = record(record(ingress).spec)
  const tls = list(spec.tls).map((entry) => texts(record(entry).hosts))
  const secure = (host: string) => tls.some((names) => coversHost(names, host))
  const fallback = backendOf(spec.defaultBackend)
  const routes = list(spec.rules)
    .map(record)
    .flatMap((rule, at): IngressRoute[] => {
      const host = text(rule.host)
      const paths = list(record(rule.http).paths).map(record)
      const row = (
        index: number,
        path: string,
        pathType: string,
        backend: IngressBackend | null,
      ): IngressRoute => ({
        key: `${at}/${index}`,
        kind: "path",
        host: host || "*",
        path,
        pathType,
        backend,
        target:
          host === "" || host.startsWith("*") || PATTERN.test(path)
            ? null
            : {
                scheme: secure(host) ? "https" : "http",
                host,
                path: path || "/",
              },
      })
      // A rule without http sends every request for that host to the default backend.
      return paths.length === 0
        ? [row(0, "", "", fallback)]
        : paths.map((entry, index) =>
            row(
              index,
              text(entry.path),
              text(entry.pathType),
              backendOf(entry.backend),
            ),
          )
    })
  return fallback
    ? [
        ...routes,
        {
          key: "default",
          kind: "default",
          host: "",
          path: "",
          pathType: "",
          backend: fallback,
          target: null,
        },
      ]
    : routes
}

// Names of the Services to read. The order is fixed, and it is also used as the key that decides
// whether to re-read.
export const backendServices = (routes: readonly IngressRoute[]): string[] =>
  [
    ...new Set(
      routes.flatMap(({ backend }) =>
        backend?.service ? [backend.service] : [],
      ),
    ),
  ].sort()

export type BackendRead =
  | { kind: "read"; service: unknown }
  | { kind: "missing" }
  | { kind: "unread"; reason: string }

export interface BackendReads {
  services: Map<string, BackendRead>
  // The EndpointSlice list. If unreadable, the reason.
  slices: ReadSlices | { reason: string }
}

export interface RouteStatus {
  text: string
  problem: boolean
  // The reason it could not be decided (an API server sentence, for example).
  reason?: string
}

// The Service port matching the target port. undefined if none.
export const portOf = (
  { port: wanted }: Pick<IngressBackend, "port">,
  ports: readonly ServicePort[],
): ServicePort | undefined =>
  ports.find(({ name, port }) =>
    typeof wanted === "number" ? port === wanted : name === wanted,
  )

// The sentence saying the target port is not in the Service. Empty if it is. The map uses the same
// check.
export const missingPort = (
  backend: Pick<IngressBackend, "port">,
  ports: readonly ServicePort[],
): string =>
  portOf(backend, ports)
    ? ""
    : backend.port === null
      ? "No Service port is set"
      : `Port ${backend.port} is not in this Service`

const CHECKING: RouteStatus = { text: "Checking…", problem: false }
const unknown = (reason: string): RouteStatus => ({
  text: "Cannot be determined",
  problem: false,
  reason,
})
const broken = (text: string): RouteStatus => ({ text, problem: true })

// The number of ready endpoints shown on a route row, or the target problem. Non-Service targets
// are not examined, so null.
export function routeStatus(
  backend: IngressBackend | null,
  reads: BackendReads | null,
): RouteStatus | null {
  if (backend === null) return broken("No backend")
  if (backend.service === "") return null
  if (reads === null) return CHECKING
  const found = reads.services.get(backend.service)
  // The target changed after it was read. The next read will show it.
  if (!found) return CHECKING
  if (found.kind === "missing") return broken("Service not found")
  if (found.kind === "unread") return unknown(found.reason)
  const service = serviceOf(found.service)
  if (service.externalName !== null)
    return {
      text: `External name: ${service.externalName}`,
      problem: false,
    }
  const port = portOf(backend, service.ports)
  if (!port) return broken(missingPort(backend, service.ports))
  if ("reason" in reads.slices) return unknown(reads.slices.reason)
  // From what was read alone, neither the number of endpoints nor their absence can be stated.
  if (reads.slices.truncated) return unknown(cappedNote("EndpointSlices"))
  const { ready, total } = endpointsOfPort(
    port,
    reads.slices.items.filter(
      (slice) =>
        record(record(record(slice).metadata).labels)[SERVICE_NAME_LABEL] ===
        backend.service,
    ),
  )
  return ready === 0
    ? broken("0 ready endpoints")
    : { text: `${ready} of ${total}`, problem: false }
}

// One entry of Ingress spec.tls. hosts are the names the certificate in this Secret should cover.
export interface IngressCertificate {
  // Name of the Secret. Empty if not written (the controller decides which certificate to use).
  secret: string
  hosts: string[]
}

export function ingressCertificates(ingress: unknown): IngressCertificate[] {
  const spec = record(record(ingress).spec)
  const ruled = list(spec.rules)
    .map((rule) => text(record(rule).host))
    .filter((host) => host !== "")
  return list(spec.tls).map((entry) => {
    const { secretName, hosts } = record(entry)
    const names = texts(hosts)
    return {
      secret: text(secretName),
      hosts: [
        ...new Set([
          ...names,
          // Without hosts, this certificate may be used for the host of any rule.
          ...ruled.filter(
            (host) => names.length === 0 || coversHost(names, host),
          ),
        ]),
      ],
    }
  })
}
