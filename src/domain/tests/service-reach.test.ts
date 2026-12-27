import { expect, it } from "vitest"
import {
  accessInputs,
  buildClusterMap,
  type ClusterMapData,
  type MapObject,
  subjectOf,
} from "@/domain/cluster-map"
import { serviceReach } from "@/domain/service-reach"
import { data, mapPod } from "@/domain/tests/cluster-map-data"

const object = (kind: string, name: string, spec: unknown): MapObject => ({
  kind,
  metadata: { name, namespace: "shop", uid: `${kind}/${name}` },
  spec,
})
const service = (name: string, ports: unknown[], extra = {}) =>
  object("Service", name, { selector: { app: "web" }, ports, ...extra })
const ingress = (name: string, ports: unknown[], from?: unknown[]) =>
  object("NetworkPolicy", name, {
    podSelector: { matchLabels: { app: "web" } },
    policyTypes: ["Ingress"],
    ingress: [{ from, ports }],
  })

const web = mapPod("shop", "web", {
  labels: { app: "web" },
  ports: [{ name: "http", port: 8080, protocol: "TCP" }],
})
const api = mapPod("shop", "api", { labels: { app: "api" } })

const reachOf = (parts: Partial<ClusterMapData>) => {
  const model = buildClusterMap(
    data({
      namespaces: [
        { kind: "Namespace", metadata: { name: "shop", uid: "shop" } },
      ],
      pods: [web, api],
      ...parts,
    }),
  )
  const subject = subjectOf(model, { type: "workload", key: web.uid })
  if (!subject) throw new Error("web is missing")
  const { lines, warnings, unsure } = serviceReach(model, subject)
  return {
    texts: (lines.get(api.uid) ?? []).map(({ text }) => text),
    warnings,
    unsure,
    inputs: accessInputs(model, subject),
  }
}

const to8080 = service("web", [{ port: 80, targetPort: 8080 }])
const WARNING =
  "web:80: The policy allows the Service port 80, not the pod port 8080 (shop/in)"

it("warns next to a rule allowing only the Service number, with the destination port number", () => {
  expect(
    reachOf({
      services: [to8080],
      networkPolicies: [ingress("in", [{ port: 80 }])],
    }),
  ).toMatchObject({
    texts: ["web:80 → 8080: blocked"],
    warnings: [WARNING],
  })
  // If the destination port is allowed, no warning. A named targetPort is looked up from the Pod's
  // declaration.
  expect(
    reachOf({
      services: [service("web", [{ port: 80, targetPort: "http" }])],
      networkPolicies: [ingress("in", [{ port: 8080 }])],
    }),
  ).toMatchObject({ texts: ["web:80 → 8080: allowed"], warnings: [] })
  // Only policies that write the Service number are attached to the warning.
  expect(
    reachOf({
      services: [to8080],
      networkPolicies: [
        ingress("in", [{ port: 80 }]),
        ingress("other", [{ port: 9 }]),
      ],
    }).warnings,
  ).toEqual([WARNING])
})

it("warns also when the sender's egress allows only the Service number", () => {
  const egress = object("NetworkPolicy", "out", {
    podSelector: { matchLabels: { app: "api" } },
    policyTypes: ["Egress"],
    egress: [{ ports: [{ port: 80 }] }],
  })
  expect(
    reachOf({ services: [to8080], networkPolicies: [egress] }),
  ).toMatchObject({
    texts: ["web:80 → 8080: blocked"],
    warnings: [
      "web:80: The policy allows the Service port 80, not the pod port 8080 (shop/out)",
    ],
  })
})

it("no warning if a rule whose destination cannot be decided remains", () => {
  expect(
    reachOf({
      pods: [web, { ...api, ips: ["10.0.0.9"] }],
      services: [to8080],
      networkPolicies: [
        object("NetworkPolicy", "in", {
          podSelector: { matchLabels: { app: "web" } },
          policyTypes: ["Ingress"],
          ingress: [
            { from: [{ podSelector: {} }], ports: [{ port: 80 }] },
            { from: [{ ipBlock: { cidr: "10.0.0.0/8" } }] },
          ],
        }),
      ],
    }),
  ).toMatchObject({
    texts: ["web:80 → 8080: cannot tell, ipBlock rule"],
    warnings: [],
  })
})

it("does not decide unresolvable named targetPorts; no lines for headless or port-unrestricted policies", () => {
  const limited = [ingress("in", [{ port: 80 }])]
  expect(
    reachOf({
      services: [service("web", [{ port: 80, targetPort: "grpc" }])],
      networkPolicies: limited,
    }),
  ).toMatchObject({
    texts: ["web:80 → grpc: cannot tell, pod port not known"],
    warnings: [],
  })
  expect(
    reachOf({
      services: [
        service("web", [{ port: 80, targetPort: 8080 }], { clusterIP: "None" }),
      ],
      networkPolicies: limited,
    }),
  ).toMatchObject({ texts: [], warnings: [] })
  expect(reachOf({ services: [to8080] }).texts).toEqual([])
  // If the whole peer is just blocked, no port line is needed.
  expect(
    reachOf({
      services: [to8080],
      networkPolicies: [
        ingress(
          "in",
          [{ port: 80 }],
          [{ podSelector: { matchLabels: { app: "x" } } }],
        ),
      ],
    }),
  ).toMatchObject({ texts: [], warnings: [] })
})

it("returns a selectorless Service's name as one whose destination cannot be decided", () => {
  const services = [
    to8080,
    object("Service", "manual", { ports: [{ port: 80 }] }),
    object("Service", "outside", {
      type: "ExternalName",
      externalName: "example.test",
    }),
  ]
  expect(
    reachOf({ services, networkPolicies: [ingress("in", [{ port: 8080 }])] })
      .unsure,
  ).toEqual(["manual"])
  expect(reachOf({ services }).unsure).toEqual([])
})

it("with several ports, lists blocked first and adds the protocol for non-TCP", () => {
  expect(
    reachOf({
      services: [
        service("web", [
          { port: 8080 },
          { port: 53, protocol: "UDP" },
          { port: 80, targetPort: 8080 },
        ]),
      ],
      networkPolicies: [ingress("in", [{ port: 8080 }])],
    }).texts,
  ).toEqual([
    "web:53/UDP → 53: blocked",
    "web:8080 → 8080: allowed",
    "web:80 → 8080: allowed",
  ])
})

it("a policy changing only In values changes the reachability computation key", () => {
  const byApp = (...values: string[]) =>
    reachOf({
      networkPolicies: [
        ingress(
          "in",
          [{ port: 80 }],
          [
            {
              podSelector: {
                matchExpressions: [{ key: "app", operator: "In", values }],
              },
            },
          ],
        ),
      ],
    }).inputs
  expect(byApp("api")).not.toBe(byApp("x"))
  expect(byApp("api")).toBe(byApp("api"))
})
