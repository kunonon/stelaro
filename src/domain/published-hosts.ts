import {
  attachableListeners,
  type FindParent,
  GATEWAY_KIND,
  HTTP_ROUTE_KIND,
  hostsOf,
  isMeshRoute,
  openablePath,
  type ParentRef,
  parentFinder,
  parentLabel,
  pathsOf,
  routeOf,
  routeProblems,
} from "@/domain/gateway-api"
import { ingressRoutes } from "@/domain/ingress-routes"
import { list, record, text } from "@/domain/json"
import {
  INGRESS_KIND,
  type RelatedRef,
  type ResourceKind,
  SERVICE_KIND,
} from "@/domain/resource"
import {
  type ServicePort,
  servicePortsOf,
  servicePortsText,
} from "@/domain/service-ports"
import { gatewayHostRank } from "@/domain/url-route"

// The list of hosts exposed outside the cluster (Published Hosts). Ingress hosts, HTTPRoute
// hostnames and LoadBalancer Service addresses, one row per pair of resource and host.

const LOAD_BALANCER = "status/loadBalancer/ingress"
export const INGRESS_FIELDS = [
  "metadata/name",
  "metadata/namespace",
  "metadata/annotations/kubernetes.io~1ingress.class",
  "spec",
  LOAD_BALANCER,
]
export const SERVICE_FIELDS = [
  "metadata/name",
  "metadata/namespace",
  "spec/type",
  "spec/ports",
  "spec/loadBalancerClass",
  LOAD_BALANCER,
]
export const ROUTE_FIELDS = [
  "metadata/name",
  "metadata/namespace",
  "metadata/generation",
  "spec/hostnames",
  "spec/parentRefs",
  "spec/rules/matches/path",
  "status/parents",
]
export const GATEWAY_FIELDS = [
  "metadata/name",
  "metadata/namespace",
  "spec/listeners/name",
  "spec/listeners/port",
  "spec/listeners/protocol",
  "spec/listeners/hostname",
  "spec/listeners/allowedRoutes/namespaces/from",
  "spec/listeners/allowedRoutes/kinds",
  "status/addresses",
]
export const LISTENER_SET_FIELDS = [
  "metadata/name",
  "metadata/namespace",
  "spec/parentRef",
  "spec/listeners/name",
  "spec/listeners/port",
  "spec/listeners/protocol",
  "spec/listeners/hostname",
  "spec/listeners/allowedRoutes/namespaces/from",
  "spec/listeners/allowedRoutes/kinds",
]

export interface PublishedHost {
  key: string
  // * accepts any host. If the host cannot be decided (known false), a short sentence saying why.
  host: string
  known: boolean
  // Accepted paths. For LoadBalancer, the exposed ports.
  paths: string[]
  source: RelatedRef & { namespace: string }
  // The class for Ingress and Service, the parent Gateway for HTTPRoute. Empty if none.
  via: string
  // Assigned addresses. A short sentence if none yet or unread.
  addresses: string[]
  // The URL opened in the browser. Null if not decidable to one.
  url: string | null
  // The text to copy. The host when the URL cannot be decided. Null if the host cannot be either.
  copy: string | null
  // Such as not being accepted.
  problems: string[]
  // Other resources with a route with both the same host and path.
  same: string[]
}

type Draft = Omit<PublishedHost, "key" | "same">

export interface PublishedReads {
  ingresses: readonly unknown[]
  routes: readonly unknown[]
  gateways: readonly unknown[]
  listenerSets: readonly unknown[]
  services: readonly unknown[]
  // Whether that kind in that namespace has not been fully read.
  unread: (kind: string, namespace: string) => boolean
}

export const ANY_HOST = "Any host"
const NO_ADDRESS = "Not assigned"
const NOT_READ = "Not read"

const nameOf = (object: unknown) => text(record(record(object).metadata).name)
const namespaceOf = (object: unknown) =>
  text(record(record(object).metadata).namespace)

const sourceOf = (
  { group, kind }: ResourceKind,
  object: unknown,
): PublishedHost["source"] => ({
  group,
  kind,
  namespace: namespaceOf(object),
  name: nameOf(object),
})

export const sourceLabel = ({
  kind,
  namespace,
  name,
}: PublishedHost["source"]) => `${kind} ${namespace}/${name}`

