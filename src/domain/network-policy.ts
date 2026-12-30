// Determines from NetworkPolicy (networking.k8s.io/v1) manifests whether traffic between Pods is
// allowed. The judgment is based only on what the manifests say. On clusters whose CNI does not
// enforce NetworkPolicy, actual traffic does not match this judgment. The rules follow the API
// descriptions (NetworkPolicySpec, NetworkPolicyPeer, NetworkPolicyPort):
// - If no policy selecting the Pod covers a direction (policyTypes), that direction is unrestricted
// - If even one does, only traffic matching some rule of the selecting policies is allowed (the
//   union of allowances; there are no deny rules)
// - Traffic from A to B passes only when both A's egress and B's ingress allow it

import { isRecord, list, record, text, texts } from "@/domain/json"
import { labelsOf, podPortsOf } from "@/domain/service-ports"

// Pod fields used for the judgment.
export interface PolicyPod {
  namespace: string
  labels: Record<string, string>
  hostNetwork: boolean
  // Assigned IPs (IPv4 and IPv6 for dual stack). Empty if none yet. Used to check whether they are
  // in an ipBlock range.
  ips: string[]
  // Named container ports.
  ports: { name: string; port: number; protocol: string }[]
  // Pods with the same namespace, labels and ports are indistinguishable to selector-based
  // policies. A key to avoid repeating the same judgment (built by podSignature).
  signature: string
}

// NetworkPolicy and Namespace fields used for the judgment. spec is received in the form the API
// server returned.
export interface PolicySource {
  metadata: {
    name: string
    namespace?: string
    labels?: Record<string, string>
  }
  spec?: unknown
}

export type Direction = "ingress" | "egress"

// One selector condition. A matchLabels pair is held as an In with one value. Reuse of the map
// computation compares JSON strings, so values is an array, not a Set.
export interface Condition {
  key: string
  operator: string
  values: string[]
}

// One peer entry (an element of from or to). null means that part is not written.
export interface IpBlock {
  cidr: string
  except: string[]
}
export interface Peer {
  ipBlock: IpBlock | null
  namespaces: Condition[] | null
  pods: Condition[] | null
}

// One port entry. A null port means every port of that protocol. A string is the name of a
// destination container port.
export interface PortRule {
  protocol: string
  port: number | string | null
  endPort: number | null
}

export interface Rule {
  // Peer entries (from or to). null means all peers.
  peers: Peer[] | null
  // Port entries. null means all ports.
  ports: PortRule[] | null
}

export interface Policy {
  // The name shown in the UI (namespace/name).
  name: string
  // If empty, every Pod in the namespace.
  selector: Condition[]
  // null for a policy that does not act on that direction. An empty array (deny all) if it acts but
  // has no rules.
  ingress: Rule[] | null
  egress: Rule[] | null
}

export interface PolicyContext {
  // Policies per namespace.
  policies: Map<string, Policy[]>
  // Namespace labels. Used to evaluate namespaceSelector.
  namespaces: Map<string, Record<string, string>>
  // The ipBlocks the policies use. When present, the judgment also depends on Pod IPs.
  ipBlocks: IpBlock[]
  // Whether some policy selects peers by namespace labels. If not, the judgment does not change
  // even if Namespaces cannot be read.
  usesNamespaceLabels: boolean
}

// Port ranges per protocol (both ends inclusive).
export interface PortRange {
  protocol: string
  from: number
  to: number
}
export type PortSet = "all" | PortRange[]

// Why it cannot be decided. ipBlock rule means an IP is in the range, no pod IP means the Pod has
// no IP yet, namespace not read means the peer's Namespace is not in the list and its labels are
// unknown (such as when created while reading).
export type Undecided = "ipBlock rule" | "no pod IP" | "namespace not read"

// The ports one side (the sender's egress or the receiver's ingress) allows for the peer.
export interface Side {
  // Policies selecting the Pod in that direction. Empty means unrestricted.
  policies: string[]
  // Ports certainly allowed.
  sure: PortSet
  // Ports possibly allowed by rules for which matching the peer cannot be decided.
  possible: { ports: PortSet; why: Undecided }[]
}

// The result of examining traffic between two Pods split into both sides.
export interface Evaluation {
  egress: Side
  ingress: Side
  // A Pod using the node network is involved.
  hostNetwork: boolean
}

export type Verdict =
  // If policies is empty, neither sender nor receiver is restricted. maybe holds ports that may
  // pass besides ports, and why they cannot be decided.
  | {
      state: "allowed"
      ports: string
      policies: string[]
      maybe: { ports: string; why: Undecided } | null
    }
  | { state: "blocked"; reason: string; policies: string[] }
  // ports are the ports that may pass. Other ports do not. null for all ports and when examined
  // narrowed to one port, since there is nothing to write separately.
  | { state: "unknown"; reason: string; ports: string | null }

// A missing or empty list means "all" (from, to, ports).
const orAll = (value: unknown): unknown[] | null =>
  list(value).length > 0 ? list(value) : null
