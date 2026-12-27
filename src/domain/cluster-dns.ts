import type {
  ClusterMapModel,
  MapSubject,
  PodNode,
  ServiceNode,
} from "@/domain/cluster-map"
import {
  type Access,
  type AccessState,
  accessBetween,
  type PolicyContext,
  type PolicyPod,
  peersMatch,
  type Rule,
  representativePods,
  selecting,
  type Verdict,
  verdictAt,
} from "@/domain/network-policy"
import { plural } from "@/domain/plural"
import { podPortFor, type ServicePort } from "@/domain/service-ports"

// Whether NetworkPolicy allows traffic to the cluster DNS Service.
// Only traffic to the Pods that Service selects is known. Some setups answer DNS inside the node,
// so.
// it is not said whether names can be resolved.

export type DnsTarget =
  | { state: "found"; service: ServiceNode; pods: PodNode[] }
  // unread means the Service cannot be read, partial that Services are not fully read,
  // not loaded that the namespace where the DNS Service is searched for is not read (a map that
  // read only another single namespace).
  | { state: "unread" | "partial" | "missing" | "not loaded" }

// The namespaces where the DNS Service is searched for.
export const DNS_NAMESPACES: readonly string[] = [
  "kube-system",
  "openshift-dns",
]

interface ServiceName {
  name: string
  namespace?: string
  labels?: Record<string, string>
}

// Searches for the DNS Service. The name is not fixed, so checks commonly used names and then
// labels.
// null if not found or not narrowed to one.
export function findDnsService<T extends ServiceName>(
  services: readonly T[],
): T | null {
  const named = (namespace: string, name: string) =>
    services.find(
      (service) => service.namespace === namespace && service.name === name,
    )
  // kube-dns-upstream is where the node DNS cache sends queries, not the Service Pods use.
  const labelled = services.filter(
    ({ namespace, name, labels }) =>
      namespace === "kube-system" &&
      labels?.["k8s-app"] === "kube-dns" &&
      name !== "kube-dns-upstream",
  )
  return (
    named("kube-system", "kube-dns") ??
    (labelled.length > 1
      ? null
      : (labelled[0] ?? named("openshift-dns", "dns-default"))) ??
    null
  )
}

// A note that some setups answer DNS inside the node. Even if traffic to the Service is blocked,
// names may still resolve.
export const NODE_DNS_NOTE =
  "Checks only traffic to this Service. Some clusters answer DNS on the node instead (NodeLocal DNSCache, AKS LocalDNS, EKS Auto Mode, Cloud DNS for GKE)."

export interface DnsReach {
  // The Service used for judgment (kube-system/kube-dns). Empty if unknown.
  service: string
  // The one-line summary added to the heading (blocked (UDP, TCP)). Empty if not read yet or there
  // are no Pods.
  summary: string
  lines: string[]
  // A note that only traffic to this Service was checked is needed (except when not restricted).
  caution: boolean
}

const MISSING: Record<Exclude<DnsTarget["state"], "found">, string> = {
  unread: "cannot tell: Services could not be read",
  partial:
    "cannot tell: no DNS Service found among the Services that were read",
  missing: "cannot tell: no DNS Service found",
  "not loaded": "not loaded",
}

const STATE_WORDS: Record<AccessState, string> = {
  open: "not restricted",
  allowed: "allowed",
  partial: "allowed for some pods",
  blocked: "blocked",
  unknown: "cannot tell",
}

// The sentence when the Pod does not use cluster DNS or it cannot be decided whether it does. Empty
// if it does.
function unusedBy({ dnsPolicy = "ClusterFirst", hostNetwork }: PodNode) {
  if (dnsPolicy === "Default") return "not used (dnsPolicy: Default)"
  // dnsConfig may also write the cluster DNS.
  if (dnsPolicy === "None") return "cannot tell (dnsPolicy: None)"
  // Kubernetes treats it as Default.
  return hostNetwork && dnsPolicy === "ClusterFirst"
    ? "not used (host network pod with dnsPolicy: ClusterFirst)"
    : ""
}

