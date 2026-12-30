import { accessSentence, NODE_DNS_NOTE, portAccess } from "@/domain/cluster-dns"
import {
  externalAccess,
  type PolicyContext,
  type PolicyPod,
  type PortRef,
  type Verdict,
  verdictAt,
} from "@/domain/network-policy"
import { plural } from "@/domain/plural"
import {
  type Explanation,
  explainBlocked,
  type RuleLines,
} from "@/domain/policy-explain"
import {
  type PodPort,
  podPortFor,
  type ServicePort,
} from "@/domain/service-ports"
import type { StageResult } from "@/domain/service-stages"
import type { Stage, StageItem, StageState } from "@/domain/stages"

// Judgment of the stages traced from a Pod to a destination based on configuration. No actual
// communication.

export type NamedPod = PolicyPod & { name: string }

export const stageOf = (
  id: string,
  title: string,
  { state, text, reasons }: StageResult,
  items: StageItem[] = [],
): Stage => ({ id, title, state, text, notes: reasons, items })

// With a headless Service or a destination pointing directly to a Pod, there is no port
// translation. The destination port is used as the Pod port as is.
// ports are the Service ports. Empty if not going through a Service. whole is whether all
// responding destination Pods were read.
export function podPortResult(
  wanted: number,
  ports: readonly ServicePort[],
  pods: readonly { ports: readonly PodPort[] }[],
  whole: boolean,
): StageResult {
  const declares = (pod: { ports: readonly PodPort[] }) =>
    pod.ports.some(
      ({ port, protocol }) => port === wanted && protocol === "TCP",
    )
  const tcp = ports.filter(({ protocol }) => protocol === "TCP")
  const targets = (port: ServicePort) => [
    ...new Set(
      pods.length === 0
        ? [typeof port.targetPort === "number" ? port.targetPort : null]
        : pods.map((pod) => podPortFor(port, pod.ports)),
    ),
  ]
  const changed = tcp
    .filter(({ port }) => port === wanted)
    .flatMap((port) => targets(port))
    .filter((target) => target !== null && target !== wanted)
  const known =
    (whole && pods.length > 0 && pods.every(declares)) ||
    tcp.some((port) => targets(port).every((target) => target === wanted))
  const reasons =
    changed.length > 0
      ? [
          `A headless Service does not translate ports: this connection goes to pod port ${wanted}, not ${changed.join(" or ")}.`,
        ]
      : []
  const text = `Goes straight to pod port ${wanted}`
  if (known) return { state: "done", text, reasons }
  if (pods.length === 0)
    return {
      state: "unknown",
      text: `${text}. No ready pod was read, so declared ports were not checked`,
      reasons,
    }
  const read = whole ? "" : " that was read"
  return {
    state: "unknown",
    text: `${text}, which ${
      pods.every(declares)
        ? `every pod${read} declares`
        : pods.some(declares)
          ? "only some pods declare"
          : `no container${read} declares`
    }`,
    reasons: [
      ...reasons,
      "A container can listen on a port that it does not declare.",
    ],
  }
}

const ruleText = (direction: string, { rule, peers, ports }: RuleLines) => {
  const failed = peers.map(({ conditions }) =>
    conditions
      .filter(({ holds }) => !holds)
      .map(({ want, actual }) => (actual ? `${want} (${actual})` : want))
      .join(", "),
  )
  return `${direction} rule ${rule} does not match: ${[...failed, ...ports].join("; ")}`
}

// The blocking policies and why their rules do not apply. One item per policy.
function blockingItems(explanations: Explanation[]): StageItem[] {
  const found = new Map<string, Set<string>>()
  for (const { sides, noShared } of explanations)
    for (const { direction, policies, allows } of sides) {
      const lines: [string, string][] = [
        ...policies.flatMap(({ name, rules }): [string, string][] =>
          rules.length === 0
            ? [[name, `No ${direction} rules, so it allows nothing.`]]
            : rules.map((rule) => [name, ruleText(direction, rule)]),
        ),
        ...(noShared
          ? allows.map(({ policy, ports }): [string, string] => [
              policy,
              `${direction} ${ports}`,
            ])
          : []),
      ]
      for (const [name, line] of lines)
        found.set(name, (found.get(name) ?? new Set()).add(line))
    }
  return [...found].map(([name, reasons]) =>
    policyItem(name, "failed", [...reasons]),
  )
}

