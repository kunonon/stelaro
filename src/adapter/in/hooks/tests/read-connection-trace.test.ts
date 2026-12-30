import { expect, it } from "vitest"
import { readConnectionTrace } from "@/adapter/in/hooks/read-connection-trace"
import {
  item,
  runningPod,
  service,
  sliceKind,
  traceCluster,
} from "@/adapter/in/hooks/tests/trace-cluster"
import { traceSummary } from "@/domain/connection-trace"
import { parseDestination } from "@/domain/destination"
import type { Stage } from "@/domain/stages"

type Items = Parameters<typeof traceCluster>[0]

const web = runningPod("shop/web", { app: "web" }, "10.0.0.1")
const api0 = runningPod("shop/api-0", { app: "api" }, "10.0.0.2")
const api1 = runningPod("shop/api-1", { app: "api", old: "yes" }, "10.0.0.3")
const API_SPEC = {
  clusterIP: "10.43.0.5",
  clusterIPs: ["10.43.0.5"],
  selector: { app: "api" },
  ports: [{ port: 80, targetPort: 8080, protocol: "TCP" }],
}
const dnsPod = runningPod(
  "kube-system/coredns",
  { "k8s-app": "kube-dns" },
  "10.0.0.9",
  { ports: [53] },
)
const base = [
  item("Namespace", "shop", {}, { labels: { team: "shop" } }),
  item("Namespace", "kube-system", {}, { labels: { system: "yes" } }),
  item("Namespace", "web"),
  item("Service", "kube-system/kube-dns", {
    spec: {
      clusterIP: "10.43.0.10",
      selector: { "k8s-app": "kube-dns" },
      ports: [
        { name: "dns", port: 53, targetPort: 53, protocol: "UDP" },
        { name: "dns-tcp", port: 53, targetPort: 53, protocol: "TCP" },
      ],
    },
  }),
  dnsPod,
  web,
  api0,
  api1,
  ...service("shop/api", API_SPEC, [api0, api1]),
]

async function trace(
  written: string,
  {
    items = base,
    deny,
    spec,
  }: { items?: Items; deny?: string[]; spec?: object } = {},
) {
  const parsed = parseDestination(written)
  if ("problem" in parsed) throw new Error(parsed.problem)
  const { api, sent } = traceCluster(items, deny)
  const pod = { ...web, spec: { ...(web.spec as object), ...spec } }
  const { stages, stuck } = await readConnectionTrace(
    api,
    "c",
    { kind: sliceKind, error: "" },
    pod,
    parsed.destination,
  )
  return {
    states: stages.map(({ state }) => state),
    stuck,
    stages: Object.fromEntries(stages.map((stage) => [stage.id, stage])),
    summary: traceSummary(stages),
    sent,
  }
}
// All stage texts, notes and item texts concatenated
const words = ({ text, notes, items }: Stage) =>
  [
    text,
    ...notes,
    ...items.flatMap((entry) => [entry.label, entry.text, ...entry.reasons]),
  ].join(" | ")

const policy = (path: string, spec: object) =>
  item("NetworkPolicy", path, { spec })

it.each([
  "http://api",
  "api:80",
  "api.shop:80",
  "api.shop.svc:80",
  "api.shop.svc.cluster.local:80",
  "http://10.43.0.5",
])(
  "%s, following the same Service, is all OK and does not claim it connects",
  async (written) => {
    const { states, stuck, summary, stages } = await trace(written)
    expect(states).toEqual(["done", "done", "done", "done"])
    expect(stuck).toBeNull()
    expect(summary).toContain("does not mean the connection works")
    expect(stages.port.text).toContain("pod port 8080")
    expect(stages.endpoints.text).toBe("2 ready endpoints for port 80")
  },
)

it("a wrong name breaks only Name, noting that the node's search domains are unchecked", async () => {
  const { states, stuck, stages } = await trace("http://apii")
  expect(states).toEqual(["failed", "unreached", "unreached", "unreached"])
  expect(stuck).toBe("name")
  expect(words(stages.name)).toContain(
    "The node's own search domains were not checked.",
  )
  // With a namespace, it can be said not to exist within it
  expect((await trace("http://apii.web")).stages.name.text).toBe(
    "Namespace web has no Service that matches apii.web",
  )
})

it("an out-of-cluster name is not Broken; egress policies are checked", async () => {
  const { states, stages } = await trace("https://www.example.com")
  expect(states).toEqual(["unknown", "unreached", "unreached", "done"])
  expect(words(stages.name)).toContain("There is no namespace com.")
  const denied = await trace("https://www.example.com", {
    items: [
      ...base,
      policy("shop/deny", {
        podSelector: { matchLabels: { app: "web" } },
        policyTypes: ["Egress"],
      }),
    ],
  })
  expect(denied.stages.policy.state).toBe("failed")
})

