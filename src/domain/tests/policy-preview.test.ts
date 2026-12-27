import { expect, it } from "vitest"
import { buildClusterMap, type ClusterMapData } from "@/domain/cluster-map"
import { runToEnd } from "@/domain/policy-diff"
import {
  type PreviewRequest,
  policyPreview,
  policyProblems,
} from "@/domain/policy-preview"
import { data, mapPod } from "@/domain/tests/cluster-map-data"

const namespace = (name: string) => ({
  kind: "Namespace",
  metadata: {
    name,
    uid: `ns-${name}`,
    labels: { "kubernetes.io/metadata.name": name },
  },
})
const pod = (
  ns: string,
  name: string,
  ip: string,
  extra: Parameters<typeof mapPod>[2] = {},
) =>
  mapPod(ns, name, {
    labels: { app: name },
    ips: [ip],
    ports: [{ name: "http", port: 8080, protocol: "TCP" }],
    ...extra,
  })
const policy = (spec: unknown, name = "api", extra: object = {}) => ({
  kind: "NetworkPolicy",
  metadata: { name, namespace: "shop", uid: `np-${name}`, generation: 1 },
  spec,
  ...extra,
})
const manifest = (spec: unknown, metadata: object = {}) => ({
  apiVersion: "networking.k8s.io/v1",
  kind: "NetworkPolicy",
  metadata: { name: "api", namespace: "shop", ...metadata },
  spec,
})
const original = (spec: unknown) =>
  manifest(spec, { uid: "np-api", generation: 1, resourceVersion: "1" })

const api = { matchLabels: { app: "api" } }
const from = (app: string) => ({ podSelector: { matchLabels: { app } } })
const inNamespace = (name: string) => ({
  namespaceSelector: { matchLabels: { "kubernetes.io/metadata.name": name } },
})
const tcp = (port: number | string) => ({ protocol: "TCP", port })
const ONLY_WEB = {
  podSelector: api,
  policyTypes: ["Ingress"],
  ingress: [{ from: [from("web")], ports: [tcp(8080)] }],
}

const PODS = [
  pod("shop", "web", "10.0.0.2"),
  pod("shop", "api", "10.0.0.3"),
  pod("shop", "db", "10.0.0.4"),
  pod("ops", "prometheus", "10.0.1.2"),
  pod("ops", "grafana", "10.0.1.3"),
]
const cluster = (parts: Partial<ClusterMapData> = {}) =>
  data({
    namespaces: [namespace("shop"), namespace("ops")],
    pods: PODS,
    ...parts,
  })

function preview(
  parts: Partial<ClusterMapData>,
  request: Partial<PreviewRequest>,
  pods: Parameters<typeof policyPreview>[0]["pods"] = null,
) {
  const read = cluster(parts)
  return runToEnd(
    policyPreview(
      { data: read, model: buildClusterMap(read), pods },
      {
        mode: "update",
        manifest: null,
        original: null,
        defaultNamespace: "shop",
        ...request,
      },
    ),
  ).items
}
const update = (
  before: unknown,
  after: unknown,
  parts: Partial<ClusterMapData> = {},
) =>
  preview(
    { networkPolicies: [policy(before)], ...parts },
    { manifest: manifest(after), original: original(before) },
  )
const create = (
  spec: unknown,
  parts: Partial<ClusterMapData> = {},
  metadata: object = {},
) => preview(parts, { mode: "create", manifest: manifest(spec, metadata) })

const texts = (items: { text: string }[]) => items.map(({ text }) => text)
const find = (items: ReturnType<typeof preview>, start: string) =>
  items.find(({ text }) => text.startsWith(start))
const NOTHING =
  "No changes found between the pods that were read. This is not a guarantee."

it("for the first policy, shows restrictions and remaining peers first, then blocking grouped by namespace", () => {
  const items = create(ONLY_WEB)
  expect(items.map(({ tone, text }) => [tone, text])).toEqual([
    ["note", "Selects 1 pod after creating"],
    [
      "warning",
      "No policy restricts inbound traffic of 1 pod now. After creating, only the peers below can reach them.",
    ],
    ["warning", "Still allowed (1 workload pair)"],
    ["warning", "Newly blocked (3 workload pairs)"],
    ["warning", "Traffic with addresses outside the cluster changes"],
  ])
  expect(items[2].details).toEqual([
    "shop/web to shop/api: all ports now, TCP 8080 after creating",
  ])
  // Merged lines still show the names of missed peers.
  expect(items[3].details).toEqual([
    "ops (all 2 workloads: grafana, prometheus) to shop/api: all ports",
    "shop/db to shop/api: all ports",
  ])
  expect(items[4].details).toEqual([
    "Inbound to shop/api: not restricted now, blocked after creating",
  ])
})