const balancerAddresses = (object: unknown): string[] =>
  list(record(record(record(object).status).loadBalancer).ingress)
    .map(record)
    .map(({ ip, hostname }) => text(hostname) || text(ip))
    .filter(Boolean)

const orMissing = (addresses: string[]) =>
  addresses.length > 0 ? addresses : [NO_ADDRESS]

const DEFAULT_PORTS = { http: 80, https: 443 }
function urlOf(
  scheme: "http" | "https",
  host: string,
  port: number | null,
  path: string,
): string {
  const place =
    port === null || port === DEFAULT_PORTS[scheme] ? "" : `:${port}`
  // IPv6 addresses are bracketed. ? and # in paths are encoded so they are not read as URL
  // delimiters.
  return `${scheme}://${host.includes(":") ? `[${host}]` : host}${place}${path.replace(/[?#]/g, encodeURIComponent)}`
}

const isConcrete = (host: string) => host !== "" && !host.includes("*")

function ingressHosts(ingress: unknown): Draft[] {
  const byHost = new Map<string, ReturnType<typeof ingressRoutes>>()
  for (const route of ingressRoutes(ingress)) {
    const host = route.host || "*"
    byHost.set(host, [...(byHost.get(host) ?? []), route])
  }
  const { metadata, spec } = record(ingress)
  const addresses = orMissing(balancerAddresses(ingress))
  return [...byHost].map(([host, routes]) => {
    const targets = routes.flatMap(({ target }) => target ?? [])
    const target = targets.find(({ path }) => path === "/") ?? targets[0]
    const url = target
      ? urlOf(target.scheme, target.host, null, target.path)
      : null
    return {
      host,
      known: true,
      paths: [...new Set(routes.map(({ path }) => path || "/"))],
      source: sourceOf(INGRESS_KIND, ingress),
      via:
        text(record(spec).ingressClassName) ||
        // The old form writing the class as an annotation.
        text(
          record(record(metadata).annotations)["kubernetes.io/ingress.class"],
        ),
      addresses,
      url,
      copy: url ?? (host === "*" ? null : host),
      problems: [],
    }
  })
}

function routeHosts(object: unknown, find: FindParent): Draft[] {
  const route = routeOf({ ...record(object), kind: HTTP_ROUTE_KIND.kind })
  if (isMeshRoute(route)) return []
  const { namespace } = route
  const parents = route.parents.filter(({ current }) => current)
  const paths = pathsOf(object)
  const found = hostsOf(route, find)
  const listeners = parents.flatMap((line) => {
    const parent = find(line.ref)
    return parent.state === "read"
      ? attachableListeners(route, line, parent.object).sure
      : []
  })
  const addresses = [
    ...new Set(parents.flatMap(({ ref }) => parentAddresses(ref, find))),
  ]
  const hosts = [...found.hosts, ...found.gaps]
  return (hosts.length > 0 ? hosts : ["no host"]).map((host) => {
    const known = found.hosts.includes(host)
    const matched =
      known && isConcrete(host)
        ? listeners.filter(({ hostname }) => gatewayHostRank(hostname, host))
        : []
    // protocol is decided by the listener. If the Gateway is not read or the accepting listener
    // cannot be decided, the URL is not decided.
    const secure = matched.find(({ protocol }) => protocol === "HTTPS")
    const plain = matched.find(({ protocol }) => protocol === "HTTP")
    const listener = secure ?? plain
    const url = listener
      ? urlOf(
          secure ? "https" : "http",
          host,
          listener.port,
          openablePath(paths),
        )
      : null
    return {
      host,
      known,
      paths: paths.map(({ value, pattern }) =>
        pattern ? `${value} (regex)` : value,
      ),
      source: sourceOf(HTTP_ROUTE_KIND, object),
      via: [
        ...new Set(parents.map(({ ref }) => parentLabel(ref, namespace))),
      ].join(", "),
      addresses: orMissing(addresses),
      url,
      copy: url ?? (known && host !== "*" ? host : null),
      problems: [
        ...(parents.length === 0
          ? ["no parent Gateway"]
          : route.reported
            ? []
            : ["no controller has reported status"]),
        ...routeProblems(route),
      ],
    }
  })
}

