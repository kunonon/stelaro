import { expect, it } from "vitest"
import {
  allRefused,
  buildClusterMap,
  filterMap,
  type MapObject,
} from "@/domain/cluster-map"
import { gapsOf } from "@/domain/map-changes"
import { data, mapPod } from "@/domain/tests/cluster-map-data"

const deployment = (name: string, app = ""): MapObject => ({
  kind: "Deployment",
  metadata: { name, namespace: "shop", uid: name, labels: app ? { app } : {} },
  spec: { replicas: 0 },
  status: {},
})
const hpa = (
  name: string,
  target: { apiVersion: string; kind: string; name: string },
  ...conditions: [string, string, string][]
): MapObject => ({
  kind: "HorizontalPodAutoscaler",
  metadata: { name, namespace: "shop", uid: `hpa-${name}` },
  spec: { scaleTargetRef: target, minReplicas: 3, maxReplicas: 20 },
  status: {
    conditions: conditions.map(([type, status, reason]) => ({
      type,
      status,
      reason,
    })),
  },
})
const to = (name: string, apiVersion = "apps/v1", kind = "Deployment") => ({
  apiVersion,
  kind,
  name,
})

const MAP = data({
  workloads: ["full", "blind", "fine", "off", "plain", "stuck"].map((name) =>
    deployment(name),
  ),
  pods: [
    // A row of an owner of a kind not in the list (such as Argo Rollouts).
    mapPod("shop", "canary-1", {
      owner: {
        apiVersion: "argoproj.io/v1alpha1",
        kind: "Rollout",
        name: "full",
        uid: "r1",
        controller: true,
      },
    }),
  ],
  autoscalers: [
    hpa("full", to("full"), ["ScalingLimited", "True", "TooManyReplicas"]),
    hpa("blind", to("blind"), [
      "ScalingActive",
      "False",
      "FailedGetResourceMetric",
    ]),
    hpa("fine", to("fine"), ["ScalingLimited", "True", "TooFewReplicas"]),
    hpa("off", to("off"), ["ScalingActive", "False", "ScalingDisabled"]),
    // Even if the at-limit condition remains, being unable to change the target comes first (same
    // as the list row).
    hpa(
      "stuck",
      to("stuck"),
      ["AbleToScale", "False", "FailedUpdateScale"],
      ["ScalingLimited", "True", "TooManyReplicas"],
    ),
    hpa("canary", to("full", "argoproj.io/v1alpha1", "Rollout")),
  ],
})

it("adds the range to target rows, warning only when held at the limit or metrics cannot be read", () => {
  const [shop] = buildClusterMap(MAP).namespaces
  expect(
    shop.workloads.map(({ kind, name, autoscalers }) => [
      kind,
      name,
      autoscalers.map(({ range, warning }) => `${range} ${warning}`.trim()),
    ]),
  ).toEqual([
    ["Deployment", "blind", ["HPA 3–20 no metrics"]],
    ["Deployment", "fine", ["HPA 3–20"]],
    ["Deployment", "full", ["HPA 3–20 at max"]],
    // The same name with a different group and kind is a different row.
    ["Rollout", "full", ["HPA 3–20"]],
    ["Deployment", "off", ["HPA 3–20"]],
    ["Deployment", "plain", []],
    ["Deployment", "stuck", ["HPA 3–20 can't scale"]],
  ])
  expect(shop.workloads[2].autoscalers[0].title).toBe(
    "HorizontalPodAutoscaler full keeps 3 to 20 replicas. At maxReplicas",
  )
})

it("keeps rows with an HPA warning under Problems only even without Pod problems, also combined with an Application filter", () => {
  const names = (map: typeof MAP, application?: string) =>
    filterMap(buildClusterMap(map).namespaces, {
      text: "",
      problemsOnly: true,
      ...(application && { application }),
    }).flatMap(({ workloads }) => workloads.map(({ name }) => name))
  expect(names(MAP)).toEqual(["blind", "full", "stuck"])
  expect(names({ ...MAP, autoscalers: undefined })).toEqual([])

  const managed = {
    ...MAP,
    argoCd: {
      applications: [
        {
          kind: "Application",
          metadata: { name: "store", namespace: "argocd", uid: "app-1" },
          spec: { destination: { server: "https://kubernetes.default.svc" } },
          status: {
            sync: { status: "Synced" },
            health: { status: "Healthy" },
            resources: [
              {
                group: "apps",
                kind: "Deployment",
                namespace: "shop",
                name: "full",
                status: "Synced",
              },
            ],
          },
        },
      ],
      applicationSets: [],
      appProjects: [],
    },
  }
  const app = buildClusterMap(managed)
    .namespaces.flatMap(({ workloads }) => workloads)
    .find(({ argo }) => argo.length > 0)?.argo[0].app
  expect(app).toBeTruthy()
  expect(names(managed, app)).toEqual(["full"])
})

it("does not change the map's judgments even when HPA cannot be read", () => {
  const failed = [
    {
      kind: "HorizontalPodAutoscaler",
      reason: "forbidden",
      partial: false,
      refused: true,
    },
  ]
  // Does not affect how before and after are compared.
  expect(gapsOf(data({ failed }))).toEqual([])
  expect(
    allRefused(
      data({ failed: [{ ...failed[0], refused: false }], unreadable: true }),
    ),
  ).toBe(true)
})
