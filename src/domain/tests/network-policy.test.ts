import { expect, it } from "vitest"
import {
  accessBetween,
  accessLabel,
  evaluate,
  externalAccess,
  isolatedBy,
  isSelected,
  judge,
  matchesSelector,
  type PolicyPod,
  type PolicySource,
  podSignature,
  policyContext,
  representativePods,
  verdict,
} from "@/domain/network-policy"

function pod(
  namespace: string,
  labels: Record<string, string>,
  extra: Partial<PolicyPod> = {},
): PolicyPod {
  const base = {
    namespace,
    labels,
    hostNetwork: false,
    ips: [],
    ports: [],
    ...extra,
  }
  return { ...base, signature: podSignature(base) }
}

const namespace = (
  name: string,
  labels: Record<string, string> = {},
): PolicySource => ({
  metadata: {
    name,
    labels: { "kubernetes.io/metadata.name": name, ...labels },
  },
})

const policy = (
  namespaceName: string,
  name: string,
  spec: unknown,
): PolicySource => ({ metadata: { name, namespace: namespaceName }, spec })

const NAMESPACES = [
  namespace("shop", { team: "shop" }),
  namespace("ops", { team: "ops" }),
  namespace("other"),
]

const web = pod("shop", { app: "web" })
const api = pod("shop", { app: "api" })
const db = pod("shop", { app: "db" })
const tool = pod("ops", { app: "tool" })
const stranger = pod("other", { app: "tool" })

const contextOf = (...policies: PolicySource[]) =>
  policyContext(policies, NAMESPACES)

it("an empty selector matches everything, and all conditions must be satisfied", () => {
  const labels = { app: "web", tier: "front" }
  expect(matchesSelector({}, labels)).toBe(true)
  expect(matchesSelector(undefined, labels)).toBe(true)
  expect(matchesSelector({ matchLabels: { app: "web" } }, labels)).toBe(true)
  expect(
    matchesSelector({ matchLabels: { app: "web", tier: "back" } }, labels),
  ).toBe(false)
  const expression = (operator: string, key: string, values?: string[]) => ({
    matchExpressions: [{ key, operator, values }],
  })
  expect(matchesSelector(expression("In", "tier", ["front"]), labels)).toBe(
    true,
  )
  expect(matchesSelector(expression("In", "tier", ["back"]), labels)).toBe(
    false,
  )
  expect(matchesSelector(expression("Exists", "tier"), labels)).toBe(true)
  expect(matchesSelector(expression("DoesNotExist", "tier"), labels)).toBe(
    false,
  )
  // NotIn and DoesNotExist also match labels without that key.
  expect(matchesSelector(expression("NotIn", "env", ["dev"]), labels)).toBe(
    true,
  )
  expect(matchesSelector(expression("NotIn", "tier", ["front"]), labels)).toBe(
    false,
  )
  expect(matchesSelector(expression("DoesNotExist", "env"), labels)).toBe(true)
  // Satisfies both matchLabels and matchExpressions.
  expect(
    matchesSelector(
      { matchLabels: { app: "web" }, ...expression("Exists", "env") },
      labels,
    ),
  ).toBe(false)
  // Keys with names that objects have by nature, like constructor, are not treated as present.
  expect(matchesSelector(expression("Exists", "constructor"), labels)).toBe(
    false,
  )
})

it("without policies, nothing between any Pods is restricted", () => {
  expect(verdict(web, db, contextOf())).toEqual({
    state: "allowed",
    ports: "all ports",
    policies: [],
    maybe: null,
  })
  expect(accessBetween([web], [db], contextOf())?.state).toBe("open")
})

it("a policy selecting a Pod with no rules denies everything in that direction", () => {
  // Both a missing and an empty ingress deny all incoming traffic.
  for (const spec of [
    { podSelector: {}, policyTypes: ["Ingress"] },
    { podSelector: {}, policyTypes: ["Ingress"], ingress: [] },
  ]) {
    const context = contextOf(policy("shop", "deny", spec))
    expect(verdict(tool, web, context)).toEqual({
      state: "blocked",
      reason: "no ingress rule allows it",
      policies: ["shop/deny"],
    })
    // Unreachable even from Pods in the same namespace.
    expect(verdict(api, web, context).state).toBe("blocked")
    // The sending direction is not restricted.
    expect(verdict(web, tool, context).state).toBe("allowed")
  }
})

it("an empty rule ({}) allows everything in that direction", () => {
  const context = contextOf(
    policy("shop", "allow-all", {
      podSelector: {},
      policyTypes: ["Ingress"],
      ingress: [{}],
    }),
  )
  expect(verdict(stranger, web, context)).toEqual({
    state: "allowed",
    ports: "all ports",
    policies: ["shop/allow-all"],
    maybe: null,
  })
  // An empty list of peers also means all peers.
  const empty = contextOf(
    policy("shop", "allow-all", {
      podSelector: {},
      policyTypes: ["Ingress"],
      ingress: [{ from: [], ports: [] }],
    }),
  )
  expect(verdict(stranger, web, empty).state).toBe("allowed")
})

it("without policyTypes, always acts on ingress, and on egress only when there are rules", () => {
  const ingressOnly = contextOf(policy("shop", "p", { podSelector: {} }))
  expect(isolatedBy("ingress", web, ingressOnly)).toEqual(["shop/p"])
  expect(isolatedBy("egress", web, ingressOnly)).toEqual([])

  const withEgress = contextOf(
    policy("shop", "p", { podSelector: {}, egress: [{}] }),
  )
  expect(isolatedBy("egress", web, withEgress)).toEqual(["shop/p"])

  // A policy with only Egress in policyTypes does not act on ingress.
  const egressOnly = contextOf(
    policy("shop", "p", { podSelector: {}, policyTypes: ["Egress"] }),
  )
  expect(isolatedBy("ingress", web, egressOnly)).toEqual([])
  expect(verdict(web, tool, egressOnly).state).toBe("blocked")
  expect(verdict(tool, web, egressOnly).state).toBe("allowed")
})

