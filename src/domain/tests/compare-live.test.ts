import { expect, it } from "vitest"
import { encodeText } from "@/domain/base64"
import { compareLive } from "@/domain/compare-live"
import { LAST_APPLIED } from "@/domain/manifest"

const deployment = (
  cpu: unknown,
  { image = "nginx:1.27", extra = {} }: { image?: string; extra?: object } = {},
) => ({
  apiVersion: "apps/v1",
  kind: "Deployment",
  metadata: { name: "web", labels: { app: "web" } },
  spec: {
    replicas: 2,
    template: {
      spec: {
        containers: [
          { name: "app", image, resources: { limits: { cpu } }, ...extra },
        ],
      },
    },
  },
})
const live = (cpu: unknown, options?: Parameters<typeof deployment>[1]) => {
  const object = deployment(cpu, options)
  return {
    ...object,
    metadata: {
      ...object.metadata,
      namespace: "app",
      uid: "u1",
      resourceVersion: "9",
      creationTimestamp: "2026-12-23T00:00:00Z",
      annotations: { [LAST_APPLIED]: "{}" },
    },
    spec: { ...object.spec, revisionHistoryLimit: 10 },
    status: { replicas: 2 },
  }
}

it("no diff when written fields match; quantity notation and fields added by the API server do not count", () => {
  expect(
    compareLive(
      deployment("1000m"),
      live("1", { extra: { terminationMessagePolicy: "File" } }),
      false,
    ),
  ).toEqual({
    differences: [],
    onlyLive: [
      "metadata.namespace",
      "spec.template.spec.containers[app].terminationMessagePolicy",
      "spec.revisionHistoryLimit",
    ],
  })
})

it("differing fields show the local and live values side by side, including ones absent from the live object", () => {
  const written = {
    ...deployment("1"),
    metadata: { name: "web", labels: { app: "web", team: "a" } },
  }
  expect(
    compareLive(written, live("2", { image: "nginx:1.28" }), false).differences,
  ).toEqual([
    { field: "metadata.labels.team", file: "a", live: "Not set" },
    {
      field: "spec.template.spec.containers[app].image",
      file: "nginx:1.27",
      live: "nginx:1.28",
    },
    {
      field: "spec.template.spec.containers[app].resources.limits.cpu",
      file: "1",
      live: "2",
    },
  ])
})

it("compares Secret stringData and wrapped base64 as the same value and never shows the value", () => {
  const secret = (fields: object, annotations = {}) => ({
    apiVersion: "v1",
    kind: "Secret",
    metadata: { name: "s", annotations },
    type: "Opaque",
    ...fields,
  })
  const long = encodeText("mark-long-value")
  const same = secret({
    stringData: { user: "mark-user" },
    data: { long: `${long.slice(0, 8)}\n${long.slice(8)}\n` },
  })
  const stored = (user: string, more = {}) =>
    secret(
      { data: { user: encodeText(user), long, ...more } },
      { [LAST_APPLIED]: '{"stringData":{"user":"mark-user"}}', note: "x" },
    )
  expect(compareLive(same, stored("mark-user"), true)).toEqual({
    differences: [],
    onlyLive: ["metadata.annotations.note"],
  })

  const changed = compareLive(
    secret({ stringData: { user: "mark-user", gone: "mark-gone" } }),
    stored("mark-other", { token: encodeText("mark-token") }),
    true,
  )
  expect(changed.differences).toEqual([
    { field: "data.user", file: "Hidden", live: "Hidden" },
    { field: "data.gone", file: "Hidden", live: "Not set" },
  ])
  expect(changed.onlyLive).toEqual([
    "metadata.annotations.note",
    "data.long",
    "data.token",
  ])
  const shown = JSON.stringify(changed)
  for (const value of ["mark-user", "mark-other", "mark-gone", "mark-token"]) {
    expect(shown).not.toContain(value)
    expect(shown).not.toContain(encodeText(value))
  }
})
