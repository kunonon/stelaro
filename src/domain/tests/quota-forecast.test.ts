import { expect, it } from "vitest"
import { autoscalerOf } from "@/domain/autoscaler"
import { requestForecasts } from "@/domain/autoscaler-forecast"
import { limitViolations, withLimitDefaults } from "@/domain/limit-range"
import {
  autoscaledRequest,
  scheduledLimits,
  scheduledRequests,
} from "@/domain/pod-requests"
import { quotaForecasts } from "@/domain/quota-forecast"

type Sizes = { requests?: object; limits?: object }

const workload = (
  resources: Sizes,
  {
    replicas = 4,
    created = replicas,
    updated = created,
    kind = "Deployment",
    spec = {},
    pod = {},
  }: {
    replicas?: number
    created?: number
    updated?: number
    kind?: string
    spec?: object
    pod?: object
  } = {},
) => ({
  apiVersion: "apps/v1",
  kind,
  metadata: { name: "web", namespace: "shop", generation: 1 },
  spec: {
    replicas,
    template: {
      spec: { containers: [{ name: "app", resources }], ...pod },
    },
    ...spec,
  },
  status: {
    observedGeneration: 1,
    replicas: created,
    updatedReplicas: updated,
  },
})
const change = (before: unknown, after: unknown) => ({
  before,
  edited: after,
  after,
  checked: false,
})
const cpu = (requests: string, limits?: string): Sizes => ({
  requests: { cpu: requests },
  ...(limits && { limits: { cpu: limits } }),
})
const quota = (
  hard: Record<string, string>,
  used: Record<string, string>,
  spec: object = {},
) => ({ metadata: { name: "team" }, spec, status: { hard, used } })
const range = (item: object, name = "defaults") => ({
  metadata: { name },
  spec: { limits: [{ type: "Container", ...item }] },
})
const fits = (
  before: unknown,
  after: unknown,
  quotas: unknown[],
  ranges: unknown[] = [],
) =>
  quotaForecasts(change(before, after), { quotas, ranges }).map(
    ({ tone, text, details }) => [tone, text, details[0]],
  )

it("fills unwritten requests from the same container's limits, then the LimitRange defaults", () => {
  const filled = (container: object, ranges: unknown[] = []) =>
    withLimitDefaults({ containers: [container] }, ranges)
  const defaults = range({
    default: { cpu: "500m", memory: "1Gi" },
    defaultRequest: { cpu: "100m", memory: "64Mi" },
  })
  expect(
    filled({ resources: { limits: { cpu: "200m" } } }, [defaults]).spec
      .containers,
  ).toEqual([
    {
      resources: {
        requests: { cpu: "200m", memory: "64Mi" },
        limits: { cpu: "200m", memory: "1Gi" },
      },
    },
  ])
  // A conflict between default values makes the result undecidable only when that value is needed.
  const other = range({ defaultRequest: { cpu: "0.2" } }, "other")
  expect(filled({ name: "app" }, [defaults, other]).gaps).toEqual([
    {
      side: "requests",
      resource: "cpu",
      container: "app",
      reason: "LimitRanges defaults and other set different defaults for cpu",
    },
  ])
  expect(filled({ resources: cpu("1") }, [defaults, other]).gaps).toEqual([])
  expect(filled({}, [defaults, defaults]).gaps).toEqual([])
})

it("the requests an HPA divides by ignore the init container maximum and overhead; limit totals are counted like the scheduler does", () => {
  const pod = {
    spec: {
      containers: [
        { name: "app", resources: cpu("200m", "1") },
        { name: "log", resources: cpu("100m") },
      ],
      initContainers: [
        { name: "setup", resources: cpu("2", "3") },
        { name: "proxy", restartPolicy: "Always", resources: cpu("50m") },
      ],
      overhead: { cpu: "10m", memory: "8Mi" },
    },
  }
  expect(autoscaledRequest(pod, "cpu")).toBe(350)
  expect(autoscaledRequest(pod, "cpu", "app")).toBe(200)
  expect(autoscaledRequest(pod, "memory")).toEqual({ missing: "container app" })
  expect(autoscaledRequest(pod, "cpu", "gone")).toEqual({
    missing: "container gone",
  })
  expect(scheduledRequests(pod).get("cpu")).toBe(2010)
  expect([...scheduledLimits(pod)]).toEqual([["cpu", 3010]])
  // Pod-level requests are used when present.
  expect(
    autoscaledRequest(
      { spec: { ...pod.spec, resources: { requests: { cpu: "1" } } } },
      "cpu",
    ),
  ).toBe(1010)
})