it("for a first policy leaving no peers, writes that no Pod can reach it", () => {
  const items = create(undefined)
  expect(texts(items)).toContain(
    "No policy restricts inbound traffic of 3 pods now. After creating, no other pod that was read can reach them.",
  )
  expect(find(items, "Still allowed")).toBeUndefined()
  // If the whole namespace is selected, the selected side is merged into one too.
  expect(find(items, "Newly blocked")?.details).toEqual([
    "ops (all 2 workloads: grafana, prometheus) to shop (all 3 workloads: api, db, web): all ports",
    "shop (all 2 other workloads) to shop (all 3 workloads: api, db, web): all ports",
  ])
})

it("for a first policy leaving only undecidable peers, writes neither reachable nor unreachable", () => {
  const items = create(undefined, {
    pods: [
      pod("shop", "api", "10.0.0.3"),
      pod("ops", "agent", "192.0.2.5", { hostNetwork: true }),
    ],
  })
  expect(texts(items)).toContain(
    "No policy restricts inbound traffic of 1 pod now. After creating, no other pod that was read is sure to reach them.",
  )
})

it("shows peers with the same undecidable parts before and after as remaining or undecidable when newly restricted", () => {
  const anywhere = { to: [{ ipBlock: { cidr: "0.0.0.0/0" } }] }
  const fromWeb = { podSelector: api, ingress: [{ from: [from("web")] }] }
  const withEgress = (egress: unknown[]) =>
    create(fromWeb, {
      networkPolicies: [
        policy(
          {
            podSelector: { matchLabels: { app: "web" } },
            policyTypes: ["Egress"],
            egress,
          },
          "web-egress",
        ),
      ],
    })
  const reach =
    "No policy restricts inbound traffic of 1 pod now. After creating, "

  const passes = withEgress([
    anywhere,
    { to: [from("api")], ports: [tcp(8080)] },
  ])
  expect(texts(passes)).toContain(
    `${reach}only the peers below can reach them.`,
  )
  expect(find(passes, "Still allowed")?.details).toEqual([
    "shop/web to shop/api: TCP 8080, cannot tell for other ports (ipBlock rule)",
  ])
  expect(find(passes, "1 workload pair cannot")).toBeUndefined()

  const doubtful = withEgress([anywhere])
  expect(texts(doubtful)).toContain(
    `${reach}no other pod that was read is sure to reach them.`,
  )
  expect(find(doubtful, "Cannot tell")?.details).toEqual([
    "shop/web to shop/api: cannot tell for all ports (ipBlock rule)",
  ])
})

it("counts a peer with more undecidable parts as reaching if it has a port that definitely passes", () => {
  const items = create({
    ...ONLY_WEB,
    ingress: [
      ...ONLY_WEB.ingress,
      { from: [{ ipBlock: { cidr: "10.0.0.2/32" } }] },
    ],
  })
  expect(find(items, "Cannot tell")?.details).toEqual([
    "shop/web to shop/api: all ports now, TCP 8080, cannot tell for other ports (ipBlock rule) after creating",
  ])
  expect(texts(items)).toContain(
    "No policy restricts inbound traffic of 1 pod now. After creating, only the peers below can reach them.",
  )
})

it("passes all lines and names uncut even with many peers", () => {
  const names = Array.from({ length: 45 }, (_, index) => `w${index}`)
  const pods = names.flatMap((name, index) => [
    pod("shop", name, `10.1.0.${index}`),
    pod("ops", name, `10.2.0.${index}`),
  ])
  const items = create(ONLY_WEB, { pods: [...PODS, ...pods] })
  const blocked = find(items, "Newly blocked")?.details ?? []
  // web remains in shop, so it does not merge; ops merges into one line.
  expect(blocked).toHaveLength(47)
  for (const name of names) {
    expect(blocked).toContain(`shop/${name} to shop/api: all ports`)
    expect(blocked[0]).toMatch(new RegExp(`\\b${name}\\b`))
  }
})