function policyItem(
  policy: string,
  state: StageState,
  reasons: string[],
): StageItem {
  const [namespace, name] = policy.split("/")
  return {
    key: policy,
    label: `NetworkPolicy ${policy}`,
    target: {
      group: "networking.k8s.io",
      kind: "NetworkPolicy",
      namespace,
      name,
    },
    state,
    text: "",
    reasons,
    since: "",
    verb: "",
  }
}

export interface PolicyReads {
  context: PolicyContext
  // Namespaces whose policies could not be read or were not fully read, with reasons.
  unread: { namespace: string; reason: string; partial: boolean }[]
}

// Whether NetworkPolicy allows each responding destination Pod. service is passed only when the
// traffic goes through the Service IP.
export function policyResult(
  sender: NamedPod,
  receivers: readonly NamedPod[],
  portOf: (pod: NamedPod) => PortRef | null,
  service: { clusterIPs: string[]; port: PortRef } | null,
  { context, unread: all }: PolicyReads,
): StageResult & { items: StageItem[]; partly: boolean } {
  const others = receivers.filter(
    (pod) => pod.namespace !== sender.namespace || pod.name !== sender.name,
  )
  if (others.length === 0)
    return {
      state: receivers.length > 0 ? "done" : "unknown",
      text:
        receivers.length > 0
          ? "The only endpoint is this pod"
          : "The endpoints are not pods, so which policies apply can't be checked",
      reasons: [],
      items: [],
      partly: false,
    }
  // A namespace on neither side of the traffic, such as the DNS Service's namespace, does not
  // affect this judgment.
  const unread = all.filter(({ namespace }) =>
    [sender, ...others].some((pod) => pod.namespace === namespace),
  )
  const found = others.map(
    (pod): { pod: NamedPod; at: PortRef | null; verdict: Verdict } => {
      const at = portOf(pod)
      return {
        pod,
        at,
        verdict: at
          ? verdictAt(sender, pod, context, at, service)
          : { state: "unknown", reason: "pod port not known", ports: null },
      }
    },
  )
  const blocked = found.filter(({ verdict }) => verdict.state === "blocked")
  const unknown = found.flatMap(({ verdict }) =>
    verdict.state === "unknown" ? [verdict.reason] : [],
  )
  const gaps = unread.map(
    ({ namespace, reason }) =>
      `NetworkPolicies in namespace ${namespace}: ${reason}`,
  )
  // Allows are additive, so a policy not fully read might allow it.
  const partial = unread.some((entry) => entry.partial)
  if (blocked.length > 0) {
    const all = blocked.length === others.length
    return {
      state: partial ? "unknown" : "failed",
      text: `${partial ? "Blocked in what was read, " : "Blocked "}for ${
        all
          ? others.length === 1
            ? `pod ${others[0].name}`
            : `all ${others.length} pods`
          : `${blocked.length} of ${others.length} pods`
      }`,
      reasons: gaps,
      partly: !all,
      items: blockingItems(
        blocked.flatMap(({ pod, at }) =>
          explainBlocked([sender], [pod], context, at ?? undefined),
        ),
      ),
    }
  }
  if (unknown.length > 0 || gaps.length > 0)
    return {
      state: "unknown",
      text:
        unknown.length > 0
          ? `Cannot tell for ${plural(unknown.length, "pod")}: ${[...new Set(unknown)].join("; ")}`
          : "Not blocked in what was read",
      reasons: gaps,
      items: [],
      partly: false,
    }
  const policies = [
    ...new Set(
      found.flatMap(({ verdict }) =>
        verdict.state === "allowed" ? verdict.policies : [],
      ),
    ),
  ]
  return {
    state: "done",
    text:
      policies.length === 0
        ? "Not restricted"
        : `Allowed for ${plural(others.length, "pod")}`,
    reasons: [],
    items: policies.map((policy) => policyItem(policy, "done", [])),
    partly: false,
  }
}

