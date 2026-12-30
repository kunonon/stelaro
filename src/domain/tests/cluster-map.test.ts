import { describe, expect, it } from "vitest"
import { applicationKey } from "@/domain/argo-cd"
import {
  accessEdges,
  accessInputs,
  accessMap,
  allRefused,
  buildClusterMap,
  type ClusterMapData,
  cardsOf,
  filterMap,
  type MapEdge,
  type MapObject,
  type MapOwner,
  type MapPod,
  pendingParts,
  readGaps,
  refOf,
  rowsOf,
  subjectOf,
  unreadableReason,
} from "@/domain/cluster-map"
import { data, mapPod } from "@/domain/tests/cluster-map-data"

const owned = (kind: string, name: string, uid: string): MapOwner => ({
  kind,
  name,
  uid,
  controller: true,
})

function object(
  kind: string,
  namespace: string,
  name: string,
  extra: { spec?: unknown; status?: unknown; owner?: MapOwner } = {},
): MapObject {
  return {
    kind,
    metadata: {
      name,
      namespace,
      uid: `${kind}/${namespace}/${name}`,
      ownerReferences: extra.owner ? [extra.owner] : undefined,
    },
    spec: extra.spec,
    status: extra.status,
  }
}

const namespaceObject = (name: string): MapObject => ({
  kind: "Namespace",
  metadata: {
    name,
    uid: name,
    labels: { "kubernetes.io/metadata.name": name },
  },
})

const web = object("Deployment", "shop", "web", {
  spec: { replicas: 2 },
  status: { readyReplicas: 2, updatedReplicas: 2 },
})
const webSet = object("ReplicaSet", "shop", "web-5d", {
  spec: { replicas: 2 },
  owner: owned("Deployment", "web", web.metadata.uid),
})
const webPod = (name: string, extra: Partial<MapPod> = {}) =>
  mapPod("shop", name, {
    labels: { app: "web" },
    owner: owned("ReplicaSet", "web-5d", webSet.metadata.uid),
    ...extra,
  })

const workloadsOf = (parts: Partial<ClusterMapData>, namespace = "shop") =>
  buildClusterMap(data(parts)).namespaces.find(
    (candidate) => candidate.name === namespace,
  )?.workloads ?? []

it("groups Pods by their top owner", () => {
  const backup = object("CronJob", "shop", "backup", {
    spec: { schedule: "0 3 * * *" },
  })
  const run = object("Job", "shop", "backup-1", {
    status: {
      startTime: "2026-12-06T03:00:00Z",
      succeeded: 1,
      conditions: [{ type: "Complete", status: "True" }],
    },
    owner: owned("CronJob", "backup", backup.metadata.uid),
  })
  const workloads = workloadsOf({
    workloads: [web, webSet, backup, run],
    pods: [
      webPod("web-5d-a"),
      webPod("web-5d-b"),
      mapPod("shop", "backup-1-x", {
        status: "Completed",
        ready: "0/1",
        phase: "Succeeded",
        owner: owned("Job", "backup-1", run.metadata.uid),
      }),
      // A lone Pod and a Node-owned Pod (static Pod) each make one row.
      mapPod("shop", "debug"),
      mapPod("shop", "etcd-node-1", { owner: owned("Node", "node-1", "n1") }),
      // An owner of a kind not in the list makes one row by its kind and name.
      mapPod("shop", "canary-1", { owner: owned("Rollout", "canary", "r1") }),
    ],
  })

  expect(
    workloads.map(({ kind, name, pods }) => [kind, name, pods.length]),
  ).toEqual([
    ["CronJob", "backup", 1],
    ["Rollout", "canary", 1],
    ["Pod", "debug", 1],
    ["Pod", "etcd-node-1", 1],
    // ReplicaSet and Job are merged into the owner's row and not made rows.
    ["Deployment", "web", 2],
  ])
  expect(workloads[0]).toMatchObject({
    health: "ok",
    summary: "0 3 * * * · last run succeeded",
    // Finished Pods are not made traffic targets.
    live: [],
  })
  expect(workloads[1]).toMatchObject({ health: "ok", summary: "1/1 ready" })
})

it("a workload owned by an unread kind has its state decided by that kind's rules", () => {
  // Deployments and Jobs owned by operator CRDs (Prometheus and so on). They do not go up to the
  // owner.
  const crd = owned("Prometheus", "k8s", "crd-1")
  const stuck = object("Deployment", "shop", "stuck", {
    spec: { replicas: 2 },
    status: { conditions: [{ type: "ReplicaFailure", status: "True" }] },
    owner: crd,
  })
  const stuckSet = object("ReplicaSet", "shop", "stuck-5d", {
    spec: { replicas: 2 },
    owner: owned("Deployment", "stuck", stuck.metadata.uid),
  })
  const install = object("Job", "shop", "install", {
    status: { conditions: [{ type: "Failed", status: "True" }] },
    owner: owned("HelmChart", "traefik", "crd-2"),
  })
  const running = object("Deployment", "shop", "running", {
    spec: { replicas: 1 },
    status: { readyReplicas: 1, updatedReplicas: 1 },
    owner: crd,
  })
  const runningSet = object("ReplicaSet", "shop", "running-7c", {
    spec: { replicas: 1 },
    owner: owned("Deployment", "running", running.metadata.uid),
  })
  // ReplicaSets owned by a Rollout. Old revisions scaled to 0 are not made rows.
  const rollout = owned("Rollout", "canary", "crd-3")
  const canary = object("ReplicaSet", "shop", "canary-6d", {
    spec: { replicas: 1 },
    status: { readyReplicas: 1 },
    owner: rollout,
  })
  const retired = object("ReplicaSet", "shop", "canary-4b", {
    spec: { replicas: 0 },
    owner: rollout,
  })
  const workloads = workloadsOf({
    workloads: [stuck, stuckSet, install, running, runningSet, canary, retired],
    pods: [
      mapPod("shop", "canary-6d-a", {
        owner: owned("ReplicaSet", "canary-6d", canary.metadata.uid),
      }),
      mapPod("shop", "running-7c-a", {
        owner: owned("ReplicaSet", "running-7c", runningSet.metadata.uid),
      }),
    ],
  })
  expect(
    workloads.map(({ kind, name, health, summary, pods }) => [
      kind,
      name,
      health,
      summary,
      pods.length,
    ]),
  ).toEqual([
    ["ReplicaSet", "canary-6d", "ok", "1/1 ready", 1],
    ["Job", "install", "failing", "0/1 completed", 0],
    ["Deployment", "running", "ok", "1/1 ready", 1],
    // A Deployment that cannot create Pods is failing even with no Pods.
    ["Deployment", "stuck", "failing", "0/2 ready · stalled", 0],
  ])
})

const healthsOf = (parts: Partial<ClusterMapData>) =>
  workloadsOf(parts).map(({ health, summary }) => [health, summary])

it("is ok when ready Pods reach the desired count", () => {
  expect(
    healthsOf({ workloads: [web, webSet], pods: [webPod("a"), webPod("b")] }),
  ).toEqual([["ok", "2/2 ready"]])
})

it("is failing when any Pod has failed, and lists failing Pods first", () => {
  const failing = workloadsOf({
    workloads: [{ ...web, status: { readyReplicas: 1 } }, webSet],
    pods: [
      webPod("a"),
      webPod("b", { status: "CrashLoopBackOff", ready: "0/1" }),
    ],
  })
  expect(failing[0]).toMatchObject({ health: "failing", summary: "1/2 ready" })
  expect(failing[0].pods.map((entry) => entry.name)).toEqual(["b", "a"])
})

it("a running but not ready Pod is preparing, not failing", () => {
  expect(
    healthsOf({
      workloads: [{ ...web, status: { readyReplicas: 1 } }, webSet],
      pods: [webPod("a"), webPod("b", { ready: "0/1" })],
    }),
  ).toEqual([["progressing", "1/2 ready"]])
})

it("an evicted leftover Pod shows a failing dot but does not count in the workload state", () => {
  const evicted = workloadsOf({
    workloads: [web, webSet],
    pods: [
      webPod("a"),
      webPod("b"),
      webPod("c", { status: "Evicted", ready: "0/1", phase: "Failed" }),
      // A Pod that failed and finished gets a failing dot even if its Status text is not in the
      // failure list.
      webPod("d", { status: "OutOfcpu", ready: "0/1", phase: "Failed" }),
    ],
  })
  expect(evicted[0]).toMatchObject({ health: "ok", summary: "2/2 ready" })
  expect(evicted[0].pods.map(({ name, health }) => [name, health])).toEqual([
    ["c", "failing"],
    ["d", "failing"],
    ["a", "ok"],
    ["b", "ok"],
  ])
  expect(evicted[0].live.map((entry) => entry.name)).toEqual(["a", "b"])
})

it("rows of lone and static Pods with no recreating owner make failed Pods failing and completed ones done", () => {
  const node = { kind: "Node", name: "node-1", uid: "node-1", controller: true }
  const failed = { status: "Error", ready: "0/1", phase: "Failed" }
  const succeeded = { status: "Completed", ready: "0/1", phase: "Succeeded" }
  const rows = workloadsOf({
    pods: [
      mapPod("shop", "a-failed", failed),
      mapPod("shop", "b-done", succeeded),
      mapPod("shop", "c-static-failed", { ...failed, owner: node }),
      mapPod("shop", "d-static-done", { ...succeeded, owner: node }),
    ],
  })
  expect(
    rows
      .map(({ kind, name, health }) => [kind, name, health])
      .sort((a, b) => a[1].localeCompare(b[1])),
  ).toEqual([
    ["Pod", "a-failed", "failing"],
    ["Pod", "b-done", "done"],
    ["Pod", "c-static-failed", "failing"],
    ["Pod", "d-static-done", "done"],
  ])
})