// The label value. undefined if absent. Label keys can be names like constructor, so fields objects
// have by nature (functions) are not treated as values.
export const labelOf = (labels: Record<string, string>, key: string) =>
  typeof labels[key] === "string" ? labels[key] : undefined

export function podSignature(pod: Omit<PolicyPod, "signature">): string {
  return JSON.stringify([
    pod.namespace,
    pod.hostNetwork,
    Object.entries(pod.labels).sort(([a], [b]) => (a < b ? -1 : 1)),
    pod.ports.map((port) => [port.name, port.port, port.protocol]),
  ])
}

// Extracts the fields used for the judgment from the Pod object the API server returned.
export function policyPodOf(object: unknown): PolicyPod & { name: string } {
  const { metadata, spec, status } = record(object)
  const { name, namespace, labels } = record(metadata)
  const { podIP, podIPs } = record(status)
  const ips = list(podIPs).map((entry) => text(record(entry).ip))
  const pod = {
    namespace: text(namespace),
    labels: labelsOf(labels),
    hostNetwork: record(spec).hostNetwork === true,
    ips: (ips.length > 0 ? ips : [text(podIP)]).filter((ip) => ip !== ""),
    ports: podPortsOf(object),
  }
  return { ...pod, name: text(name), signature: podSignature(pod) }
}

// Turns a label selector into a list of conditions that must all be satisfied. If empty, matches
// everything.
export function selectorConditions(selector: unknown): Condition[] {
  const { matchLabels, matchExpressions } = record(selector)
  return [
    ...Object.entries(record(matchLabels)).map(([key, value]) => ({
      key,
      operator: "In",
      values: typeof value === "string" ? [value] : [],
    })),
    ...list(matchExpressions).map((expression) => {
      const { key, operator, values } = record(expression)
      return {
        key: text(key),
        operator: text(operator),
        values: list(values).map(text),
      }
    }),
  ]
}

// Whether one condition matches the labels. Used by both the judgment and the explanation of failed
// conditions (policy-explain.ts). NotIn and DoesNotExist also match labels without that key.
export function conditionHolds(
  { key, operator, values }: Condition,
  labels: Record<string, string>,
): boolean {
  const value = labelOf(labels, key)
  const has = value !== undefined
  switch (operator) {
    case "In":
      return has && values.includes(value)
    case "NotIn":
      return !(has && values.includes(value))
    case "Exists":
      return has
    case "DoesNotExist":
      return !has
    default:
      return false
  }
}

// Whether all conditions are satisfied. Stops at the first failure.
export const conditionsHold = (
  conditions: readonly Condition[],
  labels: Record<string, string>,
): boolean => conditions.every((condition) => conditionHolds(condition, labels))

export const matchesSelector = (
  selector: unknown,
  labels: Record<string, string>,
): boolean => conditionsHold(selectorConditions(selector), labels)

// The directions a policy acts on. A saved policy has policyTypes. When missing or empty, it is
// treated like the API server default (always acts on ingress, and on egress too if there are
// egress rules).
export function policyTypesOf(spec: unknown): string[] {
  const { policyTypes, egress } = record(spec)
  return list(policyTypes).length > 0
    ? texts(policyTypes)
    : ["Ingress", ...(list(egress).length > 0 ? ["Egress"] : [])]
}

function parsePeer(value: unknown): Peer {
  const { ipBlock, namespaceSelector, podSelector } = record(value)
  return {
    ipBlock:
      ipBlock == null
        ? null
        : {
            cidr: text(record(ipBlock).cidr),
            except: texts(record(ipBlock).except),
          },
    namespaces: isRecord(namespaceSelector)
      ? selectorConditions(namespaceSelector)
      : null,
    pods: isRecord(podSelector) ? selectorConditions(podSelector) : null,
  }
}

function parsePort(value: unknown): PortRule {
  const { port, endPort, protocol } = record(value)
  return {
    protocol: typeof protocol === "string" ? protocol : "TCP",
    port: typeof port === "number" || typeof port === "string" ? port : null,
    endPort: typeof endPort === "number" ? endPort : null,
  }
}

function parsePolicy(source: PolicySource): Policy {
  const spec = record(source.spec)
  const rules = (value: unknown, peers: "from" | "to"): Rule[] =>
    list(value).map((rule) => ({
      peers: orAll(record(rule)[peers])?.map(parsePeer) ?? null,
      ports: orAll(record(rule).ports)?.map(parsePort) ?? null,
    }))
  const types = policyTypesOf(spec)
  return {
    name: `${source.metadata.namespace ?? ""}/${source.metadata.name}`,
    // A missing podSelector is an empty selector (every Pod in the namespace).
    selector: selectorConditions(spec.podSelector),
    ingress: types.includes("Ingress") ? rules(spec.ingress, "from") : null,
    egress: types.includes("Egress") ? rules(spec.egress, "to") : null,
  }
}

export function policyContext(
  policies: PolicySource[],
  namespaces: PolicySource[],
): PolicyContext {
  const byNamespace = new Map<string, Policy[]>()
  for (const source of policies) {
    const namespace = source.metadata.namespace ?? ""
    const own = byNamespace.get(namespace) ?? []
    own.push(parsePolicy(source))
    byNamespace.set(namespace, own)
  }
  return contextOf(
    byNamespace,
    new Map(
      namespaces.map((namespace) => [
        namespace.metadata.name,
        namespace.metadata.labels ?? {},
      ]),
    ),
  )
}