it("warns that a mistyped label selects no Pods, rather than only reporting no change", () => {
  const items = update(ONLY_WEB, {
    ...ONLY_WEB,
    podSelector: { matchLabels: { app: "apii" } },
  })
  expect(items[0]).toMatchObject({
    tone: "warning",
    text: "Selects no pods after saving",
    details: ["Selects 1 pod now.", "Finished pods are not counted."],
  })
  expect(find(items, "Newly allowed")?.details).toEqual([
    "ops (all 2 workloads: grafana, prometheus) to shop/api: all ports",
    "shop/db to shop/api: all ports",
  ])
  expect(
    create({ podSelector: { matchLabels: { app: "apii" } } }).map(
      ({ text }) => text,
    ),
  ).toEqual(["Selects no pods after creating", NOTHING])
})

it("if fully read, shows selected Pod counts now and after saving, not counting finished Pods", () => {
  const items = update(
    ONLY_WEB,
    { ...ONLY_WEB, podSelector: {} },
    {
      pods: [...PODS, pod("shop", "job", "10.0.0.9", { phase: "Succeeded" })],
    },
  )
  expect(items[0].text).toBe("Selects 1 pod now, 3 after saving")
})

it("puts adding and removing ipBlock rules into undecidable pairs, never reporting no change", () => {
  const withBlock = {
    ...ONLY_WEB,
    ingress: [
      ...ONLY_WEB.ingress,
      { from: [{ ipBlock: { cidr: "10.0.0.0/8" } }] },
    ],
  }
  const added = update(ONLY_WEB, withBlock)
  expect(find(added, "Cannot tell")?.details).toContain(
    "shop/web to shop/api: TCP 8080 now, TCP 8080, cannot tell for other ports (ipBlock rule) after saving",
  )
  expect(texts(added)).not.toContain(NOTHING)
  const removed = update(withBlock, ONLY_WEB)
  expect(find(removed, "Cannot tell")?.details).toContain(
    "shop/web to shop/api: TCP 8080, cannot tell for other ports (ipBlock rule) now, TCP 8080 after saving",
  )
  expect(texts(removed)).not.toContain(NOTHING)
})

it("with ipBlock on only one side, compares Pods inside and outside the range separately even with equal labels", () => {
  const items = update(
    ONLY_WEB,
    {
      ...ONLY_WEB,
      ingress: [
        ...ONLY_WEB.ingress,
        { from: [{ ipBlock: { cidr: "10.9.0.0/16" } }], ports: [tcp(9090)] },
      ],
    },
    {
      pods: [
        ...PODS,
        pod("ops", "scraper-a", "10.0.1.8", {
          labels: { app: "scraper" },
          owner: { kind: "DaemonSet", name: "scraper", uid: "ds" },
        }),
        pod("ops", "scraper-b", "10.9.1.9", {
          labels: { app: "scraper" },
          owner: { kind: "DaemonSet", name: "scraper", uid: "ds" },
        }),
      ],
    },
  )
  expect(find(items, "Cannot tell")?.details).toEqual([
    "ops/scraper to shop/api: blocked now, cannot tell for TCP 9090 (ipBlock rule) after saving (some pods only)",
  ])
})

it("shows adding and removing external CIDRs without Pod IPs as changes with outside the cluster", () => {
  const outside = {
    ...ONLY_WEB,
    policyTypes: ["Ingress", "Egress"],
    egress: [
      { to: [{ ipBlock: { cidr: "203.0.113.0/24" } }], ports: [tcp(443)] },
    ],
  }
  const closed = { ...outside, egress: [] }
  const added = update(closed, outside)
  expect(find(added, "Traffic with addresses outside")).toMatchObject({
    tone: "effect",
    details: [
      expect.stringContaining("API server"),
      "Outbound from shop/api: blocked now, 203.0.113.0/24 on TCP 443 after saving",
    ],
  })
  expect(texts(added)).not.toContain(NOTHING)
  const removed = update(outside, closed)
  expect(find(removed, "Traffic with addresses outside")).toMatchObject({
    tone: "warning",
  })
  expect(texts(removed)).not.toContain(NOTHING)
})

