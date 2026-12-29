import { describe, expect, it } from "vitest"
import type { ResourceTable } from "@/domain/resource"
import { fakeRevision } from "@/domain/tests/fake-revision"
import {
  differingDigests,
  hasOldPods,
  imageIdNotes,
  podUsageOf,
  readyUpdated,
  revisionRows,
  sharedByFailing,
  type WorkloadPods,
  workloadPods,
} from "@/domain/workload-pods"

const digest = (char: string) => `sha256:${char.repeat(64)}`

interface Fake {
  name: string
  status?: string
  ready?: string
  owner?: { kind: string; uid: string } | null
  revision?: string
  node?: string
  image?: string
  imageId?: string
  phase?: string
  deleting?: boolean
}
const tableOf = (pods: Fake[], truncated = false): ResourceTable => ({
  columns: ["Name", "Ready", "Status", "Restarts"],
  truncated,
  rows: pods.map((pod) => ({
    key: pod.name,
    name: pod.name,
    namespace: "shop",
    cells: [
      pod.name,
      pod.ready ?? (pod.status ? "0/1" : "1/1"),
      pod.status ?? "Running",
      "2 (5m ago)",
    ],
    object: {
      metadata: {
        labels: { "controller-revision-hash": pod.revision ?? "db-1" },
        ...(pod.deleting && { deletionTimestamp: "2026-12-01T00:00:00Z" }),
        ownerReferences:
          pod.owner === null
            ? []
            : [
                {
                  apiVersion: "apps/v1",
                  controller: true,
                  kind: "StatefulSet",
                  uid: "w1",
                  ...pod.owner,
                },
              ],
      },
      spec: {
        nodeName: pod.node ?? "n1",
        containers: [{ name: "app", image: pod.image ?? "web:1" }],
      },
      status: {
        phase: pod.phase ?? "Running",
        containerStatuses: [{ name: "app", imageID: pod.imageId ?? "" }],
      },
    },
  })),
})
const workload = (kind: string, apiVersion = "apps/v1") => ({
  apiVersion,
  kind,
  metadata: { uid: "w1" },
})
const statefulSetPods = (pods: Fake[], newest = "db-2", truncated = false) =>
  workloadPods(workload("StatefulSet"), tableOf(pods, truncated), null, {
    newest,
  })
const names = ({ pods }: WorkloadPods) => pods.map(({ row }) => row.name)

describe("grouping by owner", () => {
  it.each(["StatefulSet", "DaemonSet", "ReplicaSet"])(
    "%s keeps only what the object's uid manages, counting the rest",
    (kind) => {
      const found = workloadPods(
        workload(kind),
        tableOf([
          { name: "mine" },
          { name: "recreated", owner: { kind, uid: "w0" } },
          { name: "single", owner: null },
        ]),
        null,
        { newest: null },
      )
      expect(names(found)).toEqual(["mine"])
      expect(found).toMatchObject({ others: 2, unknown: 0 })
    },
  )

  const replicaSets: ResourceTable = {
    columns: [],
    truncated: false,
    rows: ["w1", "w2"].map((uid) => ({
      key: uid,
      name: uid,
      namespace: "shop",
      cells: [],
      object: {
        metadata: {
          uid: `rs-${uid}`,
          ownerReferences: [{ controller: true, uid }],
        },
      },
    })),
  }
  const pods = tableOf([
    { name: "mine", owner: { kind: "ReplicaSet", uid: "rs-w1" } },
    { name: "other", owner: { kind: "ReplicaSet", uid: "rs-w2" } },
    { name: "brand-new", owner: { kind: "ReplicaSet", uid: "rs-new" } },
  ])

  it("Deployment traces ReplicaSets, keeping Pods of unlisted ReplicaSets as unverifiable", () => {
    const found = workloadPods(workload("Deployment"), pods, replicaSets, {
      newest: "rs-w1",
    })
    expect(found.pods.map(({ row, owned }) => [row.name, owned])).toEqual([
      ["mine", true],
      ["brand-new", false],
    ])
    expect(found).toMatchObject({ others: 1, unknown: 1 })
  })

  it("does not mark new or old on unverifiable Pods or Pods of revisions not in the read list", () => {
    const { pods: unread } = workloadPods(workload("Deployment"), pods, null, {
      newest: "rs-w1",
    })
    expect(unread.map(({ isNew }) => isNew)).toEqual([null, null, null])
    const { pods: read } = workloadPods(
      workload("Deployment"),
      pods,
      replicaSets,
      {
        newest: "rs-w1",
        owned: [fakeRevision("rs-w1", 1)],
      },
    )
    expect(read.map(({ row, isNew }) => [row.name, isNew])).toEqual([
      ["mine", true],
      ["brand-new", null],
    ])
  })

  it("removes none for Deployments with unreadable ReplicaSets or CRDs with unknown rules", () => {
    for (const object of [
      workload("Deployment"),
      workload("Rollout", "argoproj.io/v1alpha1"),
    ])
      expect(workloadPods(object, pods, null, { newest: null })).toMatchObject({
        others: 0,
        unknown: 3,
      })
  })
})

