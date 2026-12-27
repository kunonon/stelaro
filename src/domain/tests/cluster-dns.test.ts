import { expect, it } from "vitest"
import { dnsReach, findDnsService } from "@/domain/cluster-dns"
import {
  buildClusterMap,
  type ClusterMapData,
  filterMap,
  type MapObject,
  type MapPod,
  subjectOf,
} from "@/domain/cluster-map"
import { data, mapPod } from "@/domain/tests/cluster-map-data"

const DNS_LABELS = { "k8s-app": "kube-dns" }
const PORTS = [
  { name: "dns", port: 53, targetPort: "dns", protocol: "UDP" },
  { name: "dns-tcp", port: 53, targetPort: "dns-tcp", protocol: "TCP" },
]
const dnsService = (spec: Record<string, unknown> = {}): MapObject => ({
  kind: "Service",
  metadata: { name: "kube-dns", namespace: "kube-system", uid: "dns" },
  spec: {
    selector: DNS_LABELS,
    ports: PORTS,
    clusterIP: "10.43.0.10",
    clusterIPs: ["10.43.0.10"],
    ...spec,
  },
})
const dnsPod = (name: string, port = 53, extra: Partial<MapPod> = {}) =>
  mapPod("kube-system", name, {
    labels: DNS_LABELS,
    ips: ["10.42.0.2"],
    dnsPolicy: "Default",
    ports: [
      { name: "dns", port, protocol: "UDP" },
      { name: "dns-tcp", port, protocol: "TCP" },
    ],
    ...extra,
  })
const api = mapPod("shop", "api", {
  labels: { app: "api" },
  ips: ["10.42.0.9"],
})
const policy = (
  namespace: string,
  name: string,
  direction: "Ingress" | "Egress",
  ...rules: unknown[]
): MapObject => ({
  kind: "NetworkPolicy",
  metadata: { name, namespace, uid: `${namespace}/${name}` },
  spec: {
    podSelector: {},
    policyTypes: [direction],
    [direction.toLowerCase()]: rules,
  },
})
const toPort = (cidr: string, port: number, protocol = "TCP") => ({
  to: [{ ipBlock: { cidr } }],
  ports: [{ port, protocol }],
})

const CLUSTER = {
  namespaces: ["shop", "kube-system"].map((name) => ({
    kind: "Namespace",
    metadata: { name, uid: name },
  })),
  pods: [api, dnsPod("coredns-1")],
  services: [dnsService()],
}

function reach(
  parts: Partial<ClusterMapData> = {},
  selection: Parameters<typeof subjectOf>[1] = {
    type: "workload",
    key: api.uid,
  },
) {
  const model = buildClusterMap(
    data({
      ...CLUSTER,
      ...parts,
    }),
  )
  const subject = subjectOf(model, selection)
  if (!subject) throw new Error("there is no target")
  return dnsReach(model, subject)
}

it("searches the DNS Service by name, label, then OpenShift name, choosing none if not narrowed to one", () => {
  const entry = (
    namespace: string,
    name: string,
    labels?: Record<string, string>,
  ) => ({ namespace, name, labels })
  const openshift = entry("openshift-dns", "dns-default")
  const labelled = entry("kube-system", "coredns", DNS_LABELS)
  const upstream = entry("kube-system", "kube-dns-upstream", DNS_LABELS)
  const named = entry("kube-system", "kube-dns")
  expect(findDnsService([openshift, labelled, named])).toBe(named)
  expect(findDnsService([openshift, upstream, labelled])).toBe(labelled)
  expect(findDnsService([upstream, openshift])).toBe(openshift)
  expect(
    findDnsService([
      labelled,
      entry("kube-system", "other", DNS_LABELS),
      openshift,
    ]),
  ).toBeNull()
  expect(findDnsService([entry("shop", "kube-dns", DNS_LABELS)])).toBeNull()
})

it("says not restricted when there is no restriction, without a note", () => {
  expect(reach()).toEqual({
    service: "kube-system/kube-dns",
    summary: "not restricted (UDP, TCP)",
    lines: ["UDP 53: not restricted", "TCP 53: not restricted"],
    caution: false,
  })
})