// Traffic from the selection to the DNS Service. null when reachability cannot be shown.
export function dnsReach(
  { dns, policy }: ClusterMapModel,
  subject: MapSubject,
): DnsReach | null {
  if (policy === null) return null
  // When dnsPolicy differs, such as during a rollout, show them separately.
  const groups = new Map<string, PodNode[]>()
  for (const pod of subject.live) {
    const key = unusedBy(pod)
    groups.set(key, [...(groups.get(key) ?? []), pod])
  }
  let caution = false
  const summaries = new Set<string>()
  const linesOf = (pods: PodNode[]): string[] => {
    if (dns.state !== "found") {
      summaries.add(dns.state === "not loaded" ? "" : STATE_WORDS.unknown)
      return [MISSING[dns.state]]
    }
    const ports = dns.service.servicePorts.filter(({ port }) => port === 53)
    if (ports.length === 0 || dns.pods.length === 0) {
      summaries.add(STATE_WORDS.unknown)
      return [
        ports.length === 0
          ? "cannot tell: the DNS Service has no port 53"
          : "cannot tell: no running pods behind the DNS Service",
      ]
    }
    const protocols = new Map<string, string[]>()
    const lines = ports.map((port) => {
      const { label, access } = portAccess(port, dns, pods, policy)
      if (access?.state !== "open") caution = true
      const word = STATE_WORDS[access?.state ?? "unknown"]
      protocols.set(word, [...(protocols.get(word) ?? []), port.protocol])
      return `${label}: ${access ? accessSentence(access) : "cannot tell, no other pod answers DNS"}`
    })
    summaries.add(
      [...protocols]
        .map(([word, names]) => `${word} (${names.join(", ")})`)
        .join(", "),
    )
    return lines
  }
  const lines = [...groups].flatMap(([unused, pods]) => {
    if (unused !== "") summaries.add(unused.replace(/ \(.*/, ""))
    return (unused === "" ? linesOf(pods) : [unused]).map((line) =>
      groups.size > 1 ? `${plural(pods.length, "pod")}: ${line}` : line,
    )
  })
  return {
    service:
      dns.state === "found" && groups.has("")
        ? `${dns.service.namespace}/${dns.service.name}`
        : "",
    summary:
      summaries.size > 1 ? "differs between pods" : ([...summaries][0] ?? ""),
    lines,
    caution,
  }
}

const UNKNOWN_PORT: Access = {
  state: "unknown",
  byPolicy: false,
  ports: [],
  maybe: [],
  hasBlocked: false,
  policies: [],
  reasons: ["pod port not known"],
}

// Traffic to one port of a Service with backing Pods. If there are no Pods to talk to, access is
// null.
export function portAccess(
  port: ServicePort,
  {
    service,
    pods,
  }: { service: Pick<ServiceNode, "clusterIPs">; pods: PolicyPod[] },
  from: PolicyPod[],
  policy: PolicyContext,
): { label: string; access: Access | null } {
  const { protocol } = port
  // NetworkPolicy ports apply to the Pod side, so the Service number is converted to the Pod
  // number.
  const targets = [...new Set(pods.map((pod) => podPortFor(port, pod.ports)))]
  const [target] = targets
  const label = `${protocol} ${port.port}`
  if (targets.length > 1 || target === null)
    return { label, access: UNKNOWN_PORT }
  const at = { protocol, port: target }
  const decide = (sender: PolicyPod, receiver: PolicyPod): Verdict =>
    verdictAt(sender, receiver, policy, at, {
      clusterIPs: service.clusterIPs,
      port,
    })
  return {
    label: target === port.port ? label : `${label} (pod port ${target})`,
    access: accessBetween(from, pods, policy, decide),
  }
}

// The summary sentence of traffic to one port.
export function accessSentence({ state, policies, reasons }: Access): string {
  const names = policies.length > 0 ? ` (${policies.join(", ")})` : ""
  switch (state) {
    case "open":
      return "not restricted"
    case "allowed":
      return `allowed${names}`
    case "partial":
      return `allowed for some pods only${names}; other pods: ${reasons.join("; ")}`
    case "blocked":
      return `blocked, ${reasons.join("; ")}${names}`
    default:
      return `cannot tell, ${reasons.join("; ")}`
  }
}

// Whether it is a Pod that answers DNS inside the node (NodeLocal DNSCache and so on). Even if
// traffic to the Service is blocked, names may resolve.
// In Cilium, NodeLocal DNSCache does not use the node network, so it is told apart by labels too.
export const isDnsCache = ({
  labels,
  hostNetwork,
  ports,
}: Pick<PolicyPod, "labels" | "hostNetwork" | "ports">): boolean =>
  labels["k8s-app"] === "node-local-dns" ||
  (hostNetwork &&
    ports.some(({ port, protocol }) => port === 53 && protocol === "UDP"))

// The map row mark. For a set of Pods that allow other egress but have the cluster DNS UDP blocked,
// returns the reason and policy names. A block-all policy is intended, so it is not marked.
// Called per row, so the destination is just one UDP of DNS Pods reduced to a representative first,
// and stops if there is a Pod not blocked.
// The sender side is not reduced to representatives (building the reduction key compares every
// policy's ipBlock with IPs, heavier than the judgment).
export function dnsBlocker(
  dns: DnsTarget,
  policy: PolicyContext | null,
): (live: PodNode[]) => string {
  const port =
    dns.state === "found" &&
    dns.service.servicePorts.find(
      (entry) => entry.port === 53 && entry.protocol === "UDP",
    )
  if (dns.state !== "found" || !port || policy === null) return () => ""
  const receivers = representativePods(dns.pods, policy)
  const [target, ...others] = new Set(
    receivers.map((pod) => podPortFor(port, pod.ports)),
  )
  if (typeof target !== "number" || others.length > 0) return () => ""
  const via = { clusterIPs: dns.service.clusterIPs, port }
  const numbers = [53, target]
  const names = receivers.flatMap((pod) =>
    pod.ports
      .filter((entry) => numbers.includes(entry.port))
      .map(({ name }) => name),
  )
  // A rule that allows only DNS ports to DNS Pods (such as allowing TCP only).
  const onlyDns = ({ peers, ports }: Rule, { namespace }: PodNode) =>
    ports?.every(
      ({ port: at, endPort }) =>
        endPort === null &&
        at !== null &&
        (typeof at === "string" ? names.includes(at) : numbers.includes(at)),
    ) &&
    receivers.some((pod) => peersMatch(peers, namespace, pod, policy) !== false)
  const allowsOthers = (pod: PodNode) => {
    const policies = selecting("egress", pod, policy)
    return (
      policies.length === 0 ||
      policies.some(({ egress }) => egress?.some((rule) => !onlyDns(rule, pod)))
    )
  }
  return (live) => {
    const pods = live.filter((pod) => unusedBy(pod) === "")
    const reasons = new Set<string>()
    const policies = new Set<string>()
    for (const pod of pods) {
      for (const receiver of receivers) {
        if (pod === receiver) continue
        const verdict = verdictAt(
          pod,
          receiver,
          policy,
          { protocol: port.protocol, port: target },
          via,
        )
        if (verdict.state !== "blocked") return ""
        reasons.add(verdict.reason)
        for (const name of verdict.policies) policies.add(name)
      }
    }
    return reasons.size > 0 && pods.some(allowsOthers)
      ? `${[...reasons].join("; ")} (${[...policies].join(", ")})`
      : ""
  }
}