it("isSelected returns whether selected per direction, even for Pods using the node network", () => {
  const agent = pod("shop", { app: "agent" }, { hostNetwork: true })
  const context = contextOf(
    policy("shop", "agent-in", {
      podSelector: { matchLabels: { app: "agent" } },
      policyTypes: ["Ingress"],
    }),
  )
  expect(isSelected("ingress", agent, context)).toBe(true)
  expect(isSelected("egress", agent, context)).toBe(false)
  // Even when selected, it is not said to be restricted.
  expect(isolatedBy("ingress", agent, context)).toEqual([])
  expect(isSelected("ingress", web, context)).toBe(false)
  expect(isSelected("ingress", agent, contextOf())).toBe(false)
})

it("a policy selects only Pods in the same namespace that match podSelector", () => {
  const context = contextOf(
    policy("shop", "db-only", {
      podSelector: { matchLabels: { app: "db" } },
      policyTypes: ["Ingress"],
    }),
  )
  expect(isolatedBy("ingress", db, context)).toEqual(["shop/db-only"])
  expect(isolatedBy("ingress", web, context)).toEqual([])
  // Pods with the same labels in another namespace are not selected.
  expect(isolatedBy("ingress", pod("ops", { app: "db" }), context)).toEqual([])
  // A policy without podSelector selects every Pod in the namespace.
  const all = contextOf(policy("shop", "all", { policyTypes: ["Ingress"] }))
  expect(isolatedBy("ingress", web, all)).toEqual(["shop/all"])
})

it("a peer entry looks at the same namespace with only podSelector, and at the given namespaces with namespaceSelector", () => {
  const fromPeers = (...from: unknown[]) =>
    contextOf(
      policy("shop", "p", {
        podSelector: { matchLabels: { app: "db" } },
        policyTypes: ["Ingress"],
        ingress: [{ from }],
      }),
    )
  // podSelector only: Pods in the same namespace as the policy.
  const sameNamespace = fromPeers({
    podSelector: { matchLabels: { app: "tool" } },
  })
  expect(verdict(pod("shop", { app: "tool" }), db, sameNamespace).state).toBe(
    "allowed",
  )
  expect(verdict(tool, db, sameNamespace).state).toBe("blocked")

  // namespaceSelector only: every Pod in that namespace.
  const byNamespace = fromPeers({
    namespaceSelector: { matchLabels: { team: "ops" } },
  })
  expect(verdict(tool, db, byNamespace).state).toBe("allowed")
  expect(verdict(stranger, db, byNamespace).state).toBe("blocked")
  expect(verdict(api, db, byNamespace).state).toBe("blocked")

  // Both in one entry: that Pod in that namespace (AND).
  const both = fromPeers({
    namespaceSelector: { matchLabels: { team: "ops" } },
    podSelector: { matchLabels: { app: "tool" } },
  })
  expect(verdict(tool, db, both).state).toBe("allowed")
  expect(verdict(pod("ops", { app: "x" }), db, both).state).toBe("blocked")
  expect(verdict(stranger, db, both).state).toBe("blocked")

  // Separate entries: matching either is enough (OR).
  const either = fromPeers(
    { namespaceSelector: { matchLabels: { team: "ops" } } },
    { podSelector: { matchLabels: { app: "api" } } },
  )
  expect(verdict(pod("ops", { app: "x" }), db, either).state).toBe("allowed")
  expect(verdict(api, db, either).state).toBe("allowed")
  expect(verdict(web, db, either).state).toBe("blocked")

  // An empty namespaceSelector is every namespace. An empty podSelector is every Pod in the same
  // namespace.
  expect(
    verdict(stranger, db, fromPeers({ namespaceSelector: {} })).state,
  ).toBe("allowed")
  const anyPod = fromPeers({ podSelector: {} })
  expect(verdict(web, db, anyPod).state).toBe("allowed")
  expect(verdict(tool, db, anyPod).state).toBe("blocked")
})

it("traffic passes only when both the sender's egress and the receiver's ingress allow it", () => {
  const ingress = policy("shop", "db-ingress", {
    podSelector: { matchLabels: { app: "db" } },
    policyTypes: ["Ingress"],
    ingress: [{ from: [{ podSelector: { matchLabels: { app: "api" } } }] }],
  })
  const egress = (to: unknown[]) =>
    policy("shop", "api-egress", {
      podSelector: { matchLabels: { app: "api" } },
      policyTypes: ["Egress"],
      egress: [{ to }],
    })
  // The receiver allows it, but the sender allows only other destinations.
  const blocked = contextOf(
    ingress,
    egress([{ podSelector: { matchLabels: { app: "web" } } }]),
  )
  expect(verdict(api, db, blocked)).toEqual({
    state: "blocked",
    reason: "no egress rule allows it",
    policies: ["shop/api-egress"],
  })
  const allowed = contextOf(
    ingress,
    egress([{ podSelector: { matchLabels: { app: "db" } } }]),
  )
  expect(verdict(api, db, allowed)).toEqual({
    state: "allowed",
    ports: "all ports",
    policies: ["shop/api-egress", "shop/db-ingress"],
    maybe: null,
  })
  // The allowances of policies selecting the same Pod add up.
  const added = contextOf(
    ingress,
    policy("shop", "db-from-web", {
      podSelector: { matchLabels: { app: "db" } },
      policyTypes: ["Ingress"],
      ingress: [{ from: [{ podSelector: { matchLabels: { app: "web" } } }] }],
    }),
  )
  expect(verdict(web, db, added).state).toBe("allowed")
  expect(verdict(api, db, added).state).toBe("allowed")
})

