import { expect, it } from "vitest"
import {
  fieldManagersOf,
  managersOf,
  ownedFields,
} from "@/domain/managed-fields"

// Taken from the records written by kubectl apply, kubectl set image and HPA on a Deployment in the
// development cluster (k3s 1.37), keeping only what is needed.
const DEPLOYMENT = {
  metadata: {
    finalizers: ["example.com/hold"],
    managedFields: [
      {
        manager: "k3s",
        operation: "Update",
        subresource: "scale",
        apiVersion: "apps/v1",
        fieldsV1: { "f:spec": { "f:replicas": {} } },
      },
      {
        manager: "kubectl-client-side-apply",
        operation: "Update",
        apiVersion: "apps/v1",
        time: "2026-12-22T17:07:19Z",
        fieldsV1: {
          "f:metadata": {
            "f:annotations": {
              ".": {},
              "f:argocd.argoproj.io/tracking-id": {},
            },
            "f:finalizers": { ".": {}, 'v:"example.com/hold"': {} },
          },
          "f:spec": {
            "f:selector": {},
            "f:template": {
              "f:spec": {
                "f:containers": {
                  'k:{"name":"app"}': {
                    ".": {},
                    "f:ports": {
                      ".": {},
                      'k:{"containerPort":80,"protocol":"TCP"}': {
                        ".": {},
                        "f:containerPort": {},
                      },
                    },
                  },
                },
              },
            },
          },
        },
      },
      {
        manager: "kubectl-set",
        operation: "Update",
        apiVersion: "apps/v1",
        time: "2026-12-22T17:07:44Z",
        fieldsV1: {
          "f:spec": {
            "f:template": {
              "f:spec": {
                "f:containers": { 'k:{"name":"app"}': { "f:image": {} } },
              },
            },
          },
        },
      },
    ],
  },
  spec: {
    replicas: 2,
    selector: { matchLabels: { app: "web" } },
    template: {
      spec: {
        containers: [
          { name: "proxy", image: "proxy:1" },
          {
            name: "app",
            image: "app:2",
            ports: [
              { containerPort: 80, protocol: "UDP" },
              { containerPort: 80, protocol: "TCP" },
            ],
          },
        ],
      },
    },
  },
}

it("orders writers newest first, with untimed records last", () => {
  expect(
    fieldManagersOf(DEPLOYMENT).map(({ manager, subresource, time }) => [
      manager,
      subresource,
      time,
    ]),
  ).toEqual([
    ["kubectl-set", "", "2026-12-22T17:07:44Z"],
    ["kubectl-client-side-apply", "", "2026-12-22T17:07:19Z"],
    ["k3s", "scale", ""],
  ])
  for (const object of [null, {}, { metadata: { managedFields: "x" } }])
    expect(fieldManagersOf(object)).toEqual([])
})

it("lists only leaf paths of owned fields, skipping unreadable keys", () => {
  expect(ownedFields(fieldManagersOf(DEPLOYMENT)[1])).toEqual([
    "metadata.annotations[argocd.argoproj.io/tracking-id]",
    'metadata.finalizers["example.com/hold"]',
    "spec.selector",
    "spec.template.spec.containers[app].ports[containerPort=80,protocol=TCP].containerPort",
  ])
  expect(
    ownedFields({
      fields: {
        "f:items": { "i:3": {}, "i:x": {}, "k:{broken": {}, "k:[1]": {} },
        "x:unknown": {},
      },
    }),
  ).toEqual(["items[3]"])
  for (const fields of [undefined, null, "x", {}])
    expect(ownedFields({ fields })).toEqual([])
})

it("finds owners of fields by matching array keys with the current element values", () => {
  const names = (...path: (string | number)[]) =>
    managersOf(DEPLOYMENT, path).map(({ manager }) => manager)
  const app = ["spec", "template", "spec", "containers", 1] as const
  expect(names("spec", "replicas")).toEqual(["k3s"])
  expect(names(...app, "image")).toEqual(["kubectl-set"])
  // Fields and elements not in the records are not given an owner.
  expect(names("spec", "template", "spec", "containers", 0, "image")).toEqual(
    [],
  )
  expect(names(...app, "name")).toEqual([])
  // Ports with a different protocol are separate elements.
  expect(names(...app, "ports", 0, "containerPort")).toEqual([])
  expect(names(...app, "ports", 1, "containerPort")).toEqual([
    "kubectl-client-side-apply",
  ])
  // A record holding a block as a whole also holds the fields inside it.
  expect(names("spec", "selector", "matchLabels", "app")).toEqual([
    "kubectl-client-side-apply",
  ])
  expect(names("metadata", "finalizers", 0)).toEqual([
    "kubectl-client-side-apply",
  ])
})