function contextOf(
  policies: PolicyContext["policies"],
  namespaces: PolicyContext["namespaces"],
): PolicyContext {
  const peers = [...policies.values()]
    .flat()
    .flatMap(({ ingress, egress }) => [...(ingress ?? []), ...(egress ?? [])])
    .flatMap((rule) => rule.peers ?? [])
  return {
    policies,
    ipBlocks: peers.flatMap(({ ipBlock }) => (ipBlock ? [ipBlock] : [])),
    // An empty namespaceSelector matches every namespace, so it does not look at labels.
    usesNamespaceLabels: peers.some(
      ({ namespaces }) => namespaces !== null && namespaces.length > 0,
    ),
    namespaces,
  }
}

// The set with the policies named in names (namespace/name) removed and add added. The original set
// is not changed.
export function withPolicies(
  context: PolicyContext,
  names: readonly string[],
  add: readonly PolicySource[],
): PolicyContext {
  const policies = new Map(
    [...context.policies].map(([namespace, own]) => [
      namespace,
      own.filter((policy) => !names.includes(policy.name)),
    ]),
  )
  for (const source of add) {
    const namespace = source.metadata.namespace ?? ""
    policies.set(namespace, [
      ...(policies.get(namespace) ?? []),
      parsePolicy(source),
    ])
  }
  return contextOf(policies, context.namespaces)
}

// Policies selecting the Pod in that direction. Empty means the direction is unrestricted.
export function selecting(
  direction: Direction,
  pod: PolicyPod,
  context: PolicyContext,
): Policy[] {
  return (context.policies.get(pod.namespace) ?? []).filter(
    (policy) =>
      policy[direction] !== null && conditionsHold(policy.selector, pod.labels),
  )
}

// Whether some policy selects the Pod in that direction. true if selected, even for Pods using the
// node network.
export function isSelected(
  direction: Direction,
  pod: PolicyPod,
  context: PolicyContext,
): boolean {
  return selecting(direction, pod, context).length > 0
}

// Names of the policies restricting the Pod in that direction. How policies act on Pods using the
// node network differs by CNI, so no policy is said to restrict such a Pod even when it selects it.
export function isolatedBy(
  direction: Direction,
  pod: PolicyPod,
  context: PolicyContext,
): string[] {
  if (pod.hostNetwork) return []
  return selecting(direction, pod, context).map((policy) => policy.name)
}

// An IP address as a family (4 or 6) and a number.
interface Address {
  family: 4 | 6
  value: bigint
}

// Reads an address. Null if unreadable. IPv6 allows the :: abbreviation once and expands 1-4 digit
// hex groups to 8. Forms ending in IPv4 notation (::ffff:10.0.0.1) and zones (%eth0) are not read.
function parseAddress(text: string): Address | null {
  if (text.includes(":")) {
    const halves = text.split("::")
    if (halves.length > 2) return null
    const [head, tail = []] = halves.map((half) =>
      half === "" ? [] : half.split(":"),
    )
    const count = head.length + tail.length
    if (halves.length === 1 ? count !== 8 : count > 7) return null
    const groups = [...head, ...Array<string>(8 - count).fill("0"), ...tail]
    if (!groups.every((group) => /^[0-9a-fA-F]{1,4}$/.test(group))) return null
    return {
      family: 6,
      value: groups.reduce(
        (sum, group) => (sum << 16n) | BigInt(`0x${group}`),
        0n,
      ),
    }
  }
  const parts = text.split(".").map(Number)
  const valid =
    parts.length === 4 &&
    parts.every((part) => Number.isInteger(part) && part >= 0 && part <= 255)
  return valid
    ? {
        family: 4,
        value: BigInt(parts.reduce((sum, part) => sum * 256 + part, 0)),
      }
    : null
}

// Whether an address is in a CIDR range. null for an unreadable CIDR. Not in it if the families
// (IPv4 and IPv6) differ.
function inCidr(address: Address, cidr: unknown): boolean | null {
  const [base, bits] = typeof cidr === "string" ? cidr.split("/") : []
  const start = parseAddress(base ?? "")
  const length = Number(bits)
  const width = start?.family === 6 ? 128 : 32
  if (
    start === null ||
    !Number.isInteger(length) ||
    length < 0 ||
    length > width
  ) {
    return null
  }
  if (start.family !== address.family) return false
  const shift = BigInt(width - length)
  return address.value >> shift === start.value >> shift
}

// Whether it reads as a CIDR. IPv6 ending in IPv4 notation cannot be read, so false does not
// necessarily mean it is wrong.
export const isCidr = (cidr: string): boolean =>
  inCidr({ family: 4, value: 0n }, cidr) !== null