it("only the overlap of the ranges both sides allow passes", () => {
  const withPorts = (ingressPorts: unknown[], egressPorts?: unknown[]) =>
    contextOf(
      policy("shop", "db-ingress", {
        podSelector: { matchLabels: { app: "db" } },
        policyTypes: ["Ingress"],
        ingress: [{ ports: ingressPorts }],
      }),
      ...(egressPorts
        ? [
            policy("shop", "api-egress", {
              podSelector: { matchLabels: { app: "api" } },
              policyTypes: ["Egress"],
              egress: [{ ports: egressPorts }],
            }),
          ]
        : []),
    )
  // Omitting protocol means TCP.
  expect(verdict(api, db, withPorts([{ port: 5432 }]))).toMatchObject({
    state: "allowed",
    ports: "TCP 5432",
  })
  // endPort is a range including both ends.
  expect(
    verdict(
      api,
      db,
      withPorts([{ port: 8000, endPort: 8080 }], [{ port: 8080 }]),
    ),
  ).toMatchObject({ state: "allowed", ports: "TCP 8080" })
  // Omitting port means every port of that protocol.
  expect(
    verdict(
      api,
      db,
      withPorts([{ protocol: "UDP" }], [{ protocol: "UDP", port: 53 }]),
    ),
  ).toMatchObject({ state: "allowed", ports: "UDP 53" })
  expect(verdict(api, db, withPorts([{ protocol: "UDP" }]))).toMatchObject({
    ports: "UDP (all ports)",
  })
  // Without overlap nothing passes. Different protocols do not overlap.
  expect(verdict(api, db, withPorts([{ port: 5432 }], [{ port: 53 }]))).toEqual(
    {
      state: "blocked",
      reason: "egress and ingress rules share no port",
      policies: ["shop/api-egress", "shop/db-ingress"],
    },
  )
  expect(
    verdict(api, db, withPorts([{ port: 53 }], [{ protocol: "UDP", port: 53 }]))
      .state,
  ).toBe("blocked")
})

it("looks up named ports from the container ports of the destination Pod", () => {
  const named = pod(
    "shop",
    { app: "db" },
    { ports: [{ name: "pg", port: 5432, protocol: "TCP" }] },
  )
  const context = contextOf(
    policy("shop", "db-ingress", {
      podSelector: { matchLabels: { app: "db" } },
      policyTypes: ["Ingress"],
      ingress: [{ ports: [{ port: "pg" }] }],
    }),
  )
  expect(verdict(api, named, context)).toMatchObject({
    state: "allowed",
    ports: "TCP 5432",
  })
  // A Pod without a port of that name has no port that passes.
  expect(verdict(api, db, context).state).toBe("blocked")
})

it("ipBlock is undecided when the Pod IP is in the range, and blocks when it is known not to be", () => {
  const context = contextOf(
    policy("shop", "api-egress", {
      podSelector: { matchLabels: { app: "api" } },
      policyTypes: ["Egress"],
      egress: [
        { to: [{ ipBlock: { cidr: "0.0.0.0/0", except: ["10.0.0.0/8"] } }] },
        { to: [{ podSelector: { matchLabels: { app: "db" } } }] },
      ],
    }),
  )
  const at = (...ips: string[]) => pod("ops", { app: "tool" }, { ips })
  // A peer allowed by selector is allowed even with ipBlock present.
  expect(verdict(api, db, context).state).toBe("allowed")
  // An IP inside the range: whether ipBlock applies to Pod-to-Pod traffic differs by CNI.
  expect(verdict(api, at("192.168.1.5"), context)).toEqual({
    state: "unknown",
    reason: "ipBlock rule",
    ports: null,
  })
  // An IP in except and an IP outside the range do not match on any CNI.
  expect(verdict(api, at("10.42.0.7"), context)).toEqual({
    state: "blocked",
    reason: "no egress rule allows it",
    policies: ["shop/api-egress"],
  })
  const narrow = contextOf(
    policy("shop", "api-egress", {
      podSelector: { matchLabels: { app: "api" } },
      policyTypes: ["Egress"],
      egress: [{ to: [{ ipBlock: { cidr: "203.0.113.0/24" } }] }],
    }),
  )
  expect(verdict(api, at("10.42.0.7"), narrow).state).toBe("blocked")
  expect(verdict(api, at("203.0.113.9"), narrow).state).toBe("unknown")
  expect(verdict(api, at("203.0.114.9"), narrow).state).toBe("blocked")
  // A Pod without an IP yet could be decided once it has one, so it is left undecided for that
  // reason.
  expect(verdict(api, at(), narrow)).toEqual({
    state: "unknown",
    reason: "no pod IP",
    ports: null,
  })
  // Does not match a CIDR of a different family (IPv4 and IPv6).
  expect(verdict(api, at("fd00::7"), narrow).state).toBe("blocked")
  const v6 = contextOf(
    policy("shop", "api-egress", {
      podSelector: { matchLabels: { app: "api" } },
      policyTypes: ["Egress"],
      egress: [{ to: [{ ipBlock: { cidr: "2001:db8::/64" } }] }],
    }),
  )
  expect(verdict(api, at("10.42.0.7"), v6).state).toBe("blocked")
  expect(externalAccess("egress", [api], context)).toEqual([
    "0.0.0.0/0 except 10.0.0.0/8",
  ])

  // When there are policies using ipBlock, Pods with the same labels are examined per IP.
  expect(
    accessBetween([api], [at("10.42.0.7"), at("192.168.1.5")], context)?.state,
  ).toBe("unknown")
  expect(
    accessBetween([api], [at("10.42.0.7"), at("10.42.0.8")], context)?.state,
  ).toBe("blocked")
})

