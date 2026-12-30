import { describe, expect, it } from "vitest"
import { namespaceTotals, type TotalTables } from "@/domain/namespace-totals"
import type { ResourceTable } from "@/domain/resource"

const table = (
  objects: [namespace: string, object: object][],
  truncated = false,
): ResourceTable => ({
  columns: ["Name"],
  rows: objects.map(([namespace, object], at) => ({
    key: String(at),
    name: `n${at}`,
    namespace,
    cells: [`n${at}`],
    object,
  })),
  truncated,
})

const pod = (phase: string, requests?: Record<string, string>) => ({
  spec: { containers: [{ resources: requests ? { requests } : {} }] },
  status: { phase },
})

const written = (time: string, subresource?: string) => ({
  manager: "m",
  time,
  ...(subresource && { subresource }),
})

const EMPTY = table([])
const tables = (change: Partial<TotalTables> = {}): TotalTables => ({
  pods: EMPTY,
  usage: EMPTY,
  workloads: [EMPTY, EMPTY, EMPTY, EMPTY, EMPTY],
  pvcs: EMPTY,
  services: EMPTY,
  ...change,
})

describe("totals per namespace", () => {
  it("adds requests excluding finished Pods, and notes the number of containers that write none", () => {
    const totals = namespaceTotals(
      tables({
        pods: table([
          ["a", pod("Running", { cpu: "1", memory: "1Gi" })],
          ["a", pod("Pending", { cpu: "200m" })],
          ["a", pod("Running")],
          ["a", pod("Succeeded", { cpu: "5" })],
          ["b", pod("Running", { cpu: "1m" })],
        ]),
      }),
    )
    expect(totals("CPU requests", "a")).toEqual({
      text: "1.2 (1 unset)",
      value: 1200,
    })
    expect(totals("Memory requests", "a").text).toBe("1.0Gi (2 unset)")
    expect(totals("Running pods", "a").value).toBe(2)
    expect(totals("CPU requests", "none").text).toBe("0")
  })

  it("marks totals as partial when Pods are cut off by the limit, with Unknown for unread namespaces and counts", () => {
    const totals = namespaceTotals(
      tables({
        pods: table(
          [
            ["a", pod("Running", { cpu: "1" })],
            ["a", pod("x")],
          ],
          true,
        ),
      }),
    )
    expect(totals("CPU requests", "a").text).toBe("1+ (1 unset)")
    expect(totals("CPU requests", "b").text).toBe("Unknown")
    expect(totals("Running pods", "a")).toEqual({
      text: "Unknown",
      value: null,
    })
  })

  it("sums usage over containers, and does not show 0 when no Pod was measured", () => {
    const totals = namespaceTotals(
      tables({
        usage: table([
          [
            "a",
            {
              containers: [
                { usage: { cpu: "1500000n", memory: "10Mi" } },
                { usage: { cpu: "1500000n", memory: "10Mi" } },
              ],
            },
          ],
        ]),
      }),
    )
    expect(totals("CPU usage", "a").value).toBe(3)
    expect(totals("Memory usage", "a").text).toBe("20Mi")
    expect(totals("CPU usage", "b").text).toBe("—")
  })

  it("detects namespaces with only CronJobs, and does not count Jobs with owners", () => {
    const owned = { metadata: { ownerReferences: [{ uid: "c" }] } }
    const totals = namespaceTotals(
      tables({
        workloads: [
          EMPTY,
          EMPTY,
          EMPTY,
          table([
            ["a", {}],
            ["b", {}],
          ]),
          table([
            ["a", owned],
            ["b", {}],
          ]),
        ],
      }),
    )
    expect(totals("Workloads", "a").text).toBe("1 (CronJobs only)")
    expect(totals("Workloads", "b").text).toBe("2")
  })

  it("cut-off and unreadable kinds are Unknown", () => {
    const totals = namespaceTotals(
      tables({ workloads: null, pvcs: table([], true), services: null }),
    )
    for (const column of [
      "Workloads",
      "PVCs",
      "Load balancers",
      "Last change",
    ] as const)
      expect(totals(column, "a").text).toBe("Unknown")
  })

  it("counts PVCs with capacity (requested value if none) and LoadBalancer Services", () => {
    const totals = namespaceTotals(
      tables({
        pvcs: table([
          ["a", { status: { capacity: { storage: "100Gi" } } }],
          ["a", { spec: { resources: { requests: { storage: "20Gi" } } } }],
        ]),
        services: table([
          ["a", { spec: { type: "LoadBalancer" } }],
          ["a", { spec: { type: "ClusterIP" } }],
        ]),
      }),
    )
    expect(totals("PVCs", "a").text).toBe("2, 120.0Gi")
    expect(totals("Load balancers", "a").value).toBe(1)
  })

  it("the last change excludes status and scale writes, and counts creation", () => {
    const service = {
      metadata: {
        creationTimestamp: "2026-01-01T00:00:00Z",
        managedFields: [
          written("2026-02-01T00:00:00Z"),
          written("2026-03-01T00:00:00Z", "status"),
          written("2026-04-01T00:00:00Z", "scale"),
          { manager: "no-time" },
        ],
      },
    }
    const totals = namespaceTotals(
      tables({ services: table([["a", service]]) }),
    )
    expect(totals("Last change", "a").value).toBe(
      Date.parse("2026-02-01T00:00:00Z"),
    )
    expect(totals("Last change", "b").text).toBe("—")
  })
})
