import { describe, expect, it } from "vitest"
import {
  buildClusterMap,
  type ClusterMapData,
  type ClusterMapModel,
  filterMap,
  type MapObject,
  subjectOf,
} from "@/domain/cluster-map"
import {
  hidesRows,
  menuFilters,
  NO_MAP_FILTER,
  withoutHiding,
  withoutMenuFilters,
} from "@/domain/map-filter"
import { absentReason, locate, onMap } from "@/domain/map-locate"
import {
  impactGaps,
  mapNodes,
  nodeImpact,
  rowsOffNode,
} from "@/domain/map-node-impact"
import { relatedToApplication, relatedToWorkload } from "@/domain/map-related"
import { POD_KIND } from "@/domain/resource"
import { data, mapPod } from "@/domain/tests/cluster-map-data"

const namespace = (name: string): MapObject => ({
  kind: "Namespace",
  metadata: { name, uid: `ns-${name}`, labels: { team: name } },
})
const workload = (
  kind: string,
  ns: string,
  name: string,
  parts: Partial<MapObject> & { owner?: string } = {},
): MapObject => ({
  kind,
  metadata: {
    name,
    namespace: ns,
    uid: `${kind}/${name}`,
    ...(parts.owner
      ? {
          ownerReferences: [
            {
              kind: parts.owner.split("/")[0],
              name: parts.owner.split("/")[1],
              uid: parts.owner,
              controller: true,
            },
          ],
        }
      : {}),
  },
  spec: parts.spec ?? { replicas: 1 },
  status: parts.status ?? { readyReplicas: 1 },
})
// Pods owned directly by a Deployment. The label is app=<name>.
const pods = (
  ns: string,
  name: string,
  nodes: (string | null)[],
  extra: Parameters<typeof mapPod>[2] = {},
  kind = "Deployment",
) =>
  nodes.map((node, at) =>
    mapPod(ns, `${name}-${at}`, {
      labels: { app: name },
      owner: { kind, name, uid: `${kind}/${name}` },
      node,
      ...extra,
    }),
  )
const service = (ns: string, name: string, app: string): MapObject => ({
  kind: "Service",
  metadata: { name, namespace: ns, uid: `svc-${name}` },
  spec: { selector: { app }, ports: [{ port: 80 }] },
})
const ingress = (ns: string, name: string, backends: string[]): MapObject => ({
  kind: "Ingress",
  metadata: { name, namespace: ns, uid: `ing-${name}` },
  spec: {
    rules: backends.map((backend) => ({
      host: `${name}.example.com`,
      http: { paths: [{ backend: { service: { name: backend } } }] },
    })),
  },
})
const policy = (ns: string, name: string, spec: unknown): MapObject => ({
  kind: "NetworkPolicy",
  metadata: { name, namespace: ns, uid: `np-${name}` },
  spec,
})
const names = (model: ClusterMapModel, keys: ReadonlySet<string>) =>
  model.namespaces
    .flatMap(({ workloads }) => workloads)
    .filter(({ key }) => keys.has(key))
    .map(({ name }) => name)

