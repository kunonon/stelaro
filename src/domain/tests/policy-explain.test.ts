import { expect, it } from "vitest"
import {
  type PolicyPod,
  type PolicySource,
  podSignature,
  policyContext,
  verdict,
} from "@/domain/network-policy"
import {
  type Explanation,
  explainBlocked,
  type SideLines,
} from "@/domain/policy-explain"

type Pod = PolicyPod & { name: string }

function pod(
  namespace: string,
  name: string,
  labels: Record<string, string>,
  extra: Partial<PolicyPod> = {},
): Pod {
  const base = {
    namespace,
    labels,
    hostNetwork: false,
    ips: ["10.1.2.3"],
    ports: [],
    ...extra,
  }
  return { ...base, name, signature: podSignature(base) }
}

const policy = (
  namespace: string,
  name: string,
  spec: unknown,
): PolicySource => ({ metadata: { namespace, name }, spec })

const ingress = (name: string, ...rules: unknown[]) =>
  policy("web", name, {
    podSelector: {},
    policyTypes: ["Ingress"],
    ingress: rules,
  })
const egress = (name: string, ...rules: unknown[]) =>
  policy("shop", name, {
    podSelector: {},
    policyTypes: ["Egress"],
    egress: rules,
  })

const contextOf = (...policies: PolicySource[]) =>
  policyContext(policies, [
    { metadata: { name: "shop" } },
    { metadata: { name: "web", labels: { team: "web" } } },
  ])

const front = pod("shop", "front-7c9d", { app: "web-front" })
const api = pod(
  "web",
  "api-5f2b",
  { app: "api" },
  { ports: [{ name: "http", port: 8080, protocol: "UDP" }] },
)

const only = (found: Explanation[]): Explanation => {
  expect(found).toHaveLength(1)
  return found[0]
}
const side = (found: Explanation, direction: SideLines["direction"]) => {
  const lines = found.sides.find((entry) => entry.direction === direction)
  if (!lines) throw new Error("that direction is absent")
  return lines
}

it("lists conditions of unmatched rules in written order with actual label values", () => {
  const context = contextOf(
    ingress(
      "api-allow",
      {
        from: [
          {
            namespaceSelector: { matchLabels: { team: "web" } },
            podSelector: {
              matchExpressions: [
                { key: "app", operator: "In", values: ["front", "admin"] },
              ],
            },
          },
        ],
      },
      {
        from: [
          { podSelector: { matchLabels: { app: "web-front" } } },
          {
            ipBlock: { cidr: "10.0.0.0/8", except: ["10.1.0.0/16"] },
          },
          { ipBlock: { cidr: "192.168.0.0/16" } },
        ],
      },
    ),
  )
  const found = only(explainBlocked([front], [api], context))
  expect([found.from, found.to, found.noShared]).toEqual([
    "front-7c9d",
    "api-5f2b",
    false,
  ])
  expect(side(found, "egress")).toMatchObject({
    pod: "shop/front-7c9d",
    result: "Not restricted",
    policies: [],
  })
  const { result, policies } = side(found, "ingress")
  expect(result).toBe("Blocks this traffic")
  expect(policies).toEqual([
    {
      name: "web/api-allow",
      rules: [
        {
          rule: 1,
          ports: [],
          peers: [
            {
              both: true,
              conditions: [
                {
                  want: "namespaceSelector: team=web",
                  actual: "namespace shop has no label team",
                  holds: false,
                  namespace: "shop",
                },
                {
                  want: "podSelector: app in (front, admin)",
                  actual: "pod front-7c9d has app=web-front",
                  holds: false,
                  namespace: "",
                },
              ],
            },
          ],
        },
        {
          rule: 2,
          ports: [],
          peers: [
            {
              both: false,
              conditions: [
                {
                  want: "No namespaceSelector, so only pods in namespace web match.",
                  actual: "This pod is in shop.",
                  holds: false,
                  namespace: "",
                },
                // The label matches, so it is shown as a matched condition.
                {
                  want: "podSelector: app=web-front",
                  actual: "",
                  holds: true,
                  namespace: "",
                },
              ],
            },
            {
              both: false,
              conditions: [
                {
                  want: "ipBlock: 10.0.0.0/8 except 10.1.0.0/16",
                  actual: "pod IP 10.1.2.3 is in the except range 10.1.0.0/16",
                  holds: false,
                  namespace: "",
                },
              ],
            },
            {
              both: false,
              conditions: [
                {
                  want: "ipBlock: 192.168.0.0/16",
                  actual: "pod IP 10.1.2.3 is outside this range",
                  holds: false,
                  namespace: "",
                },
              ],
            },
          ],
        },
      ],
    },
  ])
})

it("when NotIn and DoesNotExist fail, shows actual values rather than saying the label is missing", () => {
  const context = contextOf(
    ingress("p", {
      from: [
        {
          namespaceSelector: {},
          podSelector: {
            matchExpressions: [
              { key: "app", operator: "NotIn", values: ["web-front"] },
              { key: "app", operator: "DoesNotExist" },
              { key: "tier", operator: "Exists" },
            ],
          },
        },
      ],
    }),
  )
  const [rule] = side(only(explainBlocked([front], [api], context)), "ingress")
    .policies[0].rules
  expect(
    rule.peers[0].conditions.map(({ want, actual }) => [want, actual]),
  ).toEqual([
    ["namespaceSelector: any namespace", ""],
    ["podSelector: app not in (web-front)", "pod front-7c9d has app=web-front"],
    ["podSelector: app does not exist", "pod front-7c9d has app=web-front"],
    ["podSelector: tier exists", "pod front-7c9d has no label tier"],
  ])
})