it("with no Pods, is failing if there is a reason they cannot be created, else preparing", () => {
  const conditions = (...entries: [string, string][]) => ({
    ...web,
    status: {
      conditions: entries.map(([type, status]) => ({ type, status })),
    },
  })
  expect(
    healthsOf({ workloads: [conditions(["ReplicaFailure", "True"])] }),
  ).toEqual([["failing", "0/2 ready · stalled"]])
  // A Deployment whose update did not progress by the deadline.
  expect(
    healthsOf({ workloads: [conditions(["Progressing", "False"])] }),
  ).toEqual([["failing", "0/2 ready · stalled"]])
  // While progressing (Progressing=True), or with no condition, it is not failing.
  expect(
    healthsOf({ workloads: [conditions(["Progressing", "True"])] }),
  ).toEqual([["progressing", "0/2 ready"]])
  expect(healthsOf({ workloads: [{ ...web, status: {} }] })).toEqual([
    ["progressing", "0/2 ready"],
  ])
})

it("one scaled to 0 is idle, and omitted replicas counts as 1", () => {
  expect(
    healthsOf({
      workloads: [
        { ...web, spec: { replicas: 0 }, status: {} },
        object("StatefulSet", "shop", "db", {
          status: { replicas: 1, readyReplicas: 1, updatedReplicas: 1 },
        }),
        object("DaemonSet", "shop", "agent", {
          status: { desiredNumberScheduled: 3, numberReady: 2 },
        }),
      ],
    }),
  ).toEqual([
    ["progressing", "2/3 ready"],
    ["ok", "1/1 ready"],
    ["idle", "0/0 ready"],
  ])
})

it("finished Pods owned by an unlisted kind are summarized as completed or failed, and their failures count only when no Pod is running", () => {
  const rollout = owned("Rollout", "canary", "r1")
  const summaryOf = (...pods: MapPod[]) =>
    healthsOf({ pods: pods.map((entry) => ({ ...entry, owner: rollout })) })
  expect(
    summaryOf(mapPod("shop", "a", { status: "Completed", phase: "Succeeded" })),
  ).toEqual([["done", "completed"]])
  expect(
    summaryOf(mapPod("shop", "a", { status: "Error", phase: "Failed" })),
  ).toEqual([["failing", "failed"]])
  // If there are running Pods, finished Pods are not counted.
  expect(
    summaryOf(
      mapPod("shop", "a"),
      mapPod("shop", "b", { status: "Error", phase: "Failed" }),
    ),
  ).toEqual([["ok", "1/1 ready"]])
})

it("is not ok mid-update even when all old Pods are ready", () => {
  const healthOf = (workload: MapObject) =>
    workloadsOf({ workloads: [workload] }).map(({ health, summary }) => [
      health,
      summary,
    ])
  const withMeta = (workload: MapObject, generation: number): MapObject => ({
    ...workload,
    metadata: { ...workload.metadata, generation },
  })
  const deployment = (status: unknown, spec: unknown = { replicas: 3 }) =>
    object("Deployment", "shop", "web", { spec, status })

  // The new Pod stays Pending. The 3 old ones are ready, so readyReplicas reaches the desired
  // count.
  expect(
    healthOf(deployment({ readyReplicas: 3, updatedReplicas: 1 })),
  ).toEqual([["progressing", "3/3 ready · updating"]])
  // ok once the update is complete.
  expect(
    healthOf(deployment({ readyReplicas: 3, updatedReplicas: 3 })),
  ).toEqual([["ok", "3/3 ready"]])
  // The controller has not yet seen the latest spec.
  expect(
    healthOf(
      withMeta(
        deployment({
          readyReplicas: 3,
          updatedReplicas: 3,
          observedGeneration: 1,
        }),
        2,
      ),
    ),
  ).toEqual([["progressing", "3/3 ready · updating"]])
  expect(
    healthOf(
      withMeta(
        deployment({
          readyReplicas: 3,
          updatedReplicas: 3,
          observedGeneration: 2,
        }),
        2,
      ),
    ),
  ).toEqual([["ok", "3/3 ready"]])
  // While paused, no Pods of the new revision are created, so updatedReplicas does not reach the
  // count.
  expect(
    healthOf(deployment({ readyReplicas: 3 }, { replicas: 3, paused: true })),
  ).toEqual([["ok", "3/3 ready"]])

  const daemonSet = (status: unknown, spec: unknown = {}) =>
    object("DaemonSet", "shop", "agent", { spec, status })
  const counts = {
    desiredNumberScheduled: 3,
    currentNumberScheduled: 3,
    numberReady: 3,
  }
  expect(healthOf(daemonSet({ ...counts, updatedNumberScheduled: 1 }))).toEqual(
    [["progressing", "3/3 ready · updating"]],
  )
  expect(healthOf(daemonSet({ ...counts, updatedNumberScheduled: 3 }))).toEqual(
    [["ok", "3/3 ready"]],
  )
  // In a manual-update setting, old Pods remaining is normal.
  expect(
    healthOf(
      daemonSet(
        { ...counts, updatedNumberScheduled: 1 },
        { updateStrategy: { type: "OnDelete" } },
      ),
    ),
  ).toEqual([["ok", "3/3 ready"]])

  // ReplicaSet has no updates.
  expect(
    healthOf(
      object("ReplicaSet", "shop", "web-5d", {
        spec: { replicas: 3 },
        status: { readyReplicas: 3 },
      }),
    ),
  ).toEqual([["ok", "3/3 ready"]])
  // StatefulSet does not regard old Pods left by partition or OnDelete as in progress (same
  // judgment as detail).
  const statefulSet = (updatedReplicas: number, updateStrategy?: unknown) =>
    healthOf(
      object("StatefulSet", "shop", "db", {
        spec: { replicas: 3, updateStrategy },
        status: { replicas: 3, readyReplicas: 3, updatedReplicas },
      }),
    )
  const partition = {
    type: "RollingUpdate",
    rollingUpdate: { partition: 2 },
  }
  expect(statefulSet(3)).toEqual([["ok", "3/3 ready"]])
  expect(statefulSet(1)).toEqual([["progressing", "3/3 ready · updating"]])
  expect(statefulSet(1, partition)).toEqual([["ok", "3/3 ready"]])
  expect(statefulSet(0, partition)).toEqual([
    ["progressing", "3/3 ready · updating"],
  ])
  expect(statefulSet(1, { type: "OnDelete" })).toEqual([["ok", "3/3 ready"]])
})

it("judges stalled like detail, so a pause past the deadline and StatefulSet Progressing=False do not fail", () => {
  const conditions = [{ type: "Progressing", status: "False" }]
  const status = {
    replicas: 1,
    readyReplicas: 1,
    updatedReplicas: 1,
    conditions,
  }
  const healthOf = (kind: string, spec: object = {}) =>
    healthsOf({
      workloads: [object(kind, "shop", "web", { spec, status })],
    }).map(([health]) => health)
  expect(healthOf("Deployment")).toEqual(["failing"])
  expect(healthOf("Deployment", { paused: true })).toEqual(["ok"])
  expect(healthOf("StatefulSet")).toEqual(["ok"])
})

it("decides Job and CronJob states from completion and failure conditions", () => {
  const job = (name: string, status: unknown, spec: unknown = {}) =>
    object("Job", "shop", name, { spec, status })
  const cron = object("CronJob", "shop", "nightly", {
    spec: { schedule: "@daily" },
  })
  const run = (name: string, startTime: string, type: string) =>
    object("Job", "shop", name, {
      status: { startTime, conditions: [{ type, status: "True" }] },
      owner: owned("CronJob", "nightly", cron.metadata.uid),
    })

  expect(
    workloadsOf({
      workloads: [
        job("a-done", {
          succeeded: 1,
          conditions: [{ type: "Complete", status: "True" }],
        }),
        job("b-failed", { conditions: [{ type: "Failed", status: "True" }] }),
        job("c-running", { active: 1 }, { completions: 3 }),
        job("d-paused", {}, { suspend: true }),
        // If the most recently started Job failed, the CronJob is also failing.
        cron,
        run("nightly-1", "2026-12-04T00:00:00Z", "Complete"),
        run("nightly-2", "2026-12-05T00:00:00Z", "Failed"),
        object("CronJob", "shop", "paused", {
          spec: { schedule: "@hourly", suspend: true },
        }),
        object("CronJob", "shop", "unused", { spec: { schedule: "@hourly" } }),
      ],
    }).map(({ name, health, summary }) => [name, health, summary]),
  ).toEqual([
    ["a-done", "done", "1/1 completed"],
    ["b-failed", "failing", "0/1 completed"],
    ["c-running", "progressing", "0/3 completed"],
    ["d-paused", "idle", "0/1 completed"],
    ["nightly", "failing", "@daily · last run failed"],
    ["paused", "idle", "@hourly · suspended"],
    ["unused", "idle", "@hourly · no runs yet"],
  ])
})

