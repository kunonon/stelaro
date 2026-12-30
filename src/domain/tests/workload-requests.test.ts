import { describe, expect, it } from "vitest"
import type { ResourceRow, ResourceTable } from "@/domain/resource"
import {
  rangeText,
  sortedTotals,
  workloadRequests,
} from "@/domain/workload-requests"

const row = (name: string, object: object, key = name): ResourceRow => ({
  key,
  name,
  namespace: "a",
  cells: [name],
  object,
})
const table = (rows: ResourceRow[]): ResourceTable => ({
  columns: ["Name"],
  rows,
  truncated: false,
})
const owner = (uid: string) => ({
  ownerReferences: [{ uid, controller: true }],
})
const pod = (
  name: string,
  uid: string,
  cpu: string | null,
  phase = "Running",
) =>
  row(name, {
    metadata: owner(uid),
    spec: {
      containers: [
        {
          name: "app",
          resources: cpu ? { requests: { cpu }, limits: { cpu: "1" } } : {},
        },
      ],
    },
    status: { phase },
  })
const usage = (name: string, cpu: string, timestamp: string) =>
  row(name, { timestamp, containers: [{ name: "app", usage: { cpu } }] })

const deployment = row("web", {}, "d1")
const sets = table([row("web-1", { metadata: { uid: "rs1", ...owner("d1") } })])

describe("workload requests and usage", () => {
  const pods = table([
    pod("p1", "rs1", "500m"),
    pod("p2", "rs1", "100m"),
    pod("p3", "rs1", "500m", "Pending"),
    pod("done", "rs1", "500m", "Succeeded"),
    pod("other", "else", "500m"),
  ])
  const measured = table([
    usage("p1", "100m", "2026-01-01T00:00:10Z"),
    usage("p2", "900m", "2026-01-01T00:00:05Z"),
    usage("p3", "1m", "2026-01-01T00:00:00Z"),
  ])

  it("traces ReplicaSets, counting as surplus only positive differences of running, measured Pods", () => {
    const { rows, measuredAt } = workloadRequests({
      workloads: [deployment],
      pods,
      replicaSets: sets,
      usage: measured,
      resource: "cpu",
    })
    expect(rows).toHaveLength(1)
    expect(rows[0]).toMatchObject({
      container: "app",
      pods: 3,
      measured: 2,
      requests: { min: 100, max: 500, some: false },
      maxUsage: 900,
      maxShare: 0.9,
      unused: 400,
    })
    expect(rangeText("cpu", rows[0].requests)).toBe("100m–500m")
    // The oldest time of the measurements used. Pending treated as unmeasured is excluded.
    expect(measuredAt).toBe(Date.parse("2026-01-01T00:00:05Z"))
  })

  it("adds Pods without requests, and shows no surplus without usage", () => {
    const { rows } = workloadRequests({
      workloads: [deployment],
      pods: table([pod("p1", "rs1", "1"), pod("p2", "rs1", null)]),
      replicaSets: sets,
      usage: null,
      resource: "cpu",
    })
    expect(rows[0].unused).toBeNull()
    expect(rows[0].measured).toBe(0)
    expect(rangeText("cpu", rows[0].requests)).toBe("1 (some unset)")
  })

  it("a workload without Pods is 0, and unreadable namespaces are not counted", () => {
    const base = {
      workloads: [deployment],
      pods: table([]),
      replicaSets: sets,
      usage: null,
      resource: "cpu" as const,
    }
    expect(workloadRequests(base).rows[0].pods).toBe(0)
    expect(
      workloadRequests({ ...base, unread: new Set(["a"]) }).rows[0].pods,
    ).toBeNull()
    // In a list cut off at the limit, not finding does not mean 0.
    for (const cut of [
      { pods: { ...base.pods, truncated: true } },
      { replicaSets: { ...sets, truncated: true } },
    ])
      expect(workloadRequests({ ...base, ...cut }).rows[0].pods).toBeNull()
  })

  it("sorts by surplus, closeness to limits, and requests when there is no usage", () => {
    const totals = (key: string, unused: number, share: number, max: number) =>
      ({
        key,
        unused,
        maxShare: share,
        requests: { min: max, max, some: false },
      }) as never
    const rows = [totals("a", 1, 0.9, 1), totals("b", 2, 0.1, 3)]
    const keys = (sort: "unused" | "limits", has: boolean) =>
      sortedTotals(rows, sort, has).map(({ key }) => key)
    expect(keys("unused", true)).toEqual(["b", "a"])
    expect(keys("limits", true)).toEqual(["a", "b"])
    expect(keys("limits", false)).toEqual(["b", "a"])
  })
})
