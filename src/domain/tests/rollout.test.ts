import { describe, expect, it } from "vitest"
import type { ResourceTable } from "@/domain/resource"
import {
  revisionKeyOf,
  revisionStamp,
  revisionsOf,
  rolloutKindOf,
  rolloutStatus,
} from "@/domain/rollout"

const condition = (type: string, status: string, reason = "") => ({
  type,
  status,
  reason,
})
const objectOf =
  (kind: string) =>
  (spec: object, status: object, metadata: object = {}) => ({
    apiVersion: "apps/v1",
    kind,
    metadata: { uid: "w1", generation: 2, ...metadata },
    spec: { replicas: 3, ...spec },
    status: { observedGeneration: 2, ...status },
  })
const deployment = objectOf("Deployment")
const statefulSet = objectOf("StatefulSet")
const daemonSet = objectOf("DaemonSet")
const all = {
  replicas: 3,
  updatedReplicas: 3,
  readyReplicas: 3,
  availableReplicas: 3,
}
const daemons = (desired: number, updated: number, current = desired) => ({
  desiredNumberScheduled: desired,
  currentNumberScheduled: current,
  updatedNumberScheduled: updated,
  numberAvailable: current,
})
const partition = (value: number) => ({
  updateStrategy: {
    type: "RollingUpdate",
    rollingUpdate: { partition: value },
  },
})
const onDelete = { updateStrategy: { type: "OnDelete" } }