it("picks a CronJob's latest Job by creation time without startTime, and a suspended Job is not running", () => {
  const cron = object("CronJob", "shop", "nightly", {
    spec: { schedule: "@daily" },
  })
  const run = (
    name: string,
    creationTimestamp: string,
    status: unknown,
    spec: unknown = {},
  ): MapObject => {
    const job = object("Job", "shop", name, {
      spec,
      status,
      owner: owned("CronJob", "nightly", cron.metadata.uid),
    })
    return { ...job, metadata: { ...job.metadata, creationTimestamp } }
  }
  const stateOf = (...jobs: MapObject[]) =>
    workloadsOf({ workloads: [cron, ...jobs] })
      .filter(({ kind }) => kind === "CronJob")
      .map(({ health, summary }) => [health, summary])

  const failed = run("nightly-1", "2026-12-04T00:00:00Z", {
    startTime: "2026-12-04T00:00:05Z",
    conditions: [{ type: "Failed", status: "True" }],
  })
  // A Job just created without startTime yet becomes the latest.
  expect(stateOf(failed, run("nightly-2", "2026-12-05T00:00:00Z", {}))).toEqual(
    [["progressing", "@daily · running"]],
  )
  // When a suspended Job is the latest, do not say running.
  expect(
    stateOf(
      failed,
      run("nightly-2", "2026-12-05T00:00:00Z", {}, { suspend: true }),
    ),
  ).toEqual([["idle", "@daily · last run is suspended"]])
  // Among Jobs with startTime, the one with the newer startTime is the latest.
  expect(
    stateOf(
      failed,
      run("nightly-2", "2026-12-05T00:00:00Z", {
        startTime: "2026-12-05T00:00:05Z",
      }),
    ),
  ).toEqual([["progressing", "@daily · running"]])
})

it("a retrying Job takes its state from the running Pod, not the finished one", () => {
  const job = (name: string, owner?: MapOwner) =>
    object("Job", "shop", name, {
      status: { startTime: "2026-12-05T00:00:00Z", active: 1, failed: 1 },
      owner,
    })
  const attempt = (of: MapObject, name: string, extra: Partial<MapPod>) =>
    mapPod("shop", name, {
      owner: owned("Job", of.metadata.name, of.metadata.uid),
      ...extra,
    })
  const dead = { status: "Error", ready: "0/1", phase: "Failed" }
  const retrying = job("a-retrying")
  const crashing = job("b-crashing")
  const cron = object("CronJob", "shop", "nightly", {
    spec: { schedule: "@daily" },
  })
  const run = job("nightly-1", owned("CronJob", "nightly", cron.metadata.uid))
  // A CronJob with a Job whose Pods keep failing before the Failed condition is set.
  const flaky = object("CronJob", "shop", "flaky", {
    spec: { schedule: "@daily" },
  })
  const flakyRun = job("flaky-1", owned("CronJob", "flaky", flaky.metadata.uid))
  const quiet = object("CronJob", "shop", "quiet", {
    spec: { schedule: "@daily" },
    status: { lastScheduleTime: "2026-12-05T00:00:00Z" },
  })
  expect(
    workloadsOf({
      workloads: [retrying, crashing, cron, run, flaky, flakyRun, quiet],
      pods: [
        attempt(retrying, "a-1", dead),
        attempt(retrying, "a-2", {}),
        attempt(crashing, "b-1", dead),
        attempt(crashing, "b-2", { status: "CrashLoopBackOff", ready: "0/1" }),
        attempt(run, "n-1", dead),
        attempt(run, "n-2", {}),
        attempt(flakyRun, "f-1", { status: "CrashLoopBackOff", ready: "0/1" }),
      ],
    }).map(({ name, health, summary }) => [name, health, summary]),
  ).toEqual([
    ["a-retrying", "progressing", "0/1 completed"],
    ["b-crashing", "failing", "0/1 completed"],
    // Even before the Job gets the Failed condition, it is failing if a running Pod is failing.
    ["flaky", "failing", "@daily · last run is failing"],
    // While the latest Job is retrying, do not say it failed.
    ["nightly", "progressing", "@daily · running"],
    // A CronJob set to keep no Jobs has no Job even when running.
    ["quiet", "idle", "@daily · no job history"],
  ])
})

it("with several owners, picks the managing one (controller)", () => {
  const set: MapObject = {
    ...webSet,
    metadata: {
      ...webSet.metadata,
      ownerReferences: [
        { kind: "Other", name: "x", uid: "other-1" },
        owned("Deployment", "web", web.metadata.uid),
      ],
    },
  }
  expect(
    workloadsOf({
      workloads: [web, set],
      pods: [webPod("a"), webPod("b")],
    }).map(({ kind, name, pods }) => [kind, name, pods.length]),
  ).toEqual([["Deployment", "web", 2]])
})

it("an owner without the controller mark takes the first reference as owner", () => {
  const set: MapObject = {
    ...webSet,
    metadata: {
      ...webSet.metadata,
      ownerReferences: [
        { kind: "Deployment", name: "web", uid: web.metadata.uid },
      ],
    },
  }
  expect(
    workloadsOf({
      workloads: [web, set],
      pods: [webPod("a"), webPod("b")],
    }).map(({ kind, name, pods }) => [kind, name, pods.length]),
  ).toEqual([["Deployment", "web", 2]])
})

it("stops following even if owner references form a loop", () => {
  const loop = (name: string, other: string): MapObject =>
    object("ReplicaSet", "shop", name, {
      spec: { replicas: 1 },
      owner: owned("ReplicaSet", other, `ReplicaSet/shop/${other}`),
    })
  const workloads = workloadsOf({
    workloads: [loop("a", "b"), loop("b", "a")],
    pods: [
      mapPod("shop", "a-1", {
        owner: owned("ReplicaSet", "a", "ReplicaSet/shop/a"),
      }),
    ],
  })
  // Which row it goes in does not matter. No exception is thrown, and the Pod is counted only once.
  expect(workloads.flatMap(({ pods }) => pods.map(({ name }) => name))).toEqual(
    ["a-1"],
  )
})

it("ties Service and Ingress to the workloads they select", () => {
  const service = (name: string, spec: unknown) =>
    object("Service", "shop", name, { spec })
  const ingress = (name: string, spec: unknown) =>
    object("Ingress", "shop", name, { spec })
  const backend = (name: string) => ({
    service: { name, port: { number: 80 } },
  })
  const model = buildClusterMap(
    data({
      workloads: [web, webSet],
      pods: [
        webPod("a"),
        mapPod("shop", "worker", { labels: { app: "worker" } }),
      ],
      services: [
        service("web", {
          selector: { app: "web" },
          type: "ClusterIP",
          clusterIP: "10.43.0.5",
          clusterIPs: ["10.43.0.5"],
          ports: [{ port: 80 }, { port: 53, protocol: "UDP" }],
        }),
        service("orphan", {
          selector: { app: "gone" },
          ports: [{ port: 80 }],
        }),
        service("external", {
          type: "ExternalName",
          // type was changed and the selector forgotten. It selects no Pods.
          selector: { app: "web" },
          externalName: "db.example",
        }),
        service("manual", {}),
      ],
      ingresses: [
        ingress("site", {
          rules: [
            {
              host: "shop.example",
              http: { paths: [{ backend: backend("web") }] },
            },
            { http: { paths: [{ backend: backend("missing") }] } },
          ],
        }),
        ingress("fallback", { defaultBackend: backend("orphan") }),
      ],
    }),
  )
  const shop = model.namespaces[0]

  const deployment = shop.workloads.find((entry) => entry.name === "web")
  expect(deployment?.services).toEqual([
    {
      key: "Service/shop/web",
      name: "web",
      namespace: "shop",
      type: "ClusterIP",
      ports: "80, 53/UDP",
      servicePorts: [
        { name: "", port: 80, targetPort: 80, protocol: "TCP", nodePort: null },
        { name: "", port: 53, targetPort: 53, protocol: "UDP", nodePort: null },
      ],
      clusterIPs: ["10.43.0.5"],
      headless: false,
      selector: { app: "web" },
      note: "",
      warning: false,
      ingresses: [
        {
          name: "site",
          namespace: "shop",
          hosts: ["shop.example", "*"],
          note: "",
          warning: false,
          argo: [],
        },
      ],
      routes: [],
      argo: [],
    },
  ])
  // Do not attach Pods with different labels.
  expect(
    shop.workloads.find((entry) => entry.name === "worker")?.services,
  ).toEqual([])
  // What is attached to no workload is listed separately with a reason.
  expect(
    shop.loose.map(({ kind, name, note, warning }) => [
      kind,
      name,
      note,
      warning,
    ]),
  ).toEqual([
    ["Service", "orphan", "selects no pods", true],
    ["Service", "external", "ExternalName → db.example", false],
    ["Service", "manual", "no selector", false],
    ["Ingress", "site", "→ missing (service not found)", true],
    ["Ingress", "fallback", "→ orphan (no pods behind it)", true],
  ])
  // Rows are in the order of workload and the Services right below it, then the unattached.
  // A workload without a Service (worker) comes after web in name order, so it can be told apart
  // from an ordering where Services gather after all workloads.
  expect(rowsOf(shop).map((row) => [row.type, row.key])).toEqual([
    ["workload", "Deployment/shop/web"],
    ["service", "Deployment/shop/web/Service/shop/web"],
    ["workload", "Pod/shop/worker"],
    ["loose", "loose/Service/shop/orphan"],
    ["loose", "loose/Service/shop/external"],
    ["loose", "loose/Service/shop/manual"],
    ["loose", "loose/Ingress/shop/site/missing"],
    ["loose", "loose/Ingress/shop/fallback/orphan"],
  ])
})

