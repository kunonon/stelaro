import { expect, it } from "vitest"
import {
  buildClusterMap,
  type ClusterMapData,
  type MapObject,
} from "@/domain/cluster-map"
import {
  type ChangeGroup,
  type MapChange,
  mapChanges,
} from "@/domain/map-changes"
import { data, mapPod } from "@/domain/tests/cluster-map-data"

const deployment = (
  name: string,
  ready: number,
  extra: Partial<MapObject["metadata"]> = {},
): MapObject => ({
  kind: "Deployment",
  metadata: { name, namespace: "shop", uid: `deploy-${name}`, ...extra },
  spec: { replicas: 2 },
  status: {
    replicas: 2,
    updatedReplicas: 2,
    readyReplicas: ready,
    availableReplicas: ready,
  },
})
const pod = (name: string, extra: Parameters<typeof mapPod>[2] = {}) =>
  mapPod("shop", `${name}-1`, {
    labels: { app: name },
    owner: { kind: "Deployment", name, uid: `deploy-${name}` },
    ...extra,
  })
const crash = { status: "CrashLoopBackOff", ready: "0/1" }
const service = (name: string, app = name): MapObject => ({
  kind: "Service",
  metadata: { name, namespace: "shop", uid: `svc-${name}` },
  spec: { selector: { app } },
})
const policy = (name: string, spec: unknown): MapObject => ({
  kind: "NetworkPolicy",
  metadata: { name, namespace: "shop", uid: `np-${name}` },
  spec,
})
const compare = (
  before: Partial<ClusterMapData>,
  after: Partial<ClusterMapData>,
) => {
  const snapshot = (parts: Partial<ClusterMapData>) => ({
    data: data(parts),
    model: buildClusterMap(data(parts)),
  })
  const { groups, skipped } = mapChanges(snapshot(before), snapshot(after))
  const texts = Object.fromEntries(
    (Object.entries(groups) as [ChangeGroup, MapChange[]][])
      .filter(([, changes]) => changes.length > 0)
      .map(([group, changes]) => [
        group,
        changes.map(
          ({ kind, name, before, after }) =>
            `${kind}/${name}: ${before} -> ${after}`,
        ),
      ]),
  )
  return { groups, texts, skipped }
}

it("lists nothing when nothing changed", () => {
  const map = {
    workloads: [deployment("web", 2)],
    pods: [pod("web")],
    services: [service("web")],
  }
  expect(compare(map, map)).toMatchObject({ texts: {}, skipped: [] })
})

it("lists new failures, recoveries and additions or removals with before and after values, separating earlier failures, matching by name after recreation", () => {
  const { texts, groups } = compare(
    {
      workloads: [
        deployment("breaks", 2),
        deployment("heals", 0),
        deployment("stays", 0),
        deployment("gone", 2),
        deployment("remade", 2),
      ],
      pods: [pod("heals", crash), pod("stays", crash)],
    },
    {
      workloads: [
        deployment("breaks", 1),
        deployment("heals", 2),
        deployment("stays", 0),
        deployment("new", 2),
        deployment("fails", 0),
        deployment("remade", 2, { uid: "another" }),
      ],
      pods: [pod("stays", crash), pod("fails", crash)],
    },
  )
  expect(texts).toEqual({
    // Failing ones are listed before ones getting ready.
    problems: [
      "Deployment/fails: not on the map -> 0/2 ready (failing)",
      "Deployment/breaks: 2/2 ready (ok) -> 1/2 ready (progressing)",
    ],
    recovered: ["Deployment/heals: 0/2 ready (failing) -> 2/2 ready (ok)"],
    added: ["Deployment/new: not on the map -> 2/2 ready (ok)"],
    removed: ["Deployment/gone: 2/2 ready (ok) -> not on the map"],
    standing: ["Deployment/stays: 0/2 ready (failing) -> 0/2 ready (failing)"],
  })
  expect(groups.removed[0].target).toBeNull()
  expect(groups.added[0].target).toMatchObject({
    group: "apps",
    kind: "Deployment",
    name: "new",
  })
})

