// Extended resources reserved by a Pod, and GPU utilization reported by dcgm-exporter.
import { isExtendedResource } from "@/domain/allocation"
import { list, record, text } from "@/domain/json"
import { amountsOf } from "@/domain/pod-requests"

export interface ExtendedAmount {
  container: string
  resource: string
  amount: number
}

// Per container, the extended resource kind and count. requests and limits can only be the same
// value, so either one is enough.
export function extendedAmounts(pod: unknown): ExtendedAmount[] {
  const spec = record(record(pod).spec)
  const of = (container: unknown, note: string) => {
    const { name, resources } = record(container)
    const { requests, limits } = record(resources)
    return [...new Map([...amountsOf(requests), ...amountsOf(limits)])]
      .filter(
        ([resource, amount]) => isExtendedResource(resource) && amount > 0,
      )
      .map(([resource, amount]) => ({
        container: `${text(name)}${note}`,
        resource,
        amount,
      }))
  }
  return [
    ...list(spec.containers).flatMap((container) => of(container, "")),
    ...list(spec.initContainers).flatMap((container) =>
      of(
        container,
        record(container).restartPolicy === "Always" ? " (sidecar)" : " (init)",
      ),
    ),
  ]
}

export const usesNvidia = (amounts: readonly ExtendedAmount[]) =>
  amounts.some(({ resource }) => resource.startsWith("nvidia.com/"))

export interface Gpu {
  gpu: string
  // The MIG slice number. Empty if none.
  instance: string
  model: string
  container: string
  // 0 to 100
  utilization: number | null
  // MiB
  used: number | null
  free: number | null
}

export interface GpuUsage {
  // Whether there was at least one utilization or memory metric.
  found: boolean
  // Whether the metrics said which Pod they belong to.
  mapped: boolean
  gpus: Gpu[]
}

export interface Exporter {
  namespace: string
  name: string
  port: number
}

export const EXPORTER_FIELDS: readonly string[] = [
  "metadata/name",
  "metadata/namespace",
  "metadata/labels",
  "spec/containers/ports",
  "status/phase",
]

const EXPORTER_PORT = 9400

// Finds the running dcgm-exporter among the Pods on the same Node. The exporter is not an API kind,
// so it is recognized by labels and name.
export function exporterOf(pods: readonly unknown[]): Exporter | null {
  for (const pod of pods) {
    const { metadata, spec, status } = record(pod)
    const { name, namespace, labels } = record(metadata)
    const { app, "app.kubernetes.io/name": part } = record(labels)
    if (
      record(status).phase !== "Running" ||
      ![app, part].some((label) => text(label).endsWith("dcgm-exporter"))
    )
      continue
    const port = list(record(spec).containers)
      .flatMap((container) => list(record(container).ports))
      .map(record)
      .find((entry) => entry.name === "metrics")?.containerPort
    return {
      namespace: text(namespace),
      name: text(name),
      port: typeof port === "number" ? port : EXPORTER_PORT,
    }
  }
  return null
}

// The reason a value cannot be shown. Empty if it can.
export function gpuGap({ found, mapped, gpus }: GpuUsage): string {
  if (!found)
    return "dcgm-exporter on this node reports no GPU utilization or memory"
  if (!mapped)
    return "dcgm-exporter on this node does not report which pod uses each GPU"
  return gpus.length === 0
    ? "dcgm-exporter on this node has no values for this pod"
    : ""
}
