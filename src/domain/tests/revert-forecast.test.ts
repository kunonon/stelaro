import { expect, it } from "vitest"
import type { ForecastInput } from "@/domain/forecast"
import {
  argoCdManagers,
  helmManager,
  helmReleaseManager,
  kustomizationManager,
  type ManagedBy,
  type Manager,
} from "@/domain/managed-by"
import { revertForecasts } from "@/domain/revert-forecast"

const WEB = {
  group: "apps",
  kind: "Deployment",
  namespace: "shop",
  name: "web",
}
const web = (image: string, replicas = 1) => ({
  apiVersion: "apps/v1",
  kind: "Deployment",
  metadata: { name: "web", namespace: "shop" },
  spec: {
    replicas,
    template: { spec: { containers: [{ name: "app", image }] } },
  },
})
const CHANGE: ForecastInput = {
  before: web("a:1"),
  edited: web("a:2", 3),
  after: web("a:2", 3),
  checked: false,
}
const EMPTY: ManagedBy = {
  owners: [],
  references: [],
  managers: [],
  unknown: [],
}
const managed = (value: Partial<ManagedBy>, checking = false) => ({
  checking,
  value: { ...EMPTY, ...value },
})
const texts = (...managers: Manager[]) =>
  revertForecasts(managed({ managers }), CHANGE, web("a:1")).map(
    ({ text }) => text,
  )

const argo = (syncPolicy: object) =>
  argoCdManagers({ name: "shop", namespace: null, marked: true }, WEB, [
    {
      metadata: { name: "shop", namespace: "argocd" },
      spec: {
        destination: { server: "https://kubernetes.default.svc" },
        syncPolicy,
      },
      status: { resources: [WEB] },
    },
  ])[0]

it("words Argo CD differently with and without self-heal, without asserting it will revert", () => {
  const name = "Argo CD application shop"
  expect(texts(argo({ automated: { selfHeal: true } }))).toEqual([
    `${name} may revert this change (self-heal is on)`,
  ])
  expect(texts(argo({ automated: {} }))).toEqual([
    `${name} may overwrite this change at its next sync (self-heal is off)`,
  ])
  expect(texts(argo({}))).toEqual([
    `${name} may overwrite this change when it is synced (sync policy: manual)`,
  ])
  expect(
    texts(
      ...argoCdManagers(
        { name: "shop", namespace: null, marked: true },
        WEB,
        [],
      ),
    ),
  ).toEqual([`${name} may revert this change (not confirmed)`])
})

it("says when Helm and Flux can overwrite, and says nothing for settings that do not rewrite", () => {
  const place = { namespace: "flux-system", name: "apps" }
  const kustomization = (spec: object, settings: string[] = []) =>
    kustomizationManager({ ...place, settings }, WEB, {
      spec,
      status: { inventory: { entries: [{ id: "shop_web_apps_Deployment" }] } },
    })
  const release = (spec: object) =>
    helmReleaseManager({ ...place, driftDetectionOff: false }, null, WEB, {
      spec,
      status: { inventory: { entries: [{ id: "shop_web_apps_Deployment" }] } },
    })
  expect(
    texts(
      helmManager({ namespace: "shop", name: "web" }),
      kustomization({ interval: "10m" }),
      kustomization({ suspend: true }),
      kustomization({ interval: "10m" }, ["reconcile: disabled"]),
      release({ driftDetection: { mode: "enabled" } }),
      release({}),
    ),
  ).toEqual([
    "Helm release shop/web may overwrite this change at its next upgrade",
    "Flux Kustomization flux-system/apps may revert this change at its next reconciliation (every 10m)",
    "Flux Kustomization flux-system/apps may overwrite this change when it resumes (suspended)",
    "Flux HelmRelease flux-system/apps may revert this change (drift detection on)",
    "Flux HelmRelease flux-system/apps may overwrite this change at its next upgrade (drift detection off)",
  ])
})

it("lists only changed fields that are recorded as written by the manager", () => {
  const object = {
    ...web("a:1"),
    metadata: {
      name: "web",
      managedFields: [
        {
          manager: "argocd-controller",
          operation: "Apply",
          fieldsV1: {
            "f:spec": {
              "f:template": {
                "f:spec": {
                  "f:containers": {
                    'k:{"name":"app"}': { "f:image": {} },
                  },
                },
              },
            },
          },
        },
        {
          manager: "kubectl-scale",
          operation: "Update",
          fieldsV1: { "f:spec": { "f:replicas": {} } },
        },
      ],
    },
  }
  const managers = [argo({ automated: { selfHeal: true } })]
  expect(
    revertForecasts(managed({ managers }), CHANGE, object)[0].details,
  ).toEqual(["Changed fields it set: spec.template.spec.containers[app].image"])
  // When a field was removed, look it up at its old location.
  const removed = web("a:1")
  const [container] = removed.spec.template.spec.containers
  delete (container as { image?: string }).image
  expect(
    revertForecasts(
      managed({ managers }),
      { before: web("a:1"), edited: removed, after: removed, checked: false },
      object,
    )[0].details,
  ).toEqual(["Changed fields it set: spec.template.spec.containers[app].image"])
})

it("with an owner, shows only the nearest owner, not the managers beyond it", () => {
  const owner = (kind: string, name: string) => ({
    group: "apps",
    kind,
    namespace: "shop",
    name,
  })
  expect(
    revertForecasts(
      managed({
        owners: [owner("ReplicaSet", "web-1"), owner("Deployment", "web")],
        managers: [helmManager({ namespace: "shop", name: "web" })],
      }),
      CHANGE,
      { kind: "Pod" },
    ).map(({ text }) => text),
  ).toEqual([
    "ReplicaSet web-1 owns this Pod. It may revert this change, or replace the Pod without it",
  ])
})

it("gives the reason when it cannot read, and shows nothing without changes or a manager", () => {
  const unknown = [
    { what: "Could not check Argo CD applications", reason: "forbidden" },
  ]
  expect(revertForecasts(managed({ unknown }), CHANGE, null)).toMatchObject([
    {
      tone: "note",
      text: "Can't tell if this change may be reverted",
      details: ["Could not check Argo CD applications: forbidden"],
    },
  ])
  expect(revertForecasts(managed({}, true), CHANGE, null)).toMatchObject([
    { reading: true, text: "Checking what manages this resource…" },
  ])
  expect(revertForecasts(managed({ unknown }), "unchanged", null)).toEqual([])
  expect(revertForecasts(managed({}), CHANGE, null)).toEqual([])
  expect(revertForecasts(null, CHANGE, null)).toEqual([])
  // Keep showing the writer even while the body has errors.
  expect(revertForecasts(managed({ unknown }), "invalid", null)).toHaveLength(1)
})
