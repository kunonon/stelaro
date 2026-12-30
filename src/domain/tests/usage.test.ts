import { expect, it } from "vitest"
import {
  type CpuMemoryUsage,
  formatCpu,
  formatMemory,
  gaugeOf,
  POD_TOTAL,
  podKey,
  resourceLines,
  rowUsage,
} from "@/domain/usage"

it("with limits, the bar width is limits and a line marks requests", () => {
  expect(gaugeOf(250, 500, 1000)).toEqual({
    fill: 0.25,
    mark: 0.5,
    open: false,
    over: false,
    level: "normal",
  })
  // Without requests, no line is drawn.
  expect(gaugeOf(250, null, 1000)?.mark).toBeNull()
})

it("approaching limits, warning at 80% and critical at 95%", () => {
  expect(gaugeOf(799, null, 1000)?.level).toBe("normal")
  expect(gaugeOf(800, null, 1000)?.level).toBe("warning")
  expect(gaugeOf(950, null, 1000)?.level).toBe("critical")
  // Over limits, the bar stays at full width.
  expect(gaugeOf(1200, null, 1000)).toMatchObject({
    fill: 1,
    level: "critical",
  })
})

it("without limits, the width is twice requests with the right end open", () => {
  expect(gaugeOf(150, 100, null)).toEqual({
    fill: 0.75,
    mark: 0.5,
    open: true,
    over: false,
    level: "normal",
  })
  // If it does not fit in the width, mark it.
  expect(gaugeOf(300, 100, null)).toMatchObject({ fill: 1, over: true })
})

it("with neither requests nor limits, no bar", () => {
  expect(gaugeOf(150, null, null)).toBeNull()
  // 0 is treated like unspecified (no division by 0).
  expect(gaugeOf(150, 0, 0)).toBeNull()
})

it("even if requests exceed limits, the line stops at the right end", () => {
  expect(gaugeOf(100, 2000, 1000)?.mark).toBe(1)
})

it("limits of 0 count as none, making the width twice requests", () => {
  expect(gaugeOf(150, 100, 0)).toEqual({
    fill: 0.75,
    mark: 0.5,
    open: true,
    over: false,
    level: "normal",
  })
})

it("requests of 0 count as none, drawing no line", () => {
  expect(gaugeOf(250, 0, 1000)?.mark).toBeNull()
})

it("the usage lookup key joins namespace and name, empty if no namespace", () => {
  expect(podKey("default", "web")).toBe("default/web")
  expect(podKey(null, "web")).toBe("/web")
})

it("writes CPU in millicores and memory in Mi or Gi", () => {
  expect(formatCpu(12.4)).toBe("12m")
  expect(formatCpu(1500)).toBe("1500m")
  expect(formatMemory(440 * 1024 * 1024)).toBe("440Mi")
  expect(formatMemory(1536 * 1024 * 1024)).toBe("1.5Gi")
})

it("memory units switch on the rounded value", () => {
  const mebibyte = 1024 * 1024
  // Switches to Gi rather than writing 1024Mi.
  expect(formatMemory(1023.6 * mebibyte)).toBe("1.0Gi")
  expect(formatMemory(1023.4 * mebibyte)).toBe("1023Mi")
  // Below 1Mi, write Ki rather than 0Mi. 0 stays 0Mi.
  expect(formatMemory(200 * 1024)).toBe("200Ki")
  expect(formatMemory(1023.9 * 1024)).toBe("1Mi")
  expect(formatMemory(0)).toBe("0Mi")
  // Even below 512 bytes, do not write 0Ki.
  expect(formatMemory(100)).toBe("1Ki")
})