it("ipBlock also evaluates IPv6 ranges and except, expanding the :: abbreviation", () => {
  const egressTo = (ipBlock: unknown) =>
    contextOf(
      policy("shop", "api-egress", {
        podSelector: { matchLabels: { app: "api" } },
        policyTypes: ["Egress"],
        egress: [{ to: [{ ipBlock }] }],
      }),
    )
  const at = (...ips: string[]) => pod("ops", { app: "tool" }, { ips })
  const v6 = egressTo({ cidr: "2001:db8::/64", except: ["2001:db8::/120"] })
  // Inside the range is left undecided, as above.
  expect(verdict(api, at("2001:db8::1:7"), v6)).toEqual({
    state: "unknown",
    reason: "ipBlock rule",
    ports: null,
  })
  // Inside except and outside the range are blocked.
  expect(verdict(api, at("2001:db8::7"), v6).state).toBe("blocked")
  expect(verdict(api, at("2001:db9::7"), v6).state).toBe("blocked")
  // Reads the position of :: (start, middle, end) and the unabbreviated form as the same number.
  expect(verdict(api, at("::1"), egressTo({ cidr: "::/127" })).state).toBe(
    "unknown",
  )
  expect(verdict(api, at("::2"), egressTo({ cidr: "::/127" })).state).toBe(
    "blocked",
  )
  expect(
    verdict(api, at("fd00:0:0:0:0:0:0:7"), egressTo({ cidr: "fd00::/16" }))
      .state,
  ).toBe("unknown")
  expect(
    verdict(api, at("fd00:1::"), egressTo({ cidr: "fd00:1::/32" })).state,
  ).toBe("unknown")
  expect(
    verdict(api, at("fd00:2::"), egressTo({ cidr: "fd00:1::/32" })).state,
  ).toBe("blocked")
  // Does not match a CIDR of a different family.
  expect(verdict(api, at("10.42.0.7"), v6).state).toBe("blocked")
  expect(
    verdict(api, at("2001:db8::1:7"), egressTo({ cidr: "10.0.0.0/8" })).state,
  ).toBe("blocked")
  // An unreadable CIDR is left undecided, as above.
  expect(
    verdict(api, at("10.42.0.7"), egressTo({ cidr: "10.0.0.0/40" })),
  ).toEqual({ state: "unknown", reason: "ipBlock rule", ports: null })
  // An unreadable IP (a form ending in IPv4 notation, or with a zone) is left undecided too.
  expect(
    verdict(api, at("::ffff:10.0.0.1"), egressTo({ cidr: "10.0.0.0/8" })).state,
  ).toBe("unknown")
  expect(
    verdict(api, at("fe80::1%eth0"), egressTo({ cidr: "fd00::/8" })).state,
  ).toBe("unknown")
})

it("a dual-stack Pod is undecided if any one IP is in the range", () => {
  const context = contextOf(
    policy("shop", "api-egress", {
      podSelector: { matchLabels: { app: "api" } },
      policyTypes: ["Egress"],
      egress: [{ to: [{ ipBlock: { cidr: "fd00::/8" } }] }],
    }),
  )
  const dual = (...ips: string[]) => pod("ops", { app: "tool" }, { ips })
  // IPv4 is outside the range, IPv6 inside.
  expect(verdict(api, dual("10.42.0.7", "fd00::7"), context)).toEqual({
    state: "unknown",
    reason: "ipBlock rule",
    ports: null,
  })
  // Blocked if both are outside the range.
  expect(verdict(api, dual("10.42.0.7", "2001:db8::7"), context).state).toBe(
    "blocked",
  )
})

it("gives the missing IP as the reason when egress and ingress differ in why they cannot decide", () => {
  const context = contextOf(
    policy("ops", "tool-egress", {
      podSelector: { matchLabels: { app: "tool" } },
      policyTypes: ["Egress"],
      egress: [{ to: [{ ipBlock: { cidr: "0.0.0.0/0" } }] }],
    }),
    policy("shop", "db-ingress", {
      podSelector: { matchLabels: { app: "db" } },
      policyTypes: ["Ingress"],
      ingress: [{ from: [{ ipBlock: { cidr: "192.168.0.0/16" } }] }],
    }),
  )
  const tool = pod("ops", { app: "tool" }, { ips: ["192.168.1.5"] })
  // For egress the destination db has no IP, and for ingress the sender's IP is in the range, so it
  // cannot be decided.
  expect(verdict(tool, db, context)).toEqual({
    state: "unknown",
    reason: "no pod IP",
    ports: null,
  })
  expect(verdict(tool, { ...db, ips: ["10.42.0.3"] }, context)).toEqual({
    state: "unknown",
    reason: "ipBlock rule",
    ports: null,
  })
  const access = accessBetween([tool], [db], context)
  if (access === null) throw new Error("there is no pair to communicate")
  // The reason is shown in the UI sentence too.
  expect(accessLabel(access)).toBe("cannot tell: no pod IP")
})

it("traffic with a Pod using the node network is unrestricted if neither direction is selected by a policy", () => {
  const host = pod("shop", { app: "agent" }, { hostNetwork: true })
  const open = {
    state: "allowed",
    ports: "all ports",
    policies: [],
    maybe: null,
  }
  expect(verdict(host, db, contextOf())).toEqual(open)
  expect(verdict(db, host, contextOf())).toEqual(open)
  expect(accessBetween([host], [db], contextOf())?.state).toBe("open")
  // The same applies when there are policies but neither Pod is selected.
  const others = contextOf(
    policy("shop", "web-only", {
      podSelector: { matchLabels: { app: "web" } },
      policyTypes: ["Ingress", "Egress"],
    }),
  )
  expect(verdict(host, db, others)).toEqual(open)
  expect(verdict(db, host, others)).toEqual(open)
})

it("traffic with a Pod using the node network is undecided if either direction is selected", () => {
  const host = pod("shop", { app: "agent" }, { hostNetwork: true })
  const denyAll = contextOf(
    policy("shop", "deny", { podSelector: {}, policyTypes: ["Ingress"] }),
  )
  const unknown = {
    state: "unknown",
    reason: "host network pod",
    ports: null,
  }
  // The receiver's ingress is selected.
  expect(verdict(db, host, denyAll)).toEqual(unknown)
  expect(verdict(host, db, denyAll)).toEqual(unknown)
  // Only the sender's egress is selected.
  const egressOnly = contextOf(
    policy("shop", "db-egress", {
      podSelector: { matchLabels: { app: "db" } },
      policyTypes: ["Egress"],
    }),
  )
  expect(verdict(db, host, egressOnly)).toEqual(unknown)
  // Policies of another namespace do not select it.
  const ops = pod("ops", { app: "agent" }, { hostNetwork: true })
  expect(verdict(ops, tool, denyAll).state).toBe("allowed")
  // Even when selected by a policy, it is not said to be restricted.
  expect(isolatedBy("ingress", host, denyAll)).toEqual([])
  expect(isolatedBy("ingress", db, denyAll)).toEqual(["shop/deny"])
})