it("ties Service only by running Pods; one selecting only finished Pods gets a non-warning note", () => {
  const migrate = object("Job", "shop", "migrate", {
    status: {
      succeeded: 1,
      conditions: [{ type: "Complete", status: "True" }],
    },
  })
  const migratePod = mapPod("shop", "migrate-x", {
    labels: { app: "web", task: "migrate" },
    status: "Completed",
    ready: "0/1",
    phase: "Succeeded",
    owner: owned("Job", "migrate", migrate.metadata.uid),
  })
  const model = buildClusterMap(
    data({
      workloads: [web, webSet, migrate],
      pods: [webPod("a"), migratePod],
      services: [
        object("Service", "shop", "web", {
          spec: { selector: { app: "web" }, ports: [{ port: 80 }] },
        }),
        object("Service", "shop", "migrate", {
          spec: { selector: { task: "migrate" }, ports: [{ port: 80 }] },
        }),
      ],
      ingresses: [
        object("Ingress", "shop", "site", {
          spec: {
            defaultBackend: {
              service: { name: "migrate", port: { number: 80 } },
            },
          },
        }),
      ],
    }),
  )
  const shop = model.namespaces[0]
  const servicesOf = (name: string) =>
    shop.workloads
      .find((workload) => workload.name === name)
      ?.services.map((service) => service.name)

  // Even if labels match, do not attach to the row of a finished Job.
  expect(servicesOf("web")).toEqual(["web"])
  expect(servicesOf("migrate")).toEqual([])
  expect(
    shop.loose.map(({ kind, name, note, warning }) => [
      kind,
      name,
      note,
      warning,
    ]),
  ).toEqual([
    ["Service", "migrate", "selects only finished pods", false],
    ["Ingress", "site", "→ migrate (selects only finished pods)", false],
  ])
})

it("an Ingress without a Service backend is listed separately as a non-warning row", () => {
  const model = buildClusterMap(
    data({
      ingresses: [
        object("Ingress", "shop", "static", {
          spec: { defaultBackend: { resource: { kind: "StorageBucket" } } },
        }),
        object("Ingress", "shop", "empty", { spec: {} }),
      ],
    }),
  )
  expect(
    model.namespaces[0].loose.map(({ name, note, warning }) => [
      name,
      note,
      warning,
    ]),
  ).toEqual([
    ["static", "no service backend", false],
    ["empty", "no service backend", false],
  ])
})

it("when Pods are not fully read, a Service selecting no Pod and its Ingress are not shown as errors", () => {
  const parts = {
    services: [
      object("Service", "shop", "web", {
        spec: { selector: { app: "web" }, ports: [{ port: 80 }] },
      }),
      object("Service", "shop", "manual", { spec: { ports: [{ port: 80 }] } }),
    ],
    ingresses: [
      object("Ingress", "shop", "site", {
        spec: {
          defaultBackend: { service: { name: "web", port: { number: 80 } } },
        },
      }),
      object("Ingress", "shop", "plain", {
        spec: {
          defaultBackend: { service: { name: "manual", port: { number: 80 } } },
        },
      }),
    ],
  }
  const loose = (gap: Partial<ClusterMapData>) => {
    const { namespaces } = buildClusterMap(data({ ...parts, ...gap }))
    return {
      all: namespaces[0].loose.map(({ name, note, warning }) => [
        name,
        note,
        warning,
      ]),
      problems: filterMap(namespaces, { text: "", problemsOnly: true }).flatMap(
        (namespace) => namespace.loose.map((entry) => entry.name),
      ),
    }
  }

  // Rust returns pods as empty when Pods cannot be read.
  expect(
    loose({ failed: [{ kind: "Pod", reason: "forbidden", partial: false }] }),
  ).toEqual({
    all: [
      ["web", "pods could not be read", false],
      ["manual", "no selector", false],
      ["site", "→ web (pods could not be read)", false],
      // A Service without a selector gets Endpoints in place of Pods. Having no Pods is not treated
      // as an error.
      ["plain", "→ manual (no selector)", false],
    ],
    problems: [],
  })
  // When only the head was read, it may select Pods not on the map.
  expect(
    loose({
      truncated: ["Pod"],
      pods: [mapPod("shop", "other", { labels: { app: "other" } })],
    }).all.slice(0, 3),
  ).toEqual([
    ["web", "selects no pods on the map", false],
    ["manual", "no selector", false],
    ["site", "→ web (selects no pods on the map)", false],
  ])
  // When reading the rest fails midway, give the same explanation for the Pods that were read.
  expect(
    loose({
      failed: [{ kind: "Pod", reason: "timeout", partial: true }],
      truncated: ["Pod"],
      pods: [mapPod("shop", "other", { labels: { app: "other" } })],
    }).all.slice(0, 3),
  ).toEqual([
    ["web", "selects no pods on the map", false],
    ["manual", "no selector", false],
    ["site", "→ web (selects no pods on the map)", false],
  ])
})

it("in a map without all Pods, separates Services with and without a destination by EndpointSlice", () => {
  const service = (name: string) =>
    object("Service", "shop", name, {
      spec: { selector: { app: name }, ports: [{ port: 80 }] },
    })
  const notes = (gap: Partial<ClusterMapData>) =>
    buildClusterMap(
      data({
        services: [service("web"), service("idle")],
        ingresses: [
          object("Ingress", "shop", "site", {
            spec: {
              defaultBackend: {
                service: { name: "web", port: { number: 80 } },
              },
            },
          }),
        ],
        truncated: ["Pod"],
        ...gap,
      }),
    ).namespaces[0].loose.map(({ note, warning }) => [note, warning])

  expect(notes({ servedServices: ["shop/web"] })).toEqual([
    ["its pods are not on the map", false],
    ["no endpoints; selects no pods on the map", false],
    ["→ web (its pods are not on the map)", false],
  ])
  // If EndpointSlice is only partial, do not say there is no destination.
  expect(
    notes({
      servedServices: ["shop/web"],
      truncated: ["Pod", "EndpointSlice"],
    })[1],
  ).toEqual(["selects no pods on the map", false])
  // Even if only finished Pods are in the read range, do not say it selects only finished Pods.
  const pods = [
    mapPod("shop", "done", { labels: { app: "web" }, phase: "Succeeded" }),
  ]
  expect(notes({ servedServices: ["shop/web"], pods })[0]).toEqual([
    "its pods are not on the map",
    false,
  ])
  expect(notes({ pods })[0]).toEqual([
    "selects only finished pods on the map",
    false,
  ])
  // Do not mix up a same-named Service of another namespace.
  expect(notes({ servedServices: ["auth/web"] })[0]).toEqual([
    "no endpoints; selects no pods on the map",
    false,
  ])
})

it("when Services are unreadable or partial, does not say an Ingress target is absent", () => {
  const note = (gap: Partial<ClusterMapData>) =>
    buildClusterMap(
      data({
        ingresses: [
          object("Ingress", "shop", "site", {
            spec: {
              defaultBackend: {
                service: { name: "web", port: { number: 80 } },
              },
            },
          }),
        ],
        ...gap,
      }),
    ).namespaces[0].loose.map(({ note, warning }) => [note, warning])

  expect(note({})).toEqual([["→ web (service not found)", true]])
  expect(
    note({
      failed: [{ kind: "Service", reason: "forbidden", partial: false }],
    }),
  ).toEqual([["→ web (services could not be read)", false]])
  expect(note({ truncated: ["Service"] })).toEqual([
    ["→ web (not among the services that were read)", false],
  ])
})

