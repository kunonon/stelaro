import { act, renderHook, waitFor } from "@testing-library/react"
import { expect, it, vi } from "vitest"
import type { DetailContext } from "@/adapter/in/hooks/useDetailSections"
import { useGpuUsage } from "@/adapter/in/hooks/useGpuUsage"
import { POD_KIND } from "@/domain/resource"
import type { ClusterApi } from "@/port/cluster-api"

const pod = (resource?: string) => ({
  metadata: { uid: "u1" },
  spec: {
    nodeName: "n1",
    containers: [
      {
        name: "train",
        resources: resource ? { limits: { [resource]: "2" } } : {},
      },
    ],
  },
  status: { phase: "Running" },
})
const exporter = {
  object: {
    metadata: {
      namespace: "gpu",
      name: "dcgm",
      labels: { app: "dcgm-exporter" },
    },
    status: { phase: "Running" },
  },
}
const gpu = {
  gpu: "0",
  instance: "",
  model: "A100",
  container: "train",
  utilization: 80,
  used: 1,
  free: 3,
}

function show(object: unknown, rows: object[] | null = [exporter]) {
  const readObjects = vi.fn(async () =>
    rows
      ? { kind: "read", readAt: 1, table: { rows, truncated: false } }
      : { kind: "refused", code: 403, error: "forbidden", retryable: false },
  )
  const gpuUsage = vi.fn<ClusterApi["gpuUsage"]>(async () => ({
    kind: "read",
    readAt: 1,
    found: true,
    mapped: true,
    gpus: [gpu],
  }))
  const context = {
    api: { readObjects, gpuUsage },
    connectionId: "c1",
    target: { kind: POD_KIND, namespace: "ml", name: "train-0" },
    object,
    live: true,
    reconnects: 0,
    refusals: new Map(),
    isOpen: () => true,
    brief: (reason: string) => reason,
  } as unknown as DetailContext
  const { result } = renderHook(() => useGpuUsage(context))
  return { result, readObjects, gpuUsage }
}

it("shows nothing for a Pod without extended resources, and only the device count when not NVIDIA", () => {
  expect(show(pod()).result.current).toBeNull()
  const { result, readObjects } = show(pod("amd.com/gpu"))
  expect(result.current).toMatchObject({
    amounts: [{ resource: "amd.com/gpu", amount: 2 }],
    loading: false,
    gap: "",
  })
  expect(readObjects).not.toHaveBeenCalled()
})

it("looks for the exporter on the same Node only once and reads its values", async () => {
  const { result, readObjects, gpuUsage } = show(pod("nvidia.com/gpu"))
  expect(result.current?.loading).toBe(true)
  await waitFor(() => expect(result.current?.gpus).toEqual([gpu]))
  expect(readObjects.mock.calls[0]).toMatchObject([
    "c1",
    { kind: "Pod" },
    { fieldSelector: "spec.nodeName=n1" },
  ])
  expect(gpuUsage.mock.calls[0].slice(1)).toEqual([
    { namespace: "gpu", name: "dcgm", port: 9400 },
    { namespace: "ml", name: "train-0" },
  ])
  act(() => result.current?.refresh())
  await waitFor(() => expect(gpuUsage).toHaveBeenCalledTimes(2))
  expect(readObjects).toHaveBeenCalledTimes(1)
})

it("keeps the device count and adds the reason when there is no exporter, it cannot be found or it cannot be read", async () => {
  const none = show(pod("nvidia.com/gpu"), []).result
  await waitFor(() =>
    expect(none.current?.gap).toContain("no running dcgm-exporter"),
  )
  expect(none.current?.amounts).toHaveLength(1)
  const denied = show(pod("nvidia.com/gpu"), null).result
  await waitFor(() =>
    expect(denied.current?.gap).toBe(
      "could not look for dcgm-exporter: forbidden",
    ),
  )
})