it("treats a change from getting ready to failed as a new problem", () => {
  const { texts } = compare(
    { workloads: [deployment("web", 1)] },
    { workloads: [deployment("web", 1)], pods: [pod("web", crash)] },
  )
  expect(Object.keys(texts)).toEqual(["problems"])
})

it("lists Services that no longer select Pods and changed NetworkPolicies", () => {
  const map = { workloads: [deployment("web", 2)], pods: [pod("web")] }
  const spec = { podSelector: {}, ingress: [{ ports: [{ port: 80 }] }] }
  const { texts } = compare(
    {
      ...map,
      services: [service("web"), service("deleted", "web")],
      networkPolicies: [policy("a", spec), policy("b", spec)],
    },
    {
      ...map,
      services: [service("web", "wbe"), service("added", "web")],
      networkPolicies: [
        policy("a", { ...spec, ingress: [{ ports: [{ port: 8080 }] }] }),
        policy("c", spec),
      ],
    },
  )
  expect(texts).toEqual({
    services: ["Service/web: selects 1 running Pod -> selects no running Pods"],
    added: ["Service/added: not on the map -> on the map"],
    removed: ["Service/deleted: on the map -> not on the map"],
    policies: [
      "NetworkPolicy/a: ingress[0].ports[0].port: 80 -> ingress[0].ports[0].port: 8080",
      "NetworkPolicy/b: present -> deleted",
      "NetworkPolicy/c: none -> present",
    ],
  })
})

it("does not compare kinds unreadable at either time, and shows their names", () => {
  const failed = [{ kind: "ReplicaSet", reason: "forbidden", partial: false }]
  const { texts, skipped } = compare(
    {
      workloads: [deployment("web", 2)],
      services: [service("a")],
      failed,
    },
    { truncated: ["Service"] },
  )
  // A Deployment row splits differently if intermediate ReplicaSets cannot be read.
  expect(texts).toEqual({})
  expect(skipped).toEqual(["ReplicaSet", "Service"])
})

it("compares only additions and removals, not states, when Pods cannot be read", () => {
  const { texts, skipped } = compare(
    { workloads: [deployment("web", 0), deployment("old", 2)] },
    {
      workloads: [deployment("web", 2), deployment("new", 0)],
      failed: [{ kind: "Pod", reason: "forbidden", partial: false }],
    },
  )
  expect(Object.keys(texts).sort()).toEqual(["added", "removed"])
  expect(skipped).toEqual(["Pod"])
})

const run = (
  kind: "Job" | "CronJob",
  name: string,
  parts: Pick<MapObject, "spec" | "status">,
  owner?: string,
): MapObject => ({
  kind,
  metadata: {
    name,
    namespace: "shop",
    uid: `${kind}-${name}`,
    ...(owner
      ? {
          ownerReferences: [
            { kind: "CronJob", name: owner, uid: `CronJob-${owner}` },
          ].map((entry) => ({ ...entry, controller: true })),
        }
      : {}),
  },
  ...parts,
})
const ended = (type: "Complete" | "Failed") => ({
  status: { conditions: [{ type, status: "True" }] },
})
const nightly = run("CronJob", "nightly", { spec: { schedule: "@daily" } })

it("does not treat a Job or CronJob as a problem or recovery just for running", () => {
  const idle = {
    workloads: [nightly, run("Job", "nightly-1", ended("Complete"), "nightly")],
  }
  const running = {
    workloads: [nightly, run("Job", "nightly-2", {}, "nightly")],
  }
  expect(compare(idle, running).texts).toEqual({})
  expect(compare(running, idle).texts).toEqual({})
  // The history only disappeared because finished Jobs were cleaned up.
  expect(compare(idle, { workloads: [nightly] }).texts).toEqual({})
  expect(
    Object.keys(compare({}, { workloads: [run("Job", "once", {})] }).texts),
  ).toEqual(["added"])

  const failed = { workloads: [run("Job", "once", ended("Failed"))] }
  const retrying = { workloads: [run("Job", "once", {})] }
  expect(Object.keys(compare(retrying, failed).texts)).toEqual(["problems"])
  // While retrying, it is not fixed yet.
  expect(Object.keys(compare(failed, retrying).texts)).toEqual(["standing"])
  expect(
    Object.keys(
      compare(failed, { workloads: [run("Job", "once", ended("Complete"))] })
        .texts,
    ),
  ).toEqual(["recovered"])
})