it("only rules not limiting peers and ipBlock allow traffic outside the cluster", () => {
  expect(externalAccess("ingress", [web], contextOf())).toEqual([
    "not restricted",
  ])
  const selectorsOnly = contextOf(
    policy("shop", "p", {
      podSelector: {},
      policyTypes: ["Ingress", "Egress"],
      ingress: [{ from: [{ namespaceSelector: {} }] }],
      egress: [{ ports: [{ port: 443 }] }],
    }),
  )
  // Even allowing every namespace does not include outside the cluster.
  expect(externalAccess("ingress", [web], selectorsOnly)).toEqual(["blocked"])
  // A rule that does not limit peers allows outside too. If it limits ports, only those ports.
  expect(externalAccess("egress", [web], selectorsOnly)).toEqual([
    "any address on TCP 443",
  ])
  const anywhere = contextOf(
    policy("shop", "p", {
      podSelector: {},
      policyTypes: ["Egress"],
      egress: [{}],
    }),
  )
  expect(externalAccess("egress", [web], anywhere)).toEqual(["allowed"])
  // When rules that limit ports and rules that do not are mixed, the unlimited one wins.
  const mixed = contextOf(
    policy("shop", "p", {
      podSelector: {},
      policyTypes: ["Egress"],
      egress: [{ ports: [{ port: 443 }] }, {}],
    }),
  )
  expect(externalAccess("egress", [web], mixed)).toEqual(["allowed"])
  // 0.0.0.0/0 is IPv4 only, so it is not the same as a rule that does not limit peers.
  const ipv4Only = contextOf(
    policy("shop", "p", {
      podSelector: {},
      policyTypes: ["Egress"],
      egress: [{ to: [{ ipBlock: { cidr: "0.0.0.0/0" } }] }],
    }),
  )
  expect(externalAccess("egress", [web], ipv4Only)).toEqual(["0.0.0.0/0"])
  // Ports of ipBlock rules are shown too. A port referred to by name stays a name.
  const blocks = contextOf(
    policy("shop", "p", {
      podSelector: {},
      policyTypes: ["Egress"],
      egress: [
        {
          to: [{ ipBlock: { cidr: "0.0.0.0/0", except: ["10.0.0.0/8"] } }],
          ports: [
            { port: 443 },
            { protocol: "UDP", port: 8000, endPort: 8100 },
          ],
        },
        {
          to: [{ ipBlock: { cidr: "203.0.113.0/24" } }],
          ports: [{ port: "https" }],
        },
      ],
    }),
  )
  expect(externalAccess("egress", [web], blocks)).toEqual([
    "0.0.0.0/0 except 10.0.0.0/8 on TCP 443, UDP 8000-8100; 203.0.113.0/24 on TCP https",
  ])
  // A Pod using the node network is left undecided even when selected by a policy.
  const host = pod("shop", { app: "agent" }, { hostNetwork: true })
  expect(externalAccess("egress", [host], blocks)).toEqual([
    "cannot tell (host network pod)",
  ])
  expect(externalAccess("egress", [host], contextOf())).toEqual([
    "not restricted",
  ])
  // If results differ by Pod, returns both.
  const partial = contextOf(
    policy("shop", "db", {
      podSelector: { matchLabels: { app: "db" } },
      policyTypes: ["Ingress"],
    }),
  )
  expect(externalAccess("ingress", [web, db], partial)).toEqual([
    "not restricted",
    "blocked",
  ])
})

it("combines per-Pod results between sets of Pods", () => {
  const context = contextOf(
    policy("shop", "db-ingress", {
      podSelector: { matchLabels: { app: "db" } },
      policyTypes: ["Ingress"],
      ingress: [
        {
          from: [{ podSelector: { matchLabels: { app: "api" } } }],
          ports: [{ port: 5432 }],
        },
      ],
    }),
  )
  expect(accessBetween([api], [db], context)).toEqual({
    state: "allowed",
    byPolicy: true,
    ports: ["TCP 5432"],
    maybe: [],
    hasBlocked: false,
    policies: ["shop/db-ingress"],
    reasons: [],
  })
  expect(accessBetween([web], [db], context)).toMatchObject({
    state: "blocked",
    reasons: ["no ingress rule allows it"],
  })
  // Results differ by the sending Pod.
  expect(accessBetween([api, web], [db], context)).toMatchObject({
    state: "partial",
    byPolicy: true,
    ports: ["TCP 5432"],
  })
  // An unrestricted peer. Even with some blocked, there is no traffic a policy allowed.
  expect(accessBetween([db], [web], context)).toMatchObject({
    state: "open",
    byPolicy: false,
  })
  expect(accessBetween([web], [api, db], context)).toMatchObject({
    state: "partial",
    byPolicy: false,
  })
  // Another Pod is not itself even with the same signature. Traffic to itself is not counted.
  const replica = pod("shop", { app: "api" })
  expect(accessBetween([api], [api], context)).toBeNull()
  expect(accessBetween([api], [api, replica], context)?.state).toBe("open")
  expect(accessBetween([], [db], context)).toBeNull()
})