it("compares the difference between the totals after and before the save with the quota remainder", () => {
  const near = quota(
    { "requests.cpu": "2", pods: "10" },
    { "requests.cpu": "1", pods: "4" },
  )
  // 4 replicas × 250m → 4 replicas × 400m is an increase of 600m.
  expect(fits(workload(cpu("250m")), workload(cpu("400m")), [near])).toEqual([
    ["note", "Fits quota team", "requests.cpu: needs 600m more, 1 left now"],
  ])
  expect(fits(workload(cpu("250m")), workload(cpu("600m")), [near])).toEqual([
    [
      "warning",
      "Not enough quota in team for 4 pods",
      "requests.cpu: needs 1.4 more, 1 left now",
    ],
  ])
  // A change to the replica count only.
  expect(
    fits(workload(cpu("250m")), workload(cpu("250m"), { replicas: 11 }), [
      near,
    ])[0],
  ).toEqual([
    "warning",
    "Not enough quota in team for 11 pods",
    "requests.cpu: needs 1.75 more, 1 left now",
  ])
  // A save that reduces usage fits even if the limit is already exceeded. When only the replica
  // count goes down, the quota is not mentioned.
  const over = quota({ "requests.cpu": "500m" }, { "requests.cpu": "1" })
  expect(fits(workload(cpu("250m")), workload(cpu("100m")), [over])[0]).toEqual(
    ["note", "Fits quota team", "requests.cpu: frees 600m, 0 left now"],
  )
  expect(
    fits(workload(cpu("250m")), workload(cpu("250m"), { replicas: 1 }), [over]),
  ).toEqual([])
  // Pods that could not be created because the quota rejected them are not part of the current
  // usage.
  expect(
    fits(
      workload(cpu("250m"), { created: 2 }),
      workload(cpu("200m"), { created: 2 }),
      [quota({ "requests.cpu": "600m" }, { "requests.cpu": "500m" })],
    )[0],
  ).toEqual([
    "warning",
    "Not enough quota in team for 4 pods",
    "requests.cpu: needs 300m more, 100m left now",
  ])
})

it("shows nothing for changes other than requests, limits and replicas, without a quota, or when scopes do not match", () => {
  const full = quota({ pods: "1" }, { pods: "1" })
  const before = workload(cpu("1"))
  expect(
    fits(before, workload(cpu("1"), { spec: { minReadySeconds: 5 } }), [full]),
  ).toEqual([])
  expect(fits(before, workload(cpu("2")), [])).toEqual([])
  expect(
    fits(before, workload(cpu("2")), [
      quota({ pods: "1" }, { pods: "1" }, { scopes: ["BestEffort"] }),
    ]),
  ).toEqual([])
  const daemon = { kind: "DaemonSet" }
  expect(
    fits(workload(cpu("1"), daemon), workload(cpu("2"), daemon), [full]),
  ).toEqual([])
})