describe("where ports point", () => {
  const service = (name: string, spec: object) =>
    object("Service", "shop", name, { spec })
  const ingress = (name: string, port: object, to = "web") =>
    object("Ingress", "shop", name, {
      spec: { defaultBackend: { service: { name: to, port } } },
    })
  const webService = service("web", {
    selector: { app: "web" },
    ports: [
      { name: "http", port: 80, targetPort: "http" },
      { name: "metrics", port: 9090, targetPort: "metrics" },
      { name: "raw", port: 81, targetPort: 8081 },
    ],
  })
  const http = [{ name: "http", port: 8080, protocol: "TCP" }]
  const metrics = [{ name: "metrics", port: 9091, protocol: "TCP" }]
  const pods = (...ports: MapPod["ports"][]) =>
    ports.map((ports, at) =>
      mapPod("shop", `web-${at}`, { labels: { app: "web" }, ports }),
    )
  const build = (parts: Partial<ClusterMapData>) => {
    const { namespaces } = buildClusterMap(
      data({ services: [webService], pods: pods(http), ...parts }),
    )
    const kept = filterMap(namespaces, { text: "", problemsOnly: true })
    return {
      service: namespaces[0].workloads[0]?.services[0],
      loose: namespaces[0].loose.map(({ note, warning }) => [note, warning]),
      kept: kept.flatMap(({ workloads }) => workloads.map(({ name }) => name)),
    }
  }

  it("warns on a Service with some ports lacking a destination and keeps it in Problems only", () => {
    const { service, kept } = build({})
    expect(service).toMatchObject({
      note: "port metrics has no endpoints",
      warning: true,
    })
    expect(kept).toEqual(["web-0"])
    // If any one Pod declares it, there is a destination. A numeric targetPort points even without
    // a declaration.
    expect(build({ pods: pods(http, metrics) })).toMatchObject({
      service: { note: "", warning: false },
      kept: [],
    })
    // Even with the same name, a different protocol is not a destination.
    expect(
      build({ pods: pods(http, [{ ...metrics[0], protocol: "UDP" }]) }).service
        .warning,
    ).toBe(true)
  })

  it("does not say there is no destination when Pods are not fully read", () => {
    expect(build({ truncated: ["Pod"] })).toMatchObject({
      service: { note: "", warning: false },
      kept: [],
    })
  })

  it("warns on an Ingress pointing to a port the Service lacks. Like Overview, ExternalName is not checked", () => {
    const whole = { pods: pods([...http, ...metrics]) }
    const linked = build({
      ...whole,
      ingresses: [
        ingress("good", { name: "http" }),
        ingress("bad", { number: 8080 }),
      ],
    })
    expect(
      linked.service.ingresses.map(({ note, warning }) => [note, warning]),
    ).toEqual([
      ["", false],
      ["port 8080 is not in this Service", true],
    ])
    expect(linked.kept).toEqual(["web-0"])

    // Even for a Service attached to no workload, a missing port can be decided. It does not change
    // when Pods cannot be read.
    const loose = (services: MapObject[], gap: Partial<ClusterMapData> = {}) =>
      build({
        pods: [],
        services,
        ingresses: [
          ingress("site", { number: 8080 }, services[0].metadata.name),
        ],
        ...gap,
      }).loose.slice(-1)[0]
    expect(loose([service("manual", { ports: [{ port: 80 }] })])).toEqual([
      "→ manual (port 8080 is not in this Service)",
      true,
    ])
    expect(loose([webService], { truncated: ["Pod"] })).toEqual([
      "→ web (port 8080 is not in this Service)",
      true,
    ])
    expect(
      loose([service("db", { type: "ExternalName", externalName: "db.test" })]),
    ).toEqual(["→ db (ExternalName → db.test)", false])
    // If Services were not read, do not say there is no port either.
    expect(
      build({
        services: [],
        ingresses: [ingress("site", { number: 8080 })],
        failed: [{ kind: "Service", reason: "forbidden", partial: false }],
      }).loose,
    ).toEqual([["→ web (services could not be read)", false]])
  })
})

it("splits kinds not fully read into none read, failed midway and cut off at the limit", () => {
  const forbidden = {
    kind: "NetworkPolicy",
    reason: "forbidden",
    partial: false,
  }
  const stopped = { kind: "Pod", reason: "timeout", partial: true }
  expect(
    readGaps(
      data({
        failed: [forbidden, stopped],
        truncated: ["Pod", "ReplicaSet"],
      }),
    ),
  ).toEqual({
    unread: [forbidden],
    refused: [],
    refusedArgoCd: [],
    refusedGateway: [],
    partial: [stopped],
    capped: ["ReplicaSet"],
  })
  expect(readGaps(data({}))).toEqual({
    unread: [],
    refused: [],
    refusedArgoCd: [],
    refusedGateway: [],
    partial: [],
    capped: [],
  })
})

const refusal = (kind: string, refused = true) => ({
  kind,
  reason: `${kind} is ${refused ? "forbidden" : "slow"}`,
  partial: false,
  refused,
})

it("separates kinds rejected for lack of permission, and Argo CD kinds further on a narrowed map", () => {
  const failed = [
    refusal("Pod"),
    refusal("Service", false),
    refusal("Application"),
    refusal("AppProject"),
  ]
  const kindsOf = (scope: string | null) => {
    const { unread, refused, refusedArgoCd } = readGaps(data({ scope, failed }))
    return [
      unread.map(({ kind }) => kind),
      refused.map(({ kind }) => kind),
      refusedArgoCd,
    ]
  }
  expect(kindsOf(null)).toEqual([
    ["Service"],
    ["Pod", "Application", "AppProject"],
    [],
  ])
  expect(kindsOf("team-a")).toEqual([
    ["Service"],
    ["Pod"],
    ["Application", "AppProject"],
  ])
})

it("the reason nothing was read prefers rejected kinds, and this failure while the old map is shown", () => {
  const mixed = data({
    unreadable: true,
    failed: [refusal("Namespace", false), refusal("Pod")],
  })
  expect(unreadableReason(mixed, false)).toBe(
    "failed to read Pod: Pod is forbidden",
  )
  expect(unreadableReason(mixed, true)).toBe(
    "failed to read Namespace: Namespace is slow",
  )
  // On a narrowed map, the namespace name is added.
  expect(unreadableReason({ ...mixed, scope: "team-a" }, false)).toBe(
    "failed to read Pod in team-a: Pod is forbidden",
  )
  expect(allRefused(mixed)).toBe(false)
  // Even if only the group list and Argo CD failed for a different reason, re-reading adds nothing
  // to the map.
  expect(
    allRefused(
      data({
        unreadable: true,
        failed: [
          refusal("Namespace"),
          refusal("Pod"),
          refusal("API groups", false),
        ],
      }),
    ),
  ).toBe(true)
  expect(allRefused(data({ failed: [refusal("Pod")] }))).toBe(false)
})

it("a single-namespace map makes a card for that namespace even when empty", () => {
  const model = buildClusterMap(data({ scope: "team-a" }))
  expect(model.scope).toBe("team-a")
  expect(model.namespaces.map(({ name }) => name)).toEqual(["team-a"])
  expect(buildClusterMap(data({})).scope).toBeNull()
  expect(
    buildClusterMap(data({ scope: "gone", missing: true })).namespaces,
  ).toEqual([])
})

it("when a single-namespace map cannot read Namespaces, hides reachability only with label-using policies", () => {
  const gapsWith = (namespaceSelector: unknown, scope: string | null) =>
    buildClusterMap(
      data({
        scope,
        failed: [refusal("Namespace")],
        networkPolicies: [
          object("NetworkPolicy", "team-a", "some", {
            spec: {
              podSelector: {},
              ingress: [{ from: [{ namespaceSelector }] }],
            },
          }),
        ],
      }),
    ).policyGaps
  expect(gapsWith({ matchLabels: { env: "prod" } }, "team-a")).toEqual([
    "Namespace",
  ])
  expect(
    gapsWith(
      { matchExpressions: [{ key: "env", operator: "Exists" }] },
      "team-a",
    ),
  ).toEqual(["Namespace"])
  // An empty selector matches any namespace and does not look at labels.
  expect(gapsWith({}, "team-a")).toEqual([])
  expect(gapsWith(undefined, "team-a")).toEqual([])
  // A map that reads everything does not show it, as before.
  expect(gapsWith({}, null)).toEqual(["Namespace"])
})

it("orders namespaces by name, with the state of the worst workload", () => {
  const model = buildClusterMap(
    data({
      namespaces: [namespaceObject("shop"), namespaceObject("empty")],
      pods: [
        mapPod("shop", "ok"),
        // A lone Pod has no owner to recreate it, so even a failed and finished Pod makes the row
        // and namespace failing.
        mapPod("shop", "bad", {
          status: "Error",
          ready: "0/1",
          phase: "Failed",
        }),
        // A namespace known from resources is shown even if not in the Namespace list.
        mapPod("ops", "tool"),
      ],
      networkPolicies: [
        object("NetworkPolicy", "shop", "deny", {
          spec: { podSelector: {}, policyTypes: ["Ingress"] },
        }),
      ],
    }),
  )

  expect(
    model.namespaces.map(({ name, health, policies }) => [
      name,
      health,
      policies,
    ]),
  ).toEqual([
    ["empty", "idle", []],
    ["ops", "ok", []],
    ["shop", "failing", ["deny"]],
  ])
  expect(model.policyCount).toBe(1)
  // Only running Pods hold whether they are selected by a policy.
  const shop = model.namespaces[2]
  expect(
    shop.workloads.map(({ name, isolation }) => [name, isolation]),
  ).toEqual([
    ["bad", { ingress: [], egress: [] }],
    ["ok", { ingress: ["shop/deny"], egress: [] }],
  ])
})

it("does not show reachability when NetworkPolicy or Namespace is not fully read", () => {
  const pods = [mapPod("shop", "a"), mapPod("shop", "b")]
  // The names of kinds not fully read become sentences shown to the user as is.
  for (const [gap, gaps] of [
    [
      {
        failed: [
          { kind: "NetworkPolicy", reason: "forbidden", partial: false },
        ],
      },
      ["NetworkPolicy"],
    ],
    [{ truncated: ["NetworkPolicy"] }, ["NetworkPolicy"]],
    [
      { failed: [{ kind: "Namespace", reason: "forbidden", partial: false }] },
      ["Namespace"],
    ],
    [{ truncated: ["Namespace"] }, ["Namespace"]],
    [
      { failed: [{ kind: "Pod", reason: "forbidden", partial: false }] },
      ["Pod"],
    ],
    // In the map arriving stage by stage, kinds not yet read are treated the same as kinds that
    // could not be read
    // (do not show "no restriction" while NetworkPolicy has not arrived).
    [
      { pending: ["Service", "Ingress", "NetworkPolicy", "API groups"] },
      ["NetworkPolicy"],
    ],
  ] as [Partial<ClusterMapData>, string[]][]) {
    const model = buildClusterMap(data({ pods, ...gap }))
    expect(model.policy).toBeNull()
    expect(model.policyGaps).toEqual(gaps)
    expect(model.namespaces[0].workloads[0].isolation).toBeNull()
    const subject = subjectOf(model, { type: "pod", uid: "Pod/shop/a" })
    expect(subject && accessMap(model, subject)).toBeNull()
  }
  // Even if other kinds cannot be read, or only Pods were not fully read, the judgment is shown.
  for (const gap of [
    { failed: [{ kind: "Ingress", reason: "forbidden", partial: false }] },
    { truncated: ["Pod"] },
    // Pods whose reading failed midway are judged for the part read.
    {
      failed: [{ kind: "Pod", reason: "timeout", partial: true }],
      truncated: ["Pod"],
    },
  ]) {
    const model = buildClusterMap(data({ pods, ...gap }))
    expect(model.policy).not.toBeNull()
    expect(model.policyGaps).toEqual([])
  }
})