it("the combined result and its order do not change when many Pods share a key and senders and receivers overlap", () => {
  const ingress = (name: string, app: string, from: string, port: number) =>
    policy("shop", name, {
      podSelector: { matchLabels: { app } },
      policyTypes: ["Ingress"],
      ingress: [
        {
          from: [{ podSelector: { matchLabels: { app: from } } }],
          ports: [{ port }],
        },
      ],
    })
  const context = contextOf(
    ingress("db-ingress", "db", "api", 5432),
    ingress("web-ingress", "web", "api", 80),
  )
  const replicas = (base: PolicyPod) =>
    Array.from({ length: 20 }, () => ({ ...base }))
  // Senders and receivers are the same set of Pods, as when a namespace is selected.
  const pods = [
    api,
    web,
    db,
    pod("shop", { app: "api" }),
    pod("shop", { app: "web" }),
  ]
  const expected = {
    state: "partial",
    byPolicy: true,
    // Ordered by when a pair was first seen.
    ports: ["TCP 80", "TCP 5432", "all ports"],
    maybe: [],
    hasBlocked: true,
    policies: ["shop/web-ingress", "shop/db-ingress"],
    reasons: ["no ingress rule allows it"],
  }
  expect(accessBetween(pods, pods, context)).toEqual(expected)
  const many = [...pods, ...replicas(api), ...replicas(web), ...replicas(db)]
  expect(accessBetween(many, many, context)).toEqual(expected)
  // Passing a set reduced beforehand does not change it.
  const fewer = representativePods(many, context)
  expect(fewer.length).toBeLessThan(many.length)
  expect(accessBetween(fewer, many, context)).toEqual(expected)
  expect(accessBetween(many, fewer, context)).toEqual(expected)
  // When there are policies using ipBlock, the IP is in the key too. Adding copies with the same IP
  // does not change it.
  const withIpBlock = contextOf(
    ingress("db-ingress", "db", "api", 5432),
    policy("shop", "web-ingress", {
      podSelector: { matchLabels: { app: "web" } },
      policyTypes: ["Ingress"],
      ingress: [{ from: [{ ipBlock: { cidr: "10.42.0.0/16" } }] }],
    }),
  )
  const at = (base: PolicyPod, ip: string) => ({ ...base, ips: [ip] })
  const addressed = [
    at(api, "10.42.0.1"),
    at(web, "10.42.0.2"),
    at(db, "10.0.0.3"),
  ]
  const before = accessBetween(addressed, addressed, withIpBlock)
  expect(before).not.toBeNull()
  const copies = addressed.flatMap((entry) => replicas(entry))
  expect(
    accessBetween(
      [...addressed, ...copies],
      [...addressed, ...copies],
      withIpBlock,
    ),
  ).toEqual(before)
})

it("builds keys no more than the number of pairs requires, however many Pods share a key", () => {
  let reads = 0
  // Counts how many times signature was read.
  const counted = (base: PolicyPod): PolicyPod => {
    const copy = { ...base }
    Object.defineProperty(copy, "signature", {
      get: () => {
        reads++
        return base.signature
      },
    })
    return copy
  }
  const from = Array.from({ length: 50 }, () => counted(api))
  const to = Array.from({ length: 50 }, () => counted(db))
  expect(accessBetween(from, to, contextOf())?.state).toBe("open")
  // Building a key per pair reads 50 × 50 × 2 times. Per Pod, 100 times.
  expect(reads).toBeLessThanOrEqual(100)
})

it("is blocked if one side can block, even when the other cannot be decided because of ipBlock", () => {
  const context = contextOf(
    policy("shop", "api-egress", {
      podSelector: { matchLabels: { app: "api" } },
      policyTypes: ["Egress"],
      egress: [{ to: [{ ipBlock: { cidr: "192.168.0.0/16" } }] }],
    }),
    policy("ops", "tool-deny", {
      podSelector: { matchLabels: { app: "tool" } },
      policyTypes: ["Ingress"],
    }),
  )
  const target = pod("ops", { app: "tool" }, { ips: ["192.168.1.5"] })
  // egress cannot be decided because of ipBlock, but ingress blocks for certain.
  expect(verdict(api, target, context)).toEqual({
    state: "blocked",
    reason: "no ingress rule allows it",
    policies: ["ops/tool-deny"],
  })
})

it("stays undecided when egress and ingress ports do not overlap but an ipBlock rule remains", () => {
  const ingress = policy("shop", "db-ingress", {
    podSelector: { matchLabels: { app: "db" } },
    policyTypes: ["Ingress"],
    ingress: [{ ports: [{ port: 5432 }] }],
  })
  const egress = (...extra: unknown[]) =>
    policy("shop", "api-egress", {
      podSelector: { matchLabels: { app: "api" } },
      policyTypes: ["Egress"],
      egress: [
        {
          to: [{ podSelector: { matchLabels: { app: "db" } } }],
          ports: [{ port: 80 }],
        },
        ...extra,
      ],
    })
  // An ipBlock rule may allow another port (db's IP is in the range).
  expect(
    verdict(
      api,
      { ...db, ips: ["10.42.0.3"] },
      contextOf(egress({ to: [{ ipBlock: { cidr: "0.0.0.0/0" } }] }), ingress),
    ),
  ).toEqual({ state: "unknown", reason: "ipBlock rule", ports: "TCP 5432" })
  // If db has no IP yet, it is left undecided for that reason.
  expect(
    verdict(
      api,
      db,
      contextOf(egress({ to: [{ ipBlock: { cidr: "0.0.0.0/0" } }] }), ingress),
    ),
  ).toEqual({ state: "unknown", reason: "no pod IP", ports: "TCP 5432" })
  // Without the ipBlock rule, there is no overlap, so it is blocked.
  expect(verdict(api, db, contextOf(egress(), ingress))).toEqual({
    state: "blocked",
    reason: "egress and ingress rules share no port",
    policies: ["shop/api-egress", "shop/db-ingress"],
  })
})

it("is partial (only some Pods pass) when a set of Pods mixes allowed and undecidable traffic", () => {
  const host = pod("shop", { app: "agent" }, { hostNetwork: true })
  const context = contextOf(
    policy("shop", "db-ingress", {
      podSelector: { matchLabels: { app: "db" } },
      policyTypes: ["Ingress"],
      ingress: [
        {
          from: [{ podSelector: { matchLabels: { app: "api" } } }],
          ports: [{ port: 5432 }],
        },
      ],
    }),
  )
  // A Pod using the node network cannot be decided against a peer selected by a policy.
  expect(accessBetween([host], [db], context)).toEqual({
    state: "unknown",
    byPolicy: false,
    ports: [],
    maybe: [],
    hasBlocked: false,
    policies: [],
    reasons: ["host network pod"],
  })
  // Mixed with allowed traffic it becomes partial, keeping the allowed ports and the reasons for
  // being undecidable in the result. Mixed with blocked it is partial too.
  expect(accessBetween([api, host], [db], context)).toEqual({
    state: "partial",
    byPolicy: true,
    ports: ["TCP 5432"],
    maybe: [],
    hasBlocked: false,
    policies: ["shop/db-ingress"],
    reasons: ["host network pod"],
  })
  expect(accessBetween([api, web, host], [db], context)?.state).toBe("partial")
})

