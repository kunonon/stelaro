import type { ResourceHistory } from "@/domain/prometheus"

// The sequence of values for the top of the axis. The half-way tick is also a round value.
const CPU_STEPS = [1, 2, 4, 6, 8, 10]
const MEMORY_STEPS = [1, 1.5, 2]

function ceil(value: number, base: number, steps: readonly number[]): number {
  const unit = base ** Math.floor(Math.log(value) / Math.log(base) + 1e-9)
  return unit * (steps.find((step) => unit * step >= value) ?? base)
}

// The top of the vertical axis that fits all of usage, requests and limits
export function axisTop(
  { usage, requests, limits }: ResourceHistory,
  resource: "cpu" | "memory",
): number {
  let max = 0
  for (const points of [usage, requests, limits])
    for (const { value } of points) max = Math.max(max, value)
  // So that tick labels do not overlap even in a chart of only 0
  return resource === "cpu"
    ? ceil(Math.max(max, 2), 10, CPU_STEPS)
    : ceil(Math.max(max, 2 * 1024 * 1024), 2, MEMORY_STEPS)
}
