import { expect, it } from "vitest"
import { evictionOrder } from "@/domain/eviction-order"

const GI = 1024 ** 3
const pod = (
  name: string,
  memory: string | null,
  usage: number | null,
  { priority = 0, annotations = {}, phase = "Running" } = {},
) => ({
  name,
  usage: usage === null ? null : usage * GI,
  object: {
    metadata: { annotations },
    spec: {
      priority,
      containers: [{ resources: { requests: memory ? { memory } : {} } }],
    },
    status: { phase },
  },
})
type Pod = ReturnType<typeof pod>
const order = (...pods: Pod[]) =>
  evictionOrder(
    pods,
    ({ object }) => object,
    ({ usage }) => usage,
  ).map(({ pod, note }) => `${pod.name}: ${note}`)

it("orders by exceeding requests, priority and excess amount, and writes the difference", () => {
  expect(
    order(
      pod("within", "4Gi", 3),
      pod("over-high", "1Gi", 9, { priority: 100 }),
      pod("over-small", "1Gi", 1.5),
      pod("over-large", "1Gi", 2.8),
      // Without requests, the whole used amount is excess.
      pod("no-request", null, 2),
    ),
  ).toEqual([
    "no-request: Over request by 2.0Gi",
    "over-large: Over request by 1.8Gi",
    "over-small: Over request by 512Mi",
    "over-high: Over request by 8.0Gi",
    "within: Within request",
  ])
})

it("puts Pods with unknown usage after those, and Pods that are not evicted and finished Pods last", () => {
  expect(
    order(
      pod("done", "1Gi", null, { phase: "Succeeded" }),
      pod("critical", "1Gi", 9, { priority: 2_000_000_000 }),
      pod("static", "1Gi", 9, {
        annotations: { "kubernetes.io/config.mirror": "abc" },
      }),
      pod("unread", "1Gi", null),
      pod("within", "1Gi", 1),
    ),
  ).toEqual([
    "within: Within request",
    "unread: Usage unknown",
    "static: Not evicted by the kubelet",
    "critical: Not evicted by the kubelet",
    "done: Finished",
  ])
})