it("filters by name and state", () => {
  const { namespaces } = buildClusterMap(
    data({
      namespaces: [namespaceObject("shop"), namespaceObject("ops")],
      pods: [
        mapPod("shop", "web"),
        mapPod("shop", "api", { status: "Pending", ready: "0/1" }),
        mapPod("ops", "shop-sync"),
        mapPod("ops", "tool"),
      ],
    }),
  )
  const names = (query: string, problemsOnly = false) =>
    filterMap(namespaces, { text: query, problemsOnly: problemsOnly }).map(
      (namespace) => [
        namespace.name,
        namespace.workloads.map((workload) => workload.name),
      ],
    )

  expect(filterMap(namespaces, { text: " ", problemsOnly: false })).toBe(
    namespaces,
  )
  // If the namespace name matches, keep all contents; otherwise filter by workload name.
  expect(names("SHOP")).toEqual([
    ["ops", ["shop-sync"]],
    ["shop", ["api", "web"]],
  ])
  expect(names("", true)).toEqual([["shop", ["api"]]])
  expect(names("web", true)).toEqual([])
})

it("the frame of a filtered namespace card takes the state of the remaining rows", () => {
  const { namespaces } = buildClusterMap(
    data({
      namespaces: [namespaceObject("shop")],
      pods: [
        mapPod("shop", "web"),
        mapPod("shop", "api", { status: "CrashLoopBackOff", ready: "0/1" }),
      ],
    }),
  )
  expect(namespaces[0].health).toBe("failing")
  const shop = (query: string) =>
    filterMap(namespaces, { text: query, problemsOnly: false })[0]
  // If the failing api is hidden, do not make the frame red.
  expect(shop("web").health).toBe("ok")
  expect(shop("api").health).toBe("failing")
  // Switching the ordering keeps the frame color the same.
  expect(
    cardsOf(
      filterMap(namespaces, { text: "web", problemsOnly: false }),
      false,
    )[0].health,
  ).toBe(
    cardsOf(
      filterMap(namespaces, { text: "web", problemsOnly: false }),
      true,
      namespaces,
    )[0].health,
  )
})

it("also filters by names and hosts of Services and Ingresses tied to workloads", () => {
  const { namespaces } = buildClusterMap(
    data({
      workloads: [web, webSet],
      pods: [webPod("a"), mapPod("shop", "tool")],
      services: [
        object("Service", "shop", "storefront", {
          spec: { selector: { app: "web" } },
        }),
      ],
      ingresses: [
        object("Ingress", "shop", "site", {
          spec: {
            rules: [
              {
                host: "shop.example",
                http: {
                  paths: [{ backend: { service: { name: "storefront" } } }],
                },
              },
            ],
          },
        }),
      ],
    }),
  )
  const names = (query: string) =>
    filterMap(namespaces, { text: query, problemsOnly: false }).flatMap(
      (namespace) => namespace.workloads.map((workload) => workload.name),
    )

  expect(names("storefront")).toEqual(["web"])
  expect(names("site")).toEqual(["web"])
  expect(names("shop.example")).toEqual(["web"])
})

it("the selection clears if the target is gone", () => {
  const model = buildClusterMap(
    data({
      namespaces: [namespaceObject("shop")],
      workloads: [web, webSet],
      pods: [
        webPod("a"),
        webPod("b", { status: "Completed", phase: "Succeeded" }),
      ],
    }),
  )

  expect(subjectOf(model, null)).toBeNull()
  expect(subjectOf(model, { type: "namespace", name: "shop" })).toMatchObject({
    kind: "Namespace",
    name: "shop",
    workload: null,
  })
  const workload = subjectOf(model, { type: "workload", key: web.metadata.uid })
  expect(workload).toMatchObject({ kind: "Deployment", name: "web" })
  // Finished Pods are not made traffic targets.
  expect(workload?.pods).toHaveLength(2)
  expect(workload?.live.map((entry) => entry.name)).toEqual(["a"])
  expect(subjectOf(model, { type: "pod", uid: "Pod/shop/b" })).toMatchObject({
    kind: "Pod",
    name: "b",
    live: [],
  })
  // A Pod that was recreated and vanished, a namespace that disappeared.
  expect(subjectOf(model, { type: "pod", uid: "Pod/shop/old" })).toBeNull()
  expect(subjectOf(model, { type: "namespace", name: "gone" })).toBeNull()
  expect(subjectOf(model, { type: "workload", key: "gone" })).toBeNull()
})

it("the Services when a Pod is selected are only those selecting that Pod", () => {
  const store = object("StatefulSet", "shop", "store", {
    spec: { replicas: 2 },
    status: { readyReplicas: 2 },
  })
  const member = (name: string, extra: Partial<MapPod> = {}) =>
    mapPod("shop", name, {
      labels: { app: "store", "statefulset.kubernetes.io/pod-name": name },
      owner: owned("StatefulSet", "store", store.metadata.uid),
      ...extra,
    })
  const service = (name: string, selector: Record<string, string>) =>
    object("Service", "shop", name, { spec: { selector } })
  const model = buildClusterMap(
    data({
      workloads: [store],
      pods: [
        member("store-0"),
        member("store-1"),
        member("store-2", { status: "Completed", phase: "Succeeded" }),
      ],
      services: [
        service("store", { app: "store" }),
        ...["store-0", "store-1"].map((name) =>
          service(name, { "statefulset.kubernetes.io/pod-name": name }),
        ),
      ],
    }),
  )
  const names = (selection: Parameters<typeof subjectOf>[1]) =>
    subjectOf(model, selection)?.services.map((entry) => entry.name)

  // When a workload is selected, everything as before.
  expect(names({ type: "workload", key: store.metadata.uid })).toEqual([
    "store",
    "store-0",
    "store-1",
  ])
  expect(names({ type: "pod", uid: "Pod/shop/store-0" })).toEqual([
    "store",
    "store-0",
  ])
  // Finished Pods do not enter Endpoints even if labels match.
  expect(names({ type: "pod", uid: "Pod/shop/store-2" })).toEqual([])
  expect(names({ type: "namespace", name: "shop" })).toEqual([])
})

it("shows reachability with the selection, with edges only for traffic policies allow", () => {
  const api = mapPod("shop", "api", { labels: { app: "api" } })
  const db = mapPod("shop", "db", { labels: { app: "db" } })
  const model = buildClusterMap(
    data({
      namespaces: ["shop", "ops", "lab"].map(namespaceObject),
      pods: [
        api,
        db,
        mapPod("ops", "tool-1"),
        mapPod("ops", "tool-2", { labels: { app: "tool" } }),
        mapPod("lab", "open"),
      ],
      networkPolicies: [
        object("NetworkPolicy", "shop", "db-ingress", {
          spec: {
            podSelector: { matchLabels: { app: "db" } },
            policyTypes: ["Ingress"],
            ingress: [
              { from: [{ podSelector: { matchLabels: { app: "api" } } }] },
            ],
          },
        }),
        // ops receives traffic only from shop's api.
        object("NetworkPolicy", "ops", "from-api", {
          spec: {
            podSelector: {},
            policyTypes: ["Ingress"],
            ingress: [
              {
                from: [
                  {
                    namespaceSelector: {
                      matchLabels: { "kubernetes.io/metadata.name": "shop" },
                    },
                    podSelector: { matchLabels: { app: "api" } },
                  },
                ],
              },
            ],
          },
        }),
      ],
    }),
  )
  const subject = subjectOf(model, { type: "pod", uid: api.uid })
  if (!subject) throw new Error("subject")
  const access = accessMap(model, subject)
  if (!access) throw new Error("access")

  const states = (key: string) => [
    access.get(key)?.out?.state,
    access.get(key)?.in?.state,
  ]
  expect(states(db.uid)).toEqual(["allowed", "open"])
  expect(states("Pod/ops/tool-1")).toEqual(["allowed", "open"])
  expect(states("Pod/lab/open")).toEqual(["open", "open"])
  // Do not show traffic with itself.
  expect(access.get(api.uid)).toEqual({ out: null, in: null })

  // When it reaches every workload of a namespace, merge into one edge to the card.
  // Neither is drawn for unrestricted traffic (open).
  expect(accessEdges(model.namespaces, access, subject)).toEqual([
    {
      direction: "out",
      target: { type: "namespace", name: "ops" },
      partial: false,
    },
    {
      direction: "out",
      target: { type: "workload", key: db.uid },
      partial: false,
    },
  ])

  // When a namespace is selected, do not draw to the rows inside it.
  const shop = subjectOf(model, { type: "namespace", name: "shop" })
  if (!shop) throw new Error("shop")
  const fromShop = accessMap(model, shop)
  if (!fromShop) throw new Error("fromShop")
  // It reaches api but not db.
  expect(fromShop.get("Pod/ops/tool-1")?.out?.state).toBe("partial")
  expect(accessEdges(model.namespaces, fromShop, shop)).toEqual([
    {
      direction: "out",
      target: { type: "workload", key: "Pod/ops/tool-1" },
      partial: true,
    },
    {
      direction: "out",
      target: { type: "workload", key: "Pod/ops/tool-2" },
      partial: true,
    },
  ])
})

