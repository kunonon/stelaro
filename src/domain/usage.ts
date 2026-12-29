// Pod CPU and memory usage, and rules for turning it into a bar indicator.

// Pod requests and limits. Container totals, CPU in millicores and memory in bytes. Unspecified
// items are null. limits has a value only when all containers specify it.
export interface PodResources {
  cpuRequest: number | null
  cpuLimit: number | null
  memoryRequest: number | null
  memoryLimit: number | null
}

// Pod usage. Container totals, CPU in millicores and memory in bytes.
export interface PodUsage {
  namespace: string
  name: string
  cpu: number
  memory: number
  // Per-container usage.
  containers?: ContainerUsage[]
}

export interface ContainerUsage {
  name: string
  cpu: number | null
  memory: number | null
}

// Limits of containers that have limits. Attached only to Pod rows in lists.
export interface ContainerLimits {
  name: string
  cpuLimit: number | null
  memoryLimit: number | null
}

// The basis for sorting the list's CPU and Memory columns: usage, share of limits, share of
// requests.
export type UsageBasis = "usage" | "limits" | "requests"

// Pod usage for the list. When unreadable, pods is empty and the reason is in usageError. retryable
// says whether it may be re-read automatically. false for failures that will not recover (4xx
// except 408 and 429).
export interface PodUsageList {
  pods: PodUsage[]
  usageError: string | null
  retryable: boolean
}

// Columns the UI adds to the Pod list.
export const CPU_COLUMN = "CPU"
export const MEMORY_COLUMN = "Memory"

// The key for looking up usage.
export function podKey(namespace: string | null, name: string): string {
  return `${namespace ?? ""}/${name}`
}

export type GaugeLevel = "normal" | "warning" | "critical"

// A bar indicator. 100% of the width is limits. Without limits, twice requests.
export interface Gauge {
  // Fill width (0 to 1).
  fill: number
  // Position of the requests line (0 to 1). null without requests.
  mark: number | null
  // No limits, so drawn with the right end open.
  open: boolean
  // Did not fit the width (no limits, over twice requests).
  over: boolean
  // How close to limits. Always normal without limits.
  level: GaugeLevel
}

const WARNING_AT = 0.8
const CRITICAL_AT = 0.95

const levelOf = (ratio: number): GaugeLevel =>
  ratio >= CRITICAL_AT ? "critical" : ratio >= WARNING_AT ? "warning" : "normal"
// The bar width without limits is this multiple of requests. The line is drawn at the requests
// position.
const OPEN_SCALE = 2

// Requests and limits of 0 or less are treated like unspecified.
const specified = (value: number | null): number | null =>
  value !== null && value > 0 ? value : null

// Decides the indicator from usage, requests and limits. null with neither requests nor limits,
// since there is nothing to compare.
export function gaugeOf(
  usage: number,
  requestValue: number | null,
  limitValue: number | null,
): Gauge | null {
  const request = specified(requestValue)
  const limit = specified(limitValue)
  if (limit !== null) {
    const ratio = usage / limit
    return {
      fill: Math.min(ratio, 1),
      mark: request === null ? null : Math.min(request / limit, 1),
      open: false,
      over: false,
      level: levelOf(ratio),
    }
  }
  if (request !== null) {
    // The line is in the middle, so exceeding requests is visible at a glance.
    const ratio = usage / (request * OPEN_SCALE)
    return {
      fill: Math.min(ratio, 1),
      mark: 1 / OPEN_SCALE,
      open: true,
      over: ratio > 1,
      level: "normal",
    }
  }
  return null
}

// Written in millicores, like kubectl top.
export function formatCpu(millicores: number): string {
  return `${Math.round(millicores)}m`
}

const MEBIBYTE = 1024 * 1024