it("separates those scaled to 0 and suspended instead of counting them as recovered", () => {
  const scaled = { ...deployment("web", 0), spec: { replicas: 0 } }
  const { texts } = compare(
    { workloads: [deployment("web", 0), nightly] },
    {
      workloads: [scaled, { ...nightly, spec: { suspend: true } }],
    },
  )
  expect(texts).toEqual({
    idle: ["Deployment/web: 0/2 ready (progressing) -> 0/0 ready (idle)"],
  })
  // A CronJob that was running normally was suspended.
  const done = run("Job", "nightly-1", ended("Complete"), "nightly")
  expect(
    Object.keys(
      compare(
        { workloads: [nightly, done] },
        { workloads: [{ ...nightly, spec: { suspend: true } }, done] },
      ).texts,
    ),
  ).toEqual(["idle"])
})

it("lists added and removed Routes, and shows they were not compared when unreadable", () => {
  const route = (kind: string, name: string): MapObject => ({
    kind,
    metadata: { name, namespace: "shop", uid: `${kind}-${name}` },
    spec: {},
  })
  const api = (...routes: MapObject[]) => ({
    gatewayApi: { routes, gateways: [], listenerSets: [] },
  })
  const { texts, groups } = compare(
    api(route("HTTPRoute", "web")),
    api(route("GRPCRoute", "web")),
  )
  expect(texts).toEqual({
    removed: ["HTTPRoute/web: on the map -> not on the map"],
    added: ["GRPCRoute/web: not on the map -> on the map"],
  })
  expect(groups.added[0].target?.group).toBe("gateway.networking.k8s.io")

  const failed = [{ kind: "Gateway API", reason: "timeout", partial: false }]
  expect(compare(api(route("HTTPRoute", "web")), { failed })).toMatchObject({
    texts: {},
    skipped: ["Gateway API"],
  })
  expect(
    compare(api(route("HTTPRoute", "web")), { gatewayApiOutdated: true }),
  ).toMatchObject({ texts: {}, skipped: ["Gateway API"] })
})

it("lists added and removed Argo CD Applications, new problems and recoveries", () => {
  const app = (name: string, sync: string, health: string): MapObject => ({
    kind: "Application",
    metadata: { name, namespace: "argocd", uid: `app-${name}` },
    spec: {},
    status: { sync: { status: sync }, health: { status: health } },
  })
  const argo = (...applications: MapObject[]) => ({
    argoCd: { applications, applicationSets: [], appProjects: [] },
  })
  const { texts, groups } = compare(
    argo(
      app("breaks", "Synced", "Healthy"),
      app("gone", "Synced", "Healthy"),
      app("heals", "OutOfSync", "Healthy"),
    ),
    argo(
      app("breaks", "Synced", "Degraded"),
      app("heals", "Synced", "Healthy"),
      app("new", "Synced", "Healthy"),
    ),
  )
  expect(texts).toEqual({
    problems: ["Application/breaks: Synced, Healthy -> Synced, Degraded"],
    recovered: ["Application/heals: OutOfSync, Healthy -> Synced, Healthy"],
    added: ["Application/new: not on the map -> Synced, Healthy"],
    removed: ["Application/gone: Synced, Healthy -> not on the map"],
  })
  expect(groups.added[0].target).toMatchObject({
    group: "argoproj.io",
    kind: "Application",
    namespace: "argocd",
  })
  const failed = [{ kind: "Application", reason: "no", partial: false }]
  expect(
    compare(argo(app("a", "Synced", "Healthy")), { ...argo(), failed }),
  ).toMatchObject({ texts: {}, skipped: ["Application"] })
})
