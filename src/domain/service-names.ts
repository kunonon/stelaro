import { list, record, text, texts } from "@/domain/json"

// How candidates are built when looking up a name inside a Pod (resolv.conf search and ndots). The
// cluster domain cannot be read from the API, so cluster.local is assumed.

const DEFAULT_DOMAIN = "cluster.local"
// The value the kubelet writes to ClusterFirst Pods, and the resolver default when unwritten.
const CLUSTER_NDOTS = 5
const RESOLVER_NDOTS = 1

// A name that points to a Service or one Pod behind it.
export interface ServiceName {
  namespace: string
  service: string
  // The per-Pod name (db-0 of db-0.db). Empty if it points to the Service itself.
  hostname: string
}

export interface NameCandidate {
  // null if not a name inside the cluster.
  ref: ServiceName | null
  // Whether the candidate was completed with a search domain. If not, it is the name as written.
  searched: boolean
  // A search domain outside the cluster written in dnsConfig. Whether that name resolves cannot be
  // checked. Empty otherwise.
  outside: string
  // A candidate reading api.shop.svc as api behind the Service shop in a namespace named svc.
  // Looked up first, but it almost never exists.
  unlikely: boolean
}

export interface NamePlan {
  // Lookup order.
  candidates: NameCandidate[]
  // cluster is cluster DNS, custom is the DNS written in dnsConfig, node is the node's settings
  // (unreadable).
  resolver: "cluster" | "custom" | "node"
  nameservers: string[]
  ndots: number
  domain: string
  // Whether it cannot be confirmed to be the cluster domain, when the domain was decided from the
  // written name.
  domainUnsure: boolean
  // Written as a name inside the cluster (a short name or one with .svc). If not found, it is an
  // error.
  internal: boolean
  // The part of the name that is the namespace. Empty if none.
  writtenNamespace: string
}

function refOf(name: string, domain: string): ServiceName | null {
  const suffix = `.svc.${domain}`
  if (!name.endsWith(suffix)) return null
  const labels = name.slice(0, -suffix.length).split(".")
  if (labels.some((label) => label === "")) return null
  const [namespace, service, hostname = ""] = [...labels].reverse()
  return service && labels.length <= 3 ? { namespace, service, hostname } : null
}

// pod is the Pod object that looks up the name.
export function namePlan(host: string, pod: unknown): NamePlan {
  const { metadata, spec } = record(pod)
  const { dnsPolicy, dnsConfig, hostNetwork } = record(spec)
  const policy = text(dnsPolicy) || "ClusterFirst"
  const { searches, nameservers, options } = record(dnsConfig)
  const absolute = host.endsWith(".")
  const name = absolute ? host.slice(0, -1) : host
  const written = /\.svc\.(.+)$/.exec(name)?.[1]
  const domain = written ?? DEFAULT_DOMAIN
  const custom = policy === "None"
  const own = text(record(metadata).namespace)
  const search = absolute
    ? []
    : [
        ...(custom ? [] : [`${own}.svc.${domain}`, `svc.${domain}`, domain]),
        ...texts(searches).map((entry) =>
          entry.toLowerCase().replace(/\.$/, ""),
        ),
      ]
  const ndotsOption = list(options)
    .map(record)
    .find((option) => option.name === "ndots")
  const wanted = Number.parseInt(text(ndotsOption?.value), 10)
  const ndots = Number.isNaN(wanted)
    ? custom
      ? RESOLVER_NDOTS
      : CLUSTER_NDOTS
    : wanted
  const labels = name.split(".")
  const full = name.endsWith(`.svc.${domain}`)
  const asWritten = {
    ref: refOf(name, domain),
    searched: false,
    outside: "",
    unlikely: false,
  }
  const searched = search.map((entry) => {
    const ref = refOf(`${name}.${entry}`, domain)
    return {
      ref,
      searched: true,
      // A full name with an additional outer domain almost never exists, so it is not counted.
      outside: full || `.${entry}`.endsWith(`.${domain}`) ? "" : entry,
      unlikely:
        labels.length > 2 && name.endsWith(".svc") && ref?.namespace === "svc",
    }
  })
  const internal = labels.length === 1 || name.endsWith(".svc") || full
  return {
    candidates:
      labels.length - 1 >= ndots
        ? [asWritten, ...searched]
        : [...searched, asWritten],
    resolver:
      policy === "Default" ||
      (hostNetwork === true && policy === "ClusterFirst")
        ? "node"
        : custom
          ? "custom"
          : "cluster",
    nameservers: texts(nameservers),
    ndots,
    domain,
    domainUnsure: domain !== DEFAULT_DOMAIN,
    internal,
    writtenNamespace:
      internal || labels.length > 3 ? "" : labels[labels.length - 1],
  }
}

// The IP of the name written in hostAliases. Empty if none.
export const hostAliasIp = (host: string, pod: unknown): string =>
  text(
    list(record(record(pod).spec).hostAliases)
      .map(record)
      .find(({ hostnames }) =>
        texts(hostnames).some((name) => name.toLowerCase() === host),
      )?.ip,
  )
