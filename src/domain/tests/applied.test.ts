import { expect, it } from "vitest"
import {
  type AppliedReads,
  appliedLines,
  templateLabelsOf,
} from "@/domain/applied"
import { autoscalerOf } from "@/domain/autoscaler"

const deployment = (
  template: object = { metadata: { labels: { app: "web" } } },
) => ({
  apiVersion: "apps/v1",
  kind: "Deployment",
  metadata: { name: "web", namespace: "shop" },
  spec: { template },
})
const NONE: AppliedReads = {
  services: [],
  budgets: [],
  policies: [],
  autoscalers: [],
}
const named = (name: string, spec: object, rest: object = {}) => ({
  metadata: { name },
  spec,
  ...rest,
})
const lines = (reads: Partial<AppliedReads>, object: unknown = deployment()) =>
  appliedLines(object, { ...NONE, ...reads }).map(({ target, why, effect }) => [
    `${target.kind}/${target.name}`,
    effect,
    why,
  ])

it("Service selects by template labels, and an empty selector selects nothing", () => {
  expect(
    lines({
      services: [
        named("web", {
          selector: { app: "web" },
          ports: [{ port: 80 }, { port: 53, protocol: "UDP" }],
        }),
        named("other", { selector: { app: "web", tier: "x" } }),
        named("empty", { selector: {} }),
        named("none", {}),
        // One where type was changed but the selector was not removed.
        named("ext", { type: "ExternalName", selector: { app: "web" } }),
      ],
    }),
  ).toEqual([
    [
      "Service/web",
      "ClusterIP, port 80, 53/UDP",
      "Selector app=web matches the pod labels",
    ],
  ])
})

it("HPA is decided by scaleTargetRef and shows minimum, maximum and current replicas", () => {
  const hpa = (kind: string, status?: object) =>
    autoscalerOf({
      metadata: { name: kind },
      spec: {
        minReplicas: 2,
        maxReplicas: 10,
        scaleTargetRef: { apiVersion: "apps/v1", kind, name: "web" },
      },
      status,
    })
  expect(
    lines({
      autoscalers: [
        hpa("Deployment", { currentReplicas: 3 }),
        hpa("StatefulSet"),
      ],
    }),
  ).toEqual([
    [
      "HorizontalPodAutoscaler/Deployment",
      "Keeps 2 to 10 replicas, now 3",
      "Its scaleTargetRef is this resource",
    ],
  ])
  expect(lines({ autoscalers: [hpa("Deployment")] })[0][1]).toBe(
    "Keeps 2 to 10 replicas, now unknown",
  )
})

it("a PDB's empty selector selects all Pods, an omitted one nothing. Values from old settings are not shown", () => {
  const status = { disruptionsAllowed: 1, observedGeneration: 1 }
  expect(
    lines({
      budgets: [
        named(
          "web",
          { minAvailable: 2, selector: { matchLabels: { app: "web" } } },
          { status },
        ),
        named(
          "all",
          { maxUnavailable: "25%", selector: {} },
          { status: { ...status, disruptionsAllowed: 0 } },
        ),
        named("none", { minAvailable: 1 }, { status }),
        {
          metadata: { name: "stale", generation: 2 },
          spec: { minAvailable: 1, selector: {} },
          status,
        },
      ],
    }),
  ).toEqual([
    [
      "PodDisruptionBudget/web",
      "Allows 1 disruption now (min available 2)",
      "Selector app=web matches the pod labels",
    ],
    [
      "PodDisruptionBudget/all",
      "Allows 0 disruptions now (max unavailable 25%)",
      "Empty selector, which matches every pod in the namespace",
    ],
    [
      "PodDisruptionBudget/stale",
      "Allowed disruptions are not reported yet (min available 1)",
      "Empty selector, which matches every pod in the namespace",
    ],
  ])
})

it("NetworkPolicy shows the directions it acts on, with a caveat for Pods using the node network", () => {
  const policies = [
    named("deny", { podSelector: {} }),
    named("both", {
      podSelector: {
        matchExpressions: [{ key: "app", operator: "In", values: ["web"] }],
      },
      policyTypes: ["Ingress", "Egress"],
    }),
    named("other", { podSelector: { matchLabels: { app: "db" } } }),
  ]
  expect(lines({ policies }).map((line) => line.slice(0, 2))).toEqual([
    ["NetworkPolicy/deny", "Restricts ingress"],
    ["NetworkPolicy/both", "Restricts ingress and egress"],
  ])
  const host = deployment({
    metadata: { labels: {} },
    spec: { hostNetwork: true },
  })
  expect(lines({ policies: policies.slice(0, 1) }, host)[0][1]).toContain(
    "May not apply to host network pods",
  )
})

it("a workload without a template is not matched as having no labels. HPA is shown", () => {
  const rollout = {
    apiVersion: "argoproj.io/v1alpha1",
    kind: "Rollout",
    metadata: { name: "web", namespace: "shop" },
    spec: { workloadRef: { name: "web" } },
  }
  expect(templateLabelsOf(rollout)).toBeNull()
  expect(templateLabelsOf(deployment({ metadata: {} }))).toEqual({})
  expect(
    lines(
      {
        services: [named("web", { selector: { app: "web" } })],
        policies: [named("deny", { podSelector: {} })],
        autoscalers: [
          autoscalerOf({
            metadata: { name: "web" },
            spec: {
              maxReplicas: 3,
              scaleTargetRef: {
                apiVersion: "argoproj.io/v1alpha1",
                kind: "Rollout",
                name: "web",
              },
            },
          }),
        ],
      },
      rollout,
    ).map(([name]) => name),
  ).toEqual(["HorizontalPodAutoscaler/web"])
})