it("accessLabel builds a sentence per state", () => {
  const context = contextOf(
    policy("shop", "db-ingress", {
      podSelector: { matchLabels: { app: "db" } },
      policyTypes: ["Ingress"],
      ingress: [
        {
          from: [{ podSelector: { matchLabels: { app: "api" } } }],
          ports: [{ port: 5432 }],
        },
      ],
    }),
  )
  const host = pod("shop", { app: "agent" }, { hostNetwork: true })
  const label = (from: PolicyPod[], to: PolicyPod[]) => {
    const access = accessBetween(from, to, context)
    if (access === null) throw new Error("there is no pair to communicate")
    return accessLabel(access)
  }
  expect(label([db], [web])).toBe("not restricted")
  expect(label([api], [db])).toBe("allowed on TCP 5432 (shop/db-ingress)")
  // When only some Pods get through, the reasons of the remaining Pods (blocked or undecidable)
  // follow.
  expect(label([api, web], [db])).toBe(
    "allowed for some pods only, on TCP 5432 (shop/db-ingress); other pods: no ingress rule allows it",
  )
  expect(label([api, host], [db])).toBe(
    "allowed for some pods only, on TCP 5432 (shop/db-ingress); other pods: host network pod",
  )
  expect(label([web], [db])).toBe(
    "blocked: no ingress rule allows it (shop/db-ingress)",
  )
  // When undecidable, no policy name is attached.
  expect(label([host], [db])).toBe("cannot tell: host network pod")
  // Without policies, no parentheses are added. Multiple ports are separated by ;.
  const base = {
    byPolicy: false,
    ports: [],
    maybe: [],
    hasBlocked: false,
    policies: [],
    reasons: ["x"],
  }
  expect(accessLabel({ ...base, state: "blocked" })).toBe("blocked: x")
  expect(
    accessLabel({ ...base, state: "allowed", ports: ["TCP 80", "TCP 443"] }),
  ).toBe("allowed on TCP 80; TCP 443")
})

it("does not crash on broken manifests, and unreadable parts match nothing", () => {
  // An unknown operator matches no labels.
  expect(
    matchesSelector(
      { matchExpressions: [{ key: "app", operator: "Gt", values: ["1"] }] },
      { app: "web" },
    ),
  ).toBe(false)
  // A policy with a missing or unreadable spec is treated as having no podSelector, selecting every
  // Pod in the namespace.
  const broken = contextOf(
    policy("shop", "no-spec", undefined),
    policy("shop", "string-spec", "broken"),
  )
  expect(verdict(tool, web, broken)).toEqual({
    state: "blocked",
    reason: "no ingress rule allows it",
    policies: ["shop/no-spec", "shop/string-spec"],
  })
  // The name of a policy without a namespace is built with an empty namespace.
  const noNamespace = policyContext(
    [
      {
        metadata: { name: "deny" },
        spec: { podSelector: {}, policyTypes: ["Ingress"] },
      },
    ],
    NAMESPACES,
  )
  expect(verdict(web, pod("", {}), noNamespace)).toMatchObject({
    state: "blocked",
    policies: ["/deny"],
  })
  // For Pods in a namespace not in the Namespace list, whether they match label-selecting rules is
  // not decided.
  const ghost = pod("ghost", { app: "tool" })
  const ingress = (from: unknown[]) =>
    contextOf(
      policy("shop", "db-ingress", {
        podSelector: { matchLabels: { app: "db" } },
        policyTypes: ["Ingress"],
        ingress: [{ from }],
      }),
    )
  expect(
    verdict(
      ghost,
      db,
      ingress([{ namespaceSelector: { matchLabels: { team: "shop" } } }]),
    ).state,
  ).toBe("unknown")
  expect(verdict(ghost, db, ingress([{ namespaceSelector: {} }])).state).toBe(
    "allowed",
  )
  // A peer with no selector at all matches no Pod (unlike a rule that writes no peer).
  expect(verdict(web, db, ingress([{}])).state).toBe("blocked")
  expect(verdict(web, db, ingress([])).state).toBe("allowed")
})

// Cases where the display changed because judgments were split into "ports certainly allowed" and
// "ports possibly allowed". Each comment states the result before the fix.
const egressOf = (...egress: unknown[]) =>
  policy("shop", "api-egress", {
    podSelector: { matchLabels: { app: "api" } },
    policyTypes: ["Egress"],
    egress,
  })
const ingressOf = (...ingress: unknown[]) =>
  policy("shop", "db-ingress", {
    podSelector: { matchLabels: { app: "db" } },
    policyTypes: ["Ingress"],
    ingress,
  })
const toDb = [{ podSelector: { matchLabels: { app: "db" } } }]
const anywhere = [{ ipBlock: { cidr: "0.0.0.0/0" } }]
const dbAt = { ...db, ips: ["10.42.0.3"] }
const share = {
  state: "blocked",
  reason: "egress and ingress rules share no port",
  policies: ["shop/api-egress", "shop/db-ingress"],
}

it("also reports ports an ipBlock rule may allow besides those that certainly pass", () => {
  const context = contextOf(
    egressOf({ to: toDb, ports: [{ port: 80 }] }, { to: anywhere }),
  )
  // Before: allowed on TCP 80 (the uncertainty of other ports was dropped).
  expect(verdict(api, dbAt, context)).toEqual({
    state: "allowed",
    ports: "TCP 80",
    policies: ["shop/api-egress"],
    maybe: { ports: "other ports", why: "ipBlock rule" },
  })
  const access = accessBetween([api], [dbAt], context)
  if (access === null) throw new Error("there is no pair to communicate")
  expect(accessLabel(access)).toBe(
    "allowed on TCP 80 (shop/api-egress); cannot tell for other ports: ipBlock rule",
  )
  // If the ipBlock rule limits ports, only those ports.
  expect(
    verdict(
      api,
      dbAt,
      contextOf(
        egressOf(
          { to: toDb, ports: [{ port: 80 }] },
          { to: anywhere, ports: [{ port: 80 }, { port: 443 }] },
        ),
      ),
    ),
  ).toMatchObject({
    ports: "TCP 80",
    maybe: { ports: "TCP 443", why: "ipBlock rule" },
  })
  // If the certainly allowed ports include the ipBlock ports, no undecidable port remains.
  expect(
    verdict(
      api,
      dbAt,
      contextOf(
        egressOf({ to: toDb }, { to: anywhere, ports: [{ port: 443 }] }),
      ),
    ),
  ).toMatchObject({ ports: "all ports", maybe: null })
  // If only part of the range is certain, the rest of the range is reported.
  expect(
    verdict(
      api,
      dbAt,
      contextOf(
        egressOf(
          { to: toDb, ports: [{ port: 85 }] },
          { to: anywhere, ports: [{ port: 80, endPort: 90 }] },
        ),
      ),
    ),
  ).toMatchObject({
    ports: "TCP 85",
    maybe: { ports: "TCP 80-84, TCP 86-90" },
  })
})