it("when the peer matches and a named port cannot be resolved, shows only the port reason without conditions", () => {
  const anyone = { from: [{ namespaceSelector: {} }] }
  const context = contextOf(
    ingress(
      "p",
      { ...anyone, ports: [{ port: "http" }] },
      { ...anyone, ports: [{ port: "grpc" }] },
    ),
  )
  const { rules } = side(
    only(explainBlocked([front], [api], context)),
    "ingress",
  ).policies[0]
  expect(rules.map(({ peers, ports }) => [peers, ports])).toEqual([
    [
      [],
      [
        'The peer matches, but port "http" of pod api-5f2b is UDP and the rule allows TCP.',
      ],
    ],
    [[], ['The peer matches, but pod api-5f2b has no port named "grpc".']],
  ])
})

it("when ports of the two sides do not overlap, lists allowed ports per side with policy names", () => {
  const context = contextOf(
    egress("front-egress", { ports: [{ port: 80 }] }),
    ingress("api-allow", { ports: [{ port: 8080 }] }),
    ingress("dns", { ports: [{ port: 53, protocol: "UDP" }] }),
  )
  const found = only(explainBlocked([front], [api], context))
  expect(found.noShared).toBe(true)
  expect(found.sides.map(({ result, policies }) => [result, policies])).toEqual(
    [
      ["Allows TCP 80", []],
      ["Allows TCP 8080, UDP 53", []],
    ],
  )
  expect(found.sides.map(({ allows }) => allows)).toEqual([
    [{ policy: "shop/front-egress", ports: "allows TCP 80" }],
    [
      { policy: "web/api-allow", ports: "allows TCP 8080" },
      { policy: "web/dns", ports: "allows UDP 53" },
    ],
  ])
})

it("when one side blocks and the other is undecidable, marks only the blocking side as Blocks", () => {
  const context = contextOf(
    egress("front-egress", { to: [{ ipBlock: { cidr: "0.0.0.0/0" } }] }),
    ingress("deny"),
  )
  const found = only(explainBlocked([front], [api], context))
  expect(found.sides.map(({ result }) => result)).toEqual([
    "Cannot tell: ipBlock rule",
    "Blocks this traffic",
  ])
  // A policy without rules.
  expect(side(found, "ingress").policies).toEqual([
    { name: "web/deny", rules: [] },
  ])
})

it("does not split by Pod name, IP or pod-template-hash differences alone, but splits by different reasons", () => {
  const context = contextOf(
    ingress("p", {
      from: [
        {
          namespaceSelector: {},
          podSelector: { matchLabels: { "pod-template-hash": "new" } },
        },
        { ipBlock: { cidr: "192.168.0.0/16" } },
      ],
    }),
  )
  const replica = (name: string, hash: string, ip: string) =>
    pod(
      "shop",
      name,
      { app: "a", "pod-template-hash": hash },
      {
        ips: [ip],
      },
    )
  const same = [
    replica("a-1", "x", "10.0.0.1"),
    replica("a-2", "y", "10.0.0.2"),
  ]
  expect(explainBlocked(same, [api], context)).toHaveLength(1)
  // Pods without the label have different reason content.
  const other = pod("shop", "b-1", { app: "b" })
  const found = explainBlocked([...same, other], [api], context)
  expect(found.map(({ from }) => from)).toEqual(["a-1", "b-1"])
})

it("every blocked pair has an explanation, and passing and undecidable pairs have none", () => {
  const peers = [
    undefined,
    [{ podSelector: {} }],
    [{ namespaceSelector: { matchLabels: { team: "web" } } }],
    [{ namespaceSelector: {}, podSelector: { matchLabels: { app: "api" } } }],
    [{ ipBlock: { cidr: "10.0.0.0/8" } }],
    [{ ipBlock: { cidr: "172.16.0.0/12" } }],
  ]
  const ports = [
    undefined,
    [{ port: 80 }],
    [{ port: "http" }],
    [{ port: "http", protocol: "UDP" }],
  ]
  const states = new Map<string, number>()
  for (const to of peers) {
    for (const from of peers) {
      for (const out of ports) {
        for (const into of ports) {
          const context = contextOf(
            egress("e", { to, ports: out }),
            ingress("i", { from, ports: into }),
          )
          const { state } = verdict(front, api, context)
          states.set(state, (states.get(state) ?? 0) + 1)
          const found = explainBlocked([front], [api], context)
          expect(found).toHaveLength(state === "blocked" ? 1 : 0)
          if (state !== "blocked") continue
          // Either the blocking side or the non-overlapping ports of both sides always appear.
          expect(
            found[0].sides.some(
              ({ result }) => result === "Blocks this traffic",
            ),
          ).toBe(!found[0].noShared)
        }
      }
    }
  }
  expect([...states.keys()].sort()).toEqual(["allowed", "blocked", "unknown"])
})
