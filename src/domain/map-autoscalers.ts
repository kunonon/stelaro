import { AUTOSCALER, autoscalerOf } from "@/domain/autoscaler"
import { type ScalingState, scalingStateOf } from "@/domain/autoscaler-status"
import type { MapObject } from "@/domain/cluster-map"
import { plural } from "@/domain/plural"

// The HorizontalPodAutoscaler range and warning added to workload rows on the map.

const WARNINGS: Partial<Record<ScalingState["kind"], string>> = {
  max: "at max",
  metrics: "no metrics",
  failed: "can't scale",
}

export interface AutoscalerMark {
  name: string
  // "HPA 3–20"
  range: string
  // Held at the limit, metrics cannot be read, or the target's replicas cannot be changed. Same
  // conditions as coloring the list row. Empty if none.
  warning: string
  // The current state (same sentence as the Autoscaling heading in details).
  heading: string
  // The sentence with the range and current replicas.
  replicas: string
  title: string
}

const keyOf = (group: string, kind: string, namespace: string, name: string) =>
  [group, kind, namespace, name].join("|")

// A function that looks up, from a row's kind, namespace and name, the mark of the HPA targeting
// that row.
export function autoscalerMarks(objects: readonly MapObject[]) {
  const marks = new Map<string, AutoscalerMark[]>()
  for (const object of objects) {
    const { name, min, max, current, target } = autoscalerOf(object)
    const { kind, heading } = scalingStateOf(object)
    const key = keyOf(
      target.group,
      target.kind,
      object.metadata.namespace ?? "",
      target.name,
    )
    const bounds = `${min} to ${max === null ? "an unknown number of replicas" : plural(max, "replica")}`
    marks.set(key, [
      ...(marks.get(key) ?? []),
      {
        name,
        range: `HPA ${min}–${max ?? "?"}`,
        warning: WARNINGS[kind] ?? "",
        title: `${AUTOSCALER.kind} ${name} keeps ${bounds}. ${heading}`,
        heading,
        replicas: `${bounds}, ${current === null ? "current number not reported" : `${current} now`}`,
      },
    ])
  }
  return (row: {
    group: string
    kind: string
    namespace: string
    name: string
  }) => marks.get(keyOf(row.group, row.kind, row.namespace, row.name)) ?? []
}
