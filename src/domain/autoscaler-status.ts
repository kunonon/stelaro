import { isRecord, list, record, text } from "@/domain/json"
import { labelSelectorText } from "@/domain/overview"
import { resourceName } from "@/domain/pod-requests"

// Reading the metrics and conditions of HorizontalPodAutoscaler (autoscaling/v2). Detail, list, map
// and save forecast use this judgment.

export interface AutoscalerMetric {
  // Type, name, container and selector. External metrics with the same name are not mixed up.
  id: string
  label: string
  // The target text ("60%", "500m").
  target: string
  // The current value text. null if not reported.
  current: string | null
  // Held only by metrics that target a ratio to requests.
  utilization: {
    resource: string
    container: string | null
    target: number
    // The usage per Pod ("80m") and its ratio to requests. null if not reported.
    averageValue: string | null
    current: number | null
  } | null
}

// The names of the fields holding the values, per metric type.
const SOURCES: Record<string, string> = {
  Resource: "resource",
  ContainerResource: "containerResource",
  Pods: "pods",
  Object: "object",
  External: "external",
}

const quantity = (value: unknown) =>
  typeof value === "number" ? String(value) : text(value) || null

function identify(entry: unknown) {
  const type = text(record(entry).type)
  const source = record(record(entry)[SOURCES[type] ?? ""])
  const metric = record(source.metric)
  const object = record(source.describedObject)
  const name = text(source.name) || text(metric.name)
  const container = text(source.container)
  const selector = labelSelectorText(metric.selector)
  const described =
    type === "Object" ? `${text(object.kind)}/${text(object.name)}` : ""
  return {
    id: [type, name, container, selector, described].join("|"),
    type,
    source,
    name,
    container,
    selector,
    described,
  }
}

function labelOf({
  type,
  name,
  container,
  selector,
  described,
}: ReturnType<typeof identify>) {
  if (type === "Resource") return resourceName(name)
  if (type === "ContainerResource")
    return `${resourceName(name)} (container ${container})`
  const from = described || type.toLowerCase()
  return `${name || type}${selector ? `{${selector}}` : ""} (${from})`
}

// The target and current value of metrics, returned in the order of the targets. A metric that
// could not be read appears as an empty element or no element in status.
// Matched by type and name, not by position. null for a version without metrics (autoscaling/v1).
export function metricsOf(object: unknown): AutoscalerMetric[] | null {
  const { spec, status } = record(object)
  if (!Array.isArray(record(spec).metrics)) return null
  const reported = new Map(
    list(record(status).currentMetrics).map((entry) => {
      const found = identify(entry)
      return [found.id, record(found.source.current)]
    }),
  )
  return list(record(spec).metrics).map((entry) => {
    const found = identify(entry)
    const target = record(found.source.target)
    const current = reported.get(found.id) ?? {}
    const averageValue = quantity(current.averageValue)
    const share =
      typeof current.averageUtilization === "number"
        ? current.averageUtilization
        : null
    const base = { id: found.id, label: labelOf(found) }
    if (typeof target.averageUtilization === "number")
      return {
        ...base,
        target: `${target.averageUtilization}% of requests`,
        current:
          share === null
            ? null
            : `${share}%${averageValue ? ` (${averageValue} per pod)` : ""}`,
        utilization: {
          resource: found.name,
          container: found.container || null,
          target: target.averageUtilization,
          averageValue,
          current: share,
        },
      }
    const average = quantity(target.averageValue)
    return {
      ...base,
      target: average
        ? `${average} per pod`
        : (quantity(target.value) ?? "Unknown"),
      current: average
        ? averageValue && `${averageValue} per pod`
        : quantity(current.value),
      utilization: null,
    }
  })
}

export interface ScalingState {
  // metrics means metrics cannot be read or computed, max means capped at the upper limit, off
  // means the target is stopped at 0 replicas.
  kind:
    | "failed"
    | "off"
    | "metrics"
    | "max"
    | "min"
    | "holding"
    | "rate"
    | "active"
    | "unknown"
  heading: string
  // The API server's sentence as is.
  message: string
}

// The heading per Reason of ScalingLimited.
const LIMITS: Record<string, [ScalingState["kind"], string]> = {
  TooManyReplicas: ["max", "At maxReplicas"],
  TooFewReplicas: ["min", "At minReplicas"],
  ScaleUpLimit: ["rate", "Limited by the scaling policy"],
  ScaleDownLimit: ["rate", "Limited by the scaling policy"],
}
const HOLDING: Record<string, string> = {
  ScaleDownStabilized: "Holding: recent higher recommendation",
  ScaleUpStabilized: "Holding: recent lower recommendation",
}

// Picks one state for the heading. While metrics cannot be read, ScalingLimited stays without being
// updated, so it is checked before the limit.
export function scalingStateOf(object: unknown): ScalingState {
  const conditions = new Map(
    list(record(record(object).status).conditions)
      .filter(isRecord)
      .map((condition) => [text(condition.type), condition]),
  )
  const state = (
    kind: ScalingState["kind"],
    heading: string,
    type: string,
  ): ScalingState => ({
    kind,
    heading,
    message: text(conditions.get(type)?.message),
  })
  const reasonOf = (type: string, status: string) => {
    const condition = conditions.get(type)
    return condition?.status === status
      ? text(condition.reason) || "no reason given"
      : null
  }
  if (reasonOf("AbleToScale", "False") !== null)
    return state("failed", "Cannot scale the target", "AbleToScale")
  const inactive = reasonOf("ScalingActive", "False")
  if (inactive === "ScalingDisabled")
    return state("off", "Off: the target has 0 replicas", "ScalingActive")
  if (inactive !== null)
    return state(
      "metrics",
      /^FailedGet/.test(inactive)
        ? "Cannot read metric"
        : ["InvalidSelector", "AmbiguousSelector"].includes(inactive)
          ? "Cannot calculate replicas"
          : `Scaling is not active: ${inactive}`,
      "ScalingActive",
    )
  const limited = reasonOf("ScalingLimited", "True")
  const limit = LIMITS[limited ?? ""]
  if (limit && limit[0] !== "rate") return state(...limit, "ScalingLimited")
  const holding = HOLDING[reasonOf("AbleToScale", "True") ?? ""]
  if (holding) return state("holding", holding, "AbleToScale")
  if (limit) return state(...limit, "ScalingLimited")
  if (limited !== null)
    return state("rate", `Scaling is limited: ${limited}`, "ScalingLimited")
  return reasonOf("ScalingActive", "True") !== null
    ? state("active", "Active", "ScalingActive")
    : state("unknown", "Not reported yet", "")
}