describe("rolloutStatus", () => {
  it.each<[string, object, string, string, string]>([
    [
      "does not use the previous revision's counts or deadline expiry while the latest change is unread",
      deployment(
        {},
        {
          ...all,
          observedGeneration: 1,
          conditions: [
            condition("Progressing", "False", "ProgressDeadlineExceeded"),
            condition("ReplicaFailure", "True", "FailedCreate"),
          ],
        },
      ),
      "unobserved",
      "progressing",
      "Waiting for the controller to observe the latest change",
    ],
    [
      "treats it as stalled, since observedGeneration does not advance while a new ReplicaSet cannot be created",
      deployment(
        {},
        {
          ...all,
          observedGeneration: 1,
          conditions: [
            condition("Progressing", "False", "ReplicaSetCreateError"),
          ],
        },
      ),
      "stalled",
      "failing",
      "Waiting for the controller to observe the latest change",
    ],
    [
      "expired",
      deployment(
        {},
        {
          ...all,
          replicas: 4,
          updatedReplicas: 1,
          conditions: [
            condition("Progressing", "False", "ProgressDeadlineExceeded"),
          ],
        },
      ),
      "stalled",
      "failing",
      "1 of 3 updated",
    ],
    [
      "cannot create Pods",
      deployment({}, { conditions: [condition("ReplicaFailure", "True")] }),
      "stalled",
      "failing",
      "0 of 3 updated, 0 of 3 available",
    ],
    [
      "does not call it stalled when paused after the deadline expired",
      deployment(
        { paused: true },
        {
          ...all,
          updatedReplicas: 1,
          conditions: [
            condition("Progressing", "False", "ProgressDeadlineExceeded"),
          ],
        },
      ),
      "paused",
      "idle",
      "Paused: 1 of 3 updated",
    ],
    [
      "notes a shortfall in available replicas even while paused",
      deployment({ paused: true }, { ...all, availableReplicas: 2 }),
      "paused",
      "idle",
      "Paused: 3 of 3 updated, 2 of 3 available",
    ],
    [
      "0 replicas",
      deployment({ replicas: 0 }, {}),
      "empty",
      "idle",
      "Scaled to zero",
    ],
    [
      "Pods remaining after scaling to 0",
      deployment({ replicas: 0 }, { replicas: 1 }),
      "empty",
      "idle",
      "Scaled to zero, 1 pod remaining",
    ],
    [
      "a DaemonSet with no Node to place on",
      daemonSet({}, daemons(0, 0)),
      "empty",
      "idle",
      "No pods desired",
    ],
    [
      "an update with old Pods remaining",
      deployment({}, { ...all, replicas: 4, updatedReplicas: 1 }),
      "updating",
      "progressing",
      "Updating: 1 of 3 updated",
    ],
    [
      "enough are updated but old Pods remain",
      deployment({}, { ...all, replicas: 4 }),
      "updating",
      "progressing",
      "Updating: 3 of 3 updated, 1 old pod remaining",
    ],
    [
      "no old Pods, waiting for creation",
      deployment(
        { replicas: 8 },
        { replicas: 5, updatedReplicas: 5, availableReplicas: 5 },
      ),
      "waiting",
      "progressing",
      "Waiting for pods: 5 of 8 created",
    ],
    [
      "all are new and only the available count is short",
      deployment({}, { ...all, availableReplicas: 2 }),
      "unavailable",
      "progressing",
      "All pods are updated, 2 of 3 available",
    ],
    [
      "finished",
      deployment({}, all),
      "done",
      "ok",
      "Up to date: 3 of 3 available",
    ],
    [
      "partition: 0 is the default, not a setting that stops updates",
      statefulSet(partition(0), all),
      "done",
      "ok",
      "Up to date: 3 of 3 available",
    ],
    [
      "partition: 0 with too few available",
      statefulSet(partition(0), { ...all, availableReplicas: 1 }),
      "unavailable",
      "progressing",
      "All pods are updated, 1 of 3 available",
    ],
    [
      "done when all are on the new revision even with a partition",
      statefulSet(partition(2), all),
      "done",
      "ok",
      "Up to date: 3 of 3 available",
    ],
    [
      "updated up to the partition count",
      statefulSet(partition(2), { ...all, updatedReplicas: 1 }),
      "held",
      "idle",
      "Partition 2: 1 of 1 pods updated as configured",
    ],
    [
      "Pods updated under a partition are not ready",
      statefulSet(partition(2), {
        ...all,
        updatedReplicas: 1,
        availableReplicas: 2,
      }),
      "held",
      "idle",
      "Partition 2: 1 of 1 pods updated as configured, 2 of 3 available",
    ],
    [
      "partition at or above the replica count",
      statefulSet(partition(5), { ...all, updatedReplicas: 0 }),
      "held",
      "idle",
      "Partition 5: an update replaces no pods",
    ],
    [
      "partway through updating up to the partition",
      statefulSet(partition(1), { ...all, updatedReplicas: 1 }),
      "updating",
      "progressing",
      "Updating: 1 of 2 updated",
    ],
    [
      "old Pods remain with OnDelete",
      statefulSet(onDelete, { ...all, updatedReplicas: 1 }),
      "held",
      "idle",
      "Update strategy is OnDelete: 1 of 3 updated. Delete an old pod to update it.",
    ],
    [
      "after replacing all under OnDelete, shows no delete guidance even if currentRevision has not advanced",
      statefulSet(onDelete, {
        ...all,
        currentRevision: "a",
        updateRevision: "b",
      }),
      "done",
      "ok",
      "Up to date: 3 of 3 available",
    ],
    [
      "a newly created OnDelete StatefulSet",
      statefulSet(onDelete, {
        replicas: 1,
        updatedReplicas: 1,
        availableReplicas: 1,
      }),
      "waiting",
      "progressing",
      "Waiting for pods: 1 of 3 created",
    ],
    [
      "an OnDelete DaemonSet right after adding a Node",
      daemonSet(onDelete, daemons(3, 2, 2)),
      "waiting",
      "progressing",
      "Waiting for pods: 2 of 3 created",
    ],
    [
      "a Recreate StatefulSet has Progressing False after finishing normally",
      statefulSet(
        { updateStrategy: { type: "Recreate" } },
        {
          ...all,
          conditions: [condition("Progressing", "False", "RecreateCompleted")],
        },
      ),
      "done",
      "ok",
      "Up to date: 3 of 3 available",
    ],
  ])("%s", (_, object, phase, tone, text) => {
    expect(rolloutStatus(object)).toMatchObject({ phase, tone, text })
  })

  it("writes running updated Pods as available for Deployment and ready otherwise", () => {
    const status = { ...all, replicas: 4, updatedReplicas: 1 }
    expect(rolloutStatus(deployment({}, status), 0)?.text).toBe(
      "Updating: 1 of 3 updated, 0 updated pods available",
    )
    expect(rolloutStatus(daemonSet({}, daemons(3, 1)), 1)?.text).toBe(
      "Updating: 1 of 3 updated, 1 updated pod ready",
    )
  })

  it("writes stopping settings separately only when the text does not already mention them", () => {
    const settings = (object: object) => rolloutStatus(object)?.settings
    expect(settings(deployment({ paused: true }, all))).toEqual([])
    expect(
      settings(
        deployment(
          { paused: true },
          { conditions: [condition("ReplicaFailure", "True")] },
        ),
      ),
    ).toEqual(["Paused: template changes are not rolled out."])
    expect(settings(statefulSet(partition(0), all))).toEqual([])
    // Even if ordinals start at 2, the number kept stays the partition.
    const numbered = (count: number, updated: number) =>
      statefulSet(
        { ...partition(count), ordinals: { start: 2 } },
        { ...all, updatedReplicas: updated },
      )
    expect(rolloutStatus(numbered(3, 0))?.text).toBe(
      "Partition 3: an update replaces no pods",
    )
    expect(rolloutStatus(numbered(1, 2))?.text).toBe(
      "Partition 1: 2 of 2 pods updated as configured",
    )
    expect(settings(numbered(1, 3))).toEqual([
      "Partition 1: an update leaves the first pod on the old revision.",
    ])
    expect(settings(statefulSet(partition(2), all))).toEqual([
      "Partition 2: an update leaves the first 2 pods on the old revision.",
    ])
    expect(settings(daemonSet(onDelete, daemons(1, 1)))).toEqual([
      "Update strategy is OnDelete: pods are updated only when they are deleted.",
    ])
  })

  it("judges only the three kinds in the apps group", () => {
    expect(rolloutKindOf(deployment({}, {}))).toBe("Deployment")
    for (const [apiVersion, kind] of [
      ["apps/v1", "ReplicaSet"],
      ["example.com/v1", "Deployment"],
      ["batch/v1", "Job"],
    ])
      expect(rolloutStatus({ apiVersion, kind })).toBeNull()
  })
})