// Makes the selected target and the map edges.
function edgesFor(
  parts: Partial<ClusterMapData>,
  selection: Parameters<typeof subjectOf>[1],
) {
  const model = buildClusterMap(data(parts))
  const subject = subjectOf(model, selection)
  if (!subject) throw new Error("subject")
  const access = accessMap(model, subject)
  if (!access) throw new Error("access")
  return {
    model,
    access,
    edges: accessEdges(model.namespaces, access, subject),
  }
}

const denyIngress = (
  namespace: string,
  name: string,
  extra: Record<string, unknown> = {},
) =>
  object("NetworkPolicy", namespace, name, {
    spec: { podSelector: {}, policyTypes: ["Ingress"], ...extra },
  })

it("in the selected row's namespace, draws per row without merging into the card even when all allowed", () => {
  const api = mapPod("shop", "api", { labels: { app: "api" } })
  // Receives only from api.
  const fromApi = (namespace: string) =>
    denyIngress(namespace, "from-api", {
      ingress: [
        {
          from: [
            {
              namespaceSelector: {},
              podSelector: { matchLabels: { app: "api" } },
            },
          ],
        },
      ],
    })
  const { edges } = edgesFor(
    {
      namespaces: ["shop", "ops"].map(namespaceObject),
      pods: [
        api,
        mapPod("shop", "db"),
        mapPod("shop", "cache"),
        mapPod("ops", "tool-1"),
        mapPod("ops", "tool-2"),
      ],
      networkPolicies: [fromApi("shop"), fromApi("ops")],
    },
    { type: "pod", uid: api.uid },
  )
  expect(edges).toEqual<MapEdge[]>([
    // Another namespace gets one edge to the card, as before.
    {
      direction: "out",
      target: { type: "namespace", name: "ops" },
      partial: false,
    },
    {
      direction: "out",
      target: { type: "workload", key: "Pod/shop/cache" },
      partial: false,
    },
    {
      direction: "out",
      target: { type: "workload", key: "Pod/shop/db" },
      partial: false,
    },
  ])
})

it("traffic from the other side to the selection is an in edge", () => {
  const api = mapPod("shop", "api", { labels: { app: "api" } })
  const db = mapPod("shop", "db", { labels: { app: "db" } })
  const { access, edges } = edgesFor(
    {
      namespaces: ["shop", "ops"].map(namespaceObject),
      pods: [api, db, mapPod("ops", "tool")],
      networkPolicies: [
        denyIngress("shop", "db-ingress", {
          podSelector: { matchLabels: { app: "db" } },
          ingress: [
            { from: [{ podSelector: { matchLabels: { app: "api" } } }] },
          ],
        }),
      ],
    },
    { type: "pod", uid: db.uid },
  )

  expect(access.get(api.uid)?.in?.state).toBe("allowed")
  // Traffic from db to api is unrestricted on both sides, so it is not drawn. ops' tool does not
  // reach db.
  expect(access.get(api.uid)?.out?.state).toBe("open")
  expect(access.get("Pod/ops/tool")?.in?.state).toBe("blocked")
  expect(edges).toEqual([
    {
      direction: "in",
      target: { type: "workload", key: api.uid },
      partial: false,
    },
  ])
})

it("draws no edge to unknown and blocked peers", () => {
  const api = mapPod("shop", "api", { labels: { app: "api" } })
  const { access, edges } = edgesFor(
    {
      namespaces: ["shop", "dev", "lab", "ops"].map(namespaceObject),
      pods: [
        api,
        // There is no accepting rule. api cannot reach it.
        mapPod("lab", "closed"),
        // A Pod using the node network cannot be decided as selected by a policy.
        mapPod("ops", "agent", { hostNetwork: true }),
        mapPod("dev", "open"),
      ],
      networkPolicies: [
        denyIngress("lab", "deny"),
        denyIngress("ops", "deny"),
        // dev receives traffic only from api.
        denyIngress("dev", "from-api", {
          ingress: [
            {
              from: [
                {
                  namespaceSelector: {
                    matchLabels: { "kubernetes.io/metadata.name": "shop" },
                  },
                  podSelector: { matchLabels: { app: "api" } },
                },
              ],
            },
          ],
        }),
      ],
    },
    { type: "pod", uid: api.uid },
  )

  expect(access.get("Pod/lab/closed")?.out?.state).toBe("blocked")
  expect(access.get("Pod/ops/agent")?.out?.state).toBe("unknown")
  expect(edges).toEqual([
    {
      direction: "out",
      target: { type: "workload", key: "Pod/dev/open" },
      partial: false,
    },
  ])
})

it("when results differ by Pod, draws an edge only if some traffic is allowed by policy", () => {
  // Only shop's locked is forbidden outbound traffic.
  const egressDeny = object("NetworkPolicy", "shop", "locked-egress", {
    spec: {
      podSelector: { matchLabels: { app: "locked" } },
      policyTypes: ["Egress"],
    },
  })
  const { access, edges } = edgesFor(
    {
      namespaces: ["shop", "lab", "ops"].map(namespaceObject),
      pods: [
        mapPod("shop", "free", { labels: { app: "free" } }),
        mapPod("shop", "locked", { labels: { app: "locked" } }),
        // An unrestricted Pod. Reached from free without restriction, and blocked from locked.
        mapPod("lab", "open"),
        // Allowed by a policy only from free.
        mapPod("ops", "guarded"),
      ],
      networkPolicies: [
        egressDeny,
        denyIngress("ops", "from-free", {
          ingress: [
            {
              from: [
                {
                  namespaceSelector: {
                    matchLabels: { "kubernetes.io/metadata.name": "shop" },
                  },
                  podSelector: { matchLabels: { app: "free" } },
                },
              ],
            },
          ],
        }),
      ],
    },
    { type: "namespace", name: "shop" },
  )

  expect(access.get("Pod/lab/open")?.out).toMatchObject({
    state: "partial",
    byPolicy: false,
  })
  expect(access.get("Pod/ops/guarded")?.out).toMatchObject({
    state: "partial",
    byPolicy: true,
  })
  expect(edges).toEqual([
    {
      direction: "out",
      target: { type: "workload", key: "Pod/ops/guarded" },
      partial: true,
    },
  ])
})

it("selecting a Deployment Pod draws no edge to siblings and does not count the pair with itself", () => {
  const db = mapPod("shop", "db", { labels: { app: "db" } })
  const parts: Partial<ClusterMapData> = {
    namespaces: [namespaceObject("shop")],
    workloads: [web, webSet],
    networkPolicies: [
      // Allows only traffic among web Pods and from web to db.
      denyIngress("shop", "web-from-web", {
        podSelector: { matchLabels: { app: "web" } },
        ingress: [{ from: [{ podSelector: { matchLabels: { app: "web" } } }] }],
      }),
      denyIngress("shop", "db-from-web", {
        podSelector: { matchLabels: { app: "db" } },
        ingress: [{ from: [{ podSelector: { matchLabels: { app: "web" } } }] }],
      }),
    ],
  }
  const selection = { type: "pod", uid: "Pod/shop/a" } as const

  const both = edgesFor(
    { ...parts, pods: [webPod("a"), webPod("b"), db] },
    selection,
  )
  // The policy allows the sibling b, but it is the same workload, so no edge.
  expect(both.access.get(web.metadata.uid)?.out?.state).toBe("allowed")
  expect(both.edges).toEqual([
    {
      direction: "out",
      target: { type: "workload", key: db.uid },
      partial: false,
    },
  ])

  // If the sibling has finished, the pair is only itself, so no judgment is shown.
  const alone = edgesFor(
    {
      ...parts,
      pods: [
        webPod("a"),
        webPod("b", { status: "Completed", phase: "Succeeded" }),
        db,
      ],
    },
    selection,
  )
  expect(alone.access.get(web.metadata.uid)).toEqual({ out: null, in: null })
})

it("reachability inputs stay the same when only status text changes, and change with labels, IPs or policies", () => {
  const deny = object("NetworkPolicy", "shop", "db-ingress", {
    spec: {
      podSelector: { matchLabels: { app: "db" } },
      policyTypes: ["Ingress"],
    },
  })
  const api = mapPod("shop", "api", { labels: { app: "api" } })
  const db = mapPod("shop", "db", { labels: { app: "db" }, ips: ["10.42.0.2"] })
  const inputsOf = (pods: MapPod[], networkPolicies = [deny]) => {
    const model = buildClusterMap(
      data({ namespaces: [namespaceObject("shop")], pods, networkPolicies }),
    )
    const subject = subjectOf(model, { type: "pod", uid: api.uid })
    if (!subject) throw new Error("subject")
    return accessInputs(model, subject)
  }
  const base = inputsOf([api, db])
  // Restarts counts and readiness do not affect reachability.
  expect(
    inputsOf([
      api,
      {
        ...db,
        restarts: "1",
        ready: "0/1",
        status: "CrashLoopBackOff",
      },
    ]),
  ).toBe(base)
  expect(inputsOf([api, { ...db, labels: { app: "cache" } }])).not.toBe(base)
  expect(inputsOf([api, { ...db, ips: ["10.42.0.3"] }])).not.toBe(base)
  expect(
    inputsOf([api, db, mapPod("shop", "db-2", { labels: { app: "db" } })]),
  ).not.toBe(base)
  expect(inputsOf([api, db], [])).not.toBe(base)
})

