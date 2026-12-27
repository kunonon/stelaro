import {
  allowances,
  allowsNothing,
  type Condition,
  conditionHolds,
  type Direction,
  evaluate,
  formatPorts,
  ipBlockFit,
  ipBlockText,
  judge,
  labelOf,
  noPorts,
  type Peer,
  type PolicyContext,
  type PolicyPod,
  type PortRef,
  type PortRule,
  peersMatch,
  representativePods,
  type Side,
  selecting,
  sideAt,
} from "@/domain/network-policy"

// Explains, for blocked traffic, which rule of which policy failed on which condition. The
// comparison functions of network-policy.ts are used so as not to disagree with the verdict.

// One written condition and the actual value.
export interface ConditionLine {
  want: string
  actual: string
  holds: boolean
  // When a Namespace label failed, that Namespace, so it can be opened to check the labels.
  namespace: string
}

export interface PeerLines {
  // Both namespaceSelector and podSelector are present and both must be satisfied.
  both: boolean
  conditions: ConditionLine[]
}

export interface RuleLines {
  // Number in manifest order. From 1.
  rule: number
  // Conditions per from or to element of rules whose peer did not match. Empty when the peer
  // matches.
  peers: PeerLines[]
  // Why it failed on ports although the peer matches.
  ports: string[]
}

export interface SideLines {
  direction: Direction
  // The Pod on that side (shop/front-7c9d).
  pod: string
  // One of Not restricted, Allows TCP 8080, Blocks this traffic, Cannot tell: ipBlock rule.
  result: string
  // Rules per policy on the blocking side. Empty on the non-blocking side.
  policies: { name: string; rules: RuleLines[] }[]
  // Allowed ports per policy, listed when ports of the two sides do not overlap.
  allows: { policy: string; ports: string }[]
}

export interface Explanation {
  // The example Pod pair.
  from: string
  to: string
  sides: SideLines[]
  // Both sides have allowed ports but no overlap.
  noShared: boolean
}

type NamedPod = PolicyPod & { name: string }

// Conditions in a readable form for reason sentences. Separate from the form passable to kubectl -l
// (labelSelectorText in overview.ts).
export function conditionText({ key, operator, values }: Condition): string {
  switch (operator) {
    case "In":
      return values.length === 1
        ? `${key}=${values[0]}`
        : `${key} in (${values.join(", ")})`
    case "NotIn":
      return `${key} not in (${values.join(", ")})`
    case "Exists":
      return `${key} exists`
    case "DoesNotExist":
      return `${key} does not exist`
    default:
      return `${key} ${operator} ${values.join(", ")}`
  }
}

// Returns explanations of blocked pairs, only those with different reason content. Does not split
// on differences only in Pod name, IP or pod-template-hash. ponytail: builds and compares one
// explanation per blocked pair. Called only when opened. If heavy between namespaces with many
// Pods, sample the pairs.
export function explainBlocked<T extends NamedPod>(
  from: T[],
  to: T[],
  context: PolicyContext,
  // If passed, explains only traffic to that port.
  port?: PortRef,
): Explanation[] {
  const found = new Map<string, Explanation>()
  const receivers = representativePods(to, context)
  for (const sender of representativePods(from, context)) {
    for (const receiver of receivers) {
      if (sender === receiver) continue
      if (judge(evaluate(sender, receiver, context), port).state !== "blocked")
        continue
      const key = JSON.stringify(explain(sender, receiver, context, true, port))
      if (!found.has(key))
        found.set(key, explain(sender, receiver, context, false, port))
    }
  }
  return [...found.values()]
}

// With masked, masks values that differ only per Pod (name, IP, pod-template-hash). Used to merge
// pairs with the same reason.
function explain(
  from: NamedPod,
  to: NamedPod,
  context: PolicyContext,
  masked: boolean,
  at?: PortRef,
): Explanation {
  const found = evaluate(from, to, context)
  const [egress, ingress] = [found.egress, found.ingress].map((side) =>
    at ? sideAt(side, at) : side,
  )
  const noShared = !allowsNothing(egress) && !allowsNothing(ingress)
  const nameOf = (pod: NamedPod) => (masked ? "" : pod.name)
  const sideLines = (
    direction: Direction,
    side: Side,
    self: NamedPod,
    peer: NamedPod,
  ): SideLines => ({
    direction,
    pod: `${self.namespace}/${nameOf(self)}`,
    result: resultOf(side),
    policies: allowsNothing(side)
      ? selecting(direction, self, context).map((policy) => ({
          name: policy.name,
          rules: (policy[direction] ?? []).map((rule, index) => {
            const matched = peersMatch(
              rule.peers,
              self.namespace,
              peer,
              context,
            )
            return {
              rule: index + 1,
              peers:
                matched === false
                  ? (rule.peers ?? []).map((entry) =>
                      peerLines(entry, self.namespace, peer, context, masked),
                    )
                  : [],
              // The peer matches on the blocking side when a named port cannot be resolved.
              ports:
                matched === false
                  ? []
                  : (rule.ports ?? []).map((port) =>
                      portReason(
                        port,
                        to,
                        nameOf(to),
                        matched === true ? "matches" : "may match",
                        at,
                      ),
                    ),
            }
          }),
        }))
      : [],
    allows: noShared
      ? allowances(direction, self, peer, to, context).map(
          ({ policy, ports, why }) => ({
            policy,
            ports: `${why ? "may allow" : "allows"} ${formatPorts(ports)}${why ? `, cannot tell: ${why}` : ""}`,
          }),
        )
      : [],
  })
  return {
    from: nameOf(from),
    to: nameOf(to),
    sides: [
      sideLines("egress", egress, from, to),
      sideLines("ingress", ingress, to, from),
    ],
    noShared,
  }
}

