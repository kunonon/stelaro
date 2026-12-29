import { act, cleanup, renderHook } from "@testing-library/react"
import { afterEach, beforeEach, expect, it, vi } from "vitest"
import { usePolicyPreview } from "@/adapter/in/hooks/usePolicyPreview"
import type { ClusterMapData } from "@/domain/cluster-map"
import type { PreviewRequest } from "@/domain/policy-preview"
import { data, mapPod } from "@/domain/tests/cluster-map-data"

beforeEach(() => {
  vi.useFakeTimers()
})
afterEach(() => {
  cleanup()
  vi.useRealTimers()
})

const manifest = (app: string, namespace: string | undefined = "shop") => ({
  apiVersion: "networking.k8s.io/v1",
  kind: "NetworkPolicy",
  metadata: { name: "api", namespace },
  spec: { podSelector: { matchLabels: { app } } },
})
const MAP = data({
  namespaces: [{ kind: "Namespace", metadata: { name: "shop", uid: "n" } }],
  pods: [
    mapPod("shop", "api", { labels: { app: "api" } }),
    mapPod("shop", "web", { labels: { app: "web" } }),
  ],
})
const clock = () => "14:03:12"
const brief = (reason: string) =>
  reason === "exec plugin failed" ? "Sign in and reconnect." : reason

function setup(clusterMap: () => Promise<ClusterMapData> = async () => MAP) {
  const api = {
    clusterMap: vi.fn(clusterMap),
    readObjects: vi.fn(async (..._args: unknown[]) => ({
      kind: "read" as const,
      readAt: 1,
      table: {
        columns: [],
        truncated: false,
        rows: [
          {
            metadata: { labels: { app: "api" } },
            status: { phase: "Running" },
          },
          { metadata: { labels: { app: "api" } }, status: { phase: "Failed" } },
        ].map((object) => ({ object })),
      },
    })),
  }
  const hook = renderHook(
    ({ value, blocked = null }: { value: unknown; blocked?: string | null }) =>
      usePolicyPreview(
        api as never,
        "c1",
        {
          mode: "create",
          manifest: value,
          original: null,
          defaultNamespace: "shop",
        } satisfies PreviewRequest,
        { blocked, clock, brief },
      ),
    { initialProps: { value: manifest("api") } as never },
  )
  const run = () => act(() => hook.result.current.menu[0].select())
  const texts = () => hook.result.current.items?.map(({ text }) => text) ?? null
  return { api, run, texts, ...hook }
}
// Advances both the request responses and the computation scheduled afterwards.
const wait = async (ms = 0) => {
  await act(() => vi.advanceTimersByTimeAsync(ms))
  await act(() => vi.advanceTimersByTimeAsync(0))
}

it("reads nothing until clicked, and does not make having checked nothing a forecast", async () => {
  const { api, run, texts, result } = setup()
  await wait(60_000)
  expect(api.clusterMap).not.toHaveBeenCalled()
  expect(texts()).toBeNull()
  expect(result.current.menu[0]).toMatchObject({
    label: "Preview reachability",
    disabled: null,
  })

  run()
  // The start is announced by the Loading of the forecast row.
  expect(result.current.status).toBe("")
  expect(result.current.items?.[0].reading).toBe(true)
  expect(texts()).toEqual(["Reading the pods and policies of the cluster…"])
  expect(result.current.runs).toBe(1)
  expect(result.current.menu[0].disabled).toBe("Reading the cluster…")
  await wait()
  expect(texts()?.[0]).toBe("Selects 1 pod after creating")
  expect(texts()?.slice(-1)[0]).toBe(
    "Based on what was read at 14:03:12 across all namespaces.",
  )
  expect(result.current.status).toBe("Reachability preview is ready")
  // Does not re-read automatically.
  await wait(120_000)
  expect(api.clusterMap).toHaveBeenCalledTimes(1)
  expect(api.clusterMap.mock.calls).toEqual([["c1"]])
})