describe("keeping only related parties", () => {
  // api accepts only web, and web has no restrictions. job is named as allowed to reach api, but
  // api does not accept it.
  const base = (policies: MapObject[], extra: Partial<ClusterMapData> = {}) =>
    data({
      namespaces: ["shop", "ops"].map(namespace),
      workloads: ["api", "web", "other"].map((name) =>
        workload("Deployment", "shop", name),
      ),
      pods: [
        ...pods("shop", "api", ["n1"]),
        ...pods("shop", "web", ["n1"]),
        ...pods("shop", "other", ["n1"]),
        mapPod("ops", "tool"),
      ],
      networkPolicies: policies,
      services: [service("shop", "orphan", "none")],
      ...extra,
    })
  const relatedOf = (map: ClusterMapData, name = "api") => {
    const model = buildClusterMap(map)
    const subject = subjectOf(model, {
      type: "workload",
      key: `Deployment/${name}`,
    })
    if (!subject) throw new Error("no subject")
    const related = relatedToWorkload(model, subject)
    return {
      model,
      related,
      rows: names(model, related?.rows.workloads ?? new Set()),
    }
  }
  const fromWeb = policy("shop", "api", {
    podSelector: { matchLabels: { app: "api" } },
    policyTypes: ["Ingress"],
    ingress: [{ from: [{ podSelector: { matchLabels: { app: "web" } } }] }],
  })

  it("keeps only parties a rule names, and makes the unrestricted direction one line with a count", () => {
    const { rows, related, model } = relatedOf(base([fromWeb]))
    expect(rows).toEqual(["api", "web"])
    expect(related?.notes).toEqual([
      "This can reach any workload, unless the ingress policies there block it (2 hidden).",
    ])
    const shown = filterMap(
      model.namespaces,
      NO_MAP_FILTER,
      related ? [related.rows] : [],
    )
    expect(shown.map(({ name }) => name)).toEqual(["shop"])
    expect(shown[0].workloads.map(({ name }) => name)).toEqual(["api", "web"])
    // A Service tied to nothing is not a related party.
    expect(model.namespaces.flatMap(({ loose }) => loose)).toHaveLength(1)
    expect(shown[0].loose).toEqual([])
  })

  it.each([
    ["no from", [{}]],
    ["an empty namespaceSelector", [{ from: [{ namespaceSelector: {} }] }]],
  ])(
    "does not keep parties that get through by a rule with unrestricted peers (%s)",
    (_, ingress) => {
      const { rows, related } = relatedOf(
        base([
          policy("shop", "api", {
            podSelector: { matchLabels: { app: "api" } },
            policyTypes: ["Ingress"],
            ingress,
          }),
        ]),
      )
      expect(rows).toEqual(["api"])
      expect(related?.notes[0]).toBe(
        "Any workload can reach this, unless its own egress policies block it (3 hidden).",
      )
    },
  )

  it("adds the ports when a rule with unrestricted peers limits them, keeping parties of naming rules", () => {
    const { rows, related } = relatedOf(
      base([
        policy("shop", "api", {
          podSelector: { matchLabels: { app: "api" } },
          policyTypes: ["Ingress"],
          ingress: [
            { ports: [{ port: 80 }] },
            {
              from: [{ podSelector: { matchLabels: { app: "web" } } }],
              ports: [{ port: 9090 }],
            },
          ],
        }),
      ]),
    )
    expect(rows).toEqual(["api", "web"])
    expect(related?.notes[0]).toMatch(/^Any workload can reach this on TCP 80,/)
  })

  it("does not keep a party when the naming rule's part is blocked on its side and only the unrestricted rule's part gets through", () => {
    const { rows } = relatedOf(
      base([
        policy("shop", "api", {
          podSelector: { matchLabels: { app: "api" } },
          policyTypes: ["Ingress"],
          ingress: [
            { ports: [{ port: 80 }] },
            {
              from: [{ podSelector: { matchLabels: { app: "web" } } }],
              ports: [{ port: 9090 }],
            },
          ],
        }),
        policy("shop", "web", {
          podSelector: { matchLabels: { app: "web" } },
          policyTypes: ["Egress"],
          egress: [{ ports: [{ port: 80 }] }],
        }),
      ]),
    )
    expect(rows).toEqual(["api"])
  })

  it("keeps a party whose own rule names this workload, even when this workload has no restrictions", () => {
    expect(relatedOf(base([fromWeb]), "web").rows).toEqual(["api", "web"])
  })

  it("hides undecidable parties and reports their number", () => {
    const { rows, related } = relatedOf(
      base([
        policy("shop", "api", {
          podSelector: { matchLabels: { app: "api" } },
          policyTypes: ["Ingress", "Egress"],
          ingress: [{ from: [{ ipBlock: { cidr: "10.0.0.0/8" } }] }],
        }),
      ]),
    )
    // The Pod has no IP yet, so whether it falls in the range cannot be decided.
    expect(rows).toEqual(["api"])
    expect(related?.notes).toEqual([
      "Cannot tell for 3 workloads (hidden). Show all to see why.",
    ])
  })

  it("does not decide unless policies are fully read, and says so for a narrowed map and for items without running Pods", () => {
    expect(
      relatedOf(base([fromWeb], { truncated: ["NetworkPolicy"] })).related,
    ).toBeNull()
    expect(
      relatedOf(base([fromWeb], { scope: "shop" })).related?.notes,
    ).toContain("Other namespaces are not loaded.")
    expect(relatedOf(base([fromWeb], { pods: [] })).related?.notes).toEqual([
      "No running Pods, so what it can reach is not known.",
    ])
  })

  it("keeps what is managed and its parents and children for an Application", () => {
    const app = (name: string, resources: object[]) => ({
      kind: "Application",
      metadata: { name, namespace: "argocd", uid: `app-${name}` },
      spec: { destination: { server: "https://kubernetes.default.svc" } },
      status: { resources },
    })
    const model = buildClusterMap(
      base([], {
        argoCd: {
          applications: [
            app("root", [
              {
                group: "argoproj.io",
                kind: "Application",
                namespace: "argocd",
                name: "shop",
              },
            ]),
            app("shop", [
              {
                group: "apps",
                kind: "Deployment",
                namespace: "shop",
                name: "api",
              },
            ]),
            app("unrelated", []),
          ],
          applicationSets: [],
          appProjects: [],
        },
      }),
    )
    const shop = model.argoCd?.applications.find(({ name }) => name === "shop")
    if (!shop) throw new Error("no application")
    const { rows } = relatedToApplication(model, shop)
    const shown = filterMap(model.namespaces, NO_MAP_FILTER, [rows])
    expect(
      shown.map(({ name, workloads, applications }) => [
        name,
        workloads.map((workload) => workload.name),
        applications.map((app) => app.name),
      ]),
    ).toEqual([
      ["argocd", [], ["root", "shop"]],
      ["shop", ["api"], []],
    ])
  })

  it.each([
    ["Ingress", "networking.k8s.io"],
    ["HTTPRoute", "gateway.networking.k8s.io"],
  ])(
    "keeps the workloads downstream even when the Application manages only %s",
    (kind, group) => {
      const model = buildClusterMap(
        base([], {
          services: [service("shop", "web", "web")],
          ingresses: [ingress("shop", "edge", ["web"])],
          gatewayApi: {
            routes: [
              workload("HTTPRoute", "shop", "edge", {
                spec: { rules: [{ backendRefs: [{ name: "web", port: 80 }] }] },
              }),
            ],
            gateways: [],
            listenerSets: [],
          },
          argoCd: {
            applications: [
              {
                kind: "Application",
                metadata: {
                  name: "edge",
                  namespace: "argocd",
                  uid: "app-edge",
                },
                spec: {
                  destination: { server: "https://kubernetes.default.svc" },
                },
                status: {
                  resources: [{ group, kind, namespace: "shop", name: "edge" }],
                },
              },
            ],
            applicationSets: [],
            appProjects: [],
          },
        }),
      )
      const [edge] = model.argoCd?.applications ?? []
      const { rows } = relatedToApplication(model, edge)
      expect(names(model, rows.workloads)).toEqual(["web"])
    },
  )
})