function resultOf({ policies, sure, possible }: Side): string {
  if (policies.length === 0) return "Not restricted"
  if (!noPorts(sure)) return `Allows ${formatPorts(sure)}`
  return possible.length === 0
    ? "Blocks this traffic"
    : `Cannot tell: ${[...new Set(possible.map(({ why }) => why))].join(", ")}`
}

function peerLines(
  peer: Peer,
  policyNamespace: string,
  pod: NamedPod,
  context: PolicyContext,
  masked: boolean,
): PeerLines {
  const { ipBlock, namespaces, pods } = peer
  const name = masked ? "" : pod.name
  if (ipBlock !== null) {
    return {
      both: false,
      conditions: pod.ips.map((ip) => {
        const fit = ipBlockFit(ipBlock, ip)
        const shown = `pod IP ${masked ? "" : ip}`
        return {
          want: `ipBlock: ${ipBlockText(ipBlock)}`,
          actual:
            fit.fit === "except"
              ? `${shown} is in the except range ${fit.range}`
              : `${shown} is outside this range`,
          holds: false,
          namespace: "",
        }
      }),
    }
  }
  const lines = (
    selector: string,
    conditions: Condition[],
    any: string,
    // undefined for labels not read.
    labels: Record<string, string> | undefined,
    owner: string,
    namespace = "",
  ): ConditionLine[] =>
    conditions.length === 0
      ? [
          {
            want: `${selector}: ${any}`,
            actual: "",
            holds: true,
            namespace: "",
          },
        ]
      : conditions.map((condition) => {
          const holds =
            labels !== undefined && conditionHolds(condition, labels)
          return {
            want: `${selector}: ${conditionText(condition)}`,
            actual: holds
              ? ""
              : labels === undefined
                ? `labels of ${owner} were not in the last read`
                : actualLabel(condition.key, labels, owner, masked),
            holds,
            namespace: holds ? "" : namespace,
          }
        })
  return {
    both: namespaces !== null && pods !== null,
    conditions: [
      ...(namespaces !== null
        ? lines(
            "namespaceSelector",
            namespaces,
            "any namespace",
            context.namespaces.get(pod.namespace),
            `namespace ${pod.namespace}`,
            pod.namespace,
          )
        : // without namespaceSelector, refers only to Pods in the policy's namespace
          pod.namespace === policyNamespace
          ? []
          : [
              {
                want: `No namespaceSelector, so only pods in namespace ${policyNamespace} match.`,
                actual: `This pod is in ${pod.namespace}.`,
                holds: false,
                namespace: "",
              },
            ]),
      ...(pods !== null
        ? lines("podSelector", pods, "any pod", pod.labels, `pod ${name}`)
        : []),
    ],
  }
}

function actualLabel(
  key: string,
  labels: Record<string, string>,
  owner: string,
  masked: boolean,
): string {
  const value = labelOf(labels, key)
  if (value === undefined) return `${owner} has no label ${key}`
  // Differences only in values that change per ReplicaSet do not split reasons.
  return `${owner} has ${key}=${masked && key === "pod-template-hash" ? "" : value}`
}

function portReason(
  { port, endPort, protocol }: PortRule,
  destination: PolicyPod,
  name: string,
  match: string,
  at?: PortRef,
): string {
  const other = destination.ports.find((entry) => entry.name === port)
  // Only one port is being examined, and the rule opens a different port.
  if (at && (typeof port === "number" || other?.protocol === protocol)) {
    const allowed = other
      ? `${protocol} ${other.port}`
      : `${protocol} ${port}${endPort === null ? "" : `-${endPort}`}`
    return `The peer ${match}, but the rule allows ${allowed}, not ${at.protocol} ${at.port}.`
  }
  if (at && port === null)
    return `The peer ${match}, but the rule allows only ${protocol}, not ${at.protocol}.`
  return other
    ? `The peer ${match}, but port "${port}" of pod ${name} is ${other.protocol} and the rule allows ${protocol}.`
    : `The peer ${match}, but pod ${name} has no port named "${port}".`
}
