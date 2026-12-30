import { invoke } from "@tauri-apps/api/core"
import type { MetricsApi } from "@/port/metrics-api"

// Implementation of the methods that read metrics. TauriClusterApi uses it as its own methods.
export const metricsApi: MetricsApi = {
  podAppMetrics: (connectionId, target, from, batch) =>
    invoke("pod_app_metrics", { connectionId, ...target, ...from, batch }),
  prometheusRange: (connectionId, service, query, range) =>
    invoke("prometheus_range", { connectionId, service, query, range }),
  gpuUsage: (connectionId, { port, ...exporter }, owner) =>
    invoke("gpu_usage", { connectionId, exporter, port, owner }),
}