// Combines the reasons for being undecidable into one. IP and Namespace may be decided on the next
// read, so they take priority over ipBlock.
const UNDECIDED: Undecided[] = [
  "no pod IP",
  "namespace not read",
  "ipBlock rule",
]
const undecidedOf = (reasons: (Undecided | null)[]): Undecided | null =>
  UNDECIDED.find((reason) => reasons.includes(reason)) ?? null

// Whether the IP is in the ipBlock. outside means outside the range; except comes with range, the
// except entry that excludes that IP. Unreadable IPs and CIDRs cannot be decided, so they are
// treated as possibly in.
export function ipBlockFit(
  { cidr, except }: IpBlock,
  ip: string,
): { fit: "inside" | "outside" } | { fit: "except"; range: string } {
  const address = parseAddress(ip)
  if (address === null) return { fit: "inside" }
  if (inCidr(address, cidr) === false) return { fit: "outside" }
  const range = except.find((excluded) => inCidr(address, excluded) === true)
  return range === undefined ? { fit: "inside" } : { fit: "except", range }
}

// Whether the Pod matches one peer entry. If undecidable, the reason. ipBlock is false only when
// every IP is known to be outside the range (or in except). Even when in the range, whether ipBlock
// applies to Pod-to-Pod traffic differs by CNI, so it cannot be said for certain to match. Which
// family's IP the CNI uses for a dual-stack Pod is unknown from the map, so if any one is in, it
// may match.
export function peerMatches(
  peer: Peer,
  policyNamespace: string,
  pod: PolicyPod,
  context: PolicyContext,
): boolean | Undecided {
  const { ipBlock } = peer
  if (ipBlock !== null) {
    if (pod.ips.length === 0) return "no pod IP"
    return pod.ips.some((ip) => ipBlockFit(ipBlock, ip).fit === "inside")
      ? "ipBlock rule"
      : false
  }
  // An entry with neither selector points to no Pod.
  if (peer.namespaces === null && peer.pods === null) return false
  // Without podSelector, every Pod in the selected namespaces.
  if (peer.pods !== null && !conditionsHold(peer.pods, pod.labels)) return false
  // Without namespaceSelector, Pods in the same namespace as the policy.
  if (peer.namespaces === null) return pod.namespace === policyNamespace
  if (peer.namespaces.length === 0) return true
  const labels = context.namespaces.get(pod.namespace)
  return labels === undefined
    ? "namespace not read"
    : conditionsHold(peer.namespaces, labels)
}

// Whether the Pod matches any of the peer entries. When nothing matches for certain and only
// possible matches remain, returns why it cannot be decided.
export function peersMatch(
  peers: readonly Peer[] | null,
  policyNamespace: string,
  pod: PolicyPod,
  context: PolicyContext,
): boolean | Undecided {
  if (peers === null) return true
  const undecided: Undecided[] = []
  for (const peer of peers) {
    const match = peerMatches(peer, policyNamespace, pod, context)
    if (match === true) return true
    if (match !== false) undecided.push(match)
  }
  return undecidedOf(undecided) ?? false
}

const ALL_PORTS = { from: 1, to: 65535 }

// Turns a rule's port entries into ranges. A port referred to by name is looked up in the container
// ports of the destination Pod.
function portRanges(ports: PortRule[] | null, destination: PolicyPod): PortSet {
  if (ports === null) return "all"
  return ports.flatMap(({ protocol, port, endPort }): PortRange[] => {
    if (port === null) return [{ protocol, ...ALL_PORTS }]
    if (typeof port === "number")
      return [{ protocol, from: port, to: endPort ?? port }]
    return destination.ports
      .filter((named) => named.name === port && named.protocol === protocol)
      .map((named) => ({ protocol, from: named.port, to: named.port }))
  })
}

export const noPorts = (ports: PortSet) => ports !== "all" && ports.length === 0

export const unionPorts = (sets: PortSet[]): PortSet =>
  sets.includes("all") ? "all" : (sets as PortRange[][]).flat()

function intersect(a: PortSet, b: PortSet): PortSet {
  if (a === "all") return b
  if (b === "all") return a
  return a.flatMap((left) =>
    b
      .filter(
        (right) =>
          right.protocol === left.protocol &&
          right.from <= left.to &&
          left.from <= right.to,
      )
      .map((right) => ({
        protocol: left.protocol,
        from: Math.max(left.from, right.from),
        to: Math.min(left.to, right.to),
      })),
  )
}

// Removes b from a. If a is all ports, it is returned as "all" even after removing a limited b (the
// sentence becomes "other ports").
function subtract(a: PortSet, b: PortSet): PortSet {
  if (b === "all") return []
  if (a === "all") return a
  return b.reduce<PortRange[]>(
    (rest, { protocol, from, to }) =>
      rest.flatMap((range) =>
        range.protocol !== protocol || to < range.from || range.to < from
          ? [range]
          : [
              { ...range, to: from - 1 },
              { ...range, from: to + 1 },
            ].filter((part) => part.from <= part.to),
      ),
    a,
  )
}