it("an egress that forgot DNS is blocked even with an ipBlock rule for another port", () => {
  expect(
    reach({
      networkPolicies: [
        policy("shop", "api-egress", "Egress", toPort("0.0.0.0/0", 443)),
      ],
    }),
  ).toEqual({
    service: "kube-system/kube-dns",
    summary: "blocked (UDP, TCP)",
    lines: [
      "UDP 53: blocked, no egress rule allows it (shop/api-egress)",
      "TCP 53: blocked, no egress rule allows it (shop/api-egress)",
    ],
    caution: true,
  })
})

it("a rule allowing only UDP gives different results for UDP and TCP. Allows of other policies add up", () => {
  const dns = {
    to: [{ namespaceSelector: {}, podSelector: { matchLabels: DNS_LABELS } }],
    ports: [{ port: 53, protocol: "UDP" }],
  }
  expect(
    reach({
      networkPolicies: [
        policy("shop", "deny", "Egress"),
        policy("shop", "allow-dns", "Egress", dns),
      ],
    })?.lines,
  ).toEqual([
    "UDP 53: allowed (shop/deny, shop/allow-dns)",
    "TCP 53: blocked, no egress rule allows it (shop/deny, shop/allow-dns)",
  ])
})

it("also checks the ingress on the DNS Pod side", () => {
  expect(
    reach({
      networkPolicies: [policy("kube-system", "default-deny", "Ingress")],
    })?.lines[0],
  ).toBe(
    "UDP 53: blocked, no ingress rule allows it (kube-system/default-deny)",
  )
})

it("judges by the Pod-side number, showing both if the Service number differs, and undecided if unknown", () => {
  const only53 = policy("shop", "e", "Egress", {
    ports: [{ port: 53, protocol: "UDP" }],
  })
  expect(
    reach({
      pods: [api, dnsPod("dns-1", 5353)],
      networkPolicies: [only53],
    })?.lines[0],
  ).toBe("UDP 53 (pod port 5353): blocked, no egress rule allows it (shop/e)")
  const unknown = "UDP 53: cannot tell, pod port not known"
  expect(
    reach({ pods: [api, dnsPod("dns-1", 5353), dnsPod("dns-2", 53)] })
      ?.lines[0],
  ).toBe(unknown)
  expect(
    reach({ pods: [api, dnsPod("dns-1", 53, { ports: [] })] })?.lines[0],
  ).toBe(unknown)
})

it("undecided when an ipBlock includes a DNS Pod or Service IP and allows port 53", () => {
  const lines = (...networkPolicies: MapObject[]) =>
    reach({ networkPolicies })?.lines
  expect(
    lines(policy("shop", "e", "Egress", toPort("10.42.0.0/16", 53, "UDP"))),
  ).toEqual([
    "UDP 53: cannot tell, ipBlock rule",
    "TCP 53: blocked, no egress rule allows it (shop/e)",
  ])
  const service = policy(
    "shop",
    "e",
    "Egress",
    toPort("10.43.0.10/32", 53, "UDP"),
  )
  expect(lines(service)).toEqual([
    "UDP 53: cannot tell, an ipBlock rule covers the Service IP",
    "TCP 53: blocked, no egress rule allows it (shop/e)",
  ])
  // If the DNS Pod side surely blocks it, it is treated as blocked.
  expect(lines(service, policy("kube-system", "deny", "Ingress"))?.[0]).toMatch(
    /^UDP 53: blocked, no egress or ingress rule allows it/,
  )
})