it("orders failed, in-between, healthy, finished, and extracts only restart counts", () => {
  const found = statefulSetPods([
    { name: "ok" },
    { name: "done", status: "Completed", phase: "Succeeded" },
    { name: "starting", status: "ContainerCreating" },
    { name: "failing", status: "CrashLoopBackOff" },
  ])
  expect(names(found)).toEqual(["failing", "starting", "ok", "done"])
  expect(found.pods[0].restarts).toBe(2)
})

it("marks new and old only when old-revision Pods exist, not if only undecidable Pods", () => {
  expect(hasOldPods(statefulSetPods([{ name: "a" }]))).toBe(true)
  expect(hasOldPods(statefulSetPods([{ name: "a", revision: "db-2" }]))).toBe(
    false,
  )
  expect(
    hasOldPods(
      workloadPods(
        workload("StatefulSet"),
        tableOf([{ name: "a" }, { name: "b", revision: "db-2" }]),
        null,
        { newest: null },
      ),
    ),
  ).toBe(false)
})

it("counts per revision, separating terminating and excluding finished; shows new revision even without Pods", () => {
  const revisions = {
    owned: [fakeRevision("db-3", 3), fakeRevision("db-1", 1)],
    newest: "db-3",
  }
  const found = statefulSetPods(
    [
      { name: "a", revision: "db-1" },
      { name: "b", revision: "db-1", status: "Terminating", deleting: true },
      { name: "c", revision: "db-1", status: "Evicted", phase: "Failed" },
      { name: "d", revision: "db-2", status: "Pending" },
    ],
    "db-3",
  )
  const rows = revisionRows({ ...revisions, note: "", pending: false }, found)
  expect(
    rows.map(({ label, isNew, ready, pods, terminating }) => [
      label,
      isNew,
      ready,
      pods,
      terminating,
    ]),
  ).toEqual([
    ["3", true, 0, 0, 0],
    ["1", false, 1, 1, 1],
    // For revisions not in the list, show the key instead of the number.
    ["db-2", false, 0, 1, 0],
  ])
  expect(readyUpdated(found)).toBe(0)
  expect(readyUpdated(statefulSetPods([{ name: "a", revision: "db-2" }]))).toBe(
    1,
  )
})

describe("what failing Pods have in common", () => {
  const owned = [fakeRevision("db-1", 41), fakeRevision("db-2", 42)]
  const shared = (pods: Fake[], truncated = false) =>
    sharedByFailing(statefulSetPods(pods, "db-2", truncated), { owned })
  const crash = { status: "CrashLoopBackOff" }

  it("successfully finished Pods are also compared", () => {
    const done = { status: "Completed", phase: "Succeeded" }
    const failing = [
      { name: "a", node: "n7", ...crash },
      { name: "b", node: "n7", ...crash },
    ]
    const other = { name: "d", node: "n1" }
    expect(
      shared([...failing, { name: "c", node: "n7", ...done }, other]),
    ).toBeNull()
    expect(
      shared([...failing, { name: "c", node: "n2", ...done }, other]),
    ).toBe("All 2 failing pods run on n7. No healthy pod does.")
  })

  it("writes only Nodes common to all and absent from healthy Pods", () => {
    expect(
      shared([
        { name: "a", node: "n7", ...crash },
        { name: "b", node: "n7", ...crash },
        { name: "c", node: "n1" },
      ]),
    ).toBe("All 2 failing pods run on n7. No healthy pod does.")
    expect(
      shared([
        { name: "a", node: "n7", ...crash },
        { name: "b", node: "n7", ...crash },
        { name: "c", node: "n7" },
      ]),
    ).toBeNull()
  })

  it("if the revision is shared, does not repeat the naturally differing image and digest", () => {
    const fresh = {
      node: "n7",
      revision: "db-2",
      image: "web:2",
      imageId: `web@${digest("b")}`,
      ...crash,
    }
    expect(
      shared([{ name: "a", ...fresh }, { name: "b", ...fresh }, { name: "c" }]),
    ).toBe(
      "All 2 failing pods run on n7 and use revision 42. No healthy pod does either.",
    )
  })

  it("writes a digest if only it is shared within the same revision", () => {
    const pod = (name: string, char: string) => ({
      name,
      imageId: `docker.io/web@${digest(char)}`,
    })
    expect(
      shared([
        { ...pod("a", "b"), ...crash },
        { ...pod("b", "b"), ...crash },
        pod("c", "a"),
      ]),
    ).toBe(
      "All 2 failing pods use image ID sha256:bbbbbbbbbbbb… for web:1. No healthy pod does.",
    )
  })

  it("writes nothing with one failure, zero healthy, a cut-off list or Pods of unknown owner", () => {
    const failing = [
      { name: "a", node: "n7", ...crash },
      { name: "b", node: "n7", ...crash },
    ]
    const healthy = { name: "c", node: "n1" }
    expect(shared([failing[0], healthy])).toBeNull()
    expect(shared(failing)).toBeNull()
    // Pods in between count as neither healthy nor failed.
    expect(
      shared([...failing, { ...healthy, status: "ContainerCreating" }]),
    ).toBeNull()
    expect(shared([...failing, healthy], true)).toBeNull()
    expect(
      sharedByFailing(
        workloadPods(
          workload("Deployment"),
          tableOf([...failing, healthy]),
          null,
          { newest: null },
        ),
        { owned: [] },
      ),
    ).toBeNull()
  })
})