// Traffic to destinations outside the cluster. External IPs are not resolved, so whether they fall
// within range-limited rules cannot be decided.
export function externalPolicyResult(
  sender: NamedPod,
  { context, unread }: PolicyReads,
  // Whether it can be asserted that the destination is external. A Service or Pod in an unread
  // range would be subject to different rules.
  sure: boolean,
): StageResult {
  if (!sure) {
    const result = externalPolicyResult(sender, { context, unread }, true)
    return {
      ...result,
      state: "unknown",
      reasons: [
        ...result.reasons,
        "This applies only if the address is outside the cluster.",
      ],
    }
  }
  const own = unread.find(({ namespace }) => namespace === sender.namespace)
  const [access] = externalAccess("egress", [sender], context)
  const reasons = own
    ? [`NetworkPolicies in namespace ${own.namespace}: ${own.reason}`]
    : []
  if (own) return { state: "unknown", text: "Could not be decided", reasons }
  if (access === "blocked")
    return {
      state: "failed",
      text: "Egress to addresses outside the cluster is blocked",
      reasons,
    }
  if (access.startsWith("cannot tell"))
    return {
      state: "unknown",
      text: "Cannot tell for a host network pod",
      reasons,
    }
  return access === "not restricted" || access === "allowed"
    ? {
        state: "done",
        text: `Egress to addresses outside the cluster is ${access}`,
        reasons,
      }
    : {
        state: "unknown",
        text: `Egress outside the cluster is limited to: ${access}`,
        reasons,
      }
}

export interface DnsRead {
  namespace: string
  name: string
  clusterIPs: string[]
  ports: ServicePort[]
  pods: PolicyPod[]
}

// Traffic to the cluster DNS Service. Even if blocked, setups that answer DNS inside the node can
// still resolve names,
// so it is not asserted that names cannot be resolved.
export function dnsItem(
  sender: NamedPod,
  dns: DnsRead,
  { context, unread }: PolicyReads,
): { item: StageItem | null; notes: string[]; blocked: boolean } {
  const label = `${dns.namespace}/${dns.name}`
  const gaps = unread.filter(({ namespace }) =>
    [sender.namespace, dns.namespace].includes(namespace),
  )
  const ports = dns.ports.filter(({ port }) => port === 53)
  const found = ports.flatMap((port) => {
    const { label, access } = portAccess(
      port,
      { service: dns, pods: dns.pods },
      [sender],
      context,
    )
    return access ? [{ port, label, access }] : []
  })
  if (found.length === 0)
    return {
      item: null,
      notes: [`Traffic to the DNS Service ${label} was not checked.`],
      blocked: false,
    }
  // TCP is used only for large responses.
  const main = found.filter(({ port }) => port.protocol === "UDP")
  const states = (main.length > 0 ? main : found).map(
    ({ access }) => access.state,
  )
  const partial = gaps.some((gap) => gap.partial)
  const blocked = states.includes("blocked") && !partial
  const open =
    gaps.length === 0 &&
    states.every((state) => state === "open" || state === "allowed")
  return {
    blocked,
    item: {
      key: "dns",
      label: `DNS Service ${label}`,
      target: {
        group: "",
        kind: "Service",
        namespace: dns.namespace,
        name: dns.name,
      },
      state: blocked ? "failed" : open ? "done" : "unknown",
      text: found
        .map(({ label, access }) => `${label}: ${accessSentence(access)}`)
        .join(". "),
      reasons: gaps.map(
        ({ namespace, reason }) =>
          `NetworkPolicies in namespace ${namespace}: ${reason}`,
      ),
      since: "",
      verb: "",
    },
    notes: open ? [] : [NODE_DNS_NOTE],
  }
}

// Summarizes the result in one sentence. Even if all stages are OK, it does not say it will
// connect.
export function traceSummary(stages: readonly Stage[]): string {
  const named = (state: StageState) =>
    stages.filter((stage) => stage.state === state).map(({ title }) => title)
  const failed = named("failed")
  if (failed.length > 0) return `Broken: ${failed.join(", ")}.`
  const unknown = named("unknown")
  return unknown.length > 0
    ? `No step is broken for certain, but this could not be decided: ${unknown.join(", ")}.`
    : "No problem found in the configuration that was read. This does not mean the connection works."
}

// The first Broken stage. partly are ids of stages where only part is Broken and it cannot be said
// to stop there.
export const stuckAt = (
  stages: readonly Stage[],
  partly: readonly string[] = [],
): string | null =>
  stages.find(({ id, state }) => state === "failed" && !partly.includes(id))
    ?.id ?? null