it("gives the reason, without saying it fits or not, when it cannot decide", () => {
  const some = quota({ pods: "9" }, { pods: "4" })
  const reason = (
    before: unknown,
    after: unknown,
    quotas = [some] as unknown[],
    ranges: unknown[] = [],
  ) => fits(before, after, quotas, ranges).map(([tone, text]) => [tone, text])
  const cannot = (text: string) => [
    ["note", `Can't estimate whether the pods fit the quota. ${text}`],
  ]
  const from = workload(cpu("1"))
  const memory = [
    range({ defaultRequest: { memory: "1Gi" } }, "a"),
    range({ defaultRequest: { memory: "2Gi" } }, "b"),
  ]
  expect(
    reason(workload(cpu("1"), { updated: 2 }), workload(cpu("2"))),
  ).toEqual(
    cannot(
      "The last update has not finished, so pods of two versions are running.",
    ),
  )
  expect(
    reason(from, workload(cpu("2")), [{ metadata: { name: "new" } }]),
  ).toEqual(cannot("Usage of quota new is not calculated yet."))
  expect(
    reason(from, workload(cpu("2")), [
      quota({ pods: "9" }, {}, { scopes: ["PriorityClass"] }),
    ]),
  ).toEqual(
    cannot(
      "Quota team counts pods by scope, and the pod template does not decide whether it applies.",
    ),
  )
  expect(
    reason(
      from,
      workload(cpu("2")),
      [quota({ "requests.memory": "9Gi" }, {})],
      memory,
    ),
  ).toEqual(cannot("LimitRanges a and b set different defaults for memory."))
  // Conflicts on resources the quota does not count do not affect the estimate. Also does not miss
  // values outside the range for resources that are determined.
  expect(reason(from, workload(cpu("2")), [some], memory)).toEqual([
    ["note", "Fits quota team"],
  ])
  expect(
    reason(
      from,
      workload(cpu("2")),
      [some],
      [...memory, range({ max: { cpu: "1" } })],
    ),
  ).toEqual([["warning", "New pods will be rejected"]])
  // Changing the replica count and size together while paused mixes Pods of two sizes.
  const paused = { spec: { paused: true } }
  expect(
    reason(
      workload(cpu("1"), paused),
      workload(cpu("2"), { ...paused, replicas: 5 }),
    ),
  ).toEqual(
    cannot(
      "Replicas and requests change at different times, because the Deployment is paused.",
    ),
  )
})

it("says the estimate is for after replacement when settings do not replace Pods right away", () => {
  const room = quota({ "requests.cpu": "6" }, { "requests.cpu": "4" })
  const waits: [object, string][] = [
    [{ spec: { paused: true } }, "the Deployment is paused"],
    [
      { kind: "StatefulSet", spec: { updateStrategy: { type: "OnDelete" } } },
      "the update strategy is OnDelete",
    ],
    [
      {
        kind: "StatefulSet",
        spec: { updateStrategy: { rollingUpdate: { partition: 2 } } },
      },
      "the update strategy has a partition",
    ],
  ]
  for (const [options, why] of waits) {
    const [found, ...rest] = quotaForecasts(
      change(workload(cpu("1"), options), workload(cpu("2"), options)),
      { quotas: [room], ranges: [] },
    )
    expect(rest).toEqual([])
    expect(found.text).toBe(
      "Not enough quota in team for 4 pods once the pods are replaced",
    )
    expect(found.details).toContain(
      `Applies when the pods are replaced: ${why}.`,
    )
  }
})

it("says the update can stall, even if it fits, without room for the surge Pods", () => {
  const tight = quota({ pods: "4" }, { pods: "4" })
  const strategy = (maxUnavailable: number) => ({
    spec: {
      strategy: { rollingUpdate: { maxUnavailable, maxSurge: 2 } },
    },
  })
  const texts = (maxUnavailable: number, quotas: unknown[]) =>
    fits(
      workload(cpu("1"), strategy(maxUnavailable)),
      workload(cpu("2"), strategy(maxUnavailable)),
      quotas,
    ).map(([tone, text]) => [tone, text])
  expect(texts(1, [tight])[1]).toEqual([
    "effect",
    "The rollout may pause until old pods are removed: quota team has room for 0 extra pods at first",
  ])
  expect(texts(0, [tight])[1]).toEqual([
    "warning",
    "The rollout may not start: quota team has no room for an extra pod",
  ])
  expect(texts(0, [quota({ pods: "6" }, { pods: "4" })])).toHaveLength(1)
})

