import { isRecord, list, record, text } from "@/domain/json"
import {
  type Amounts,
  amountsOf,
  formatAmount,
  scheduledLimits,
  scheduledRequests,
} from "@/domain/pod-requests"
import { isSameQuantity, parseQuantity } from "@/domain/quantity"
import type { ResourceKind } from "@/domain/resource"

// The rules by which the API server fills requests and limits when creating a Pod, and the
// LimitRange range check.

export const LIMIT_RANGE_KIND: ResourceKind = {
  group: "",
  version: "v1",
  kind: "LimitRange",
  plural: "limitranges",
  namespaced: true,
  label: "LimitRanges",
}
export const LIMIT_RANGE_FIELDS: readonly string[] = [
  "metadata/name",
  "spec/limits",
]

type Values = Record<string, unknown>

const nameOf = (object: unknown) => text(record(record(object).metadata).name)

const itemsOf = (range: unknown, type: string) =>
  list(record(record(range).spec).limits)
    .map(record)
    .filter((item) => item.type === type)

const filled = (values: Values, defaults: Values): Values => ({
  ...defaults,
  ...values,
})

// A value that cannot be decided because defaults conflict among LimitRanges.
export interface DefaultGap {
  side: "requests" | "limits"
  resource: string
  container: string
  reason: string
}

// Turns the reasons into a sentence. The same reason is written only once.
export const gapText = (gaps: readonly DefaultGap[]) =>
  gaps.length > 0
    ? `${[...new Set(gaps.map(({ reason }) => reason))].join(". ")}.`
    : ""

// The spec of the Pod that will be created. Unwritten requests are filled with the limits of the
// same container, and values still missing with LimitRange defaults (only for unwritten keys). gaps
// are values whose defaults conflict among LimitRanges, so which applies cannot be decided.
export function withLimitDefaults(
  podSpec: unknown,
  ranges: readonly unknown[],
): { spec: Values; gaps: DefaultGap[] } {
  const spec = record(podSpec)
  const gaps: DefaultGap[] = []
  const defaultsOf = (
    field: "default" | "defaultRequest",
    given: Values,
    container: string,
  ) => {
    const found = new Map<string, { value: unknown; range: string }>()
    for (const range of ranges)
      for (const item of itemsOf(range, "Container"))
        for (const [name, value] of Object.entries(record(item[field]))) {
          const before = found.get(name)
          if (!before) found.set(name, { value, range: nameOf(range) })
          else if (!(name in given) && !isSameQuantity(before.value, value))
            gaps.push({
              side: field === "default" ? "limits" : "requests",
              resource: name,
              container,
              reason: `LimitRanges ${before.range} and ${nameOf(range)} set different defaults for ${name}`,
            })
        }
    return Object.fromEntries(
      [...found].map(([name, { value }]) => [name, value]),
    )
  }
  const fromLimits = (container: unknown) => {
    const resources = record(record(container).resources)
    const limits = record(resources.limits)
    return { limits, requests: filled(record(resources.requests), limits) }
  }
  const complete = (containers: unknown) =>
    list(containers).map((container) => {
      const { limits, requests } = fromLimits(container)
      const name = text(record(container).name)
      return {
        ...record(container),
        resources: {
          limits: filled(limits, defaultsOf("default", limits, name)),
          requests: filled(
            requests,
            defaultsOf("defaultRequest", requests, name),
          ),
        },
      }
    })
  // Pod-level requests are filled from Pod-level limits only for resources for which no container
  // has requests.
  const own = fromLimits(spec)
  const inContainers = (name: string) =>
    [...list(spec.containers), ...list(spec.initContainers)].some(
      (container) => name in fromLimits(container).requests,
    )
  const given = record(record(spec.resources).requests)
  return {
    spec: {
      ...spec,
      containers: complete(spec.containers),
      initContainers: complete(spec.initContainers),
      ...(isRecord(spec.resources) && {
        resources: {
          limits: own.limits,
          requests: Object.fromEntries(
            Object.entries(own.requests).filter(
              ([name]) => name in given || !inContainers(name),
            ),
          ),
        },
      }),
    },
    gaps,
  }
}

// Why Pod creation is rejected for falling outside the LimitRange range. spec is the one filled by
// withLimitDefaults. Resources whose defaults cannot be decided (gaps) are not checked. min rejects
// merely for missing requests, and max merely for missing limits.
export function limitViolations(
  { spec, gaps }: ReturnType<typeof withLimitDefaults>,
  ranges: readonly unknown[],
): string[] {
  const undecided = new Set(gaps.map(({ resource }) => resource))
  const check = (
    range: unknown,
    item: Values,
    who: string,
    requests: Amounts,
    limits: Amounts,
  ): string[] => {
    const against = (
      side: "min" | "max",
      required: "request" | "limit",
      breaks: (value: number, bound: number) => boolean,
    ) =>
      [...amountsOf(item[side])].flatMap(([name, bound]) => {
        if (undecided.has(name)) return []
        const shown = `${side} ${name} of LimitRange ${nameOf(range)} is ${formatAmount(name, bound)}`
        const values = { request: requests.get(name), limit: limits.get(name) }
        if (values[required] === undefined)
          return [`${shown}, and ${who} has no ${name} ${required}`]
        return (["request", "limit"] as const).flatMap((key) => {
          const value = values[key]
          return value !== undefined && breaks(value, bound)
            ? [
                `${shown}, and the ${name} ${key} of ${who} is ${formatAmount(name, value)}`,
              ]
            : []
        })
      })
    const ratios = Object.entries(record(item.maxLimitRequestRatio)).flatMap(
      ([name, value]) => {
        if (undecided.has(name)) return []
        const bound = parseQuantity(value)
        const request = requests.get(name)
        const limit = limits.get(name)
        return bound !== null && (!request || !limit || limit / request > bound)
          ? [
              `LimitRange ${nameOf(range)} allows a ${name} limit of at most ${bound} times the request for ${who}`,
            ]
          : []
      },
    )
    return [
      ...against("min", "request", (value, bound) => value < bound),
      ...against("max", "limit", (value, bound) => value > bound),
      ...ratios,
    ]
  }
  return ranges.flatMap((range) => [
    ...itemsOf(range, "Container").flatMap((item) =>
      [...list(spec.containers), ...list(spec.initContainers)].flatMap(
        (container) => {
          const { name, resources } = record(container)
          return check(
            range,
            item,
            `container ${text(name)}`,
            amountsOf(record(resources).requests),
            amountsOf(record(resources).limits),
          )
        },
      ),
    ),
    ...itemsOf(range, "Pod").flatMap((item) =>
      check(
        range,
        item,
        "the pod",
        // LimitRange does not count overhead.
        scheduledRequests({ spec: { ...spec, overhead: undefined } }),
        scheduledLimits({ spec: { ...spec, overhead: undefined } }),
      ),
    ),
  ])
}