// The address assigned to the parent Gateway. For a ListenerSet, that of its parent Gateway.
function parentAddresses(ref: ParentRef, find: FindParent): string[] {
  const parent = find(ref)
  if (parent.state === "unread") return [NOT_READ]
  if (parent.state !== "read") return []
  if (ref.kind !== GATEWAY_KIND.kind) {
    const above = record(record(record(parent.object).spec).parentRef)
    return parentAddresses(
      {
        group: ref.group,
        kind: GATEWAY_KIND.kind,
        namespace: text(above.namespace) || ref.namespace,
        name: text(above.name),
        section: "",
        port: null,
      },
      find,
    )
  }
  return list(record(record(parent.object).status).addresses)
    .map((entry) => text(record(entry).value))
    .filter(Boolean)
}

// Considered http or https only when known from the port name (https, http-web) or a common number.
const schemeOf = ({ name, port }: ServicePort): "http" | "https" | null => {
  const [word] = name.toLowerCase().split("-")
  if (word === "https" || word === "http") return word
  return port === 443 || port === 8443
    ? "https"
    : port === 80 || port === 8080
      ? "http"
      : null
}

function balancerHosts(service: unknown): Draft[] {
  const { spec } = record(service)
  if (record(spec).type !== "LoadBalancer") return []
  const ports = servicePortsOf(spec)
  const web = (scheme: string) =>
    ports.find((port) => port.protocol === "TCP" && schemeOf(port) === scheme)
  const secure = web("https")
  const port = secure ?? web("http")
  const addresses = balancerAddresses(service)
  return (addresses.length > 0 ? addresses : [""]).map((address) => {
    const url =
      address && port
        ? urlOf(secure ? "https" : "http", address, port.port, "/")
        : null
    return {
      host: address || "no address yet",
      known: address !== "",
      paths: ports.length > 0 ? [`Ports ${servicePortsText(ports)}`] : [],
      source: sourceOf(SERVICE_KIND, service),
      via: text(record(spec).loadBalancerClass),
      addresses: [address || NO_ADDRESS],
      url,
      copy: url ?? (address || null),
      problems: [],
    }
  })
}

// By host. Those accepting any host and undecidable ones go last.
export function publishedHosts(reads: PublishedReads): PublishedHost[] {
  const find = parentFinder(reads, reads.unread)
  const drafts = [
    ...reads.ingresses.flatMap(ingressHosts),
    ...reads.routes.flatMap((route) => routeHosts(route, find)),
  ]
  // Per pair of host and path, the resources having it. Service addresses have no path.
  const owners = new Map<string, Set<string>>()
  const pairs = ({ host, paths }: Draft) =>
    paths.map((path) => JSON.stringify([host, path]))
  for (const draft of drafts.filter(({ known }) => known)) {
    for (const pair of pairs(draft)) {
      const own = owners.get(pair) ?? new Set()
      owners.set(pair, own.add(sourceLabel(draft.source)))
    }
  }
  const rank = ({ known, host }: Draft) => (known && host !== "*" ? 0 : 1)
  return [
    ...drafts.map((draft) => ({
      ...draft,
      same: draft.known
        ? [
            ...new Set(
              pairs(draft).flatMap((pair) => [...(owners.get(pair) ?? [])]),
            ),
          ].filter((label) => label !== sourceLabel(draft.source))
        : [],
    })),
    ...reads.services
      .flatMap(balancerHosts)
      .map((draft) => ({ ...draft, same: [] })),
  ]
    .map((entry) => ({
      ...entry,
      key: `${sourceLabel(entry.source)}/${entry.host}`,
    }))
    .sort(
      (a, b) =>
        rank(a) - rank(b) ||
        a.host.localeCompare(b.host) ||
        a.key.localeCompare(b.key),
    )
}

// Keeps only rows where the typed text is in any visible value.
export function filterHosts(
  hosts: readonly PublishedHost[],
  query: string,
): readonly PublishedHost[] {
  const needle = query.trim().toLowerCase()
  if (needle === "") return hosts
  return hosts.filter((entry) =>
    [
      entry.host,
      // The UI shows * as this text.
      ...(entry.host === "*" ? [ANY_HOST] : []),
      ...entry.paths,
      sourceLabel(entry.source),
      entry.via,
      ...entry.addresses,
      ...entry.problems,
      ...entry.same,
    ].some((value) => value.toLowerCase().includes(needle)),
  )
}