it("on a quota already over the limit, says it is short if the total after saving still exceeds the limit", () => {
  const over = quota({ "requests.cpu": "10" }, { "requests.cpu": "12" })
  const from = workload(cpu("3"))
  // A change to limits only still recreates the Pods.
  const memory = workload({
    requests: { cpu: "3" },
    limits: { memory: "1Gi" },
  })
  expect(fits(from, memory, [over])).toEqual([
    [
      "warning",
      "Not enough quota in team for 4 pods",
      "requests.cpu: already over the limit by 2, and still over by 2 after this change",
    ],
  ])
  expect(fits(from, workload(cpu("2900m")), [over])).toEqual([
    [
      "warning",
      "Not enough quota in team for 4 pods",
      "requests.cpu: already over the limit by 2, and still over by 1.6 after this change",
    ],
  ])
  // Even if it fits in the end, how the rollout proceeds depends on whether a new Pod fits after
  // deleting the one Pod that may be stopped.
  const rollout = (used: string) =>
    fits(from, workload(cpu("2")), [
      quota({ "requests.cpu": "10" }, { "requests.cpu": used }),
    ]).map(([tone, text]) => [tone, text])
  expect(rollout("11")).toEqual([
    ["note", "Fits quota team"],
    [
      "effect",
      "The rollout may pause until old pods are removed: quota team has room for 0 extra pods at first",
    ],
  ])
  expect(rollout("12")).toEqual([
    ["note", "Fits quota team"],
    [
      "warning",
      "The rollout may stop: quota team has no room for a new pod even after 1 old pod is removed",
    ],
  ])
})

it("says new Pods are rejected for values the quota requires but are missing or outside the LimitRange", () => {
  const compute = quota({ "limits.memory": "8Gi", "requests.cpu": "9" }, {})
  const from = workload(cpu("1"))
  expect(fits(from, workload(cpu("2")), [compute])).toEqual([
    [
      "warning",
      "New pods will be rejected",
      "Quota team requires limits.memory, which is not set in container app",
    ],
  ])
  // Not rejected if the LimitRange defaults fill the values.
  expect(
    fits(
      from,
      workload(cpu("2")),
      [compute],
      [range({ default: { memory: "1Gi" } })],
    )[0][1],
  ).toBe("Fits quota team")
  // Values outside the range are rejected even without a quota.
  expect(
    fits(from, workload(cpu("3")), [], [range({ max: { cpu: "2" } })]),
  ).toEqual([
    [
      "warning",
      "New pods will be rejected",
      "max cpu of LimitRange defaults is 2, and container app has no cpu limit",
    ],
  ])
})

it("checks the LimitRange min, max, ratio and Pod totals", () => {
  const violations = (resources: Sizes, item: object) =>
    limitViolations(
      withLimitDefaults({ containers: [{ name: "app", resources }] }, []),
      [range(item)],
    )
  expect(violations(cpu("50m", "1"), { min: { cpu: "100m" } })).toEqual([
    "min cpu of LimitRange defaults is 100m, and the cpu request of container app is 50m",
  ])
  expect(violations(cpu("1", "3"), { max: { cpu: "2" } })).toEqual([
    "max cpu of LimitRange defaults is 2, and the cpu limit of container app is 3",
  ])
  expect(
    violations(cpu("100m", "1"), { maxLimitRequestRatio: { cpu: "4" } }),
  ).toEqual([
    "LimitRange defaults allows a cpu limit of at most 4 times the request for container app",
  ])
  expect(
    violations(cpu("1", "2"), { type: "Pod", max: { cpu: "1500m" } }),
  ).toEqual([
    "max cpu of LimitRange defaults is 1.5, and the cpu limit of the pod is 2",
  ])
  expect(
    violations(cpu("1", "2"), {
      min: { cpu: "1" },
      max: { cpu: "2" },
      maxLimitRequestRatio: { cpu: "2" },
    }),
  ).toEqual([])
})