it("grouped by Application, does not merge edges to a namespace with rows moved to Application cards", () => {
  const api = mapPod("shop", "api", { labels: { app: "api" } })
  const model = buildClusterMap(
    data({
      namespaces: ["shop", "ops", "lab"].map(namespaceObject),
      pods: [
        api,
        mapPod("ops", "tool-1"),
        mapPod("ops", "tool-2"),
        mapPod("lab", "lab-1"),
        mapPod("lab", "lab-2"),
      ],
      // ops and lab receive traffic only from shop's api.
      networkPolicies: ["ops", "lab"].map((namespace) =>
        object("NetworkPolicy", namespace, "from-api", {
          spec: {
            podSelector: {},
            policyTypes: ["Ingress"],
            ingress: [
              {
                from: [
                  {
                    namespaceSelector: {
                      matchLabels: { "kubernetes.io/metadata.name": "shop" },
                    },
                    podSelector: { matchLabels: { app: "api" } },
                  },
                ],
              },
            ],
          },
        }),
      ),
      // tools manages all of ops' workloads and only lab-1 among lab's.
      argoCd: {
        applications: [
          object("Application", "argocd", "tools", {
            spec: {
              destination: { server: "https://kubernetes.default.svc" },
            },
            status: {
              resources: [
                ["ops", "tool-1"],
                ["ops", "tool-2"],
                ["lab", "lab-1"],
              ].map(([namespace, name]) => ({ kind: "Pod", namespace, name })),
            },
          }),
        ],
        applicationSets: [],
        appProjects: [],
      },
    }),
  )
  const subject = subjectOf(model, { type: "pod", uid: api.uid })
  if (!subject) throw new Error("subject")
  const access = accessMap(model, subject)
  if (!access) throw new Error("access")
  const edge = (target: MapEdge["target"]): MapEdge => ({
    direction: "out",
    target,
    partial: false,
  })

  // When ordered by namespace, merge into one edge to the namespace card.
  expect(accessEdges(model.namespaces, access, subject)).toEqual([
    edge({ type: "namespace", name: "lab" }),
    edge({ type: "namespace", name: "ops" }),
  ])
  // Ordering by Application removes the ops card and leaves only lab-2 in the lab card.
  // Neither namespace card represents everything, so draw one edge to each row.
  expect(
    cardsOf(model.namespaces, true).map((card) => [
      card.id,
      card.rows.map((row) => row.key),
    ]),
  ).toEqual([
    [
      applicationKey("argocd", "tools"),
      ["Pod/lab/lab-1", "Pod/ops/tool-1", "Pod/ops/tool-2"],
    ],
    ["argocd", [applicationKey("argocd", "tools")]],
    ["lab", ["Pod/lab/lab-2"]],
    ["shop", ["Pod/shop/api"]],
  ])
  expect(accessEdges(model.namespaces, access, subject, true)).toEqual([
    edge({ type: "workload", key: "Pod/lab/lab-1" }),
    edge({ type: "workload", key: "Pod/lab/lab-2" }),
    edge({ type: "workload", key: "Pod/ops/tool-1" }),
    edge({ type: "workload", key: "Pod/ops/tool-2" }),
  ])
})

it("only listed kinds can be opened in the detail pane", () => {
  expect(refOf("Deployment", "shop", "web")).toMatchObject({
    kind: { plural: "deployments", group: "apps" },
    namespace: "shop",
    name: "web",
  })
  expect(refOf("Rollout", "shop", "canary")).toBeNull()
})

it("a CRD owner with a built-in kind name is a row by its group and is not opened as the built-in", () => {
  // Pods owned by a Volcano Job (batch.volcano.sh), and Pods owned by an apps/v1 ReplicaSet that
  // was not fully read.
  const owner = (apiVersion: string, kind: string, name: string): MapOwner => ({
    apiVersion,
    kind,
    name,
    uid: `${apiVersion}/${name}`,
    controller: true,
  })
  const application = (name: string, group: string) =>
    object("Application", "argocd", name, {
      spec: {
        destination: {
          server: "https://kubernetes.default.svc",
          namespace: "shop",
        },
      },
      status: {
        resources: [{ group, kind: "Job", namespace: "shop", name: "train" }],
      },
    })
  const model = buildClusterMap(
    data({
      pods: [
        mapPod("shop", "train-0", {
          owner: owner("batch.volcano.sh/v1alpha1", "Job", "train"),
        }),
        mapPod("shop", "web-5d-a", {
          owner: owner("apps/v1", "ReplicaSet", "web-5d"),
        }),
      ],
      argoCd: {
        applications: [
          application("volcano", "batch.volcano.sh"),
          application("batch", "batch"),
        ],
        applicationSets: [],
        appProjects: [],
      },
    }),
  )
  const [train, web] =
    model.namespaces.find((namespace) => namespace.name === "shop")
      ?.workloads ?? []
  expect([train.kind, train.group, web.kind, web.group]).toEqual([
    "Job",
    "batch.volcano.sh",
    "ReplicaSet",
    "apps",
  ])
  // Argo CD marks are attached only for Applications matching up to the group.
  expect(train.argo.map((mark) => mark.name)).toEqual(["volcano"])

  const opened = (selection: Parameters<typeof subjectOf>[1]) => {
    const subject = subjectOf(model, selection)
    if (!subject) throw new Error("subject")
    return refOf(subject.kind, subject.namespace, subject.name, subject.group)
  }
  // Do not open a same-named batch/v1 Job.
  expect(opened({ type: "workload", key: train.key })).toBeNull()
  // Even if the owner is a CRD, a Pod opens as a Pod.
  expect(opened({ type: "pod", uid: train.pods[0].uid })).toMatchObject({
    kind: { kind: "Pod", group: "" },
    name: "train-0",
  })
  // An unread built-in owner can be opened because the group is known from apiVersion.
  expect(opened({ type: "workload", key: web.key })).toMatchObject({
    kind: { kind: "ReplicaSet", group: "apps" },
    namespace: "shop",
    name: "web-5d",
  })
})

it("non-namespaced kinds open with null namespace, and namespaced kinds without one do not open", () => {
  expect(refOf("Namespace", "", "shop", "")).toMatchObject({
    kind: { kind: "Namespace" },
    namespace: null,
    name: "shop",
  })
  // Even if a namespace comes along, do not use it for kinds without namespaces.
  expect(
    refOf("StorageClass", "argocd", "fast", "storage.k8s.io"),
  ).toMatchObject({ kind: { kind: "StorageClass" }, namespace: null })
  expect(refOf("ConfigMap", "", "settings", "")).toBeNull()
})

it("Pods of a cluster-scoped owner are separate rows per namespace", () => {
  const owner: MapOwner = {
    apiVersion: "example.com/v1",
    kind: "Cluster",
    name: "main",
    uid: "cluster-1",
    controller: true,
  }
  const parts = {
    pods: [
      mapPod("a", "main-0", { owner, labels: { app: "main" } }),
      mapPod("b", "main-0", { owner, labels: { app: "main" } }),
    ],
    services: [
      object("Service", "b", "main", { spec: { selector: { app: "main" } } }),
    ],
  }
  const rows = (namespace: string) =>
    workloadsOf(parts, namespace).map(({ name, pods, services }) => [
      name,
      pods.map((entry) => entry.namespace),
      services.map((service) => service.name),
    ])

  expect(rows("a")).toEqual([["main", ["a"], []]])
  expect(rows("b")).toEqual([["main", ["b"], ["main"]]])
})

it("returns the still-unknown parts of a map arriving stage by stage", () => {
  const workloads = ["Deployment", "StatefulSet", "DaemonSet", "ReplicaSet"]
  const rest = ["Service", "Ingress", "NetworkPolicy", "API groups"]
  expect(
    pendingParts(
      data({ pending: [...workloads, "Job", "CronJob", "Pod", ...rest] }),
    ),
  ).toEqual({ loading: true, rows: true, pods: true })
  expect(pendingParts(data({ pending: ["Pod", ...rest] }))).toEqual({
    loading: true,
    rows: false,
    pods: true,
  })
  expect(pendingParts(data({ pending: rest }))).toEqual({
    loading: true,
    rows: false,
    pods: false,
  })
  // A map that has finished reading (no pending).
  expect(pendingParts(data({}))).toEqual({
    loading: false,
    rows: false,
    pods: false,
  })
})

it("adds the red reason to the count: a stopped Deployment shows stalled even if counts match, and a ReplicaSet shows replica failure", () => {
  const failed = (kind: string, type: string, status: string) =>
    healthsOf({
      workloads: [
        object(kind, "shop", "web", {
          spec: { replicas: 2 },
          status: {
            readyReplicas: 2,
            updatedReplicas: 1,
            conditions: [{ type, status, reason: "ProgressDeadlineExceeded" }],
          },
        }),
      ],
    })
  expect(failed("Deployment", "Progressing", "False")).toEqual([
    ["failing", "2/2 ready · stalled"],
  ])
  expect(failed("ReplicaSet", "ReplicaFailure", "True")).toEqual([
    ["failing", "2/2 ready · replica failure"],
  ])
})
