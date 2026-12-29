// The rules that turn the metrics an app exposes (Prometheus format) into table rows.
import { record, text } from "@/domain/json"
import type { ResourceTable } from "@/domain/resource"

export interface MetricSample {
  name: string
  labels: readonly (readonly [string, string])[]
  // As written (there are NaN and +Inf).
  value: string
  // counter, gauge and so on. Empty if not written.
  kind: string
  // Whether the value only increases (counters, and counts and sums of histograms and summaries).
  cumulative: boolean
}

// One read.
export interface MetricsReading {
  readAt: number
  samples: readonly MetricSample[]
  truncated: boolean
}

// Where to read from. The text of the input as is.
export interface ScrapeSource {
  port: string
  path: string
}

export const DEFAULT_PATH = "/metrics"

const ANNOTATION = "prometheus.io/"

// The initial value of where to read, pointed to by the prometheus.io annotations. If absent, port
// is empty. https means the annotation says HTTPS.
export function annotatedSource(
  annotations: unknown,
): ScrapeSource & { https: boolean } {
  const values = record(annotations)
  const of = (name: string) => text(values[`${ANNOTATION}${name}`]).trim()
  const path = of("path") || DEFAULT_PATH
  return {
    port: of("port"),
    path: path.startsWith("/") ? path : `/${path}`,
    https: of("scheme").toLowerCase() === "https",
  }
}

// The limit on the number of Pods read at once.
export const METRIC_PODS = 10

export interface MetricPod {
  name: string
  uid: string
}

// The Pods to read. Running ones in name order, up to the limit. running is the number running.
export function metricPods(table: ResourceTable): {
  pods: MetricPod[]
  running: number
} {
  const running = table.rows
    .filter(({ object }) => record(record(object).status).phase === "Running")
    .map(({ name, object }) => ({
      name,
      uid: text(record(record(object).metadata).uid),
    }))
    .sort((a, b) => a.name.localeCompare(b.name, "en"))
  return { pods: running.slice(0, METRIC_PODS), running: running.length }
}

const labelText = (labels: MetricSample["labels"]): string =>
  labels.length > 0
    ? `{${labels.map(([name, value]) => `${name}=${JSON.stringify(value)}`).join(", ")}}`
    : ""

const rounded = (value: number, digits: number) =>
  value.toLocaleString("en-US", { maximumSignificantDigits: digits })

// How values are written. Integers use digit grouping, others 6 significant digits. Non-numbers
// (NaN, +Inf) stay as is.
export function valueText(value: string): string {
  const number = Number(value)
  if (value === "" || !Number.isFinite(number)) return value
  return Number.isInteger(number)
    ? number.toLocaleString("en-US")
    : rounded(number, 6)
}

export const COUNTER_RESET = "Counter reset"

// The per-second increase between two reads. If it decreased, it was counted anew by a restart or
// the like, so the increase is unknown.
function rateText(before: string, after: string, ms: number): string {
  const from = Number(before)
  const to = Number(after)
  if (!Number.isFinite(from) || !Number.isFinite(to) || ms <= 0) return ""
  return to < from
    ? COUNTER_RESET
    : `${rounded((to - from) / (ms / 1000), 4)}/s`
}

export interface MetricCell {
  value: string
  // The increase of a counter. Empty if read only once or not a counter.
  rate: string
}

export interface MetricRow {
  key: string
  name: string
  labels: string
  kind: string
  cumulative: boolean
  // The order of Pods. null if that Pod does not have it.
  cells: (MetricCell | null)[]
}

export interface PodReadings {
  before: MetricsReading | null
  now: MetricsReading | null
}

// Puts values with the same name and labels on one row. Ordered as first seen.
export function metricRows(pods: readonly PodReadings[]): MetricRow[] {
  const rows = new Map<string, MetricRow>()
  pods.forEach(({ before, now }, at) => {
    if (!now) return
    const keyOf = ({ name, labels }: MetricSample) =>
      `${name}${labelText(labels)}`
    const earlier = new Map(
      before?.samples.map((sample) => [keyOf(sample), sample.value]),
    )
    for (const sample of now.samples) {
      const key = keyOf(sample)
      let row = rows.get(key)
      if (!row) {
        row = {
          key,
          name: sample.name,
          labels: labelText(sample.labels),
          kind: sample.kind,
          cumulative: sample.cumulative,
          cells: pods.map(() => null),
        }
        rows.set(key, row)
      }
      const past = sample.cumulative ? earlier.get(key) : undefined
      row.cells[at] = {
        value: valueText(sample.value),
        rate:
          before && past !== undefined
            ? rateText(past, sample.value, now.readAt - before.readAt)
            : "",
      }
    }
  })
  return [...rows.values()]
}

// Keeps only rows containing all the space-separated words in the name or labels.
export function filterMetrics(
  rows: readonly MetricRow[],
  filter: string,
): readonly MetricRow[] {
  const words = filter.toLowerCase().split(/\s+/).filter(Boolean)
  return words.length === 0
    ? rows
    : rows.filter(({ key }) => {
        const target = key.toLowerCase()
        return words.every((word) => target.includes(word))
      })
}

// The Pod template of a workload.
export const podTemplateOf = (object: unknown): unknown =>
  record(record(object).spec).template

// The declared port numbers (without duplicates).
export const portNumbers = (ports: readonly { port: number }[]): string[] => [
  ...new Set(ports.map(({ port }) => String(port))),
]