it("blocks if both sides' ports still do not overlap after adding ipBlock rules", () => {
  // Before: cannot tell (undecided just because the peer's IP was in the range, without looking at
  // ports).
  expect(
    verdict(
      api,
      dbAt,
      contextOf(
        egressOf(
          { to: toDb, ports: [{ port: 80 }] },
          { to: anywhere, ports: [{ port: 443 }] },
        ),
        ingressOf({ ports: [{ port: 5432 }] }),
      ),
    ),
  ).toEqual(share)
  // Before: cannot tell
  expect(
    verdict(
      api,
      dbAt,
      contextOf(
        egressOf({ to: anywhere, ports: [{ port: 443 }] }),
        ingressOf({ ports: [{ port: 5432 }] }),
      ),
    ),
  ).toEqual(share)
})

it("stays undecided if only rules selecting by namespace labels remain for a Pod whose Namespace is not listed", () => {
  const ghost = pod("ghost", { app: "tool" })
  const from = (peer: unknown) => contextOf(ingressOf({ from: [peer] }))
  const byTeam = { namespaceSelector: { matchLabels: { team: "ops" } } }
  // Before: blocked (it was treated as having no labels).
  expect(verdict(ghost, db, from(byTeam))).toEqual({
    state: "unknown",
    reason: "namespace not read",
    ports: null,
  })
  // If the podSelector of the same entry does not match, it does not match regardless of labels.
  expect(
    verdict(
      ghost,
      db,
      from({ ...byTeam, podSelector: { matchLabels: { app: "x" } } }),
    ).state,
  ).toBe("blocked")
  // Namespaces that are read behave as before.
  expect(verdict(stranger, db, from(byTeam)).state).toBe("blocked")
})

it("when a port is passed, decides only by rules that allow that port", () => {
  const context = contextOf(
    egressOf(
      { to: anywhere, ports: [{ port: 443 }] },
      { to: toDb, ports: [{ protocol: "UDP", port: 53 }] },
    ),
  )
  const at = (protocol: string, port: number) =>
    judge(evaluate(api, dbAt, context), { protocol, port })
  expect(at("UDP", 53)).toMatchObject({ state: "allowed", ports: "UDP 53" })
  // An ipBlock rule for a different port is no reason for being undecidable.
  expect(at("TCP", 53)).toEqual({
    state: "blocked",
    reason: "no egress rule allows it",
    policies: ["shop/api-egress"],
  })
  expect(at("TCP", 443)).toEqual({
    state: "unknown",
    reason: "ipBlock rule",
    ports: null,
  })
  expect(
    judge(evaluate(web, db, contextOf()), { protocol: "TCP", port: 1 }),
  ).toMatchObject({ state: "allowed", policies: [] })
})

it("writes in the sentence the ports that may pass for undecidable peers", () => {
  const labelOf = (from: PolicyPod[], ...rules: Record<string, unknown>[]) => {
    const access = accessBetween(from, [dbAt], contextOf(egressOf(...rules)))
    if (access === null) throw new Error("there is no pair to communicate")
    return accessLabel(access)
  }
  expect(labelOf([api], { to: anywhere, ports: [{ port: 443 }] })).toBe(
    "cannot tell for TCP 443: ipBlock rule",
  )
  expect(labelOf([api], { to: anywhere })).toBe("cannot tell: ipBlock rule")
  // When only some Pods get through, it goes into the reasons of the remaining Pods.
  expect(labelOf([api, web], { to: anywhere, ports: [{ port: 443 }] })).toBe(
    "allowed for some pods only, on all ports; other pods: cannot tell for TCP 443: ipBlock rule",
  )
})

it("reads empty policyTypes with the same default as a missing one", () => {
  const closed = contextOf(
    policy("shop", "api", {
      podSelector: { matchLabels: { app: "api" } },
      policyTypes: [],
    }),
  )
  expect(verdict(web, api, closed).state).toBe("blocked")
  expect(verdict(api, web, closed).state).toBe("allowed")
  const both = contextOf(
    policy("shop", "api", {
      policyTypes: [],
      egress: [{ to: [{ podSelector: { matchLabels: { app: "db" } } }] }],
    }),
  )
  expect(verdict(api, web, both).state).toBe("blocked")
})

it("even with ipBlock, combines same-labeled Pods in the same range into one and separates different ranges", () => {
  const context = contextOf(
    policy("shop", "api", {
      ingress: [
        {
          from: [{ ipBlock: { cidr: "10.0.0.0/8", except: ["10.9.0.0/16"] } }],
        },
      ],
    }),
  )
  const at = (ip: string) => pod("shop", { app: "web" }, { ips: [ip] })
  const pods = [
    ...["10.0.0.1", "10.0.0.2", "10.0.0.3"],
    ...["10.9.0.1", "192.0.2.1", "192.0.2.2", "192.0.2.3"],
  ].map(at)
  expect(representativePods(pods, context).flatMap(({ ips }) => ips)).toEqual([
    "10.0.0.1",
    "10.0.0.2",
    "10.9.0.1",
    "192.0.2.1",
    "192.0.2.2",
  ])
})
