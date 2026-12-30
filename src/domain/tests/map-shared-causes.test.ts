import { expect, it } from "vitest"
import type {
  ClusterMapModel,
  PodNode,
  WorkloadNode,
} from "@/domain/cluster-map"
import { filterMap } from "@/domain/cluster-map"
import { NO_MAP_FILTER } from "@/domain/map-filter"
import { sharedCauses } from "@/domain/map-shared-causes"

const unready = {
  spec: { containers: [{ name: "app", image: "nginx:nope" }] },
  status: {
    phase: "Pending",
    containerStatuses: [
      {
        name: "app",
        ready: false,
        state: { waiting: { reason: "ErrImagePull", message: "not found" } },
      },
    ],
  },
}

const pod = (name: string, node: string | null, ok: boolean) =>
  ({
    name,
    uid: `uid-${name}`,
    node,
    phase: ok ? "Running" : "Pending",
    status: ok ? "Running" : "ErrImagePull",
    health: ok ? "ok" : "failing",
    unready: ok ? undefined : unready,
  }) as PodNode

// A Pod that was evicted and finished.
const evicted = (name: string, node: string) =>
  ({
    name,
    uid: `uid-${name}`,
    node,
    phase: "Failed",
    status: "Evicted",
    health: "failing",
    unready: { status: { phase: "Failed", reason: "Evicted" } },
  }) as PodNode

const SHOP_APP = [{ app: "Application/argocd/shop", name: "shop" }]

const workload = (name: string, pods: PodNode[], argo: unknown[] = []) =>
  ({
    key: name,
    name,
    pods,
    live: pods.filter(({ phase }) => phase !== "Failed"),
    services: [],
    autoscalers: [],
    dnsBlocked: "",
    argo,
    // If there is a running Pod, finished Pods are not counted in the state (same as stateOf in
    // cluster-map.ts).
    health: (pods.some(({ phase }) => phase !== "Failed")
      ? pods.filter(({ phase }) => phase !== "Failed")
      : pods
    ).every(({ health }) => health === "ok")
      ? "ok"
      : "failing",
  }) as unknown as WorkloadNode

const model = (workloads: WorkloadNode[]) =>
  ({
    namespaces: [
      { name: "shop", workloads, loose: [], applications: [], health: "ok" },
    ],
  }) as unknown as ClusterMapModel

// Failures are concentrated on node-3. The failures on node-1 are from one workload only.
const SKEWED = model([
  workload("web", [
    pod("web-1", "node-3", false),
    pod("web-2", "node-3", false),
    pod("web-3", "node-1", false),
    pod("web-4", null, false),
  ]),
  workload("api", [
    pod("api-1", "node-3", false),
    pod("api-2", "node-3", true),
    pod("api-3", "node-1", true),
  ]),
])

it("returns Nodes and causes spanning two or more workloads, with the overall counts", () => {
  const found = sharedCauses(SKEWED)

  expect(
    found?.rows.map(({ by, label, count, total }) => [by, label, count, total]),
  ).toEqual([
    ["cause", "Cannot pull image nginx:nope: not found", 5, 5],
    ["node", "node-3", 3, 4],
  ])
  expect(found?.unplaced).toBe(1)
})

it("shows nothing when only one workload has problems", () => {
  expect(
    sharedCauses(model([workload("web", [pod("web-1", "node-3", false)])])),
  ).toBeNull()
})

it("filtering by Node keeps only that Node's problem Pods and the workloads holding them", () => {
  const shown = filterMap(SKEWED.namespaces, {
    ...NO_MAP_FILTER,
    node: "node-3",
    problemsOnly: true,
  })

  expect(
    shown[0].workloads.map(({ name, pods }) => [
      name,
      pods.map((entry) => entry.name),
    ]),
  ).toEqual([
    ["web", ["web-1", "web-2"]],
    ["api", ["api-1"]],
  ])
})

it("does not count healthy workloads that merely have evicted Pods left over", () => {
  expect(
    sharedCauses(
      model([
        workload("web", [
          pod("web-1", "node-1", true),
          evicted("web-0", "node-1"),
        ]),
        workload("api", [
          pod("api-1", "node-1", true),
          evicted("api-0", "node-1"),
        ]),
      ]),
    ),
  ).toBeNull()
})

it("counts finished failures too in rows without running Pods, and keeps finished Pods of rows with running Pods out of the denominator too", () => {
  const found = sharedCauses(
    model([
      workload("a", [evicted("a", "node-1")]),
      workload("b", [evicted("b", "node-1")]),
      workload("web", [
        pod("web-1", "node-1", true),
        evicted("web-0", "node-1"),
      ]),
    ]),
  )
  expect(
    found?.rows.map(({ by, label, count, total }) => [by, label, count, total]),
  ).toEqual([
    ["cause", "Evicted", 2, 2],
    ["node", "node-1", 2, 3],
  ])
})

it("counts the concentration by Application, and filtering by any row leaves only the counted Pods", () => {
  const shop = model([
    workload(
      "web",
      [
        pod("web-1", "node-1", false),
        pod("web-2", "node-1", true),
        evicted("web-0", "node-1"),
      ],
      SHOP_APP,
    ),
    workload("api", [pod("api-1", "node-1", false)], SHOP_APP),
    workload("jobs", [pod("jobs-1", "node-2", true)], SHOP_APP),
  ])
  const rows = sharedCauses(shop)?.rows ?? []
  expect(
    rows.map(({ by, label, count, total }) => [by, label, count, total]),
  ).toEqual([
    ["cause", "Cannot pull image nginx:nope: not found", 2, 2],
    ["node", "node-1", 2, 3],
    ["application", "shop", 2, 4],
  ])
  for (const { by, value, count } of rows) {
    const shown = filterMap(shop.namespaces, {
      ...NO_MAP_FILTER,
      [by]: value,
      problemsOnly: true,
    }).flatMap(({ workloads }) => workloads.flatMap(({ pods }) => pods))
    expect(shown.map(({ name }) => name)).toEqual(["web-1", "api-1"])
    expect(shown).toHaveLength(count)
  }
})
