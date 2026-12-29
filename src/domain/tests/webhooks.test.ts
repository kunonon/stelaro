import { describe, expect, it } from "vitest"
import { apiServiceName, apiServiceOf } from "@/domain/api-service"
import { readyNodesOfPort } from "@/domain/service-endpoints"
import { webhookNameIn, webhooksOf, webhookWarnings } from "@/domain/webhooks"

const podCreate = {
  operations: ["CREATE"],
  apiGroups: [""],
  apiVersions: ["v1"],
  resources: ["pods"],
}
const hook = (extra: object = {}) =>
  webhooksOf({
    webhooks: [
      {
        name: "policy.example.com",
        clientConfig: { service: { namespace: "policy", name: "server" } },
        rules: [podCreate],
        ...extra,
      },
    ],
  })[0]
const down = { ready: 0, nodes: [] }

describe("webhooksOf", () => {
  it("unwritten values take API defaults", () => {
    expect(hook()).toMatchObject({
      failurePolicy: "Fail",
      timeoutSeconds: 10,
      appliesTo: ["CREATE: pods"],
      coversPodCreation: true,
      service: { namespace: "policy", name: "server", port: 443, path: "" },
      namespaceSelector: null,
      selectorNotes: [],
    })
  })

  it("turns filter conditions into text; empty selectors mean no filtering", () => {
    expect(
      hook({
        namespaceSelector: {
          matchExpressions: [
            { key: "env", operator: "NotIn", values: ["system"] },
          ],
        },
        objectSelector: { matchLabels: { app: "web" } },
      }).selectorNotes,
    ).toEqual(["Namespaces: env not in (system)", "Objects: app=web"])
    expect(hook({ namespaceSelector: {} }).namespaceSelector).toBeNull()
  })

  it("whether Pod creation is covered is decided by operation, group, version, kind and scope", () => {
    const covers = (rule: object) =>
      hook({ rules: [{ ...podCreate, ...rule }] }).coversPodCreation
    expect(covers({ operations: ["*"], apiGroups: ["*"] })).toBe(true)
    expect(covers({ resources: ["*/*"] })).toBe(true)
    expect(covers({ scope: "Cluster" })).toBe(false)
    expect(covers({ operations: ["UPDATE"] })).toBe(false)
    expect(covers({ resources: ["pods/*"] })).toBe(false)
    expect(covers({ apiGroups: ["apps"] })).toBe(false)
  })
})

describe("webhookWarnings", () => {
  const warned = (...args: Parameters<typeof webhookWarnings>) =>
    webhookWarnings(...args).warnings

  it("reports Fail with no Ready, and not Ignore", () => {
    expect(warned(hook(), down, {})).toEqual([
      "No ready backend",
      "Can block its own recovery",
    ])
    expect(warned(hook({ failurePolicy: "Ignore" }), down, {})).toEqual([])
  })

  it("reports when all Ready endpoints are on one Node, but not if the Node is unknown", () => {
    const fine = hook({ rules: [] })
    const nodes = (...names: string[]) => ({
      ready: names.length,
      nodes: names,
    })
    expect(warned(fine, nodes("node-3", "node-3"), {})).toEqual([
      "All backends on node-3",
    ])
    expect(warned(fine, nodes("node-1", "node-3"), {})).toEqual([])
    expect(warned(fine, nodes(""), {})).toEqual([])
  })

  it("if the Service's namespace is excluded, does not say it blocks its own recovery", () => {
    const excluded = hook({
      namespaceSelector: {
        matchExpressions: [
          {
            key: "kubernetes.io/metadata.name",
            operator: "NotIn",
            values: ["policy"],
          },
        ],
      },
    })
    const ready = { ready: 2, nodes: ["a", "b"] }
    expect(
      warned(excluded, ready, { "kubernetes.io/metadata.name": "policy" }),
    ).toEqual([])
    // If labels cannot be read, undecidable (not judged as empty labels).
    expect(webhookWarnings(excluded, ready, null)).toEqual({
      warnings: [],
      unsure: ["Can't determine whether it can block its own recovery"],
    })
  })

  it("url and matchConditions are undecidable", () => {
    const outside = hook({ clientConfig: { url: "https://example.com" } })
    expect(webhookWarnings(outside, null, null)).toEqual({
      warnings: [],
      unsure: [],
    })
    expect(
      webhookWarnings(hook({ matchConditions: [{ name: "x" }] }), down, {}),
    ).toEqual({
      warnings: ["No ready backend"],
      unsure: ["Can't determine which requests match the matchConditions"],
    })
  })
})

it("takes the webhook name from the rejection reason", () => {
  expect(
    webhookNameIn(
      'admission webhook "policy.example.com" denied the request: no',
    ),
  ).toBe("policy.example.com")
  expect(
    webhookNameIn(
      'Internal error occurred: failed calling webhook "a.b.c": failed to call webhook',
    ),
  ).toBe("a.b.c")
  expect(webhookNameIn("denied the request")).toBeNull()
})

it("returns Ready endpoint Nodes one per endpoint, not counting terminating ones", () => {
  const port = {
    name: "",
    port: 443,
    protocol: "TCP",
    targetPort: 8443,
    nodePort: null,
    appProtocol: "",
  }
  const endpoint = (uid: string, nodeName: string, conditions = {}) => ({
    addresses: ["10.0.0.1"],
    targetRef: { uid },
    nodeName,
    conditions,
  })
  const slice = {
    ports: [{ port: 8443 }],
    endpoints: [
      endpoint("a", "node-1"),
      endpoint("b", "node-2", { ready: false }),
      endpoint("c", "node-3", { terminating: true }),
    ],
  }
  expect(readyNodesOfPort(port, [slice, slice])).toEqual(["node-1"])
})

it("APIService names and the Services behind them", () => {
  expect(apiServiceName("metrics.k8s.io/v1beta1")).toBe(
    "v1beta1.metrics.k8s.io",
  )
  expect(apiServiceName("v1")).toBe("v1.")
  expect(apiServiceOf({ spec: {} })).toEqual({
    service: null,
    available: null,
  })
})
