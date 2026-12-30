import { expect, it } from "vitest"
import { exporterOf, extendedAmounts, gpuGap, usesNvidia } from "@/domain/gpu"

it("counts only per-container extended resources as cards", () => {
  const amounts = extendedAmounts({
    spec: {
      containers: [
        {
          name: "train",
          resources: {
            requests: { cpu: "1", "nvidia.com/gpu": "2" },
            limits: { memory: "1Gi", "nvidia.com/gpu": "2" },
          },
        },
        { name: "log", resources: { limits: { "hugepages-2Mi": "2Mi" } } },
      ],
      initContainers: [
        { name: "warm", resources: { limits: { "example.com/nic": "1" } } },
      ],
    },
  })
  expect(amounts).toEqual([
    { container: "train", resource: "nvidia.com/gpu", amount: 2 },
    { container: "warm (init)", resource: "example.com/nic", amount: 1 },
  ])
  expect(usesNvidia(amounts)).toBe(true)
  expect(usesNvidia(amounts.slice(1))).toBe(false)
  expect(extendedAmounts(null)).toEqual([])
})

it("finds the running dcgm-exporter from labels", () => {
  const pod = (
    name: string,
    labels: object,
    phase = "Running",
    ports = {},
  ) => ({
    metadata: { namespace: "gpu", name, labels },
    spec: { containers: [{ ports: [ports] }] },
    status: { phase },
  })
  const label = { "app.kubernetes.io/name": "dcgm-exporter" }
  expect(
    exporterOf([pod("web", { app: "web" }), pod("old", label, "Failed")]),
  ).toBeNull()
  expect(exporterOf([pod("a", { app: "nvidia-dcgm-exporter" })])).toEqual({
    namespace: "gpu",
    name: "a",
    port: 9400,
  })
  expect(
    exporterOf([
      pod("b", label, "Running", { name: "metrics", containerPort: 9500 }),
    ])?.port,
  ).toBe(9500)
})

it("separates the reasons a value cannot be shown", () => {
  const gpus = [
    {
      gpu: "0",
      instance: "",
      model: "",
      container: "",
      utilization: 1,
      used: null,
      free: null,
    },
  ]
  expect(gpuGap({ found: false, mapped: false, gpus: [] })).toContain(
    "reports no GPU utilization",
  )
  expect(gpuGap({ found: true, mapped: false, gpus: [] })).toContain(
    "does not report which pod",
  )
  expect(gpuGap({ found: true, mapped: true, gpus: [] })).toContain(
    "no values for this pod",
  )
  expect(gpuGap({ found: true, mapped: true, gpus })).toBe("")
})
