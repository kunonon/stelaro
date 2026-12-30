import { expect, it } from "vitest"
import {
  containersWithoutRequest,
  formatAmount,
  holdsResources,
  resourceWord,
  scheduledRequests,
} from "@/domain/pod-requests"

const MI = 1024 ** 2
const box = (cpu?: string, memory?: string, extra: object = {}) => ({
  resources: {
    requests: { ...(cpu && { cpu }), ...(memory && { memory }) },
  },
  ...extra,
})
const sidecar = { restartPolicy: "Always" }
const requests = (spec: object) =>
  Object.fromEntries(scheduledRequests({ spec }))

it("takes the larger of the container sum and the largest init container", () => {
  expect(
    requests({
      containers: [box("100m", "64Mi"), box("200m", "64Mi")],
      initContainers: [box("250m", "512Mi"), box("50m", "32Mi")],
    }),
  ).toEqual({ cpu: 300, memory: 512 * MI })
})

it("adds sidecars to the sum and also stacks them on init containers running later", () => {
  // A sidecar started earlier (100m) and the next init (500m) run at the same time.
  expect(
    requests({
      containers: [box("200m")],
      initContainers: [box("100m", undefined, sidecar), box("500m")],
    }),
  ).toEqual({ cpu: 600 })
  // A sidecar that starts after an init does not overlap with that init.
  expect(
    requests({
      containers: [box("200m")],
      initContainers: [box("500m"), box("100m", undefined, sidecar)],
    }),
  ).toEqual({ cpu: 500 })
})

it("Pod-level settings replace only the written resources including the init maximum, then add overhead", () => {
  expect(
    requests({
      containers: [box("200m", "64Mi")],
      initContainers: [box("4")],
      resources: { requests: { cpu: "1", "example.com/gpu": "8" } },
      overhead: { cpu: "50m", memory: "16Mi" },
    }),
  ).toEqual({ cpu: 1050, memory: 80 * MI })
})

it("finished Pods reserve no resources", () => {
  const phases = ["Running", "Pending", "Succeeded", "Failed"]
  expect(phases.map((phase) => holdsResources({ status: { phase } }))).toEqual([
    true,
    true,
    false,
    false,
  ])
})

it("counts containers without requests, not ordinary init ones, and 0 with Pod-level settings", () => {
  const spec = {
    containers: [box("100m"), box()],
    initContainers: [box(), box(undefined, "1Mi", sidecar)],
  }
  expect(containersWithoutRequest({ spec }, "cpu")).toBe(2)
  expect(containersWithoutRequest({ spec }, "memory")).toBe(2)
  const level = { ...spec, resources: { requests: { cpu: "1" } } }
  expect(containersWithoutRequest({ spec: level }, "cpu")).toBe(0)
  expect(containersWithoutRequest({ spec: level }, "memory")).toBe(2)
})

it("writes resource names in lowercase mid-sentence, leaving extended resources and hugepages as is", () => {
  expect(
    ["cpu", "memory", "pods", "ephemeral-storage", "hugepages-2Mi"].map(
      resourceWord,
    ),
  ).toEqual(["CPU", "memory", "pods", "ephemeral storage", "hugepages-2Mi"])
})

it("writes quantities in the unit per resource", () => {
  expect(formatAmount("cpu", 18000)).toBe("18")
  expect(formatAmount("cpu", 4250)).toBe("4.25")
  expect(formatAmount("cpu", 481)).toBe("481m")
  expect(formatAmount("cpu", 0)).toBe("0")
  expect(formatAmount("cpu", -500)).toBe("-500m")
  expect(formatAmount("memory", 640 * MI)).toBe("640Mi")
  expect(formatAmount("hugepages-2Mi", 4 * MI)).toBe("4Mi")
  expect(formatAmount("nvidia.com/gpu", 1200)).toBe("1,200")
})
