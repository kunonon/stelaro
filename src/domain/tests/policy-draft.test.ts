import { expect, it } from "vitest"
import {
  buildClusterMap,
  type ClusterMapData,
  type MapObject,
} from "@/domain/cluster-map"
import { evaluate, judge, withPolicies } from "@/domain/network-policy"
import {
  draftPolicies,
  draftPorts,
  workloadSelector,
} from "@/domain/policy-draft"
import { data, mapPod } from "@/domain/tests/cluster-map-data"

const NAME = "kubernetes.io/metadata.name"
const namespace = (name: string, labels: object = { [NAME]: name }) => ({
  kind: "Namespace",
  metadata: { name, uid: name, labels: labels as Record<string, string> },
})
const policy = (ns: string, name: string, spec: unknown): MapObject => ({
  kind: "NetworkPolicy",
  metadata: { name, namespace: ns, uid: `${ns}/${name}` },
  spec,
})
const replicaSet = (ns: string, name: string): MapObject => ({
  kind: "ReplicaSet",
  metadata: { name: `${name}-abc`, namespace: ns, uid: `rs-${name}` },
  spec: {
    selector: { matchLabels: { app: name, "pod-template-hash": "abc" } },
    template: { metadata: { labels: { app: name } } },
  },
})
const pod = (ns: string, name: string, extra: object = {}) =>
  mapPod(ns, `${name}-abc-1`, {
    labels: { app: name, "pod-template-hash": "abc" },
    owner: { kind: "ReplicaSet", name: `${name}-abc`, uid: `rs-${name}` },
    ports: [{ name: "http", port: 8080, protocol: "TCP" }],
    ...extra,
  })
const DENY = { podSelector: {}, policyTypes: ["Ingress", "Egress"] }
const TCP = { protocol: "TCP", port: 8080 }

function setup(parts: Partial<ClusterMapData> = {}) {
  const model = buildClusterMap(
    data({
      namespaces: [namespace("shop"), namespace("ops")],
      workloads: [
        replicaSet("shop", "web"),
        replicaSet("shop", "api"),
        replicaSet("ops", "tool"),
      ],
      pods: [pod("shop", "web"), pod("shop", "api"), pod("ops", "tool")],
      ...parts,
    }),
  )
  const end = (name: string) => {
    const workload = model.namespaces
      .flatMap(({ workloads }) => workloads)
      .find((entry) => entry.name.startsWith(name))
    if (!workload) throw new Error(name)
    return { workload, live: workload.live }
  }
  const plan = (from: string, to: string, port = TCP) =>
    draftPolicies(model, end(from), end(to), port)
  const drafted = (from: string, to: string, port = TCP) => {
    const found = plan(from, to, port)
    if ("error" in found) throw new Error(found.error)
    return found
  }
  return { model, end, plan, drafted }
}

it("drafts only the missing side, combining namespace and Pod conditions of the peer in one element", () => {
  const { model, end, drafted } = setup({
    networkPolicies: [
      policy("shop", "deny", { podSelector: {}, policyTypes: ["Ingress"] }),
    ],
  })
  const { drafts, effects, dns } = drafted("tool", "api")
  expect(drafts.map(({ manifest }) => manifest)).toEqual([
    {
      apiVersion: "networking.k8s.io/v1",
      kind: "NetworkPolicy",
      metadata: {
        name: "allow-tool-abc-to-api-abc-8080-ingress",
        namespace: "shop",
      },
      spec: {
        podSelector: { matchLabels: { app: "api" } },
        policyTypes: ["Ingress"],
        ingress: [
          {
            from: [
              {
                namespaceSelector: { matchLabels: { [NAME]: "ops" } },
                podSelector: { matchLabels: { app: "tool" } },
              },
            ],
            ports: [{ protocol: "TCP", port: 8080 }],
          },
        ],
      },
    },
  ])
  expect(effects).toMatchObject([
    {
      text: "Newly allowed (1 workload pair)",
      details: ["ops/tool-abc to shop/api-abc: TCP 8080"],
    },
  ])
  expect(dns).toEqual([])
  // Gets through as computed.
  if (!model.policy) throw new Error("no evaluation")
  const after = withPolicies(model.policy, [], [drafts[0].manifest as never])
  expect(
    judge(evaluate(end("tool").live[0], end("api").live[0], after), TCP).state,
  ).toBe("allowed")
})