const hpa = ({
  metric = { type: "Resource", resource: { name: "cpu" } } as object,
  target = 60,
  current = { averageUtilization: 40, averageValue: "80m" } as object | null,
  replicas = 4,
  min = 1,
  max = 10,
  more = [] as object[],
} = {}) => {
  const [type, source] = Object.entries(metric).reduce(
    ([type, source], [key, value]) =>
      key === "type" ? [String(value), source] : [type, { key, value }],
    ["", { key: "", value: {} as object }],
  )
  return autoscalerOf({
    metadata: { name: "web" },
    spec: {
      minReplicas: min,
      maxReplicas: max,
      scaleTargetRef: {
        apiVersion: "apps/v1",
        kind: "Deployment",
        name: "web",
      },
      metrics: [
        {
          type,
          [source.key]: {
            ...source.value,
            target: { type: "Utilization", averageUtilization: target },
          },
        },
        ...more,
      ],
    },
    status: {
      currentReplicas: replicas,
      currentMetrics: current
        ? [{ type, [source.key]: { ...source.value, current } }]
        : [{ type: "" }],
    },
  })
}
const reacts = (
  before: unknown,
  after: unknown,
  autoscaler = hpa(),
  ranges: { items: unknown[] | null; error: string } = { items: [], error: "" },
) =>
  requestForecasts([autoscaler], change(before, after), ranges).map(
    ({ tone, text }) => [tone, text],
  )

it("estimates the new percentage and replicas from average usage when requests change", () => {
  const from = workload(cpu("200m"))
  expect(reacts(from, workload(cpu("100m")))).toEqual([
    [
      "effect",
      "HPA web: CPU 40% → 80% of requests (target 60%), about 4 → 6 replicas (max 10)",
    ],
  ])
  expect(reacts(from, workload(cpu("100m")), hpa({ max: 5 }))).toEqual([
    [
      "warning",
      "HPA web: CPU 40% → 80% of requests (target 60%), about 4 → 5 replicas (limited to max 5)",
    ],
  ])
  expect(reacts(from, workload(cpu("1")), hpa({ min: 3 }))).toEqual([
    [
      "effect",
      "HPA web: CPU 40% → 8% of requests (target 60%), about 4 → 3 replicas (min 3)",
    ],
  ])
  expect(
    reacts(from, workload(cpu("125m")), hpa({ replicas: 1 }))[0][1],
  ).toContain("about 1 replica, no change expected")
  expect(reacts(from, workload(cpu("1")))[0][1]).toContain(
    "about 4 → 1 replica (",
  )
  // Whether it changes is decided by the ratio of utilization to target, not by the change in
  // requests.
  expect(reacts(from, workload(cpu("125m")))).toEqual([
    [
      "effect",
      "HPA web: CPU 40% → 64% of requests (target 60%), about 4 replicas, no change expected (max 10)",
    ],
  ])
  // Not shown for changes other than to requests.
  expect(reacts(from, workload(cpu("200m", "1")))).toEqual([])
  expect(
    reacts(from, workload(cpu("200m"), { spec: { minReadySeconds: 3 } })),
  ).toEqual([])
})

it("estimates a limits-only change if requests are filled from limits; does not say uncomputable when removing requests that limits keep", () => {
  expect(
    reacts(
      workload({ limits: { cpu: "200m" } }),
      workload({ limits: { cpu: "100m" } }),
    )[0][1],
  ).toContain("CPU 40% → 80% of requests")
  expect(
    reacts(
      workload(cpu("200m", "400m")),
      workload({ limits: { cpu: "400m" } }),
    ),
  ).toEqual([
    [
      "effect",
      "HPA web: CPU 40% → 20% of requests (target 60%), about 4 → 2 replicas (max 10)",
    ],
  ])
  // Filled by the LimitRange defaults.
  expect(
    reacts(workload(cpu("200m")), workload({}), hpa(), {
      items: [range({ defaultRequest: { cpu: "100m" } })],
      error: "",
    })[0][1],
  ).toContain("CPU 40% → 80% of requests")
  // Says it cannot be calculated only when the value is still missing after filling.
  expect(reacts(workload(cpu("200m")), workload({}))).toEqual([
    [
      "warning",
      "HPA web: Can't calculate CPU utilization without a CPU request (container app)",
    ],
  ])
})