describe("digest differences of the same image", () => {
  const notes = (pods: Fake[], truncated = false) =>
    imageIdNotes(statefulSetPods(pods, "db-2", truncated))
  const pod = (name: string, imageId: string, image = "web:latest") => ({
    name,
    imageId,
    image,
  })

  it("writes Pod counts and names per value, ignoring prefix differences in names", () => {
    expect(
      notes([
        pod("a", `docker.io/web@${digest("a")}`),
        pod("b", `docker-pullable://web@${digest("a")}`),
        pod("c", `docker.io/web@${digest("b")}`),
      ]),
    ).toEqual([
      "2 image IDs for web:latest: sha256:aaaaaaaaaaaa… on 2 pods (a, b), sha256:bbbbbbbbbbbb… on 1 pod (c).",
    ])
  })

  it("does not compare different image strings, digest-pinned images or unpulled containers", () => {
    expect(
      notes([
        pod("a", `web@${digest("a")}`, "web:1"),
        pod("b", `web@${digest("b")}`, "web:2"),
        pod("c", `web@${digest("a")}`, "web@sha256:x"),
        pod("d", `web@${digest("b")}`, "web@sha256:x"),
        pod("e", "", "web:1"),
      ]),
    ).toEqual([])
  })

  it("for values of differing shapes, only says they cannot be compared", () => {
    expect(
      notes([
        pod("a", `web@${digest("a")}`),
        pod("b", digest("b")),
        pod("c", `web@${digest("a")}`),
      ]),
    ).toEqual([
      "1 pod of web:latest reports an image ID that cannot be compared.",
    ])
  })

  it("if the list is cut off, adds that only read Pods were compared", () => {
    expect(
      notes([pod("a", `w@${digest("a")}`), pod("b", `w@${digest("b")}`)], true),
    ).toHaveLength(2)
  })
})

describe("usage of the container nearest limits", () => {
  const container = (name: string, resources: object) => ({ name, resources })
  const used = (name: string, cpu: string, memory: string) => ({
    name,
    usage: { cpu, memory },
  })
  const view = (containers: object[], measured: object[]) =>
    podUsageOf({ spec: { containers } }, { containers: measured })

  it("picks the largest share among containers, CPU and memory", () => {
    const limited = (cpu: string, memory: string) => ({
      limits: { cpu, memory },
    })
    const found = view(
      [
        container("app", limited("1", "1Gi")),
        container("proxy", limited("100m", "64Mi")),
      ],
      [used("app", "100m", "512Mi"), used("proxy", "90000000n", "8Mi")],
    )
    expect(found).toMatchObject({
      caption: "proxy CPU",
      cell: { text: "90m", limit: "100m" },
    })
    expect(found?.ratio).toBeCloseTo(0.9)
  })

  it("if only some containers have limits, picks among them; nothing if unmeasured", () => {
    const containers = [
      container("app", {}),
      container("proxy", { limits: { memory: "64Mi" } }),
    ]
    expect(
      view(containers, [used("app", "1", "9Gi"), used("proxy", "1", "32Mi")]),
    ).toMatchObject({ caption: "proxy memory", ratio: 0.5 })
    expect(view(containers, [used("app", "1", "9Gi")])).toBeNull()
  })

  it("with no limits anywhere, shows total memory with requests", () => {
    expect(
      view(
        [
          container("app", { requests: { memory: "100Mi" } }),
          container("log", {}),
        ],
        [used("app", "1", "64Mi"), used("log", "1", "16Mi")],
      ),
    ).toMatchObject({
      caption: "memory, no limits",
      ratio: null,
      cell: { text: "80Mi", request: "100Mi", limit: null },
    })
  })

  it("null if there is no usage yet", () => {
    expect(podUsageOf({}, undefined)).toBeNull()
  })
})

it("returns digests per Pod only when they differ among Pods of the same image", () => {
  const pod = (name: string, imageId: string, image = "reg/web:1") => ({
    name,
    imageId,
    image,
  })
  const digests = (pods: Parameters<typeof statefulSetPods>[0]) => [
    ...differingDigests(statefulSetPods(pods, "db-2").pods).values(),
  ]
  expect(
    digests([
      pod("a", `web@${digest("a")}`),
      pod("b", `web@${digest("b")}`),
      pod("c", digest("c")),
    ]),
  ).toEqual(["sha256:aaaaaaaaaaaa…", "sha256:bbbbbbbbbbbb…"])
  expect(
    digests([pod("a", `web@${digest("a")}`), pod("b", `web@${digest("a")}`)]),
  ).toEqual([])
  // Different images naturally have different digests, so not shown.
  expect(
    digests([
      pod("a", `web@${digest("a")}`),
      pod("b", `web@${digest("b")}`, "reg/web:2"),
    ]),
  ).toEqual([])
})
