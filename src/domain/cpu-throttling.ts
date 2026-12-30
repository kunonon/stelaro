// The ratio throttled by the CPU limit, decided by reading cgroup cpu.stat twice.
import { measureProblem, type RunOutcome } from "@/domain/container-run"
import { runningContainers } from "@/domain/disk-usage"
import { isRecord, list, record, text } from "@/domain/json"
import { parseQuantity } from "@/domain/quantity"

// The number of seconds CPU_STAT in run.rs waits between the two reads.
export const THROTTLING_SECONDS = 5

export interface Throttling {
  // The result of the measured interval. If no ratio can be given, the reason.
  recent: string
  // The cumulative total since the container started. Empty if none.
  total: string
  // The reason it could not be measured. If present, the others are empty.
  error: string
}

// Running containers with CPU limits.
export function limitedContainers(pod: unknown): string[] {
  const spec = record(record(pod).spec)
  const running = runningContainers(pod)
  return [...list(spec.containers), ...list(spec.initContainers)]
    .filter(isRecord)
    .filter(
      ({ name, resources }) =>
        running.includes(text(name)) &&
        (parseQuantity(record(record(resources).limits).cpu) ?? 0) > 0,
    )
    .map(({ name }) => text(name))
}

const percent = (part: number, whole: number) => {
  const value = (part / whole) * 100
  // If throttled at all, do not write 0%.
  return part > 0 && value < 0.1 ? "under 0.1%" : `${Number(value.toFixed(1))}%`
}

const seconds = (value: number) =>
  value > 0 && value < 0.001
    ? "under 1 ms"
    : value < 1
      ? `${Math.round(value * 1000)} ms`
      : `${value.toFixed(1)} s`

interface Sample {
  periods: number
  throttled: number
  // Time throttled (seconds).
  time: number
}

function samplesOf(stdout: string): (Sample | null)[] {
  return [...stdout.matchAll(/^@ (.+)\n([^@=]*)=$/gm)].map(([, , body]) => {
    const values = new Map(
      body
        .trim()
        .split("\n")
        .map((line) => line.split(" ") as [string, string]),
    )
    const value = (key: string) => {
      const number = Number(values.get(key) ?? Number.NaN)
      return Number.isFinite(number) ? number : null
    }
    const periods = value("nr_periods")
    const throttled = value("nr_throttled")
    // Microseconds in v2, nanoseconds in v1.
    const micros = value("throttled_usec")
    const time = micros ?? (value("throttled_time") ?? Number.NaN) / 1000
    return periods === null || throttled === null || Number.isNaN(time)
      ? null
      : { periods, throttled, time: time / 1e6 }
  })
}

export function readThrottling(outcome: RunOutcome): Throttling {
  const failed = (error: string) => ({ recent: "", total: "", error })
  const problem = measureProblem(outcome, "sleep")
  if (problem) return failed(problem)
  if (outcome.kind !== "finished") return failed("")
  const samples = samplesOf(outcome.stdout)
  if (samples.length < 2)
    return failed("The CPU statistics of the cgroup could not be read.")
  const [before, after] = samples
  if (!before || !after)
    return failed("The cgroup does not report how often the CPU limit applied.")
  const periods = after.periods - before.periods
  const throttled = after.throttled - before.throttled
  if (periods < 0 || throttled < 0 || after.time < before.time)
    return failed(
      "The counters went back during the measurement. The container may have restarted.",
    )
  return {
    recent:
      periods === 0
        ? "No CPU periods passed during the measurement, so there is no rate."
        : `Throttled in ${percent(throttled, periods)} of CPU periods (${throttled} of ${periods}), for ${seconds(after.time - before.time)} in total`,
    total:
      after.periods === 0
        ? ""
        : `Since the container started: ${percent(after.throttled, after.periods)} of CPU periods (${after.throttled} of ${after.periods}), for ${seconds(after.time)} in total`,
    error: "",
  }
}