export function formatMemory(bytes: number): string {
  // Below 1Mi, write in Ki so the value does not vanish as 0Mi.
  if (bytes > 0 && bytes < MEBIBYTE) {
    // Even below 512 bytes, do not write 0Ki.
    const kibibytes = Math.max(1, Math.round(bytes / 1024))
    if (kibibytes < 1024) return `${kibibytes}Ki`
  }
  const mebibytes = bytes / MEBIBYTE
  // Switch on the rounded value. Do not write 1023.6Mi as 1024Mi.
  return Math.round(mebibytes) < 1024
    ? `${Math.round(mebibytes)}Mi`
    : `${(mebibytes / 1024).toFixed(1)}Gi`
}

// The contents of one list cell.
export interface UsageCell {
  // Usage (310m, 440Mi).
  text: string
  gauge: Gauge | null
  // Usage, requests and limits values. Used for screen reader announcement.
  detail: string
  // The value used for sorting.
  value: number
  // Whether requests and limits are known. false for rows the list did not bring.
  known: boolean
  // Requests and limits (250m, 512Mi). null if unspecified or unknown.
  request: string | null
  limit: string | null
  // Usage share against limits and requests (62% of limits · 124% of requests). null if nothing to
  // compare.
  share: string | null
  // The value of the container with the highest share of limits. null if no usage is known for any
  // container with limits.
  limitRatio: number | null
  // Share of Pod usage against requests (total of containers that specify them). null if requests
  // are unknown.
  requestRatio: number | null
  // The container that decided the bar color and its share (app 98%). null if the same level as the
  // total.
  closest: string | null
}

// CPU and memory cells on list Pod rows. Usage is the Pod total.
export interface RowUsage {
  cpu: UsageCell
  memory: UsageCell
}

export function usageCell(
  usage: number,
  request: number | null,
  limit: number | null,
  format: (value: number) => string,
  // Whether requests and limits are known. For rows the list did not bring, do not write "none".
  known = true,
): UsageCell {
  const requested = known ? specified(request) : null
  const limited = known ? specified(limit) : null
  const shares = [
    ...(limited === null
      ? []
      : [`${Math.round((usage / limited) * 100)}% of limits`]),
    ...(requested === null
      ? []
      : [`${Math.round((usage / requested) * 100)}% of requests`]),
  ]
  return {
    text: format(usage),
    gauge: gaugeOf(usage, request, limit),
    detail: [
      `Usage ${format(usage)}`,
      ...(known
        ? [
            requested === null
              ? "No requests"
              : `Requests ${format(requested)}`,
            limited === null ? "No limits" : `Limits ${format(limited)}`,
          ]
        : []),
    ].join(" · "),
    value: usage,
    known,
    request: requested === null ? null : format(requested),
    limit: limited === null ? null : format(limited),
    share: shares.length > 0 ? shares.join(" · ") : null,
    limitRatio: limited === null ? null : usage / limited,
    requestRatio: requested === null ? null : usage / requested,
    closest: null,
  }
}

// The container nearest limits. Exceeding limits takes effect per container, so the Pod total does
// not show it.
function closestToLimit(
  usage: readonly ContainerUsage[],
  limits: readonly ContainerLimits[],
  resource: "cpu" | "memory",
): { name: string; ratio: number } | null {
  let closest: { name: string; ratio: number } | null = null
  for (const entry of limits) {
    const limit = specified(
      resource === "cpu" ? entry.cpuLimit : entry.memoryLimit,
    )
    const used = usage.find(({ name }) => name === entry.name)?.[resource]
    if (limit === null || used === null || used === undefined) continue
    const ratio = used / limit
    if (!closest || ratio > closest.ratio) closest = { name: entry.name, ratio }
  }
  return closest
}

// Requests, limits and usage of one Pod or its containers. Usage is null when unreadable and for
// unmeasured containers (not running and so on).
export interface CpuMemoryUsage extends PodResources {
  cpu: number | null
  memory: number | null
}

// Requests, limits and usage of one container (including sidecars). One row of Resources in the
// detail pane.
export interface ContainerCpuMemoryUsage extends CpuMemoryUsage {
  name: string
  // An init container with restartPolicy: Always (native sidecar).
  sidecar: boolean
}

