import type { ForecastInput } from "@/domain/forecast"
import { list, record } from "@/domain/json"

// Where requests and limits of a workload's Pod template are decided.

export const templateSpecOf = (object: unknown) =>
  record(record(record(record(object).spec).template).spec)

const resourcesOf = (object: unknown) => {
  const spec = templateSpecOf(object)
  const each = (containers: unknown) =>
    list(containers).map((container) => {
      const { name, resources, restartPolicy } = record(container)
      return [name, resources ?? {}, restartPolicy ?? null]
    })
  return JSON.stringify([
    spec.resources ?? {},
    each(spec.containers),
    each(spec.initContainers),
  ])
}

// Whether saving changes template requests or limits, including adding or removing containers.
export const changesResources = (change: ForecastInput): boolean =>
  typeof change !== "string" &&
  resourcesOf(change.before) !== resourcesOf(change.after)
