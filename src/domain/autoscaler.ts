// Which resource's replicas a HorizontalPodAutoscaler decides.
import { type AutoscalerMetric, metricsOf } from "@/domain/autoscaler-status"
import type { Forecast, ForecastInput } from "@/domain/forecast"
import { record, text } from "@/domain/json"
import { subjectOf } from "@/domain/managed-by"
import { apiGroupOf, type ResourceKind } from "@/domain/resource"

export interface Autoscaler {
  name: string
  // The minimum. If not written, the API default of 1.
  min: number
  max: number | null
  // The current count. null if not reported yet.
  current: number | null
  target: { group: string; kind: string; name: string }
  // The target and current value of metrics. null for a version without metrics (autoscaling/v1).
  metrics: AutoscalerMetric[] | null
}

export const AUTOSCALER = {
  group: "autoscaling",
  kind: "HorizontalPodAutoscaler",
}

// The kind the map reads. The same as AUTOSCALING_KINDS in Rust's map.rs.
export const AUTOSCALER_KIND: ResourceKind = {
  ...AUTOSCALER,
  version: "v2",
  plural: "horizontalpodautoscalers",
  namespaced: true,
  label: AUTOSCALER.kind,
}

// The fields passed to readObjects. Metrics exist only in autoscaling/v2.
export const AUTOSCALER_FIELDS: readonly string[] = [
  "metadata/name",
  "spec/scaleTargetRef",
  "spec/minReplicas",
  "spec/maxReplicas",
  "spec/metrics",
  "status/currentReplicas",
  "status/currentMetrics",
]

export function autoscalerOf(object: unknown): Autoscaler {
  const spec = record(record(object).spec)
  const target = record(spec.scaleTargetRef)
  const { currentReplicas } = record(record(object).status)
  return {
    name: text(record(record(object).metadata).name),
    min: typeof spec.minReplicas === "number" ? spec.minReplicas : 1,
    max: typeof spec.maxReplicas === "number" ? spec.maxReplicas : null,
    current: typeof currentReplicas === "number" ? currentReplicas : null,
    target: {
      group: apiGroupOf(text(target.apiVersion)),
      kind: text(target.kind),
      name: text(target.name),
    },
    metrics: metricsOf(object),
  }
}

// Those targeting object. There are different kinds with the same kind name, so the group is
// compared too.
export function autoscalersOf(
  autoscalers: readonly Autoscaler[],
  object: unknown,
): Autoscaler[] {
  const { group, kind, name } = subjectOf(object)
  return autoscalers.filter(
    ({ target }) =>
      target.group === group && target.kind === kind && target.name === name,
  )
}

const replicasOf = (object: unknown) => {
  const { replicas } = record(record(object).spec)
  return typeof replicas === "number" ? replicas : null
}

// Whether saving changes replicas.
export const changesReplicas = (change: ForecastInput) =>
  typeof change !== "string" &&
  replicasOf(change.before) !== replicasOf(change.after)

// The forecast that HPA will revert replicas.
export function autoscalerForecasts(
  autoscalers: readonly Autoscaler[],
  change: ForecastInput,
): Forecast[] {
  if (typeof change === "string" || !changesReplicas(change)) return []
  const from = replicasOf(change.before)
  const to = replicasOf(change.after)
  return autoscalersOf(autoscalers, change.before).map(({ name, min, max }) => {
    const label = `HorizontalPodAutoscaler ${name}`
    // An HPA with a minimum of 1 or more stops adjusting only while replicas is 0.
    const stops = min > 0
    return {
      id: `autoscaler:${name}`,
      group: "counts",
      tone: "effect",
      text:
        stops && to === 0
          ? `Setting replicas to 0 stops ${label} from scaling this resource until replicas is raised again.`
          : stops && from === 0
            ? `${label} starts scaling this resource again and may change spec.replicas.`
            : `${label} sets spec.replicas and may change it back.`,
      details: [
        `${label} keeps between ${min} and ${max ?? "an unknown number of"} replicas.`,
      ],
    }
  })
}