it("hides the previous result when the text is edited after reading, and recomputes from the same values 0.3 seconds later", async () => {
  const { api, run, texts, rerender } = setup()
  run()
  await wait()
  rerender({ value: manifest("apii") } as never)
  expect(texts()).toEqual(["Updating the reachability preview…"])
  await wait(200)
  expect(texts()).toEqual(["Updating the reachability preview…"])
  await wait(100)
  expect(texts()?.[0]).toBe("Selects no pods after creating")
  // Does not show the previous result while the text has errors either.
  rerender({ value: null, blocked: "Fix the errors" } as never)
  await wait(1_000)
  expect(texts()).toBeNull()
  expect(api.clusterMap).toHaveBeenCalledTimes(1)
})

it("gives a read failure as the reason and re-reads on another click, discarding results of the earlier click", async () => {
  const answers: ((data: ClusterMapData) => void)[] = []
  let fail = true
  const { api, run, texts, result, rerender } = setup(() =>
    fail
      ? Promise.reject("connection refused")
      : new Promise((resolve) => answers.push(resolve)),
  )
  run()
  await wait()
  expect(result.current.items).toMatchObject([
    { text: "Reachability is not available", details: ["connection refused"] },
  ])
  fail = false
  run()
  run()
  answers[1](MAP)
  await wait()
  expect(texts()?.[0]).toBe("Selects 1 pod after creating")
  answers[0]({ ...MAP, pods: [] })
  await wait()
  expect(texts()?.[0]).toBe("Selects 1 pod after creating")
  expect(api.clusterMap).toHaveBeenCalledTimes(3)
  // For text that is not a NetworkPolicy, shows neither the item nor the result.
  rerender({ value: { apiVersion: "v1", kind: "Pod" } } as never)
  expect(result.current.menu).toEqual([])
  expect(texts()).toBeNull()
})

it("reads only the Pods of the destination namespace and shows the selected count when all Pods cannot be read", async () => {
  const { api, run, texts, rerender } = setup(async () => ({
    ...MAP,
    pods: [],
    failed: [{ kind: "Pod", reason: "forbidden", partial: false }],
  }))
  rerender({ value: manifest("api", "") } as never)
  run()
  await wait()
  expect(api.readObjects.mock.calls).toEqual([
    [
      "c1",
      expect.objectContaining({ kind: "Pod" }),
      // Half-written selectors are left in neither requests nor the Operation Log.
      { namespace: "shop", fields: ["metadata/labels", "status/phase"] },
    ],
  ])
  expect(texts()?.slice(0, 2)).toEqual([
    "Selects 1 pod after creating",
    "Reachability is not available, because not all of these could be read: Pod.",
  ])
})

it("does not write that everything was read when no difference could be produced, announces it as unavailable, and shortens the reason", async () => {
  const { api, run, texts, result } = setup(async () => ({
    ...MAP,
    pods: [],
    failed: [{ kind: "Pod", reason: "exec plugin failed", partial: false }],
  }))
  api.readObjects.mockRejectedValue("exec plugin failed")
  run()
  await wait()
  expect(result.current.items).toMatchObject([
    {
      text: "Can't count the pods this policy selects",
      details: ["Sign in and reconnect."],
    },
    { details: ["Pod: Sign in and reconnect."] },
    { text: "Read at 14:03:12.", details: [] },
  ])
  expect(result.current.status).toBe("Reachability is not available")

  // The same when refusing because the save is known not to pass.
  const refused = setup()
  refused.rerender({ value: manifest("api", "gone") } as never)
  refused.run()
  await wait()
  expect(refused.texts()).toEqual([
    expect.stringContaining("Namespace gone was not found"),
    "Read at 14:03:12.",
  ])
  expect(refused.result.current.status).toBe("Reachability is not available")
  expect(texts()?.slice(-1)).toEqual(["Read at 14:03:12."])
})

it("discards the read values and result on save, and does not show those arriving later if reading is in progress", async () => {
  const { api, run, texts, result } = setup()
  run()
  await wait()
  expect(texts()).not.toBeNull()
  act(() => result.current.clear())
  expect(texts()).toBeNull()
  expect(result.current.status).toBe("")

  run()
  act(() => result.current.clear())
  await wait()
  expect(api.clusterMap).toHaveBeenCalledTimes(2)
  expect(texts()).toBeNull()
})