it("ignores init container and overhead changes, and uses the requests of sidecars and the targeted container", () => {
  const pod = (setup: string, proxy: string) => ({
    pod: {
      initContainers: [
        { name: "setup", resources: cpu(setup) },
        { name: "proxy", restartPolicy: "Always", resources: cpu(proxy) },
      ],
      overhead: { cpu: "1" },
    },
  })
  const from = workload(cpu("150m"), pod("1", "50m"))
  expect(reacts(from, workload(cpu("150m"), pod("4", "50m")))).toEqual([])
  expect(reacts(from, workload(cpu("50m"), pod("1", "50m")))[0][1]).toContain(
    "CPU 40% → 80% of requests",
  )
  const byContainer = hpa({
    metric: {
      type: "ContainerResource",
      containerResource: { name: "cpu", container: "app" },
    },
  })
  expect(
    reacts(from, workload(cpu("150m"), pod("1", "1")), byContainer),
  ).toEqual([])
  expect(
    reacts(from, workload(cpu("100m"), pod("1", "50m")), byContainer)[0][1],
  ).toBe(
    "HPA web: CPU of container app 40% → 80% of requests (target 60%), about 4 → 6 replicas (max 10)",
  )
})

it("gives the reason it cannot decide when there is no current value, zero replicas, or an unreadable LimitRange", () => {
  const from = workload(cpu("200m"))
  const to = workload(cpu("100m"))
  const cannot = (reason: string) => [
    ["note", `HPA web: Cannot determine the effect on CPU. ${reason}`],
  ]
  expect(reacts(from, to, hpa({ current: null }))).toEqual(
    cannot("Its status has no current value."),
  )
  expect(
    reacts(from, to, hpa({ current: { averageUtilization: 40 } })),
  ).toEqual(cannot("Its status has no current value."))
  expect(reacts(from, to, hpa({ replicas: 0 }))).toEqual(
    cannot("The target has no running replicas."),
  )
  const denied = { items: null, error: "forbidden" }
  expect(reacts(from, workload({}), hpa(), denied)).toEqual(
    cannot("Could not read LimitRanges: forbidden"),
  )
  // Conflicting default requests are a reason only for the resources and containers the HPA looks
  // at.
  const differs = (resource: string) => ({
    items: [
      range({ defaultRequest: { [resource]: "1" } }, "a"),
      range({ defaultRequest: { [resource]: "2" } }, "b"),
    ],
    error: "",
  })
  expect(reacts(from, to, hpa(), differs("ephemeral-storage"))[0][1]).toContain(
    "about 4 → 6",
  )
  expect(reacts(from, workload({}), hpa(), differs("cpu"))).toEqual(
    cannot("LimitRanges a and b set different defaults for cpu."),
  )
  const sidecar = {
    pod: {
      initContainers: [{ name: "proxy", restartPolicy: "Always" }],
    },
  }
  const byContainer = hpa({
    metric: {
      type: "ContainerResource",
      containerResource: { name: "cpu", container: "app" },
    },
  })
  expect(
    reacts(
      workload(cpu("200m"), sidecar),
      workload(cpu("100m"), sidecar),
      byContainer,
      differs("cpu"),
    )[0][1],
  ).toContain("about 4 → 6")
  // An HPA read with a version that has no metrics. Nothing is shown if requests do not change.
  const old = { ...hpa(), metrics: null }
  expect(reacts(from, to, old)).toEqual([
    [
      "note",
      "HPA web: Cannot determine the effect. Metrics are only read from autoscaling/v2.",
    ],
  ])
  expect(reacts(from, workload(cpu("200m", "1")), old)).toEqual([])
  // If the written values alone decide it, the LimitRange is not needed.
  expect(reacts(from, to, hpa(), denied)[0][1]).toContain("about 4 → 6")
})

it("adds other metrics and settings that delay replacement to the grounds", () => {
  const paused = { spec: { paused: true } }
  const [found] = requestForecasts(
    [hpa({ more: [{ type: "Pods", pods: { metric: { name: "rps" } } }] })],
    change(workload(cpu("200m"), paused), workload(cpu("100m"), paused)),
    { items: [], error: "" },
  )
  expect(found.details.slice(1)).toEqual([
    "Applies when the pods are replaced.",
    "The other metrics of this autoscaler can ask for more replicas.",
  ])
})