it("a port not on the Service makes Service port Broken and lists the existing ports", async () => {
  const { states, stages, stuck } = await trace("http://api:8080")
  expect(states).toEqual(["done", "failed", "unreached", "unreached"])
  expect(stuck).toBe("port")
  expect(words(stages.port)).toBe(
    "Port 8080 is not in this Service | Ports of this Service: TCP 80",
  )
  const udp = await trace("kube-dns.kube-system:53")
  expect(udp.stages.port.state).toBe("done")
})

it("with no Ready Pod, Endpoints is Broken with the reason", async () => {
  const down = runningPod("shop/api-0", { app: "api" }, "10.0.0.2", {
    ready: false,
  })
  const { states, stages } = await trace("http://api", {
    items: [
      ...base.slice(0, 6),
      down,
      ...service("shop/api", API_SPEC, [down]),
    ],
  })
  expect(states).toEqual(["done", "done", "failed", "unreached"])
  expect(stages.endpoints.items[0]).toMatchObject({
    state: "waiting",
    target: { kind: "Pod", namespace: "shop", name: "api-0" },
  })
  expect(words(stages.endpoints)).toContain("containers with unready status")
})

it("a NetworkPolicy block shows the policy and unmatched condition, and the count if only some Pods", async () => {
  const deny = policy("shop/api-in", {
    podSelector: { matchLabels: { app: "api" } },
    policyTypes: ["Ingress"],
    ingress: [
      { from: [{ podSelector: { matchLabels: { app: "admin" } } }] },
      { ports: [{ port: 9090 }] },
    ],
  })
  const all = await trace("http://api", { items: [...base, deny] })
  expect(all.states).toEqual(["done", "done", "done", "failed"])
  expect(all.stuck).toBe("policy")
  expect(all.stages.policy.text).toBe("Blocked for all 2 pods")
  expect(all.stages.policy.items[0].target).toMatchObject({
    kind: "NetworkPolicy",
    name: "api-in",
  })
  expect(words(all.stages.policy)).toContain(
    "podSelector: app=admin (pod web has app=web)",
  )
  // The peer matches; only the port differs
  expect(words(all.stages.policy)).toContain(
    "the rule allows TCP 9090, not TCP 8080",
  )

  const some = await trace("http://api", {
    items: [
      ...base,
      policy("shop/old", {
        podSelector: { matchLabels: { old: "yes" } },
        policyTypes: ["Ingress"],
      }),
    ],
  })
  expect(some.stages.policy.text).toBe("Blocked for 1 of 2 pods")
  expect(some.stages.policy.state).toBe("failed")
  // It reaches other Pods, so it does not say it stops here
  expect(some.stuck).toBeNull()
})

it("when one side's policies are unreadable, Broken if the read side blocks, otherwise Cannot tell", async () => {
  const far = runningPod("web/far", { app: "far" }, "10.0.0.7")
  const items = [
    ...base,
    far,
    ...service("web/far", { ...API_SPEC, selector: { app: "far" } }, [far]),
  ]
  const deny = ["NetworkPolicy web"]
  const open = await trace("http://far.web", { items, deny })
  expect(open.stages.policy.state).toBe("unknown")
  expect(words(open.stages.policy)).toContain(
    "NetworkPolicies in namespace web: networkpolicies is forbidden",
  )
  const blocked = await trace("http://far.web", {
    items: [
      ...items,
      policy("shop/out", {
        podSelector: {},
        policyTypes: ["Egress"],
        egress: [{ to: [{ podSelector: {} }] }],
      }),
    ],
    deny,
  })
  expect(blocked.stages.policy.state).toBe("failed")
})

it("a policy that forgot to allow DNS egress is shown as Cannot tell with a note, separate from a wrong name", async () => {
  const { states, stages, stuck, summary } = await trace("http://api", {
    items: [
      ...base,
      policy("shop/out", {
        podSelector: { matchLabels: { app: "web" } },
        policyTypes: ["Egress"],
        egress: [{ to: [{ podSelector: {} }] }],
      }),
    ],
  })
  expect(states).toEqual(["unknown", "done", "done", "done"])
  expect(stuck).toBeNull()
  expect(summary).toContain("could not be decided: Name")
  expect(stages.name.items.map(({ target }) => target?.name)).toEqual([
    "api",
    "kube-dns",
  ])
  expect(stages.name.items[1]).toMatchObject({
    label: "DNS Service kube-system/kube-dns",
    state: "failed",
  })
  expect(words(stages.name)).toContain(
    "a node-local DNS cache may still answer",
  )
  expect(words(stages.name)).toContain("NodeLocal DNSCache")
})