// A comparable form of a set of ports. Sorts and merges overlapping and adjacent ranges, so that
// differences only in writing order are not counted as differences.
export function portsKey(ports: PortSet): string {
  if (ports === "all") return "all"
  const merged: PortRange[] = []
  for (const range of sortPorts(ports)) {
    const last = merged[merged.length - 1] as PortRange | undefined
    if (last?.protocol === range.protocol && range.from <= last.to + 1)
      last.to = Math.max(last.to, range.to)
    else merged.push({ ...range })
  }
  return JSON.stringify(
    merged.map(({ protocol, from, to }) => [protocol, from, to]),
  )
}

export const sortPorts = (ports: PortRange[]): PortRange[] =>
  [...ports].sort(
    (a, b) =>
      a.protocol.localeCompare(b.protocol) || a.from - b.from || a.to - b.to,
  )

// Whether a includes all of b.
export const coversPorts = (a: PortSet, b: PortSet): boolean =>
  a === "all" || (b !== "all" && noPorts(subtract(b, a)))

export function formatPorts(ports: PortSet): string {
  if (ports === "all") return "all ports"
  const texts = ports.map(({ protocol, from, to }) =>
    from === ALL_PORTS.from && to === ALL_PORTS.to
      ? `${protocol} (all ports)`
      : `${protocol} ${from}${to > from ? `-${to}` : ""}`,
  )
  return [...new Set(texts)].join(", ")
}

// The ports allowed per policy by rules matching the peer. why is why matching cannot be decided
// (null if certain). Both the judgment and the explanation are built from this.
export function allowances(
  direction: Direction,
  self: PolicyPod,
  peer: PolicyPod,
  destination: PolicyPod,
  context: PolicyContext,
): { policy: string; ports: PortSet; why: Undecided | null }[] {
  return selecting(direction, self, context).flatMap((policy) =>
    (policy[direction] ?? []).flatMap((rule) => {
      const matched = peersMatch(rule.peers, self.namespace, peer, context)
      if (matched === false) return []
      const ports = portRanges(rule.ports, destination)
      return noPorts(ports)
        ? []
        : [
            {
              policy: policy.name,
              ports,
              why: matched === true ? null : matched,
            },
          ]
    }),
  )
}

// From self's point of view, whether traffic with peer is allowed in that direction. destination is
// the destination Pod of the traffic.
function sideOf(
  direction: Direction,
  self: PolicyPod,
  peer: PolicyPod,
  destination: PolicyPod,
  context: PolicyContext,
): Side {
  const policies = selecting(direction, self, context)
  if (policies.length === 0) return { policies: [], sure: "all", possible: [] }
  const found = allowances(direction, self, peer, destination, context)
  return {
    policies: policies.map((policy) => policy.name),
    sure: unionPorts(
      found.filter(({ why }) => why === null).map(({ ports }) => ports),
    ),
    possible: found.flatMap(({ ports, why }) =>
      why === null ? [] : [{ ports, why }],
    ),
  }
}

// Examines traffic from from to to, split into both sides.
export const evaluate = (
  from: PolicyPod,
  to: PolicyPod,
  context: PolicyContext,
): Evaluation => ({
  egress: sideOf("egress", from, to, to, context),
  ingress: sideOf("ingress", to, from, to, context),
  hostNetwork: from.hostNetwork || to.hostNetwork,
})

// One port of the destination Pod.
export interface PortRef {
  protocol: string
  port: number
}

// Narrows that side to a single port.
export function sideAt(side: Side, { protocol, port }: PortRef): Side {
  const at = [{ protocol, from: port, to: port }]
  return {
    policies: side.policies,
    sure: intersect(side.sure, at),
    possible: side.possible
      .map(({ ports, why }) => ({ ports: intersect(ports, at), why }))
      .filter(({ ports }) => !noPorts(ports)),
  }
}

// That side allows nothing, neither certainly nor possibly.
export const allowsNothing = (side: Side) =>
  noPorts(side.sure) && side.possible.length === 0

// Combines both sides into the ports that certainly pass and those that may pass (excluding the
// certain ones).
export function passing({ egress, ingress }: Omit<Evaluation, "hostNetwork">): {
  sure: PortSet
  doubts: { ports: PortSet; why: Undecided }[]
} {
  const sure = intersect(egress.sure, ingress.sure)
  if (egress.possible.length + ingress.possible.length === 0)
    return { sure, doubts: [] }
  const all = (side: Side) => [
    { ports: side.sure, why: null },
    ...side.possible,
  ]
  return {
    sure,
    doubts: all(egress).flatMap((out) =>
      all(ingress).flatMap((into) => {
        const why = undecidedOf([out.why, into.why])
        if (why === null) return []
        const ports = subtract(intersect(out.ports, into.ports), sure)
        return noPorts(ports) ? [] : [{ ports, why }]
      }),
    ),
  }
}

