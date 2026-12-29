import { describe, expect, it } from "vitest"
import { LAST_APPLIED } from "@/domain/manifest"
import {
  forCreate,
  isControllerField,
  withoutServerFields,
} from "@/domain/server-fields"

const REVISION = "deployment.kubernetes.io/revision"
const SERVER = {
  uid: "u1",
  resourceVersion: "7",
  generation: 2,
  creationTimestamp: "2026-01-01T00:00:00Z",
  managedFields: [],
}

it("identifies fields written by controllers", () => {
  expect(isControllerField(["status", "phase"])).toBe(true)
  expect(isControllerField(["metadata", "generation"])).toBe(true)
  expect(isControllerField(["metadata", "annotations", REVISION])).toBe(true)
  expect(isControllerField(["metadata", "annotations", "note"])).toBe(false)
  expect(isControllerField(["spec", "status"])).toBe(false)
})

it("the body for comparison keeps only what a person wrote, removing emptied annotations entirely", () => {
  const object = {
    kind: "Deployment",
    metadata: {
      name: "web",
      ...SERVER,
      annotations: { [REVISION]: "1", [LAST_APPLIED]: "{}" },
    },
    spec: { replicas: 1 },
    status: {},
  }
  expect(withoutServerFields(object)).toEqual({
    kind: "Deployment",
    metadata: { name: "web" },
    spec: { replicas: 1 },
  })
  expect(
    withoutServerFields({
      metadata: { annotations: { [REVISION]: "1", note: "a" } },
    }),
  ).toEqual({ metadata: { annotations: { note: "a" } } })
})

describe("a body for creating anew", () => {
  const create = (
    apiVersion: string,
    kind: string,
    rest: Record<string, unknown>,
    metadata: Record<string, unknown> = {},
  ) =>
    forCreate({
      apiVersion,
      kind,
      metadata: { name: "a", ...metadata },
      ...rest,
    })

  it("for any kind removes server fields, owners and standard finalizers, keeping the rest", () => {
    const { manifest, removed } = create(
      "example.com/v1",
      "Widget",
      { spec: { a: 1 }, status: { b: 1 }, data: "x" },
      {
        ...SERVER,
        labels: { app: "a" },
        ownerReferences: [{}],
        finalizers: ["orphan", "kubernetes.io/pvc-protection", "example.com/x"],
      },
    )
    expect(manifest).toEqual({
      apiVersion: "example.com/v1",
      kind: "Widget",
      metadata: {
        name: "a",
        labels: { app: "a" },
        finalizers: ["example.com/x"],
      },
      spec: { a: 1 },
      data: "x",
    })
    expect(removed).toEqual(
      expect.arrayContaining([
        "status",
        "metadata.uid",
        "metadata.ownerReferences",
        "metadata.finalizers",
      ]),
    )
  })

  it("for Service removes assigned IPs and nodePorts, keeping headless None", () => {
    const spec = {
      type: "NodePort",
      clusterIP: "10.0.0.1",
      clusterIPs: ["10.0.0.1"],
      ports: [{ port: 80, nodePort: 30080 }],
    }
    expect(create("v1", "Service", { spec }).manifest).toMatchObject({
      spec: { type: "NodePort", ports: [{ port: 80 }] },
    })
    expect(create("v1", "Service", { spec }).removed).toEqual([
      "spec.clusterIP",
      "spec.clusterIPs",
      "spec.ports.nodePort",
    ])
    const headless = { clusterIP: "None", clusterIPs: ["None"] }
    expect(create("v1", "Service", { spec: headless }).manifest).toMatchObject({
      spec: headless,
    })
  })

  it("for Job removes controller-added selector and labels, unless manualSelector", () => {
    const labels = { "controller-uid": "u", "job-name": "a", app: "a" }
    const spec = {
      selector: { matchLabels: { "controller-uid": "u" } },
      template: { metadata: { labels }, spec: {} },
    }
    expect(
      create("batch/v1", "Job", { spec }, { labels }).manifest,
    ).toMatchObject({
      metadata: { labels: { app: "a" } },
      spec: { template: { metadata: { labels: { app: "a" } }, spec: {} } },
    })
    expect(create("batch/v1", "Job", { spec }).removed).toContain(
      "spec.selector",
    )
    const manual = { ...spec, manualSelector: true }
    expect(create("batch/v1", "Job", { spec: manual }).removed).toEqual([])
  })

  it("for Pod removes placement, token volume and owner marks", () => {
    const mount = { name: "kube-api-access-x", mountPath: "/var" }
    const { manifest } = create(
      "v1",
      "Pod",
      {
        spec: {
          nodeName: "n1",
          priority: 0,
          volumes: [{ name: "kube-api-access-x" }, { name: "data" }],
          containers: [
            { name: "a", volumeMounts: [mount, { name: "data" }] },
            { name: "b", volumeMounts: [mount] },
          ],
        },
      },
      { labels: { app: "a", "pod-template-hash": "h" } },
    )
    expect(manifest).toEqual({
      apiVersion: "v1",
      kind: "Pod",
      metadata: { name: "a", labels: { app: "a" } },
      spec: {
        volumes: [{ name: "data" }],
        containers: [
          { name: "a", volumeMounts: [{ name: "data" }] },
          { name: "b" },
        ],
      },
    })
  })

  it.each([
    [
      "PersistentVolumeClaim",
      { spec: { volumeName: "pv", accessModes: [] } },
      { annotations: { "pv.kubernetes.io/bind-completed": "yes" } },
      { metadata: { name: "a" }, spec: { accessModes: [] } },
    ],
    [
      "PersistentVolume",
      { spec: { claimRef: { uid: "u", resourceVersion: "1", name: "c" } } },
      {},
      { metadata: { name: "a" }, spec: { claimRef: { name: "c" } } },
    ],
    [
      "Namespace",
      { spec: { finalizers: ["kubernetes"] } },
      { labels: { "kubernetes.io/metadata.name": "a" } },
      { metadata: { name: "a" } },
    ],
    ["ServiceAccount", { secrets: [{}] }, {}, { metadata: { name: "a" } }],
  ])(
    "removes fields the server decides from %s",
    (kind, rest, metadata, expected) => {
      expect(create("v1", kind, rest, metadata).manifest).toEqual({
        apiVersion: "v1",
        kind,
        ...expected,
      })
    },
  )

  it("says a token Secret cannot be created from a copy", () => {
    const of = (type: string) => create("v1", "Secret", { type }).notes
    expect(of("Opaque")).toEqual([])
    expect(of("kubernetes.io/service-account-token")).toHaveLength(1)
  })
})