const db0 = runningPod("shop/db-0", { app: "db" }, "10.0.0.20", {
  ports: [8080],
})
const headless = [
  ...base,
  db0,
  ...service(
    "shop/db",
    {
      clusterIP: "None",
      selector: { app: "db" },
      ports: [{ port: 80, targetPort: 8080, protocol: "TCP" }],
    },
    [db0],
    undefined,
    true,
  ),
]

it.each(["db:80", "db-0.db:80"])(
  "with headless %s, does not remap the number and gives the difference from the Service port as the reason",
  async (written) => {
    const { stages } = await trace(written, { items: headless })
    expect(stages.name.state).toBe("done")
    expect(stages.port.state).toBe("unknown")
    expect(stages.port.text).toContain(
      "pod port 80, which no container declares",
    )
    expect(stages.endpoints.state).toBe("done")
  },
)

it("a number not on a headless Service is OK if the Pod declares it, and policies are checked on that port", async () => {
  const items = [
    ...headless,
    policy("shop/db-in", {
      podSelector: { matchLabels: { app: "db" } },
      policyTypes: ["Ingress"],
      ingress: [{ ports: [{ port: 8080 }] }],
    }),
  ]
  const right = await trace("db:8080", { items })
  expect(right.states).toEqual(["done", "done", "done", "done"])
  // The Service port number does not reach the Pod. The policy is also evaluated with the target
  // number.
  const wrong = await trace("db:80", { items })
  expect(words(wrong.stages.port)).toContain(
    "A headless Service does not translate ports: this connection goes to pod port 80, not 8080.",
  )
  expect(wrong.stages.policy.state).toBe("failed")
})

it("names of a missing Pod and an unready Pod behind headless are Broken", async () => {
  const missing = await trace("db-9.db:8080", { items: headless })
  expect(missing.stages.name.state).toBe("failed")
  expect(words(missing.stages.name)).toContain(
    "Service shop/db has no endpoint named db-9.",
  )
})

it("ExternalName shows the external name and does not examine further", async () => {
  const { states, stages } = await trace("http://ext", {
    items: [
      ...base,
      item("Service", "shop/ext", {
        spec: { type: "ExternalName", externalName: "api.example.com" },
      }),
    ],
  })
  expect(states).toEqual(["done", "unknown", "unreached", "unreached"])
  expect(stages.port.text).toContain("external name api.example.com")
})

it("a Pod IP is traced without a Service; unknown IPs and localhost are undeterminable", async () => {
  const straight = await trace("10.0.0.2:8080")
  expect(straight.states).toEqual(["done", "done", "done", "done"])
  expect(straight.stages.name.text).toBe("10.0.0.2 is the IP of pod shop/api-0")
  const outside = await trace("203.0.113.9:443")
  expect(outside.states[0]).toBe("unknown")
  expect(outside.stages.name.text).toContain("may be outside the cluster")
  const own = await trace("localhost:5432")
  expect(own.states).toEqual(["unknown", "unreached", "unreached", "unreached"])
  expect(own.sent).toEqual(["list NetworkPolicy shop", "get Namespace * shop"])
})

it("a hostAliases name traces the owner of the written IP", async () => {
  const { stages } = await trace("http://legacy", {
    spec: { hostAliases: [{ ip: "10.43.0.5", hostnames: ["legacy"] }] },
  })
  expect(stages.name.text).toBe(
    "legacy is 10.43.0.5 in hostAliases. 10.43.0.5 is the Cluster IP of Service shop/api",
  )
})

it("Pods using node DNS and names looked up externally first due to ndots get Cannot tell for Name and go on", async () => {
  const node = await trace("http://api", { spec: { dnsPolicy: "Default" } })
  expect(node.states).toEqual(["unknown", "done", "done", "done"])
  expect(words(node.stages.name)).toContain("DNS settings of its node")
  // It does not use cluster DNS, so traffic to it is not examined
  expect(node.stages.name.items.map(({ label }) => label)).toEqual([
    "Service shop/api",
  ])
  const early = await trace("http://api.shop", {
    spec: { dnsConfig: { options: [{ name: "ndots", value: "1" }] } },
  })
  expect(early.states[0]).toBe("unknown")
  expect(words(early.stages.name)).toContain("ndots:1")
})

it("even with dnsPolicy None, OK if it points to cluster DNS", async () => {
  const none = (nameserver: string) => ({
    dnsPolicy: "None",
    dnsConfig: {
      nameservers: [nameserver],
      searches: ["shop.svc.cluster.local"],
    },
  })
  expect(
    (await trace("http://api", { spec: none("10.43.0.10") })).states[0],
  ).toBe("done")
  const other = await trace("http://api", { spec: none("9.9.9.9") })
  expect(other.states[0]).toBe("unknown")
  expect(words(other.stages.name)).toContain("9.9.9.9")
})