describe("impact of a Node outage", () => {
  const map = data({
    workloads: [
      ...["web", "api", "canary", "solo"].map((name) =>
        workload("Deployment", "shop", name),
      ),
      workload("DaemonSet", "shop", "agent"),
    ],
    pods: [
      ...pods("shop", "web", ["n1", "n1"]),
      ...pods("shop", "api", ["n1", "n2"]),
      // canary is behind the same Service as api and runs on another Node.
      ...pods("shop", "canary", ["n1"], { labels: { app: "web2" } }),
      ...pods("shop", "solo", ["n1"], { ready: "0/1" }),
      ...pods("shop", "agent", ["n1", "n2"], {}, "DaemonSet"),
      mapPod("shop", "static", {
        node: "n1",
        owner: { kind: "Node", name: "n1", uid: "node-n1" },
      }),
    ],
    services: [service("shop", "web", "web"), service("shop", "api", "api")],
    ingresses: [ingress("shop", "web", ["web"])],
  })
  const model = buildClusterMap(map)

  it("separates those losing all ready Pods from those losing some, not counting DaemonSets, static Pods and not-ready ones", () => {
    const { all, some } = nodeImpact(model, "n1", null)
    expect(all.map(({ workload }) => workload.name)).toEqual(["canary", "web"])
    expect(all[1]).toMatchObject({
      lost: 2,
      ready: 2,
      concentrated: true,
      services: [{ name: "web", hosts: ["web.example.com"] }],
    })
    // With only one Pod, it is not called concentrated.
    expect(all[0].concentrated).toBe(false)
    expect(
      some.map(({ workload, lost, ready }) => [workload.name, lost, ready]),
    ).toEqual([["api", 1, 2]])
    // Services that keep backends are not listed.
    expect(some[0].services).toEqual([])
    expect(mapNodes(model)).toEqual(["n1", "n2"])
  })

  it("does not say a Service loses its backends when Pods of another workload remain", () => {
    const shared = buildClusterMap(
      data({
        workloads: ["a", "b"].map((name) =>
          workload("Deployment", "shop", name),
        ),
        pods: [
          ...pods("shop", "a", ["n1"], { labels: { app: "x" } }),
          ...pods("shop", "b", ["n2"], { labels: { app: "x" } }),
        ],
        services: [service("shop", "x", "x")],
      }),
    )
    expect(nodeImpact(shared, "n1", null).all[0].services).toEqual([])
  })

  it("does not write that everything is on one Node when there is only one Node", () => {
    const single = buildClusterMap(
      data({
        workloads: [workload("Deployment", "shop", "web")],
        pods: pods("shop", "web", ["n1", "n1"]),
      }),
    )
    expect(nodeImpact(single, "n1", null).all[0].concentrated).toBe(false)
    // If the number of Nodes can be read, it decides.
    expect(nodeImpact(single, "n1", 1).all[0].concentrated).toBe(false)
    expect(nodeImpact(single, "n1", 3).all[0].concentrated).toBe(true)
  })

  it("reports what is missing for each kind not fully read", () => {
    expect(impactGaps([])).toEqual([])
    expect(impactGaps(["Service", "Ingress", "Deployment"])).toHaveLength(3)
  })

  it("dims workloads with no Pods on the Node and the rows below them", () => {
    const [web, api] = ["web", "api"].map((name) =>
      model.namespaces[0].workloads.find((entry) => entry.name === name),
    )
    if (!web || !api) throw new Error("no workload")
    const rows = [web, api].flatMap((entry) => [
      { type: "workload" as const, key: entry.name, workload: entry },
      {
        type: "service" as const,
        key: `${entry.name}/svc`,
        service: entry.services[0],
      },
    ])
    expect(rowsOffNode(rows, "n2")).toEqual(["web", "web/svc"])
    expect(rowsOffNode(rows, "n1")).toEqual([])
  })
})