it("drafts per side when both are missing, showing whether DNS stays blocked", () => {
  const { drafted } = setup({
    networkPolicies: [policy("shop", "deny", DENY)],
    services: [
      {
        kind: "Service",
        metadata: { name: "kube-dns", namespace: "kube-system", uid: "dns" },
        spec: {
          selector: { "k8s-app": "kube-dns" },
          ports: [{ port: 53, protocol: "UDP" }],
        },
      },
    ],
    pods: [
      pod("shop", "web"),
      pod("shop", "api"),
      mapPod("kube-system", "coredns", { labels: { "k8s-app": "kube-dns" } }),
    ],
  })
  const { drafts, dns } = drafted("web", "api")
  expect(drafts.map(({ side, namespace: ns }) => [side, ns])).toEqual([
    ["egress", "shop"],
    ["ingress", "shop"],
  ])
  // Within the same namespace, no namespace condition is added.
  expect(drafts[0].manifest).toMatchObject({
    spec: {
      egress: [{ to: [{ podSelector: { matchLabels: { app: "api" } } }] }],
    },
  })
  expect(JSON.stringify(drafts)).not.toContain("namespaceSelector")
  expect(dns).toEqual([
    "UDP 53: blocked, no egress rule allows it (shop/deny, shop/allow-web-abc-to-api-abc-8080-egress)",
  ])
})

it("shows undecidable reasons too for DNS from a side with Egress restricted", () => {
  const networkPolicies = [policy("shop", "deny", DENY)]
  expect(
    setup({
      networkPolicies,
      failed: [{ kind: "Service", reason: "forbidden", partial: false }],
    }).drafted("web", "api").dns,
  ).toEqual(["cannot tell: Services could not be read"])
  expect(setup({ networkPolicies }).drafted("web", "api").dns).toEqual([
    "cannot tell: no DNS Service found",
  ])
})

it("warns that part stays blocked if Pods not matching the draft selector remain", () => {
  const { drafted } = setup({
    networkPolicies: [
      policy("shop", "deny", { podSelector: {}, policyTypes: ["Ingress"] }),
    ],
    pods: [
      pod("ops", "tool"),
      pod("shop", "api"),
      { ...pod("shop", "api", { labels: {} }), name: "api-2", uid: "api-2" },
    ],
  })
  expect(drafted("tool", "api").effects[0]).toMatchObject({
    tone: "warning",
    text: "TCP 8080 stays blocked for some pods with this draft",
  })
})

it("warns about traffic that stops if a Pod gets Egress restricted for the first time by the draft", () => {
  // Of the two web Pods, only one has Egress restricted.
  const labels = { app: "web", "pod-template-hash": "abc" }
  const { drafted } = setup({
    pods: [
      pod("shop", "web", { labels: { ...labels, locked: "yes" } }),
      { ...pod("shop", "web", { labels }), name: "web-abc-2", uid: "web-2" },
      pod("shop", "api"),
      pod("ops", "tool"),
    ],
    networkPolicies: [
      policy("shop", "locked", {
        podSelector: { matchLabels: { locked: "yes" } },
        policyTypes: ["Egress"],
      }),
    ],
  })
  const { effects } = drafted("web", "api")
  expect(effects).toContainEqual(
    expect.objectContaining({
      tone: "warning",
      text: expect.stringMatching(
        /^No policy restricts outbound traffic of 1 pod now/,
      ),
    }),
  )
  expect(effects).toContainEqual(
    expect.objectContaining({
      tone: "warning",
      text: expect.stringMatching(/^Newly blocked/),
      details: expect.arrayContaining([
        "shop/web-abc to ops/tool-abc: all ports (some pods only)",
      ]),
    }),
  )
})