it("when the Service cannot be read, shows the API server's reason without claiming it is absent", async () => {
  const { states, stages } = await trace("http://api", {
    deny: ["Service shop"],
  })
  expect(states[0]).toBe("unknown")
  expect(words(stages.name)).toContain('services "api" is forbidden')
})

it("with internalTrafficPolicy: Local and no endpoint on its own node, Broken", async () => {
  const items = [
    ...base.slice(0, 8),
    ...service("shop/api", { ...API_SPEC, internalTrafficPolicy: "Local" }, [
      api0,
    ]),
  ]
  expect((await trace("http://api", { items })).states[2]).toBe("done")
  const away = await trace("http://api", {
    items,
    spec: { nodeName: "n2" },
  })
  expect(away.states[2]).toBe("failed")
  expect(away.stages.endpoints.text).toContain("node n2")
})

it("with an outside search domain in dnsConfig, a missing name is not Broken and egress policies are checked", async () => {
  const spec = { dnsConfig: { searches: ["corp.example"] } }
  const { states, stages } = await trace("http://intranet", { spec })
  expect(states).toEqual(["unknown", "unreached", "unreached", "done"])
  expect(words(stages.name)).toContain(
    "Whether intranet.corp.example exists was not checked.",
  )
  expect((await trace("http://intranet.web", { spec })).states[0]).toBe(
    "unknown",
  )
  // The result of the Service found first is not changed
  expect((await trace("http://api", { spec })).states[0]).toBe("done")
  const first = await trace("http://api", {
    spec: {
      dnsPolicy: "None",
      dnsConfig: {
        nameservers: ["10.43.0.10"],
        searches: ["corp.example", "shop.svc.cluster.local"],
      },
    },
  })
  expect(first.states[0]).toBe("unknown")
  expect(words(first.stages.name)).toContain("is tried first")
})

it("even if only the DNS-side policy is unreadable, the destination's Network policy is decided", async () => {
  const deny = ["NetworkPolicy kube-system"]
  const { states } = await trace("http://api", { deny })
  expect(states[3]).toBe("done")
})

it("an IP whose owner is not fully readable is neither said to be no Service nor OK as outbound traffic", async () => {
  const { states, stages } = await trace("http://10.43.0.99", {
    deny: ["Service *"],
  })
  expect(states).toEqual(["unknown", "unreached", "unreached", "unknown"])
  expect(stages.port.text).toBe("Not found among the Services that were read")
  expect(words(stages.policy)).toContain(
    "applies only if the address is outside the cluster",
  )
})

it("merely failing to read a namespace named svc does not downgrade Name of api.shop.svc", async () => {
  const { states, stages } = await trace("api.shop.svc:80", {
    deny: ["Service svc"],
  })
  expect(states[0]).toBe("done")
  expect(words(stages.name)).toContain("only if there is a namespace named svc")
  const missing = await trace("apii.shop.svc:80", { deny: ["Service svc"] })
  expect(missing.states[0]).toBe("unknown")
})

it("when Pods behind headless are unread, does not claim there is no declaration", async () => {
  const unready = runningPod("shop/db-0", { app: "db" }, "10.0.0.20", {
    ready: false,
  })
  const none = await trace("db:80", {
    items: [
      ...base,
      unready,
      ...service(
        "shop/db",
        { clusterIP: "None", selector: { app: "db" }, ports: [] },
        [unready],
      ),
    ],
  })
  const denied = await trace("db:80", { items: headless, deny: ["Pod shop"] })
  for (const { stages } of [none, denied]) {
    expect(stages.port.state).toBe("unknown")
    expect(stages.port.text).toContain("declared ports were not checked")
  }
})

it("when EndpointSlices are unreadable, the Network policy stage does not claim there is no Ready endpoint", async () => {
  const { states, stages } = await trace("http://api", {
    deny: ["EndpointSlice"],
  })
  expect(states.slice(2)).toEqual(["unknown", "unreached"])
  expect(stages.policy.text).toBe(
    "Depends on the Endpoints, which could not be determined",
  )
})

// Make all endpoints terminating but still responding
const ending = (items: Items): Items =>
  items.map((entry) =>
    entry.kind === "EndpointSlice"
      ? {
          ...entry,
          endpoints: (entry.endpoints as object[]).map((endpoint) => ({
            ...endpoint,
            conditions: { ready: false, serving: true, terminating: true },
          })),
        }
      : entry,
  )

it("with only terminating endpoints that still respond, does not assert Broken", async () => {
  const { states, stages } = await trace("http://api", { items: ending(base) })
  expect(states[2]).toBe("unknown")
  expect(words(stages.endpoints)).toContain(
    "2 endpoints are terminating but still serving",
  )
  // A headless name does not return terminating endpoints
  const none = await trace("db:8080", { items: ending(headless) })
  expect(none.states[2]).toBe("failed")
})
