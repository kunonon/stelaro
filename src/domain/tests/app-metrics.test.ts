import { expect, it } from "vitest"
import {
  annotatedSource,
  COUNTER_RESET,
  filterMetrics,
  METRIC_PODS,
  type MetricSample,
  metricPods,
  metricRows,
  valueText,
} from "@/domain/app-metrics"
import type { ResourceTable } from "@/domain/resource"

const sample = (
  name: string,
  value: string,
  cumulative = false,
  labels: MetricSample["labels"] = [],
): MetricSample => ({
  name,
  labels,
  value,
  kind: cumulative ? "counter" : "gauge",
  cumulative,
})
const reading = (readAt: number, ...samples: MetricSample[]) => ({
  readAt,
  samples,
  truncated: false,
})

it("decides the initial value of where to read from the prometheus.io annotations", () => {
  expect(annotatedSource(undefined)).toEqual({
    port: "",
    path: "/metrics",
    https: false,
  })
  expect(
    annotatedSource({
      "prometheus.io/port": "8080",
      "prometheus.io/path": "stats",
      "prometheus.io/scheme": "HTTPS",
    }),
  ).toEqual({ port: "8080", path: "/stats", https: true })
})

it("a counter shows the per-second increase from the second read, and never a negative value on decrease", () => {
  const requests: MetricSample["labels"] = [["code", "200"]]
  const now = reading(
    12_000,
    sample("hits", "130", true, requests),
    sample("hits", "4", true, [["code", "500"]]),
    sample("temp", "9"),
    sample("new", "1", true),
  )
  const first = metricRows([{ before: null, now }])
  expect(first.map(({ cells }) => cells[0]?.rate)).toEqual(["", "", "", ""])
  const before = reading(
    2000,
    sample("hits", "100", true, requests),
    sample("hits", "9", true, [["code", "500"]]),
    sample("temp", "1"),
  )
  const rows = metricRows([{ before, now }])
  expect(rows[0]).toMatchObject({
    name: "hits",
    labels: '{code="200"}',
    cells: [{ value: "130", rate: "3/s" }],
  })
  expect(rows.map(({ cells }) => cells[0]?.rate)).toEqual([
    "3/s",
    COUNTER_RESET,
    "",
    "",
  ])
})

it("places values per Pod on the same row, with null for a Pod without one", () => {
  const rows = metricRows([
    { before: null, now: reading(1, sample("a", "1")) },
    { before: null, now: null },
    { before: null, now: reading(1, sample("b", "NaN"), sample("a", "2")) },
  ])
  expect(rows.map(({ name, cells }) => [name, cells])).toEqual([
    ["a", [{ value: "1", rate: "" }, null, { value: "2", rate: "" }]],
    ["b", [null, null, { value: "NaN", rate: "" }]],
  ])
})

it("narrows to rows containing all words of the name and labels", () => {
  const rows = metricRows([
    {
      before: null,
      now: reading(
        1,
        sample("http_total", "1", true, [["path", "/A"]]),
        sample("http_total", "1", true, [["path", "/b"]]),
      ),
    },
  ])
  expect(filterMetrics(rows, " HTTP /a ")).toEqual([rows[0]])
  expect(filterMetrics(rows, " ")).toBe(rows)
})

it("values are written with digit grouping, and non-numbers as is", () => {
  expect(["1234567", "0.123456789", "+Inf", "1.5e-3"].map(valueText)).toEqual([
    "1,234,567",
    "0.123457",
    "+Inf",
    "0.0015",
  ])
})

it("reads only running Pods, up to the limit", () => {
  const rows = Array.from({ length: METRIC_PODS + 3 }, (_, at) => ({
    name: `web-${at}`,
    object: {
      metadata: { uid: `u${at}` },
      status: { phase: at === 0 ? "Pending" : "Running" },
    },
  }))
  const { pods, running } = metricPods({ rows } as unknown as ResourceTable)
  expect(running).toBe(METRIC_PODS + 2)
  expect(pods).toHaveLength(METRIC_PODS)
  expect(pods[0]).toEqual({ name: "web-1", uid: "u1" })
})
