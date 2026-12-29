import { expect, it } from "vitest"
import { metricsOf, scalingStateOf } from "@/domain/autoscaler-status"
import type { ResourceKind, ResourceRow } from "@/domain/resource"
import { listFieldsOf } from "@/domain/row-fields"
import { rowNote, rowStatus, rowTone } from "@/domain/row-tone"

const external = (region: string) => ({
  metric: { name: "queue_depth", selector: { matchLabels: { region } } },
})

it("lists all 5 metric types matched by type, name and selector. Empty or unmatched metrics are Unknown", () => {
  const metrics = metricsOf({
    spec: {
      metrics: [
        {
          type: "Resource",
          resource: {
            name: "cpu",
            target: { type: "Utilization", averageUtilization: 60 },
          },
        },
        {
          type: "ContainerResource",
          containerResource: {
            name: "memory",
            container: "app",
            target: { type: "AverageValue", averageValue: "200Mi" },
          },
        },
        {
          type: "Pods",
          pods: {
            metric: { name: "rps" },
            target: { type: "AverageValue", averageValue: "1k" },
          },
        },
        {
          type: "Object",
          object: {
            metric: { name: "hits" },
            describedObject: { kind: "Ingress", name: "web" },
            target: { type: "Value", value: "10" },
          },
        },
        {
          type: "External",
          external: {
            ...external("eu"),
            target: { type: "Value", value: "30" },
          },
        },
        {
          type: "External",
          external: {
            ...external("us"),
            target: { type: "AverageValue", averageValue: "30" },
          },
        },
      ],
    },
    status: {
      currentMetrics: [
        {
          type: "Resource",
          resource: {
            name: "cpu",
            current: { averageUtilization: 40, averageValue: "80m" },
          },
        },
        // A metric that could not be read becomes an empty element.
        { type: "" },
        {
          type: "Pods",
          pods: { metric: { name: "rps" }, current: { averageValue: "0" } },
        },
        {
          type: "Object",
          object: {
            metric: { name: "hits" },
            describedObject: { kind: "Ingress", name: "web" },
            current: { value: "12" },
          },
        },
        {
          type: "External",
          external: { ...external("us"), current: { averageValue: "7" } },
        },
      ],
    },
  })
  expect(
    metrics?.map(({ label, current, target }) => [label, current, target]),
  ).toEqual([
    ["CPU", "40% (80m per pod)", "60% of requests"],
    ["Memory (container app)", null, "200Mi per pod"],
    ["rps (pods)", "0 per pod", "1k per pod"],
    ["hits (Ingress/web)", "12", "10"],
    ["queue_depth{region=eu} (external)", null, "30"],
    ["queue_depth{region=us} (external)", "7 per pod", "30 per pod"],
  ])
  // A version without metrics (autoscaling/v1).
  expect(metricsOf({ spec: { maxReplicas: 3 } })).toBeNull()
})

const hpa = (...conditions: [string, string, string][]) => ({
  status: {
    conditions: conditions.map(([type, status, reason]) => ({
      type,
      status,
      reason,
      message: `${reason} message`,
    })),
  },
})

it("picks one heading, showing unreadable metrics before the remaining limit condition", () => {
  const able: [string, string, string] = [
    "AbleToScale",
    "True",
    "ReadyForNewScale",
  ]
  const stable: [string, string, string] = [
    "AbleToScale",
    "True",
    "ScaleDownStabilized",
  ]
  const active: [string, string, string] = [
    "ScalingActive",
    "True",
    "ValidMetricFound",
  ]
  const limited = (reason: string): [string, string, string] => [
    "ScalingLimited",
    "True",
    reason,
  ]
  const cases: [[string, string, string][], string, string][] = [
    [
      [["AbleToScale", "False", "FailedGetScale"], limited("TooManyReplicas")],
      "failed",
      "Cannot scale the target",
    ],
    [
      [able, ["ScalingActive", "False", "ScalingDisabled"]],
      "off",
      "Off: the target has 0 replicas",
    ],
    [
      [
        able,
        ["ScalingActive", "False", "FailedGetExternalMetric"],
        limited("TooManyReplicas"),
      ],
      "metrics",
      "Cannot read metric",
    ],
    [
      [able, ["ScalingActive", "False", "InvalidSelector"]],
      "metrics",
      "Cannot calculate replicas",
    ],
    [
      [able, ["ScalingActive", "False", "Brand New"]],
      "metrics",
      "Scaling is not active: Brand New",
    ],
    [[stable, active, limited("TooManyReplicas")], "max", "At maxReplicas"],
    [[able, active, limited("TooFewReplicas")], "min", "At minReplicas"],
    [
      [stable, active, limited("ScaleDownLimit")],
      "holding",
      "Holding: recent higher recommendation",
    ],
    [
      [able, active, limited("ScaleUpLimit")],
      "rate",
      "Limited by the scaling policy",
    ],
    [
      [able, active, ["ScalingLimited", "False", "DesiredWithinRange"]],
      "active",
      "Active",
    ],
    [[], "unknown", "Not reported yet"],
  ]
  for (const [conditions, kind, heading] of cases)
    expect(scalingStateOf(hpa(...conditions))).toMatchObject({ kind, heading })
  expect(scalingStateOf(hpa(active, limited("TooManyReplicas"))).message).toBe(
    "TooManyReplicas message",
  )
})

it("the HPA list colors only limit and unreadable-metric rows, with a reason, not just for being at max", () => {
  const kind: ResourceKind = {
    group: "autoscaling",
    version: "v2",
    plural: "horizontalpodautoscalers",
    kind: "HorizontalPodAutoscaler",
    namespaced: true,
    label: "HorizontalPodAutoscalers",
  }
  const columns = ["Name", "MaxPods", "Replicas"]
  const row = (object: unknown) =>
    ({
      key: "a",
      name: "a",
      namespace: "shop",
      cells: ["a", "3", "3"],
      object,
    }) as unknown as ResourceRow
  const judged = (object: unknown) => [
    rowTone(kind, columns, row(object)),
    rowNote(kind, row(object)),
  ]
  expect(judged(hpa(["ScalingLimited", "True", "TooManyReplicas"]))).toEqual([
    "starting",
    "At maxReplicas",
  ])
  expect(
    judged(hpa(["ScalingActive", "False", "FailedGetPodsMetric"])),
  ).toEqual(["danger", "Cannot read metric"])
  expect(judged(hpa(["ScalingActive", "False", "ScalingDisabled"]))).toEqual([
    null,
    null,
  ])
  expect(
    judged(hpa(["ScalingLimited", "False", "DesiredWithinRange"])),
  ).toEqual([null, null])
  // A change between uncolored states does not change the value that flashes.
  const statuses = [
    hpa(["ScalingActive", "True", "ValidMetricFound"]),
    hpa(["AbleToScale", "True", "ScaleDownStabilized"]),
    hpa(["ScalingLimited", "True", "ScaleUpLimit"]),
    hpa(["ScalingLimited", "True", "TooManyReplicas"]),
  ].map((object) => rowStatus(kind, columns, row(object)))
  expect(statuses).toEqual(["", "", "", "max"])
  // Rows without a body are not judged.
  expect(judged(undefined)).toEqual([null, null])
  expect(rowStatus(kind, columns, row(undefined))).toBeNull()
  // Reads conditions in the list.
  expect(listFieldsOf(kind)).toContain("status/conditions/reason")
})