// Decides from both sides' results whether traffic is allowed. If port is passed, decides for that
// port only.
export function judge(evaluation: Evaluation, port?: PortRef): Verdict {
  const { egress, ingress } = port
    ? {
        egress: sideAt(evaluation.egress, port),
        ingress: sideAt(evaluation.ingress, port),
      }
    : evaluation
  const policies = [...egress.policies, ...ingress.policies]
  // How policies act on Pods using the node network differs by CNI. If neither direction is
  // selected, they are unrestricted regardless of CNI.
  if (evaluation.hostNetwork && policies.length > 0) {
    return {
      state: "unknown",
      reason: "host network pod",
      ports: null,
    }
  }
  const sides: [string, Side][] = [
    ["egress", egress],
    ["ingress", ingress],
  ]
  const blocking = sides.filter(([, side]) => allowsNothing(side))
  if (blocking.length > 0) {
    return {
      state: "blocked",
      reason: `no ${blocking.map(([name]) => name).join(" or ")} rule allows it`,
      policies: blocking.flatMap(([, side]) => side.policies),
    }
  }
  const { sure, doubts } = passing({ egress, ingress })
  const why = undecidedOf(doubts.map((doubt) => doubt.why))
  const doubted = unionPorts(doubts.map(({ ports }) => ports))
  if (!noPorts(sure)) {
    return {
      state: "allowed",
      ports: formatPorts(sure),
      policies,
      maybe: why && {
        ports: doubted === "all" ? "other ports" : formatPorts(doubted),
        why,
      },
    }
  }
  return why === null
    ? {
        state: "blocked",
        reason: "egress and ingress rules share no port",
        policies,
      }
    : {
        state: "unknown",
        reason: why,
        ports: port || doubted === "all" ? null : formatPorts(doubted),
      }
}

// Whether traffic to one port is allowed. When going through a Service, pass its IP and Service
// port in service.
export function verdictAt(
  from: PolicyPod,
  to: PolicyPod,
  context: PolicyContext,
  at: PortRef,
  service: { clusterIPs: string[]; port: PortRef } | null,
): Verdict {
  const found = evaluate(from, to, context)
  const verdict = judge(found, at)
  if (
    verdict.state !== "blocked" ||
    service === null ||
    service.clusterIPs.length === 0 ||
    allowsNothing(sideAt(found.ingress, at))
  )
    return verdict
  // Only the sending side blocks. If ipBlock includes the Service IP, the result depends on whether
  // the destination is rewritten before or after policy evaluation.
  const viaService = { ...to, ips: service.clusterIPs }
  return sideAt(evaluate(from, viaService, context).egress, service.port)
    .possible.length > 0
    ? {
        state: "unknown",
        reason: "an ipBlock rule covers the Service IP",
        ports: null,
      }
    : verdict
}

// Whether traffic from from to to is allowed under NetworkPolicy.
export const verdict = (
  from: PolicyPod,
  to: PolicyPod,
  context: PolicyContext,
): Verdict => judge(evaluate(from, to, context))

// open means neither sender nor receiver is restricted. allowed means a policy allows it. partial
// means results differ by Pod.
export type AccessState = "open" | "allowed" | "partial" | "blocked" | "unknown"

// A summary of traffic from one set of Pods to another.
export interface Access {
  state: AccessState
  // There is traffic a policy allows (not merely passing for lack of restrictions).
  byPolicy: boolean
  // Allowed ports.
  ports: string[]
  // Ports that may pass and why ("other ports: ipBlock rule"). If there are allowed ports, the
  // other ports. What concerns the remaining Pods when only some get through goes into reasons.
  maybe: string[]
  // Some pair is blocked. Why is offered in the list of peers.
  hasBlocked: boolean
  // Policies involved in the judgment.
  policies: string[]
  // Why it was blocked and why it could not be decided.
  reasons: string[]
}

// Per array of ipBlocks, a table from IP to the rest of the key, so the same IP is not compared
// with the ranges again for each new peer.
const ipFits = new WeakMap<readonly IpBlock[], Map<string, string>>()

// A key grouping Pods that get the same judgment. With ipBlock, the result differs by IP even for
// Pods with the same labels, so which ranges it falls in is added. Adding the IP itself would leave
// no Pods to group.
export function podKey(pod: PolicyPod, ipBlocks: readonly IpBlock[]): string {
  if (ipBlocks.length === 0) return pod.signature
  let fits = ipFits.get(ipBlocks)
  if (!fits) {
    fits = new Map()
    ipFits.set(ipBlocks, fits)
  }
  const ips = pod.ips.join(",")
  let fit = fits.get(ips)
  if (fit === undefined) {
    fit = JSON.stringify(
      pod.ips.map((ip) =>
        ipBlocks.map((block) => {
          const found = ipBlockFit(block, ip)
          return found.fit === "except" ? found.range : found.fit
        }),
      ),
    )
    fits.set(ips, fit)
  }
  return `${pod.signature}\n${fit}`
}

// Pods with the same key get the same judgment, so only the first two distinct Pods per key are
// kept. Even excluding pairs with itself, the first pair of every key pair to appear is among
// these, so neither the combined result nor its order changes.
function representatives<T extends PolicyPod>(
  pods: T[],
  context: PolicyContext,
): [T, string][] {
  const kept = new Map<string, T[]>()
  const result: [T, string][] = []
  for (const pod of pods) {
    const key = podKey(pod, context.ipBlocks)
    const same = kept.get(key) ?? []
    if (same.length === 2 || same.includes(pod)) continue
    same.push(pod)
    kept.set(key, same)
    result.push([pod, key])
  }
  return result
}

