import { type Autoscaler, autoscalersOf } from "@/domain/autoscaler"
import type { AutoscalerMetric } from "@/domain/autoscaler-status"
import type { Forecast, ForecastInput } from "@/domain/forecast"
import { gapText, withLimitDefaults } from "@/domain/limit-range"
import { plural } from "@/domain/plural"
import {
  autoscaledRequest,
  resourceName,
  resourceWord,
} from "@/domain/pod-requests"
import { ceilQuantity } from "@/domain/quantity"
import { rolloutSettings } from "@/domain/rollout"
import { changesResources, templateSpecOf } from "@/domain/template-resources"

// The forecast of how an HPA targeting utilization changes replicas when requests are changed.

// The list of LimitRanges. If unreadable, items is null and error holds the reason.
export interface LimitRanges {
  items: readonly unknown[] | null
  error: string
}

// The band of utilization-to-target ratio within which HPA does not change replicas (default).
const TOLERANCE = 0.1

export function requestForecasts(
  autoscalers: readonly Autoscaler[],
  change: ForecastInput,
  ranges: LimitRanges,
): Forecast[] {
  if (typeof change === "string" || !changesResources(change)) return []
  const effective = (object: unknown) =>
    withLimitDefaults(templateSpecOf(object), ranges.items ?? [])
  const before = effective(change.before)
  const after = effective(change.after)
  const settings = rolloutSettings(change.after)
  const delayed = settings.paused || settings.onDelete || settings.partition > 0

  // An HPA read with a version without metrics (autoscaling/v1). What it targets is unknown.
  const unread = (name: string): Forecast[] =>
    ["cpu", "memory"].some((resource) => {
      const [from, to] = [before, after].map(({ spec }) =>
        autoscaledRequest({ spec }, resource),
      )
      return typeof from === "number" || typeof to === "number"
        ? from !== to
        : false
    })
      ? [
          {
            id: `autoscaler-requests:${name}`,
            group: "counts",
            tone: "note",
            text: `HPA ${name}: Cannot determine the effect. Metrics are only read from autoscaling/v2.`,
            details: [],
          },
        ]
      : []

  return autoscalersOf(autoscalers, change.before).flatMap((autoscaler) => {
    if (autoscaler.metrics === null) return unread(autoscaler.name)
    return autoscaler.metrics.flatMap((metric): Forecast[] => {
      const { utilization } = metric
      if (!utilization) return []
      const { resource, container } = utilization
      const from = autoscaledRequest({ spec: before.spec }, resource, container)
      const to = autoscaledRequest({ spec: after.spec }, resource, container)
      const line = (
        tone: Forecast["tone"],
        text: string,
        details: string[] = [],
      ): Forecast => ({
        id: `autoscaler-requests:${autoscaler.name}:${metric.id}`,
        group: "counts",
        tone,
        text: `HPA ${autoscaler.name}: ${text}`,
        details,
      })
      const cannot = (reason: string) => [
        line(
          "note",
          `Cannot determine the effect on ${metric.label}. ${reason}`,
        ),
      ]
      // A default is needed but cannot be decided. If both sides are decided by written values
      // alone, LimitRange is not needed.
      if (typeof from !== "number" || typeof to !== "number") {
        if (ranges.items === null)
          return cannot(
            ranges.error
              ? `Could not read LimitRanges: ${ranges.error}`
              : "Reading LimitRanges…",
          )
      }
      const gap = gapText(
        [...after.gaps, ...before.gaps].filter(
          (entry) =>
            entry.side === "requests" &&
            entry.resource === resource &&
            (container === null || entry.container === container),
        ),
      )
      if (gap) return cannot(gap)
      if (typeof to !== "number")
        return typeof from === "number"
          ? [
              line(
                "warning",
                `Can't calculate ${resourceWord(resource)} utilization without a ${resourceWord(resource)} request (${to.missing})`,
                [`Target: ${metric.target}`],
              ),
            ]
          : []
      return from === to
        ? []
        : estimate(autoscaler, utilization, to, delayed, line, cannot)
    })
  })
}

function estimate(
  { min, max, current, metrics }: Autoscaler,
  utilization: NonNullable<AutoscalerMetric["utilization"]>,
  request: number,
  // Whether it is a setting where Pods are not replaced immediately even after saving.
  delayed: boolean,
  line: (tone: Forecast["tone"], text: string, details?: string[]) => Forecast,
  cannot: (reason: string) => Forecast[],
): Forecast[] {
  const { resource, container, target } = utilization
  const usage = ceilQuantity(
    utilization.averageValue,
    resource === "cpu" ? 1000 : 1,
  )
  if (usage === null) return cannot("Its status has no current value.")
  if (!current) return cannot("The target has no running replicas.")
  if (request <= 0) return cannot("The new request is 0.")
  // Like HPA, percentages are truncated.
  const share = Math.floor((usage * 100) / request)
  const ratio = share / target
  const steady = Math.abs(ratio - 1) <= TOLERANCE + Number.EPSILON
  const wanted = steady ? current : Math.ceil(current * ratio)
  const next = Math.max(min, Math.min(wanted, max ?? wanted))
  const capped = max !== null && wanted > max
  const range = capped
    ? `limited to max ${max}`
    : next > wanted
      ? `min ${min}`
      : `max ${max ?? "unknown"}`
  const name = `${resourceName(resource)}${container ? ` of container ${container}` : ""}`
  const shares =
    utilization.current === null
      ? `${share}%`
      : `${utilization.current}% → ${share}%`
  return [
    line(
      capped ? "warning" : "effect",
      `${name} ${shares} of requests (target ${target}%), ${next === current ? `about ${plural(current, "replica")}, no change expected` : `about ${current} → ${plural(next, "replica")}`} (${range})`,
      [
        "Estimated from the usage in the status of the autoscaler. It assumes that the load stays the same.",
        ...(delayed ? ["Applies when the pods are replaced."] : []),
        ...((metrics ?? []).length > 1
          ? ["The other metrics of this autoscaler can ask for more replicas."]
          : []),
      ],
    ),
  ]
}