it("does not count order-only differences as change, and does not present no change as a guarantee", () => {
  const spec = (ports: unknown[], cidrs: string[]) => ({
    podSelector: api,
    ingress: [
      { from: [from("web")], ports },
      { from: cidrs.map((cidr) => ({ ipBlock: { cidr } })), ports },
    ],
  })
  const items = update(
    spec([tcp(80), tcp(443)], ["203.0.113.0/24", "198.51.100.0/24"]),
    spec([tcp(443), tcp(80)], ["198.51.100.0/24", "203.0.113.0/24"]),
  )
  expect(texts(items)).toEqual(["Selects 1 pod now, 1 after saving", NOTHING])
})

it("separates widening the allowed range from port changes", () => {
  const items = update(ONLY_WEB, {
    ...ONLY_WEB,
    ingress: [
      { from: [from("web")], ports: [tcp(8080), tcp(9090)] },
      { from: [inNamespace("ops")], ports: [tcp("http")] },
    ],
  })
  expect(find(items, "Ports change")).toMatchObject({
    tone: "effect",
    details: [
      "shop/web to shop/api: TCP 8080 now, TCP 8080, TCP 9090 after saving",
    ],
  })
  expect(find(items, "Newly allowed")?.details).toEqual([
    "ops (all 2 workloads: grafana, prometheus) to shop/api: TCP 8080",
  ])
})

it("for Pods using the Node network, shows only pairs with changing rules as undecidable and counts the rest", () => {
  const pods = [
    ...PODS,
    pod("shop", "agent", "192.0.2.5", { hostNetwork: true }),
  ]
  const unrelated = update(
    ONLY_WEB,
    {
      ...ONLY_WEB,
      ingress: [...ONLY_WEB.ingress, { from: [from("db")] }],
    },
    { pods },
  )
  expect(find(unrelated, "Cannot tell")).toBeUndefined()
  expect(texts(unrelated)).toContain(
    "1 workload pair cannot be evaluated before or after, and this does not affect them.",
  )
  const related = update(
    ONLY_WEB,
    {
      ...ONLY_WEB,
      ingress: [...ONLY_WEB.ingress, { from: [from("agent")] }],
    },
    { pods },
  )
  expect(find(related, "Cannot tell")?.details).toEqual([
    "shop/agent to shop/api: host network pod",
  ])
})

it.each(["Pod", "NetworkPolicy", "Namespace"])(
  "when %s is unreadable, fails midway or is cut off, shows the missing kind instead of a difference",
  (kind) => {
    const gaps: Partial<ClusterMapData>[] = [
      { failed: [{ kind, reason: "forbidden", partial: false }] },
      {
        failed: [{ kind, reason: "timed out", partial: true }],
        truncated: [kind],
      },
      { truncated: [kind] },
    ]
    for (const gap of gaps) {
      const items = create(ONLY_WEB, gap)
      expect(texts(items)).toContain(
        `Reachability is not available, because not all of these could be read: ${kind}.`,
      )
      expect(texts(items)).not.toContain(NOTHING)
      expect(find(items, "Newly blocked")).toBeUndefined()
    }
  },
)

it("shows the selected count if namespace Pods are readable even when all Pods are not, else the reason", () => {
  const failed = [{ kind: "Pod", reason: "forbidden", partial: false }]
  const request = { mode: "create" as const, manifest: manifest(ONLY_WEB) }
  expect(
    preview({ failed }, request, {
      namespace: "shop",
      labels: [{ app: "api" }, { app: "api" }, { app: "web" }],
    })[0].text,
  ).toBe("Selects 2 pods after creating")
  expect(
    preview({ failed }, request, { namespace: "shop", error: "forbidden" })[0],
  ).toMatchObject({
    text: "Can't count the pods this policy selects",
    details: ["forbidden"],
  })
})

it("evaluates a body without namespace in the namespace where it would be created", () => {
  const items = create(ONLY_WEB, {}, { namespace: undefined })
  expect(items[0].text).toBe("Selects 1 pod after creating")
  expect(find(items, "Newly blocked")).toBeDefined()
  // The duplicate-name check also uses the filled-in namespace.
  expect(
    texts(
      create(
        ONLY_WEB,
        { networkPolicies: [policy(ONLY_WEB)] },
        { namespace: "" },
      ),
    ),
  ).toEqual([
    "Reachability can't be previewed. NetworkPolicy api already exists in shop, so creating it would fail.",
  ])
})

