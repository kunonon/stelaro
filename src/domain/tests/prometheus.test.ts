import { expect, it } from "vitest"
import {
  containerHistories,
  historyQueries,
  historyRange,
  missingSeries,
  prometheusServices,
} from "@/domain/prometheus"

const service = (
  name: string,
  port: object,
  labels: Record<string, string> = {},
) => ({
  metadata: { namespace: "monitoring", name, labels },
  spec: { ports: [{ name: "reloader", port: 8080 }, port] },
})

it("picks only Prometheus Services, placing prometheus-operated last", () => {
  const found = prometheusServices([
    service("prometheus-operated", { port: 9090 }),
    service("prometheus-server", { port: 80, targetPort: 9090 }),
    service(
      "metrics",
      { name: "https-web", port: 9090 },
      {
        "app.kubernetes.io/name": "prometheus",
      },
    ),
    service("prometheus-alertmanager", { port: 9093 }),
    service("prometheus-node-exporter", { port: 9100 }),
    service("minio", { port: 9090 }),
  ])
  expect(found).toEqual([
    { namespace: "monitoring", name: "metrics", port: 9090, https: true },
    {
      namespace: "monitoring",
      name: "prometheus-server",
      port: 80,
      https: false,
    },
    {
      namespace: "monitoring",
      name: "prometheus-operated",
      port: 9090,
      https: false,
    },
  ])
})

it("uses queries that do not drop in-between values for periods with long point intervals", () => {
  const short = historyQueries("shop", "web-0", "1h")
  expect(short.cpu).toBe(
    'sum by (container) (rate(container_cpu_usage_seconds_total{namespace="shop", pod="web-0", container!="", container!="POD"}[300s]))',
  )
  expect(short.memory).not.toContain("max_over_time")
  const long = historyQueries("shop", "web-0", "7d")
  expect(long.cpu).toContain("[3600s]")
  expect(long.memory).toContain("max_over_time(container_memory")
  expect(historyRange("1h", 7_200_500)).toEqual({
    start: 3600,
    end: 7200,
    step: 30,
  })
})

const series = (metric: object, ...values: [number, string][]) => ({
  metric,
  values,
})

it("groups the response per container, turning restarts into times the count increased", () => {
  const results = {
    cpu: [
      series({ container: "web" }, [10, "0.25"], [20, "NaN"], [30, "0.5"]),
      series({ container: "app" }, [10, "1"]),
    ],
    memory: [series({ container: "web" }, [10, "1024"])],
    requests: [
      series({ container: "web", resource: "cpu" }, [10, "0.1"]),
      series({ container: "web", resource: "memory" }, [10, "2048"]),
    ],
    limits: [],
    restarts: [
      series({ container: "web" }, [10, "3"], [20, "3"], [30, "4"], [40, "0"]),
    ],
  }
  const [app, web] = containerHistories(results)
  expect(app.name).toBe("app")
  expect(web.cpu).toEqual({
    usage: [
      { at: 10_000, value: 250 },
      { at: 30_000, value: 500 },
    ],
    requests: [{ at: 10_000, value: 100 }],
    limits: [],
  })
  expect(web.memory.requests).toEqual([{ at: 10_000, value: 2048 }])
  expect(web.restarts).toEqual([30_000])
  expect(missingSeries(results, "web")).toEqual(["limits"])
  // What could not be read is not called absent.
  expect(missingSeries({ ...results, limits: undefined }, "web")).toEqual([])
  expect(containerHistories({ cpu: "broken" })).toEqual([])
})
