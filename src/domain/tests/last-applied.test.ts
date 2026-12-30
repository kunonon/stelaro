import { expect, it } from "vitest"
import { changedSinceApply, hasLastApplied } from "@/domain/last-applied"

const KEY = "kubectl.kubernetes.io/last-applied-configuration"

const withApplied = (
  applied: unknown,
  live: Record<string, unknown>,
  managedFields: unknown[] = [],
) => ({
  ...live,
  metadata: {
    ...(live.metadata as object),
    managedFields,
    annotations: {
      [KEY]: typeof applied === "string" ? applied : JSON.stringify(applied),
    },
  },
})
const compare = (
  applied: unknown,
  live: Record<string, unknown>,
  secret = false,
) => changedSinceApply(withApplied(applied, live), secret)

const APPS = { apiVersion: "apps/v1", kind: "Deployment" }
const container = (rest: object) => ({
  spec: { template: { spec: { containers: [{ name: "app", ...rest }] } } },
})

it("returns applied fields whose current value differs, with the writer, and omits fields only in the current version", () => {
  const object = withApplied(
    { ...APPS, spec: { replicas: 1, paused: true } },
    { ...APPS, spec: { replicas: 2, revisionHistoryLimit: 10 } },
    [{ manager: "k3s", fieldsV1: { "f:spec": { "f:replicas": {} } } }],
  )
  expect(changedSinceApply(object, false)).toEqual({
    state: "compared",
    changes: [
      { field: "spec.replicas", applied: "1", live: "2", managers: ["k3s"] },
      { field: "spec.paused", applied: "true", live: "Not set", managers: [] },
    ],
  })
})

it("does not count empty values the API server drops, default filling or quantity notation as differences", () => {
  const applied = {
    ...APPS,
    metadata: { name: "web", creationTimestamp: null },
    spec: {
      strategy: {},
      template: {
        metadata: { creationTimestamp: null },
        spec: {
          hostNetwork: false,
          containers: [
            {
              name: "app",
              env: [{ name: "EMPTY", value: "" }],
              ports: [{ containerPort: 80 }],
              resources: { limits: { cpu: "1000m", memory: "1Gi" } },
            },
          ],
        },
      },
    },
    status: {},
  }
  const live = {
    ...APPS,
    metadata: { name: "web", creationTimestamp: "2026-12-22T00:00:00Z" },
    spec: {
      strategy: { type: "RollingUpdate" },
      template: {
        spec: {
          containers: [
            {
              name: "app",
              env: [{ name: "EMPTY" }],
              ports: [{ containerPort: 80, protocol: "TCP" }],
              resources: { limits: { cpu: "1", memory: "1024Mi" } },
            },
          ],
        },
      },
    },
    status: { replicas: 1 },
  }
  expect(compare(applied, live)).toEqual({ state: "compared", changes: [] })
})

it("does not count fields where the API server filled an unspecified empty value, but counts non-default values and empty values of user keys", () => {
  const service = (spec: object) => ({
    apiVersion: "v1",
    kind: "Service",
    spec,
  })
  const applied = service({
    clusterIP: "",
    sessionAffinity: "",
    type: "",
    ports: [{ port: 80, nodePort: 0, targetPort: 0 }],
    selector: { type: "", gone: "" },
  })
  const filled = {
    clusterIP: "10.43.0.9",
    sessionAffinity: "None",
    type: "ClusterIP",
    ports: [{ port: 80, nodePort: 30080, targetPort: 80 }],
    selector: { type: "", gone: "" },
  }
  expect(compare(applied, service(filled))).toEqual({
    state: "compared",
    changes: [],
  })
  expect(
    compare(
      applied,
      service({
        ...filled,
        type: "NodePort",
        selector: { type: "ClusterIP" },
      }),
    ),
  ).toMatchObject({
    changes: [
      { field: "spec.type", live: "NodePort" },
      { field: "spec.selector.type" },
      { field: "spec.selector.gone", live: "Not set" },
    ],
  })
  // Fields where 0 is meaningful are shown as is.
  expect(
    compare(
      { ...APPS, spec: { replicas: 0 } },
      { ...APPS, spec: { replicas: 3 } },
    ),
  ).toMatchObject({ changes: [{ field: "spec.replicas" }] })
  const pvc = (volumeName: string) => ({
    apiVersion: "v1",
    kind: "PersistentVolumeClaim",
    spec: { volumeName },
  })
  expect(compare(pvc(""), pvc("pvc-1"))).toMatchObject({ changes: [] })
})

it("shows notation differences as differences for values that are not quantities", () => {
  const env = (value: string) => container({ env: [{ name: "V", value }] })
  expect(
    compare({ ...APPS, ...env("1") }, { ...APPS, ...env("1.0") }),
  ).toMatchObject({
    changes: [
      {
        field: "spec.template.spec.containers[app].env[V].value",
        applied: "1",
        live: "1.0",
      },
    ],
  })
  // ConfigMap values are compared as text even under keys with the same names as quantity fields. A
  // removed empty value is also a difference.
  const map = { apiVersion: "v1", kind: "ConfigMap" }
  expect(
    compare(
      { ...map, data: { limits: "1", empty: "" } },
      { ...map, data: { limits: "1.0" } },
    ),
  ).toMatchObject({
    changes: [
      { field: "data.limits" },
      { field: "data.empty", live: "Not set" },
    ],
  })
})

it("returns that it cannot compare when the annotation is missing, unreadable or of a different version", () => {
  expect(hasLastApplied(APPS)).toBe(false)
  expect(changedSinceApply(APPS, false)).toEqual({ state: "missing" })
  for (const broken of ["{", "[]", "null"])
    expect(compare(broken, APPS)).toEqual({ state: "unreadable" })
  expect(compare({ ...APPS, apiVersion: "apps/v1beta1" }, APPS)).toEqual({
    state: "version",
    applied: "apps/v1beta1",
    live: "apps/v1",
  })
})

it("compares Secrets after moving stringData into data, without putting values anywhere", () => {
  const secret = { apiVersion: "v1", kind: "Secret" }
  const result = compare(
    { ...secret, stringData: { user: "admin", password: "old-pass" } },
    { ...secret, data: { user: btoa("admin"), password: btoa("new-pass") } },
    true,
  )
  expect(result).toEqual({
    state: "compared",
    changes: [
      {
        field: "data.password",
        applied: "Hidden",
        live: "Hidden",
        managers: [],
      },
    ],
  })
  // No values are shown even when every key is gone.
  const gone = compare(
    { ...secret, data: { password: btoa("old-pass") } },
    secret,
    true,
  )
  expect(gone).toMatchObject({
    changes: [{ field: "data", applied: "Hidden", live: "Not set" }],
  })
})