it("avoids existing names, and drafts nothing if the same port already gets through", () => {
  const networkPolicies = [
    policy("shop", "deny", { podSelector: {}, policyTypes: ["Ingress"] }),
    policy("shop", "allow-tool-abc-to-api-abc-8080-ingress", {
      podSelector: { matchLabels: { app: "api" } },
      ingress: [{ from: [{ namespaceSelector: {} }], ports: [{ port: 9090 }] }],
    }),
  ]
  const { plan, drafted } = setup({ networkPolicies })
  expect(drafted("tool", "api").drafts[0].name).toBe(
    "allow-tool-abc-to-api-abc-8080-ingress-2",
  )
  expect(plan("tool", "api", { protocol: "TCP", port: 9090 })).toEqual({
    error: "TCP 9090 is already allowed.",
  })
})

it("shows the reason instead of a draft for unselectable peers and Pods using the Node network", () => {
  const networkPolicies = [policy("shop", "deny", DENY)]
  const bare = setup({
    networkPolicies,
    namespaces: [namespace("shop"), namespace("ops", {})],
  })
  expect(bare.plan("tool", "api")).toEqual({
    error: expect.stringContaining("label of namespace ops could not be read"),
  })
  const host = setup({
    networkPolicies,
    pods: [pod("shop", "web", { hostNetwork: true }), pod("shop", "api")],
  })
  expect(host.plan("web", "api")).toEqual({
    error: expect.stringContaining("use the host network"),
  })
  const unlabelled = setup({
    networkPolicies,
    workloads: [],
    pods: [
      pod("shop", "web", { labels: { "pod-template-hash": "abc" } }),
      pod("shop", "api"),
    ],
  })
  expect(unlabelled.plan("web", "api")).toEqual({
    error: expect.stringContaining("No label identifies the pods of shop/web"),
  })
})

it("adds that effects on other namespaces are not shown in a map that read only one namespace", () => {
  const { drafted } = setup({
    scope: "shop",
    networkPolicies: [policy("shop", "deny", DENY)],
    pods: [pod("shop", "web"), pod("shop", "api")],
  })
  expect(drafted("web", "api").effects.map(({ text }) => text)).toContain(
    "Only namespace shop was read. Effects on other namespaces are not shown.",
  )
})

it("uses Pod labels for kinds without selectors and Jobs with only assigned labels", () => {
  const { end } = setup()
  const { workload } = end("web")
  const of = (parts: object) => workloadSelector({ ...workload, ...parts })
  expect(of({})).toEqual({ matchLabels: { app: "web" } })
  const expressions = [{ key: "tier", operator: "Exists" }]
  expect(of({ selector: { matchExpressions: expressions } })).toEqual({
    matchExpressions: expressions,
  })
  expect(
    of({
      selector: { matchLabels: { "batch.kubernetes.io/controller-uid": "u" } },
      template: { "batch.kubernetes.io/controller-uid": "u", app: "load" },
    }),
  ).toEqual({ matchLabels: { app: "load" } })
  expect(of({ selector: null, template: null })).toEqual({
    matchLabels: { app: "web" },
  })
})

it("lists destination ports by number, including unnamed ones", () => {
  const port = (name: string, number: number) => ({
    name,
    port: number,
    protocol: "TCP",
  })
  const { end } = setup({
    pods: [
      pod("shop", "web", { ports: [port("", 9090), port("http", 80)] }),
      pod("shop", "api", { ports: [port("metrics", 9090)] }),
    ],
  })
  expect(
    draftPorts([...end("web").live, ...end("api").live]).map(
      ({ name, port }) => [name, port],
    ),
  ).toEqual([
    ["http", 80],
    ["metrics", 9090],
  ])
})