it("separates by dnsPolicy Pods that do not use it from undecidable ones, splitting lines when mixed", () => {
  const withPolicy = (extra: Partial<MapPod>) =>
    reach({ pods: [{ ...api, ...extra }, dnsPod("coredns-1")] })
  expect(withPolicy({ dnsPolicy: "Default" })).toEqual({
    service: "",
    summary: "not used",
    lines: ["not used (dnsPolicy: Default)"],
    caution: false,
  })
  expect(withPolicy({ dnsPolicy: "None" })?.lines).toEqual([
    "cannot tell (dnsPolicy: None)",
  ])
  expect(withPolicy({ hostNetwork: true })?.lines).toEqual([
    "not used (host network pod with dnsPolicy: ClusterFirst)",
  ])
  expect(
    withPolicy({ hostNetwork: true, dnsPolicy: "ClusterFirstWithHostNet" })
      ?.lines,
  ).toEqual(["UDP 53: not restricted", "TCP 53: not restricted"])

  // Even Pods with the same owner and the same signature (labels and ports) are split before
  // reducing to representatives.
  const owner = { kind: "ReplicaSet", name: "api", uid: "rs", controller: true }
  const mixed = [
    { ...api, uid: "1", name: "api-1", owner },
    { ...api, uid: "2", name: "api-2", owner },
    { ...api, uid: "3", name: "api-3", owner, dnsPolicy: "None" },
  ]
  expect(
    reach(
      { pods: [...mixed, dnsPod("coredns-1")] },
      { type: "workload", key: "shop/rs" },
    )?.lines,
  ).toEqual([
    "2 pods: UDP 53: not restricted",
    "2 pods: TCP 53: not restricted",
    "1 pod: cannot tell (dnsPolicy: None)",
  ])
})

it("gives separate reasons when the Service or Pods are unknown", () => {
  const lines = (parts: Partial<ClusterMapData>) => reach(parts)?.lines
  expect(lines({ services: [] })).toEqual(["cannot tell: no DNS Service found"])
  expect(lines({ services: [], truncated: ["Service"] })).toEqual([
    "cannot tell: no DNS Service found among the Services that were read",
  ])
  expect(
    lines({
      services: [],
      failed: [{ kind: "Service", reason: "forbidden", partial: false }],
    }),
  ).toEqual(["cannot tell: Services could not be read"])
  expect(lines({ pods: [api] })).toEqual([
    "cannot tell: no running pods behind the DNS Service",
  ])
  expect(
    lines({ services: [dnsService({ ports: [{ port: 9153 }] })] }),
  ).toEqual(["cannot tell: the DNS Service has no port 53"])
  // A map that read only one namespace does not say there is none.
  expect(lines({ scope: "shop", services: [], pods: [api] })).toEqual([
    "not loaded",
  ])
  // A map narrowed to a namespace where the DNS Service is searched for has read it, so shows that
  // there is none.
  const other = mapPod("kube-system", "metrics", { ips: ["10.42.0.3"] })
  const inScope = (scope: string, truncated: string[] = []) =>
    reach(
      {
        scope,
        services: [],
        pods: [{ ...other, namespace: scope }],
        truncated,
      },
      { type: "workload", key: other.uid },
    )?.lines
  for (const scope of ["kube-system", "openshift-dns"]) {
    expect(inScope(scope)).toEqual(["cannot tell: no DNS Service found"])
    expect(inScope(scope, ["Service"])).toEqual([
      "cannot tell: no DNS Service found among the Services that were read",
    ])
  }
  // If NetworkPolicy cannot be fully read, it is not shown, like reachability.
  expect(reach({ truncated: ["NetworkPolicy"] })).toBeNull()
})

it("the heading summary lists protocols per result and says split when Pods differ", () => {
  const summary = (parts: Partial<ClusterMapData> = {}) => reach(parts)?.summary
  const web = policy("shop", "e", "Egress", toPort("0.0.0.0/0", 443))
  expect(summary()).toBe("not restricted (UDP, TCP)")
  expect(summary({ networkPolicies: [web] })).toBe("blocked (UDP, TCP)")
  expect(
    summary({
      networkPolicies: [
        policy("shop", "e", "Egress", {
          ports: [{ port: 53, protocol: "UDP" }],
        }),
      ],
    }),
  ).toBe("allowed (UDP), blocked (TCP)")
  expect(summary({ services: [] })).toBe("cannot tell")
  expect(summary({ services: [], scope: "shop" })).toBe("")
  const coredns = dnsPod("coredns-1")
  expect(summary({ pods: [{ ...api, dnsPolicy: "Default" }, coredns] })).toBe(
    "not used",
  )
  const owner = { kind: "ReplicaSet", name: "api", uid: "rs", controller: true }
  const mixed = buildClusterMap(
    data({
      ...CLUSTER,
      pods: [
        { ...api, uid: "1", owner },
        { ...api, uid: "2", owner, dnsPolicy: "Default" },
        coredns,
      ],
    }),
  )
  const row = mixed.namespaces
    .flatMap(({ workloads }) => workloads)
    .find(({ name }) => name === "api")
  const subject = subjectOf(mixed, { type: "workload", key: row?.key ?? "" })
  expect(subject && dnsReach(mixed, subject)?.summary).toBe(
    "differs between pods",
  )
})