// Requests, limits and usage of one Pod. After containers come init containers with restartPolicy:
// Always (native sidecars). Ordinary init containers finish first, so as in lists they are not
// included.
export interface PodCpuMemoryUsage {
  containers: ContainerCpuMemoryUsage[]
  // The Pod total. limits is held only when all containers specify it.
  total: CpuMemoryUsage
  // Why usage could not be read. null if read.
  usageError: string | null
  // Whether usage may be re-read automatically. false for failures that will not recover (4xx
  // except 408 and 429).
  retryable: boolean
}

// One row shown in detail. requests and limits are null if unspecified.
export interface ResourceLine {
  // A container name or POD_TOTAL.
  name: string
  // A native sidecar row. The total row is false.
  sidecar: boolean
  cpu: UsageCell | null
  cpuRequest: string | null
  cpuLimit: string | null
  memory: UsageCell | null
  memoryRequest: string | null
  memoryLimit: string | null
}

// The Pod total row name. Container names cannot contain spaces, so no clash.
export const POD_TOTAL = "Pod total"

// 0 or less is treated like unspecified, matching the usage cell detail wording.
const formatted = (value: number | null, format: (value: number) => string) => {
  const given = specified(value)
  return given === null ? null : format(given)
}

// Rows per container. With two or more containers, a Pod total row is added last.
export function resourceLines(usage: PodCpuMemoryUsage): ResourceLine[] {
  const line = (
    name: string,
    sidecar: boolean,
    entry: CpuMemoryUsage,
  ): ResourceLine => ({
    name,
    sidecar,
    cpu:
      entry.cpu === null
        ? null
        : usageCell(entry.cpu, entry.cpuRequest, entry.cpuLimit, formatCpu),
    cpuRequest: formatted(entry.cpuRequest, formatCpu),
    cpuLimit: formatted(entry.cpuLimit, formatCpu),
    memory:
      entry.memory === null
        ? null
        : usageCell(
            entry.memory,
            entry.memoryRequest,
            entry.memoryLimit,
            formatMemory,
          ),
    memoryRequest: formatted(entry.memoryRequest, formatMemory),
    memoryLimit: formatted(entry.memoryLimit, formatMemory),
  })
  const lines = usage.containers.map((container) =>
    line(container.name, container.sidecar, container),
  )
  return usage.containers.length > 1
    ? [...lines, line(POD_TOTAL, false, usage.total)]
    : lines
}

// CPU and memory cells for one Pod row. resources is the requests and limits the list brought.
export function rowUsage(
  usage: PodUsage,
  resources: PodResources | undefined,
  limits: readonly ContainerLimits[] = [],
): RowUsage {
  const cpu = usageCell(
    usage.cpu,
    resources?.cpuRequest ?? null,
    resources?.cpuLimit ?? null,
    formatCpu,
    resources !== undefined,
  )
  const memory = usageCell(
    usage.memory,
    resources?.memoryRequest ?? null,
    resources?.memoryLimit ?? null,
    formatMemory,
    resources !== undefined,
  )
  const nearest = (resource: "cpu" | "memory") =>
    closestToLimit(usage.containers ?? [], limits, resource)
  cpu.limitRatio = nearest("cpu")?.ratio ?? null
  const found = nearest("memory")
  memory.limitRatio = found?.ratio ?? null
  if (!found) return { cpu, memory }
  // Even with containers lacking total limits, if there is a nearby one, signal it with the bar
  // color.
  const level = levelOf(found.ratio)
  if (level === (memory.gauge?.level ?? "normal")) return { cpu, memory }
  const closest = `${found.name} ${Math.round(found.ratio * 100)}%`
  return {
    cpu,
    memory: {
      ...memory,
      gauge: memory.gauge && { ...memory.gauge, level },
      closest,
      detail: `${memory.detail} · ${found.name} at ${Math.round(found.ratio * 100)}% of its limit`,
    },
  }
}