it("shows the reason instead of a difference when saving is known to fail", () => {
  const request = { original: original(ONLY_WEB) }
  const networkPolicies = [policy(ONLY_WEB)]
  const reasonOf = (parts: Partial<ClusterMapData>, changed: object) =>
    texts(preview(parts, { ...request, manifest: manifest(ONLY_WEB, changed) }))
  expect(reasonOf({ networkPolicies }, { name: "other" })).toEqual([
    expect.stringContaining("name and namespace cannot be changed here"),
  ])
  expect(reasonOf({}, {})).toEqual([
    expect.stringContaining("is no longer in shop"),
  ])
  const at = (metadata: object) => ({
    networkPolicies: [
      {
        ...policy(ONLY_WEB),
        metadata: { ...policy(ONLY_WEB).metadata, ...metadata },
      },
    ],
  })
  expect(reasonOf(at({ uid: "new" }), {})).toEqual([
    expect.stringContaining("was deleted and created again"),
  ])
  expect(reasonOf(at({ generation: 0 }), {})).toEqual([
    expect.stringContaining("was saved after the cluster was read"),
  ])
  // If someone else changed it first, reports that and compares with the current version.
  expect(reasonOf(at({ generation: 2 }), {})).toContain(
    "The spec of this policy has changed on the cluster since you opened it. The preview compares with the current version.",
  )
  expect(texts(create(ONLY_WEB, {}, { namespace: "gone" }))).toEqual([
    expect.stringContaining("Namespace gone was not found"),
  ])
})

it("adds the unevaluated APIs and that their presence could not be checked", () => {
  expect(texts(create(ONLY_WEB, { otherPolicyApis: ["cilium.io"] }))).toContain(
    "Other policy APIs exist and are not evaluated: cilium.io.",
  )
  expect(
    texts(
      create(ONLY_WEB, {
        failed: [{ kind: "API groups", reason: "timed out", partial: false }],
      }),
    ),
  ).toContain("Could not check whether other policy APIs exist.")
})

it("points out forms the API server rejects, with their location", () => {
  const rule = (peer: unknown, ports?: unknown) => ({
    ingress: [{ from: [peer], ports }],
  })
  const at = "spec.ingress[0].from[0]"
  const cases: [unknown, string][] = [
    [
      { podSelectors: {} },
      "spec.podSelectors is not a field of a NetworkPolicy",
    ],
    [
      { policyTypes: ["ingress"] },
      "spec.policyTypes must be a list of Ingress and Egress",
    ],
    [
      { podSelector: { matchLabels: { v: 1 } } },
      "spec.podSelector.matchLabels must map label keys to text values",
    ],
    [
      { podSelector: { matchExpressions: [{ key: "a", operator: "Equals" }] } },
      "spec.podSelector.matchExpressions[0].operator must be one of In, NotIn, Exists, DoesNotExist",
    ],
    [
      { podSelector: { matchExpressions: [{ key: "a", operator: "In" }] } },
      "spec.podSelector.matchExpressions[0].values is required for In",
    ],
    [rule({}), `${at} must name a peer`],
    [
      rule({ ipBlock: { cidr: "10.0.0.0/8" }, podSelector: {} }),
      `${at} cannot have both ipBlock and a selector`,
    ],
    [
      rule({ ipBlock: { cidr: "10.0.0.0" } }),
      `${at}.ipBlock.cidr is not a valid CIDR`,
    ],
    [
      rule({ ipBlock: { cidr: "10.0.0.0/" } }),
      `${at}.ipBlock.cidr is not a valid CIDR`,
    ],
    [
      rule({ podSelector: {} }, [{ port: "http", endPort: 90 }]),
      "spec.ingress[0].ports[0].endPort must be a number no less than a numeric port",
    ],
    [
      { egress: [{ from: [] }] },
      "spec.egress[0].from is not a field of a NetworkPolicy",
    ],
  ]
  for (const [spec, problem] of cases)
    expect(policyProblems(spec), JSON.stringify(spec)).toEqual([problem])
  for (const cidr of ["10.0.0.0/8", "fd00::/8", "::/0", "::ffff:10.0.0.0/104"])
    expect(policyProblems(rule({ ipBlock: { cidr } })), cidr).toEqual([])
  expect(policyProblems(undefined)).toEqual([])
  expect(create({ podSelectors: {} })[0]).toMatchObject({
    text: "Reachability can't be previewed. Fix these fields first:",
    details: ["spec.podSelectors is not a field of a NetworkPolicy"],
  })
})