// The map row mark.
const HTTPS_ONLY = policy("shop", "web-only", "Egress", {
  ports: [{ port: 443, protocol: "TCP" }],
})
const marked = (parts: Partial<ClusterMapData> = {}) =>
  buildClusterMap(data({ ...CLUSTER, networkPolicies: [HTTPS_ONLY], ...parts }))
    .namespaces
const mark = (parts: Partial<ClusterMapData> = {}) =>
  marked(parts)
    .flatMap(({ workloads }) => workloads)
    .find(({ name }) => name === "api")?.dnsBlocked

it("allowing other egress and blocking DNS UDP marks the row with reason and policy, kept by Problems only", () => {
  expect(mark()).toBe("no egress rule allows it (shop/web-only)")
  const left = filterMap(marked(), { text: "", problemsOnly: true })
  expect(
    left.flatMap(({ workloads }) => workloads.map(({ name }) => name)),
  ).toEqual(["api"])
  // When the sender has no restriction and the DNS side's ingress blocks.
  expect(
    mark({
      networkPolicies: [policy("kube-system", "default-deny", "Ingress")],
    }),
  ).toBe("no ingress rule allows it (kube-system/default-deny)")
})

it("a block-all policy, a TCP-only DNS allow or a UDP allow does not mark the row", () => {
  const toDns = (protocol: string, port: number | string = 53) => ({
    to: [{ namespaceSelector: {}, podSelector: { matchLabels: DNS_LABELS } }],
    ports: [{ port, protocol }],
  })
  const none = [
    [],
    [policy("shop", "deny", "Egress")],
    [policy("shop", "tcp", "Egress", toDns("TCP"))],
    [policy("shop", "tcp", "Egress", toDns("TCP", "dns-tcp"))],
    // Only TCP is blocked.
    [HTTPS_ONLY, policy("shop", "udp", "Egress", toDns("UDP"))],
    // Cannot be decided.
    [policy("shop", "e", "Egress", toPort("10.42.0.0/16", 53, "UDP"))],
  ].map((networkPolicies) => mark({ networkPolicies }))
  expect(none).toEqual(none.map(() => ""))
})

it("no row mark when DNS Pods are unknown, a node DNS cache exists, or the Pod does not use cluster DNS", () => {
  const coredns = dnsPod("coredns-1")
  const cache = (extra: Partial<MapPod>) =>
    mapPod("kube-system", "node-dns", {
      ports: [{ name: "dns", port: 53, protocol: "UDP" }],
      ...extra,
    })
  const withPods = (...pods: MapPod[]) => mark({ pods })
  expect([
    mark({ services: [] }),
    withPods(api),
    mark({ truncated: ["Pod"] }),
    withPods(api, coredns, cache({ hostNetwork: true })),
    withPods(api, coredns, cache({ labels: { "k8s-app": "node-local-dns" } })),
    withPods({ ...api, dnsPolicy: "Default" }, coredns),
    withPods({ ...api, dnsPolicy: "None" }, coredns),
    withPods({ ...api, hostNetwork: true }, coredns),
  ]).toEqual(Array(8).fill(""))
  // Finished cache Pods are not counted.
  expect(
    withPods(api, coredns, cache({ hostNetwork: true, phase: "Failed" })),
  ).not.toBe("")
})
