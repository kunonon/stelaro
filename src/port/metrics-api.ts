import type { MetricSample } from "@/domain/app-metrics"
import type { RequestBatch } from "@/domain/change"
import type { GpuUsage } from "@/domain/gpu"
import type { PrometheusService } from "@/domain/prometheus"
import type { ReadOutcome } from "@/port/cluster-api"

// Methods for reading metrics. Part of ClusterApi. All only read, so usable while readonly. For
// failures answered by the target app (asked for authentication, wrong format and so on), returns
// refused with code null.
export interface MetricsApi {
  // Sends one GET to a port of one Pod by the same path as port forwarding and reads a
  // Prometheus-format response. Opens no local port and follows no redirects. Not sent if the uid
  // differs (recreated). truncated means cut off at the size or count limit.
  podAppMetrics(
    connectionId: string,
    target: { namespace: string; pod: string; uid: string },
    from: { port: number; path: string },
    batch: RequestBatch,
  ): Promise<ReadOutcome<{ samples: MetricSample[]; truncated: boolean }>>
  // Sends one Prometheus query_range through the API server's Service proxy (requires get on
  // services/proxy). start, end and step are seconds. series is the response's result as is.
  prometheusRange(
    connectionId: string,
    service: PrometheusService,
    query: string,
    range: { start: number; end: number; step: number },
  ): Promise<ReadOutcome<{ series: unknown }>>
  // Reads /metrics of the dcgm-exporter Pod through the API server's Pod proxy (requires get on
  // pods/proxy) and returns only the owner's GPUs.
  gpuUsage(
    connectionId: string,
    exporter: { namespace: string; name: string; port: number },
    owner: { namespace: string; name: string },
  ): Promise<ReadOutcome<GpuUsage>>
}
