import { act, renderHook, waitFor } from "@testing-library/react"
import { expect, it, vi } from "vitest"
import type { DetailContext } from "@/adapter/in/hooks/useDetailSections"
import { HISTORY_ID, useUsageHistory } from "@/adapter/in/hooks/useUsageHistory"
import { POD_KIND } from "@/domain/resource"
import type { ClusterApi, ReadOutcome } from "@/port/cluster-api"

const WORKLOAD_KIND = {
  ...POD_KIND,
  group: "apps",
  kind: "Deployment",
  plural: "deployments",
}

const service = (name: string, namespace = "monitoring") => ({
  object: { metadata: { name, namespace }, spec: { ports: [{ port: 9090 }] } },
})
const refuse = (code: number | null, error: string): ReadOutcome<never> => ({
  kind: "refused",
  code,
  error,
  retryable: false,
})
const usage: ReadOutcome<{ series: unknown }> = {
  kind: "read",
  readAt: 5,
  series: [{ metric: { container: "app" }, values: [[1, "0.5"]] }],
}
const EMPTY: ReadOutcome<{ series: unknown }> = {
  kind: "read",
  readAt: 5,
  series: [],
}

function show({
  list = async () => [service("prometheus")],
  range = async (_connection, _service, query) =>
    query.includes("kube_pod") ? EMPTY : usage,
  open = true,
  kind = POD_KIND,
}: {
  list?: (namespace?: string) => Promise<object[] | ReadOutcome<never>>
  range?: ClusterApi["prometheusRange"]
  open?: boolean
  kind?: typeof POD_KIND
} = {}) {
  const readObjects = vi.fn(
    async (_: string, _kind: unknown, options: { namespace?: string }) => {
      const found = await list(options.namespace)
      return Array.isArray(found)
        ? { kind: "read", readAt: 1, table: { rows: found, truncated: false } }
        : found
    },
  )
  const prometheusRange = vi.fn(range)
  const context = (opened: boolean) =>
    ({
      api: { readObjects, prometheusRange },
      connectionId: "c1",
      target: { kind, namespace: "shop", name: "web" },
      object: { metadata: { uid: "u1" } },
      live: true,
      reconnects: 0,
      refusals: new Map(),
      isOpen: (id: string) => id !== HISTORY_ID || opened,
      brief: (reason: string) => reason,
    }) as unknown as DetailContext
  const { result, rerender } = renderHook(useUsageHistory, {
    initialProps: context(open),
  })
  const value = () => {
    if (!result.current) throw new Error("a kind with no history")
    return result.current
  }
  return {
    result,
    value,
    readObjects,
    prometheusRange,
    openIt: () => rerender(context(true)),
  }
}

it("searches and reads only on open, and does not fill missing series with current values", async () => {
  const { value, readObjects, prometheusRange, openIt } = show({ open: false })
  expect(readObjects).not.toHaveBeenCalled()
  openIt()
  expect(value().looking).toBe(true)
  await waitFor(() => expect(value().shown).toBeTruthy())
  expect(prometheusRange).toHaveBeenCalledTimes(5)
  expect(value().shown).toMatchObject({
    name: "app",
    cpu: { usage: [{ at: 1000, value: 500 }], requests: [], limits: [] },
    missing: ["requests", "limits", "restarts"],
  })
  // When the period is changed, the previous period's chart is not shown until the new one arrives.
  act(() => value().onSpanChange("7d"))
  expect(value()).toMatchObject({ loading: true, shown: null })
  await waitFor(() => expect(value().shown).toBeTruthy())
  expect(prometheusRange.mock.calls[5][3].step).toBe(3600)
})

it("searches only the monitoring namespaces and its own when all namespaces cannot be read", async () => {
  const { value } = show({
    list: async (namespace) =>
      namespace === "monitoring"
        ? []
        : namespace === "shop"
          ? []
          : refuse(403, "forbidden"),
  })
  await waitFor(() => expect(value().searched).toEqual(["monitoring", "shop"]))
  expect(value().service).toBeUndefined()
  expect(value().error).toBe("")
})

it("stops sending the rest and shows the reason when services/proxy is rejected", async () => {
  const { value, prometheusRange } = show({
    range: async () => refuse(403, "services/proxy is forbidden"),
  })
  await waitFor(() => expect(value().error).toBe("services/proxy is forbidden"))
  expect(prometheusRange).toHaveBeenCalledTimes(1)
  // A retry sends again.
  act(() => value().refresh())
  await waitFor(() => expect(prometheusRange).toHaveBeenCalledTimes(2))
})

it("attaches the reason to what was read when only part could not be read", async () => {
  const { value } = show({
    range: async (_connection, _service, query) =>
      query.includes("limits") ? refuse(null, "timed out") : usage,
  })
  await waitFor(() => expect(value().shown).toBeTruthy())
  expect(value().failed).toEqual([{ part: "limits", error: "timed out" }])
  expect(value().shown?.missing).not.toContain("limits")
})

it("is not shown for anything other than Pod", () => {
  expect(show({ kind: WORKLOAD_KIND }).result.current).toBeNull()
})