const template = (image: string, labels = {}) => ({
  metadata: { labels: { app: "web", ...labels } },
  spec: { containers: [{ name: "app", image }] },
})
const owned = (uid = "w1") => ({
  ownerReferences: [{ controller: true, uid, kind: "Deployment" }],
})
const tableOf = (
  objects: { name: string; object: object }[],
): ResourceTable => ({
  columns: [],
  rows: objects.map(({ name, object }) => ({
    key: name,
    name,
    namespace: "shop",
    cells: [],
    object,
  })),
  truncated: false,
})
const replicaSet = (
  name: string,
  number: number,
  image: string,
  created = "2026-12-01T00:00:00Z",
  owner = "w1",
) => ({
  name,
  object: {
    metadata: {
      ...owned(owner),
      uid: name,
      creationTimestamp: created,
      annotations: { "deployment.kubernetes.io/revision": String(number) },
    },
    // Treated as the same template even if field order differs or unset fields are null.
    spec: {
      template: {
        spec: { containers: [{ image, name: "app" }], nodeName: null },
        metadata: { labels: { "pod-template-hash": name, app: "web" } },
      },
    },
    status: { availableReplicas: 2 },
  },
})

describe("revisionsOf", () => {
  const web = (image: string, status: object = all, spec: object = {}) =>
    deployment({ template: template(image), ...spec }, status)

  it("decides the newest side of a Deployment by template match, not number", () => {
    const table = tableOf([
      replicaSet("rs-a", 41, "web:1"),
      replicaSet("rs-b", 42, "web:2"),
    ])
    // Rolling back to the previous template while paused does not increment the number.
    const found = revisionsOf(web("web:1", all, { paused: true }), table, true)
    expect(found.newest).toBe("rs-a")
    expect(found.owned.map(({ label }) => label)).toEqual(["42", "41"])
    expect(found.owned[0]).toMatchObject({
      images: [{ container: "app", image: "web:2" }],
      available: 2,
    })
  })

  it("with a ReplicaSet newer than the match, the object is older, so decides nothing and says nothing", () => {
    const table = tableOf([
      replicaSet("rs-a", 41, "web:1"),
      replicaSet("rs-b", 42, "web:2"),
    ])
    expect(revisionsOf(web("web:1"), table, true)).toMatchObject({
      newest: null,
      note: "",
      pending: false,
    })
    expect(revisionsOf(web("web:2"), table, true).newest).toBe("rs-b")
  })

  it("after changing the template while paused, does not mark an old revision as new, and says it is not created", () => {
    const table = tableOf([replicaSet("rs-a", 41, "web:1")])
    const status = { ...all, updatedReplicas: 0 }
    const paused = web("web:2", status, { paused: true })
    expect(revisionsOf(paused, table, true)).toMatchObject({
      newest: null,
      note: "The current template has no revision yet.",
      pending: false,
    })
    // A list older than the object does not report that it has not been created yet either.
    expect(revisionsOf(paused, table, false)).toMatchObject({
      newest: null,
      note: "",
      pending: true,
    })
  })

  it("says it cannot decide when updated Pods exist without a matching ReplicaSet", () => {
    const table = tableOf([replicaSet("rs-a", 41, "web:1")])
    expect(revisionsOf(web("web:2"), table, true)).toMatchObject({
      newest: null,
      note: "The new revision could not be determined",
    })
  })

  it("picks the oldest of multiple matches, excluding ReplicaSets of other Deployments", () => {
    const table = tableOf([
      replicaSet("rs-new", 42, "web:1", "2026-12-03T00:00:00Z"),
      replicaSet("rs-old", 43, "web:1", "2026-12-02T00:00:00Z"),
      replicaSet("rs-other", 9, "web:1", "2026-12-01T00:00:00Z", "w2"),
    ])
    const found = revisionsOf(web("web:1"), table, true)
    expect(found.newest).toBe("rs-old")
    expect(found.owned.map(({ key }) => key)).toEqual(["rs-old", "rs-new"])
  })

  const controllerRevision = (
    name: string,
    revision: number,
    image: string,
  ) => ({
    name,
    object: {
      metadata: {
        ...owned(),
        labels: { "controller-revision-hash": name.split("-")[1] },
      },
      revision,
      data: { spec: { template: template(image) } },
    },
  })
  const revisions = tableOf([
    controllerRevision("web-aaa", 1, "web:1"),
    controllerRevision("web-bbb", 2, "web:2"),
  ])

  it("decides the newest side of a StatefulSet by updateRevision, saying it cannot if empty", () => {
    const set = statefulSet({}, { ...all, updateRevision: "web-bbb" })
    expect(revisionsOf(set, revisions, true)).toMatchObject({
      newest: "web-bbb",
      owned: [
        { key: "web-bbb", label: "2" },
        { key: "web-aaa", label: "1", images: [{ image: "web:1" }] },
      ],
    })
    // Decided by the object's status even if the list cannot be read.
    expect(revisionsOf(set, null, false).newest).toBe("web-bbb")
    // If there is a newer revision, the object is older.
    const stale = statefulSet({}, { ...all, updateRevision: "web-aaa" })
    expect(revisionsOf(stale, revisions, true)).toMatchObject({
      newest: null,
      note: "",
    })
    expect(revisionsOf(statefulSet({}, all), revisions, true)).toMatchObject({
      newest: null,
      note: "The new revision could not be determined",
    })
  })

  it("the newest side of a DaemonSet is the largest number; not decided from a stale or empty list", () => {
    const set = daemonSet({}, daemons(1, 1))
    expect(revisionsOf(set, revisions, true).newest).toBe("bbb")
    expect(revisionsOf(set, revisions, false)).toMatchObject({
      newest: null,
      pending: true,
    })
    expect(revisionsOf(set, tableOf([]), true)).toMatchObject({
      newest: null,
      note: "The new revision could not be determined",
    })
  })

  it("does not decide the newest side of StatefulSet or DaemonSet while the latest change is unread", () => {
    const status = { ...all, observedGeneration: 1, updateRevision: "web-bbb" }
    for (const object of [statefulSet({}, status), daemonSet({}, status)])
      expect(revisionsOf(object, revisions, true)).toMatchObject({
        newest: null,
        note: "",
      })
  })
})

it("a Pod's revision comes from the owner ReplicaSet for Deployment, otherwise from labels", () => {
  const pod = {
    metadata: {
      labels: { "controller-revision-hash": "web-aaa" },
      ownerReferences: [{ controller: true, kind: "ReplicaSet", uid: "rs-a" }],
    },
  }
  expect(revisionKeyOf("Deployment", pod)).toBe("rs-a")
  expect(revisionKeyOf("StatefulSet", pod)).toBe("web-aaa")
  expect(revisionKeyOf("DaemonSet", {})).toBeNull()
})

it("the revision list reload stamp changes even for updates that finish without visible intermediate states", () => {
  const before = revisionStamp(daemonSet({}, daemons(1, 1)))
  const after = daemonSet(
    {},
    { ...daemons(1, 1), observedGeneration: 3 },
    { generation: 3 },
  )
  expect(rolloutStatus(after)?.phase).toBe("done")
  expect(revisionStamp(after)).not.toBe(before)
})