// Reduces beforehand a set of Pods passed to accessBetween many times. Passing it does not change
// the result.
export function representativePods<T extends PolicyPod>(
  pods: T[],
  context: PolicyContext,
): T[] {
  return representatives(pods, context).map(([pod]) => pod)
}

// Whether an entry limits peers. An empty namespaceSelector (and empty podSelector) points to every
// Pod, so it does not limit.
const limitsPeer = ({ ipBlock, namespaces, pods }: Peer): boolean =>
  ipBlock !== null ||
  namespaces === null ||
  namespaces.length > 0 ||
  (pods !== null && pods.length > 0)

// Whether it may communicate with any Pod in that direction. An empty string if not selected; the
// port sentence if some rule does not limit peers (" on TCP 80", empty if ports are not limited).
// Null if there are only rules that limit peers.
export function openToAny(
  direction: Direction,
  self: PolicyPod,
  context: PolicyContext,
): string | null {
  const policies = selecting(direction, self, context)
  if (policies.length === 0) return ""
  const rules = policies
    .flatMap((policy) => policy[direction] ?? [])
    .filter(
      ({ peers }) => peers === null || peers.some((peer) => !limitsPeer(peer)),
    )
  if (rules.length === 0) return null
  return rules.some(({ ports }) => ports === null)
    ? ""
    : portsText(rules.flatMap(({ ports }) => ports ?? []))
}

// Whether a policy selecting self has a rule that limits peers, allows peer and opens part of sure
// (the ports that actually pass).
const namesPeer = (
  direction: Direction,
  self: PolicyPod,
  peer: PolicyPod,
  destination: PolicyPod,
  sure: PortSet,
  context: PolicyContext,
): boolean =>
  selecting(direction, self, context).some((policy) =>
    (policy[direction] ?? []).some(
      ({ peers, ports }) =>
        peers?.some(
          (entry) =>
            limitsPeer(entry) &&
            peerMatches(entry, self.namespace, peer, context) === true,
        ) && !noPorts(intersect(portRanges(ports, destination), sure)),
    ),
  )

// Whether traffic from some Pod in from to some Pod in to is allowed by a rule on either side that
// limits peers. false for pairs that pass merely for lack of restrictions and pairs that pass only
// by rules not limiting peers.
export function allowsByName(
  from: PolicyPod[],
  to: PolicyPod[],
  context: PolicyContext,
): boolean {
  const receivers = representativePods(to, context)
  return representativePods(from, context).some((sender) =>
    receivers.some((receiver) => {
      if (sender === receiver || sender.hostNetwork || receiver.hostNetwork)
        return false
      const { sure } = passing(evaluate(sender, receiver, context))
      return (
        namesPeer("egress", sender, receiver, receiver, sure, context) ||
        namesPeer("ingress", receiver, sender, receiver, sure, context)
      )
    }),
  )
}

// Combines traffic from some Pod in from to some Pod in to. Traffic to itself is not counted. Null
// if there is no pair. decide is the judgment for one pair, replaced when examining a single port.
export function accessBetween<T extends PolicyPod, U extends PolicyPod>(
  from: T[],
  to: U[],
  context: PolicyContext,
  decide: (from: T, to: U) => Verdict = (sender, receiver) =>
    verdict(sender, receiver, context),
): Access | null {
  const receivers = representatives(to, context)
  const verdicts = new Map<string, Verdict>()
  for (const [sender, senderKey] of representatives(from, context)) {
    for (const [receiver, receiverKey] of receivers) {
      if ((sender as PolicyPod) === receiver) continue
      const key = `${senderKey}\n${receiverKey}`
      if (!verdicts.has(key)) {
        verdicts.set(key, decide(sender, receiver))
      }
    }
  }
  if (verdicts.size === 0) return null
  const found = [...verdicts.values()]
  const allowed = found.filter((entry) => entry.state === "allowed")
  const blocked = found.filter((entry) => entry.state === "blocked")
  const unknown = found.filter((entry) => entry.state === "unknown")
  const policies = [...allowed, ...blocked].flatMap((entry) => entry.policies)
  // If even one pair passes, it is partial, whether the rest are blocked or undecidable. Making it
  // unknown just because undecidable pairs are mixed in would hide that some pairs certainly pass.
  const state: AccessState =
    allowed.length > 0 && (blocked.length > 0 || unknown.length > 0)
      ? "partial"
      : unknown.length > 0
        ? "unknown"
        : blocked.length > 0
          ? "blocked"
          : policies.length > 0
            ? "allowed"
            : "open"
  // Of the undecidable pairs, those whose possibly passing ports are limited.
  const limited = unknown.flatMap(({ ports, reason }) =>
    ports === null ? [] : [`${ports}: ${reason}`],
  )
  return {
    state,
    byPolicy: allowed.some((entry) => entry.policies.length > 0),
    ports: [...new Set(allowed.map((entry) => entry.ports))],
    maybe: [
      ...new Set([
        ...allowed.flatMap(({ maybe }) =>
          maybe ? [`${maybe.ports}: ${maybe.why}`] : [],
        ),
        ...(state === "unknown" ? limited : []),
      ]),
    ],
    hasBlocked: blocked.length > 0,
    policies: [...new Set(policies)],
    reasons: [
      ...new Set([
        ...blocked.map((entry) => entry.reason),
        ...unknown.flatMap(({ ports, reason }) =>
          ports === null ? [reason] : [],
        ),
        ...(state === "partial"
          ? limited.map((entry) => `cannot tell for ${entry}`)
          : []),
      ]),
    ],
  }
}