describe("deciding the map location from details", () => {
  const map = data({
    workloads: [
      workload("Deployment", "shop", "web"),
      workload("ReplicaSet", "shop", "web-5d", { owner: "Deployment/web" }),
      workload("Deployment", "shop", "api"),
      workload("CronJob", "shop", "backup", { spec: { schedule: "@daily" } }),
      workload("Job", "shop", "backup-1", { owner: "CronJob/backup" }),
    ],
    pods: [
      ...pods("shop", "web", ["n1"], { labels: { app: "web", tier: "x" } }),
      ...pods("shop", "api", ["n1"], { labels: { app: "api", tier: "x" } }),
    ],
    services: [
      service("shop", "web", "web"),
      {
        ...service("shop", "both", ""),
        spec: { selector: { tier: "x" }, ports: [] },
      },
      service("shop", "empty", "none"),
    ],
    ingresses: [
      ingress("shop", "web", ["web"]),
      ingress("shop", "both", ["both"]),
    ],
    networkPolicies: [policy("shop", "web", { podSelector: {} })],
  })
  const model = buildClusterMap(map)
  const at = (kind: string, name: string, extra = {}) =>
    locate(map, model, {
      group: "",
      kind,
      namespace: "shop",
      name,
      uid: "",
      ...extra,
    })
  const selected = (kind: string, name: string) => ({
    type: "select",
    selection: { type: "workload", key: `${kind}/${name}` },
  })

  it("uses the owner row for a ReplicaSet and for a CronJob's Job", () => {
    expect(at("Deployment", "web")).toEqual(selected("Deployment", "web"))
    expect(at("ReplicaSet", "web-5d")).toEqual(selected("Deployment", "web"))
    expect(at("Job", "backup-1")).toEqual(selected("CronJob", "backup"))
  })

  it("selects a Service or Ingress with one workload, and highlights the row when there are several or none", () => {
    expect(at("Service", "web")).toEqual(selected("Deployment", "web"))
    expect(at("Ingress", "web")).toEqual(selected("Deployment", "web"))
    const rows = ["api", "web"].map((name) => `Deployment/${name}/svc-both`)
    expect(at("Service", "both")).toEqual({ type: "mark", rows, workloads: 2 })
    expect(at("Ingress", "both")).toEqual({ type: "mark", rows, workloads: 2 })
    expect(at("Service", "empty")).toEqual({
      type: "mark",
      rows: ["loose/svc-empty"],
      workloads: 0,
    })
  })

  it("selects the Service's workload for a Route even when it sends to a Service in another namespace", () => {
    const routed = {
      ...map,
      gatewayApi: {
        routes: [
          workload("HTTPRoute", "edge", "web", {
            spec: {
              rules: [{ backendRefs: [{ name: "web", namespace: "shop" }] }],
            },
          }),
          workload("GRPCRoute", "edge", "none", { spec: {} }),
        ],
        gateways: [],
        listenerSets: [],
      },
    }
    const find = (kind: string, name: string) =>
      locate(routed, buildClusterMap(routed), {
        group: "gateway.networking.k8s.io",
        kind,
        namespace: "edge",
        name,
        uid: "",
      })
    expect(find("HTTPRoute", "web")).toEqual(selected("Deployment", "web"))
    expect(find("GRPCRoute", "none")).toEqual({
      type: "mark",
      rows: ["loose/GRPCRoute/none"],
      workloads: 0,
    })
    expect(find("GRPCRoute", "web")).toBeNull()
  })

  it("does not say a ReplicaSet scaled to 0 whose owner was not read is gone", () => {
    const old = data({
      workloads: [
        workload("ReplicaSet", "shop", "web-old", {
          owner: "Rollout/web",
          spec: { replicas: 0 },
        }),
      ],
    })
    const target = {
      group: "apps",
      kind: "ReplicaSet",
      namespace: "shop",
      name: "web-old",
      uid: "",
    }
    expect(locate(old, buildClusterMap(old), target)).toBeNull()
    expect(absentReason(old, target)).toBe(
      "The map does not show ReplicaSets scaled to 0 whose owner it does not read.",
    )
    expect(absentReason(old, { ...target, name: "gone" })).toMatch(
      /^It may have been deleted/,
    )
  })

  it("decides Pods by uid, and selects the namespace for a NetworkPolicy without a row", () => {
    expect(at("Pod", "web-0", { uid: "Pod/shop/web-0" })).toEqual({
      type: "select",
      selection: { type: "pod", uid: "Pod/shop/web-0" },
    })
    expect(at("Pod", "web-0", { uid: "old" })).toBeNull()
    expect(at("NetworkPolicy", "web")).toEqual({
      type: "select",
      selection: { type: "namespace", name: "shop" },
    })
    expect(at("Deployment", "gone")).toBeNull()
  })

  it("splits reasons for not being on the map into unreadable, not fully read and unknown", () => {
    const target = {
      group: "",
      kind: "Service",
      namespace: "shop",
      name: "x",
      uid: "",
    }
    const failed = [
      { kind: "Service", reason: "services is forbidden", partial: false },
    ]
    expect(absentReason(data({ failed }), target)).toBe(
      "Services could not be read: services is forbidden",
    )
    expect(absentReason(data({ truncated: ["Service"] }), target)).toBe(
      "Not all Services could be read.",
    )
    expect(
      absentReason(data({ truncated: ["NetworkPolicy"] }), {
        ...target,
        kind: "NetworkPolicy",
      }),
    ).toBe("Not all NetworkPolicies could be read.")
    expect(absentReason(data({}), target)).toMatch(/^It may have been deleted/)
    expect(
      absentReason(
        data({
          failed: [{ kind: "Argo CD", reason: "timeout", partial: false }],
        }),
        { ...target, kind: "Application" },
      ),
    ).toBe("Applications could not be read: timeout")
  })

  it("does not offer Show on map for a CRD with the same kind name", () => {
    expect(onMap(POD_KIND)).toBe(true)
    const deployment = { ...POD_KIND, group: "apps", kind: "Deployment" }
    expect(onMap(deployment)).toBe(true)
    expect(onMap({ ...deployment, group: "example.com" })).toBe(false)
    expect(onMap({ ...POD_KIND, kind: "Secret" })).toBe(false)
  })
})

it("treats Node impact as a filter that hides no rows, keeping it when filters are removed to show something", () => {
  const filter = { ...NO_MAP_FILTER, impactNode: "n1" }
  expect(hidesRows(filter)).toBe(false)
  expect(hidesRows({ ...filter, oneZone: true })).toBe(true)
  expect(withoutHiding({ ...filter, text: "web", oneZone: true })).toEqual(
    filter,
  )
  expect(
    menuFilters({
      ...filter,
      oneZone: true,
      related: { selection: { type: "workload", key: "k" }, name: "web" },
    }).map(({ label }) => label),
  ).toEqual(["Related to: web", "Only in one zone", "Node impact: n1"])
  expect(withoutMenuFilters({ ...filter, text: "web", oneZone: true })).toEqual(
    {
      ...NO_MAP_FILTER,
      text: "web",
    },
  )
})