it("row cells hold usage and the requests and limits values", () => {
  const usage = { namespace: "default", name: "web", cpu: 250, memory: 0 }
  const cells = rowUsage(usage, {
    cpuRequest: 500,
    cpuLimit: 1000,
    memoryRequest: null,
    memoryLimit: null,
  })

  expect(cells.cpu).toMatchObject({
    text: "250m",
    detail: "Usage 250m · Requests 500m · Limits 1000m",
    value: 250,
  })
  expect(cells.cpu.gauge?.fill).toBe(0.25)
  expect(cells.memory).toMatchObject({
    text: "0Mi",
    gauge: null,
    detail: "Usage 0Mi · No requests · No limits",
  })
  // For rows where the list brought no requests and limits, show only usage, without saying "none".
  expect(rowUsage(usage, undefined).cpu).toMatchObject({
    text: "250m",
    gauge: null,
    detail: "Usage 250m",
  })
})

it("holds requests, limits and usage ratios against each for the chip chart", () => {
  const usage = { namespace: "default", name: "web", cpu: 310, memory: 0 }
  const cells = rowUsage(usage, {
    cpuRequest: 250,
    cpuLimit: 500,
    memoryRequest: null,
    memoryLimit: 512 * 1024 * 1024,
  })

  expect(cells.cpu).toMatchObject({
    known: true,
    request: "250m",
    limit: "500m",
    share: "62% of limits · 124% of requests",
  })
  // With only limits, only the share of limits.
  expect(cells.memory).toMatchObject({
    request: null,
    limit: "512Mi",
    share: "0% of limits",
  })
  // With neither requests nor limits, there is nothing to compare.
  expect(
    rowUsage(usage, {
      cpuRequest: 0,
      cpuLimit: null,
      memoryRequest: null,
      memoryLimit: null,
    }).cpu,
  ).toMatchObject({ known: true, request: null, limit: null, share: null })
  // Rows the list did not bring are unknown and hold no value.
  expect(rowUsage(usage, undefined).cpu).toMatchObject({
    known: false,
    request: null,
    limit: null,
    share: null,
  })
})

it("when requests and limits are 0, writes 'none' like the bar", () => {
  const usage = { namespace: "default", name: "web", cpu: 250, memory: 0 }
  const cells = rowUsage(usage, {
    cpuRequest: 0,
    cpuLimit: 0,
    memoryRequest: null,
    memoryLimit: null,
  })

  expect(cells.cpu).toMatchObject({
    gauge: null,
    detail: "Usage 250m · No requests · No limits",
  })
})

it("detail rows are per container, adding the Pod total last when there are two or more", () => {
  const mebibyte = 1024 * 1024
  const app: CpuMemoryUsage = {
    cpuRequest: 100,
    cpuLimit: 500,
    memoryRequest: null,
    memoryLimit: 128 * mebibyte,
    cpu: 250,
    memory: 64 * mebibyte,
  }
  const helper: CpuMemoryUsage = {
    cpuRequest: null,
    cpuLimit: null,
    memoryRequest: null,
    memoryLimit: null,
    cpu: null,
    memory: null,
  }
  const lines = resourceLines({
    containers: [
      { name: "app", sidecar: false, ...app },
      { name: "helper", sidecar: false, ...helper },
      { name: "proxy", sidecar: true, ...helper },
    ],
    total: { ...app, cpuLimit: null, memoryLimit: null },
    usageError: null,
    retryable: true,
  })

  expect(lines.map((line) => line.name)).toEqual([
    "app",
    "helper",
    "proxy",
    POD_TOTAL,
  ])
  // Carries the native sidecar mark to the row. The total row is false.
  expect(lines.map((line) => line.sidecar)).toEqual([false, false, true, false])
  expect(lines[0]).toMatchObject({
    cpuRequest: "100m",
    cpuLimit: "500m",
    memoryRequest: null,
    memoryLimit: "128Mi",
  })
  expect(lines[0].cpu?.text).toBe("250m")
  expect(lines[0].cpu?.gauge?.fill).toBe(0.5)
  // Unmeasured containers show no usage.
  expect(lines[1].cpu).toBeNull()
  expect(lines[1].memory).toBeNull()
  // Without total limits, the width is twice requests.
  expect(lines[3].cpu?.gauge?.open).toBe(true)

  // With one container, no total row is added.
  expect(
    resourceLines({
      containers: [{ name: "app", sidecar: false, ...app }],
      total: app,
      usageError: null,
      retryable: true,
    }).map((line) => line.name),
  ).toEqual(["app"])
})

