// CPU and memory history of one Pod read from Prometheus in the cluster.
import { list, record, text } from "@/domain/json"

export interface PrometheusService {
  namespace: string
  name: string
  port: number
  https: boolean
}

export const PROMETHEUS_SERVICE_FIELDS: readonly string[] = [
  "metadata/name",
  "metadata/namespace",
  "metadata/labels/app",
  "metadata/labels/app.kubernetes.io~1name",
  "spec/ports",
]

// Namespaces searched next when Services cannot be read across all namespaces.
export const MONITORING_NAMESPACES: readonly string[] = [
  "monitoring",
  "prometheus",
  "observability",
]

const PROMETHEUS_PORT = 9090

// Services thought to be Prometheus: with prometheus in name or labels and having port 9090 or a
// port targeting 9090. Exporters and Alertmanager that kube-prometheus-stack and others list under
// the same name have different numbers and are not included. Ordered by name, with the headless
// prometheus-operated last.
export function prometheusServices(
  services: readonly unknown[],
): PrometheusService[] {
  const found = services.flatMap((service) => {
    const metadata = record(record(service).metadata)
    const labels = record(metadata.labels)
    const names = [metadata.name, labels.app, labels["app.kubernetes.io/name"]]
    if (!names.some((name) => text(name).includes("prometheus"))) return []
    const port = list(record(record(service).spec).ports)
      .map(record)
      .find(
        ({ port, targetPort }) =>
          port === PROMETHEUS_PORT || targetPort === PROMETHEUS_PORT,
      )
    if (typeof port?.port !== "number") return []
    return {
      namespace: text(metadata.namespace),
      name: text(metadata.name),
      port: port.port,
      https:
        text(port.name).startsWith("https") ||
        text(port.appProtocol) === "https",
    }
  })
  const operated = ({ name }: PrometheusService) =>
    name === "prometheus-operated" ? 1 : 0
  return found.sort(
    (a, b) =>
      operated(a) - operated(b) || serviceKey(a).localeCompare(serviceKey(b)),
  )
}

export const serviceKey = ({ namespace, name, port }: PrometheusService) =>
  `${namespace}/${name}:${port}`

export type HistorySpan = "1h" | "6h" | "24h" | "7d"

// Length and point interval (seconds) per period.
const SPANS: Record<HistorySpan, { length: number; step: number }> = {
  "1h": { length: 3600, step: 30 },
  "6h": { length: 6 * 3600, step: 180 },
  "24h": { length: 24 * 3600, step: 600 },
  "7d": { length: 7 * 24 * 3600, step: 3600 },
}

export const HISTORY_SPANS = Object.keys(SPANS) as HistorySpan[]

export function historyRange(span: HistorySpan, now: number) {
  const { length, step } = SPANS[span]
  const end = Math.floor(now / 1000)
  return { start: end - length, end, step }
}

export type HistoryPart = "cpu" | "memory" | "requests" | "limits" | "restarts"

export const HISTORY_PARTS: readonly HistoryPart[] = [
  "cpu",
  "memory",
  "requests",
  "limits",
  "restarts",
]

// How far an instant query looks back for a previous value (Prometheus default). With longer
// intervals, values between points are dropped.
const LOOKBACK = 300

// The PromQL sent. Series per container.
export function historyQueries(
  namespace: string,
  pod: string,
  span: HistorySpan,
): Record<HistoryPart, string> {
  const { step } = SPANS[span]
  const window = `${Math.max(LOOKBACK, step)}s`
  const of = [
    `namespace=${JSON.stringify(namespace)}`,
    `pod=${JSON.stringify(pod)}`,
  ].join(", ")
  const running = `{${of}, container!="", container!="POD"}`
  const memory = `container_memory_working_set_bytes${running}`
  const resources = (side: string) =>
    `max by (container, resource) (kube_pod_container_resource_${side}{${of}, resource=~"cpu|memory"})`
  return {
    cpu: `sum by (container) (rate(container_cpu_usage_seconds_total${running}[${window}]))`,
    memory: `max by (container) (${step > LOOKBACK ? `max_over_time(${memory}[${window}])` : memory})`,
    requests: resources("requests"),
    limits: resources("limits"),
    restarts: `max by (container) (kube_pod_container_status_restarts_total{${of}})`,
  }
}

export interface HistoryPoint {
  // UNIX milliseconds.
  at: number
  value: number
}

interface Series {
  container: string
  resource: string
  points: HistoryPoint[]
}

function seriesOf(result: unknown): Series[] {
  return list(result).map((entry) => {
    const { metric, values } = record(entry)
    const { container, resource } = record(metric)
    return {
      container: text(container),
      resource: text(resource),
      points: list(values).flatMap((pair) => {
        const [at, value] = list(pair)
        const number = Number(value)
        return typeof at === "number" && Number.isFinite(number)
          ? { at: at * 1000, value: number }
          : []
      }),
    }
  })
}

export interface ResourceHistory {
  usage: HistoryPoint[]
  requests: HistoryPoint[]
  limits: HistoryPoint[]
}

export interface ContainerHistory {
  name: string
  // CPU in millicores, memory in bytes.
  cpu: ResourceHistory
  memory: ResourceHistory
  // Times the restart count increased.
  restarts: number[]
}

// Times of increase. Restarts before the first point are not included, since when they happened is
// unknown.
const increases = (points: readonly HistoryPoint[]): number[] =>
  points.flatMap(({ at, value }, index) =>
    index > 0 && value > points[index - 1].value ? at : [],
  )

// Groups response series per container. Containers without a usage series are not included.
export function containerHistories(
  results: Partial<Record<HistoryPart, unknown>>,
): ContainerHistory[] {
  const read = Object.fromEntries(
    HISTORY_PARTS.map((part) => [part, seriesOf(results[part])]),
  ) as Record<HistoryPart, Series[]>
  const names = [
    ...new Set([...read.cpu, ...read.memory].map(({ container }) => container)),
  ].sort()
  const points = (part: HistoryPart, name: string, resource = "") =>
    read[part].find(
      (series) => series.container === name && series.resource === resource,
    )?.points ?? []
  const milli = (entries: HistoryPoint[]) =>
    entries.map(({ at, value }) => ({ at, value: value * 1000 }))
  return names.map((name) => ({
    name,
    cpu: {
      usage: milli(points("cpu", name)),
      requests: milli(points("requests", name, "cpu")),
      limits: milli(points("limits", name, "cpu")),
    },
    memory: {
      usage: points("memory", name),
      requests: points("requests", name, "memory"),
      limits: points("limits", name, "memory"),
    },
    restarts: increases(points("restarts", name)),
  }))
}

// What Prometheus has no series for, besides usage. Restarts are decided by whether the count
// series exists at all.
export function missingSeries(
  results: Partial<Record<HistoryPart, unknown>>,
  container: string,
): string[] {
  const has = (part: HistoryPart) =>
    seriesOf(results[part]).some(
      (series) => series.container === container && series.points.length > 0,
    )
  return (["requests", "limits", "restarts"] as const).filter(
    (part) => results[part] !== undefined && !has(part),
  )
}