// The sentence of undecidable ports and reasons. Empty if none.
export const maybeLabel = ({ maybe }: Pick<Access, "maybe">): string =>
  maybe.length > 0 ? `cannot tell for ${maybe.join("; ")}` : ""

// Turns the traffic summary into a one-line sentence shown in the UI.
export function accessLabel(access: Access): string {
  const policies =
    access.policies.length > 0 ? ` (${access.policies.join(", ")})` : ""
  const ports = access.ports.join("; ")
  const maybe = access.maybe.length > 0 ? `; ${maybeLabel(access)}` : ""
  switch (access.state) {
    case "open":
      return "not restricted"
    case "allowed":
      return `allowed on ${ports}${policies}${maybe}`
    case "partial":
      // So that whether the remaining Pods are blocked or undecidable can be read from the map row
      // mark's sentence alone.
      return `allowed for some pods only, on ${ports}${policies}${maybe}; other pods: ${access.reasons.join("; ")}`
    case "blocked":
      return `blocked: ${access.reasons.join("; ")}${policies}`
    default:
      return access.reasons.length > 0
        ? `cannot tell: ${access.reasons.join("; ")}${maybe}`
        : maybeLabel(access)
  }
}

// Whether traffic with outside the cluster is allowed in that direction. Returns the per-Pod
// results without duplicates. Peers chosen by selector are Pods inside the cluster, so only rules
// not limiting peers and ipBlock apply to outside.
export function externalAccess(
  direction: Direction,
  pods: PolicyPod[],
  context: PolicyContext,
): string[] {
  const results = pods.map((pod) => {
    const policies = selecting(direction, pod, context)
    if (policies.length === 0) return "not restricted"
    // How it acts on Pods using the node network differs by CNI.
    if (pod.hostNetwork) return "cannot tell (host network pod)"
    // any is a rule limiting neither peers nor ports. The judgment uses any, and only text is used
    // for display.
    const allowed = policies
      .flatMap((policy) => policy[direction] ?? [])
      .flatMap((rule): { any: boolean; text: string }[] => {
        const ports = portsText(rule.ports)
        // A rule not limiting peers allows outside too.
        if (rule.peers === null) {
          return [{ any: rule.ports === null, text: `any address${ports}` }]
        }
        return rule.peers.flatMap((peer) => {
          return peer.ipBlock
            ? [{ any: false, text: `${ipBlockText(peer.ipBlock)}${ports}` }]
            : []
        })
      })
    if (allowed.some((entry) => entry.any)) return "allowed"
    return allowed.length > 0
      ? [...new Set(allowed.map((entry) => entry.text))].join("; ")
      : "blocked"
  })
  return [...new Set(results)]
}

// A comparable form of externalAccess. selected is whether it is selected in that direction. rules
// are the rules allowing outside, listed without differences in writing order. "any" if there is a
// rule limiting neither peers nor ports, or if not selected.
export function externalRules(
  direction: Direction,
  pod: PolicyPod,
  context: PolicyContext,
): { selected: boolean; rules: "any" | string[] } {
  const policies = selecting(direction, pod, context)
  if (policies.length === 0) return { selected: false, rules: "any" }
  const rules = policies
    .flatMap((policy) => policy[direction] ?? [])
    .flatMap((rule) => {
      const ports =
        rule.ports?.map((port) =>
          JSON.stringify([port.protocol, port.port, port.endPort]),
        ) ?? null
      const at = ports && [...new Set(ports)].sort()
      return rule.peers === null
        ? [at === null ? "any" : JSON.stringify([null, at])]
        : rule.peers.flatMap(({ ipBlock }) =>
            ipBlock
              ? [JSON.stringify([ipBlock.cidr, [...ipBlock.except].sort(), at])]
              : [],
          )
    })
  return {
    selected: true,
    rules: rules.includes("any") ? "any" : [...new Set(rules)].sort(),
  }
}

export const ipBlockText = ({ cidr, except }: IpBlock): string =>
  `${cidr}${except.length > 0 ? ` except ${except.join(", ")}` : ""}`

// Turns a rule's port entries into a sentence as written (ports referred to by name stay names).
// Empty if ports are not limited.
function portsText(ports: PortRule[] | null): string {
  if (ports === null) return ""
  const texts = ports.map(({ port, endPort, protocol }) =>
    port === null
      ? `${protocol} (all ports)`
      : `${protocol} ${port}${endPort === null ? "" : `-${endPort}`}`,
  )
  return ` on ${[...new Set(texts)].join(", ")}`
}