it("if all usage is unreadable, cpu and memory are null while requests and limits are shown", () => {
  const unread: CpuMemoryUsage = {
    cpuRequest: 100,
    cpuLimit: 500,
    memoryRequest: 64 * 1024 * 1024,
    memoryLimit: null,
    cpu: null,
    memory: null,
  }
  const [line] = resourceLines({
    containers: [{ name: "app", sidecar: false, ...unread }],
    total: unread,
    usageError: "metrics unavailable",
    retryable: false,
  })

  expect(line).toMatchObject({
    cpu: null,
    memory: null,
    cpuRequest: "100m",
    cpuLimit: "500m",
    memoryRequest: "64Mi",
    memoryLimit: null,
  })
})

it("requests and limits of 0 are null in detail columns as unspecified", () => {
  const zero: CpuMemoryUsage = {
    cpuRequest: 0,
    cpuLimit: 0,
    memoryRequest: 0,
    memoryLimit: 0,
    cpu: 10,
    memory: 1024 * 1024,
  }
  const [line] = resourceLines({
    containers: [{ name: "app", sidecar: false, ...zero }],
    total: zero,
    usageError: null,
    retryable: true,
  })

  expect(line).toMatchObject({
    cpuRequest: null,
    cpuLimit: null,
    memoryRequest: null,
    memoryLimit: null,
  })
  expect(line.cpu?.detail).toBe("Usage 10m · No requests · No limits")
})

const MEBIBYTE = 1024 * 1024
const container = (name: string, used: number | null) => ({
  name,
  cpu: 0,
  memory: used === null ? null : used * MEBIBYTE,
})
const limitOf = (name: string, memory: number | null) => ({
  name,
  cpuLimit: null,
  memoryLimit: memory === null ? null : memory * MEBIBYTE,
})
// The Memory cell of a Pod with containers' usage and limits (Mi).
const memoryCell = (
  containers: [name: string, used: number | null, limit: number | null][],
) => {
  const sum = (values: (number | null)[]) =>
    values.reduce<number>((total, value) => total + (value ?? 0), 0) * MEBIBYTE
  return rowUsage(
    {
      namespace: "default",
      name: "web",
      cpu: 0,
      memory: sum(containers.map(([, used]) => used)),
      containers: containers.map(([name, used]) => container(name, used)),
    },
    {
      cpuRequest: null,
      cpuLimit: null,
      memoryRequest: 100 * MEBIBYTE,
      memoryLimit: containers.some(([, , limit]) => limit === null)
        ? null
        : sum(containers.map(([, , limit]) => limit)),
    },
    containers.map(([name, , limit]) => limitOf(name, limit)),
  ).memory
}

it("the Memory bar color follows the container nearest limits, naming it only when its level differs", () => {
  const skewed = memoryCell([
    ["proxy", 10, 900],
    ["app", 94, 100],
    ["agent", 10, 100],
  ])
  expect(skewed.gauge?.level).toBe("warning")
  expect(skewed.closest).toBe("app 94%")
  expect(skewed.limitRatio).toBeCloseTo(0.94)
  expect(skewed.detail).toContain("app at 94% of its limit")

  const same = memoryCell([
    ["proxy", 85, 100],
    ["app", 90, 100],
  ])
  expect(same.gauge?.level).toBe("warning")
  expect(same.closest).toBeNull()
  expect(same.limitRatio).toBeCloseTo(0.9)
})

it("containers without limits or usage are not chosen as nearest to limits", () => {
  const mixed = memoryCell([
    ["free", 500, null],
    ["unread", null, 100],
    ["app", 98, 100],
  ])
  expect(mixed.closest).toBe("app 98%")
  expect(mixed.gauge?.level).toBe("critical")
  // If undecidable, null rather than 0.
  expect(memoryCell([["unread", null, 100]]).limitRatio).toBeNull()
  expect(memoryCell([["free", 50, null]]).limitRatio).toBeNull()
  expect(memoryCell([["free", 50, null]]).requestRatio).toBe(0.5)
})
