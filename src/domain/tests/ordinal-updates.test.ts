import { describe, expect, it } from "vitest"
import {
  brokenUpdateNote,
  holdBlocker,
  nextUpdate,
  partitionChange,
  partitionChangedText,
  releaseBlocker,
  releaseNotes,
  replicaPods,
  updateLine,
  updateNotes,
} from "@/domain/ordinal-updates"
import type { WorkloadPods } from "@/domain/workload-pods"

// Replicas, partition and number of new-revision ones. Revisions are old (current) and new
// (update).
const set = (
  partition: number | null,
  spec: object = {},
  status: object = {},
  generation = 1,
) => ({
  apiVersion: "apps/v1",
  kind: "StatefulSet",
  metadata: { name: "db", namespace: "shop", uid: "s1", generation },
  spec: {
    replicas: 3,
    template: { spec: {} },
    updateStrategy: {
      type: "RollingUpdate",
      ...(partition !== null && {
        rollingUpdate: { partition, maxUnavailable: 2 },
      }),
    },
    ...spec,
  },
  status: {
    observedGeneration: 1,
    currentRevision: "old",
    updateRevision: "new",
    ...status,
  },
})
type Pod = [
  name: string,
  revision: string,
  state?: "unready" | "deleting" | "stranger",
]
const read = (object: unknown, pods: Pod[], truncated = false) =>
  replicaPods(
    object,
    pods.map(([name, revision, state]) => ({
      name,
      object: {
        metadata: {
          labels: { "controller-revision-hash": revision },
          ownerReferences: [
            {
              apiVersion: "apps/v1",
              kind: "StatefulSet",
              uid: state === "stranger" ? "s0" : "s1",
              controller: true,
            },
          ],
          ...(state === "deleting" && { deletionTimestamp: "t" }),
        },
        status: {
          conditions: [
            { type: "Ready", status: state === "unready" ? "False" : "True" },
          ],
        },
      },
    })),
    truncated,
  )
const OLD: Pod[] = [
  ["db-0", "old"],
  ["db-1", "old"],
  ["db-2", "old"],
]
const DB2_NEW: Pod[] = [
  ["db-0", "old"],
  ["db-1", "old"],
  ["db-2", "new"],
]
const next = (object: unknown, pods: Pod[], truncated = false) =>
  nextUpdate(object, read(object, pods, truncated))

describe("the next one to advance", () => {
  it("picks the highest-numbered Pod not yet on the new revision, with partition always lower than now", () => {
    expect(next(set(3), OLD)).toEqual({ name: "db-2", partition: 2 })
    expect(next(set(2), DB2_NEW)).toEqual({ name: "db-1", partition: 1 })
    // Stopping mid-update, higher numbers are already new. Lowering by just 1 does nothing, so it
    // skips.
    expect(next(set(3), DB2_NEW)).toEqual({ name: "db-1", partition: 1 })
    // A partition greater than replicas.
    expect(next(set(9), OLD)).toEqual({ name: "db-2", partition: 2 })
  })

  it("decides partition by position in the sequence even when the start number changes", () => {
    expect(
      next(set(3, { ordinals: { start: 5 } }), [
        ["db-5", "old"],
        ["db-6", "old"],
        ["db-7", "old"],
      ]),
    ).toEqual({ name: "db-7", partition: 2 })
  })

  it.each<[string, object, Pod[], string]>([
    [
      // The status right after a template change refers to the previous revision, mistaking db-2 as
      // updated.
      "the latest change has not been read",
      set(2, {}, {}, 2),
      DB2_NEW,
      "The controller has not picked up the latest change yet. Try again.",
    ],
    [
      "a Pod at or above partition is still old",
      set(2),
      OLD,
      "db-2 is already being replaced. Wait until it is ready.",
    ],
    [
      // Even after reverting the template, the broken Pod remains and is not replaced by waiting.
      "an old Pod at or above partition is broken",
      set(2),
      [...OLD.slice(0, 2), ["db-2", "bad", "unready"]],
      "db-2 is not ready and is not on the new revision. With the OrderedReady policy, the controller does not replace it until it becomes ready or you delete it.",
    ],
    [
      "a number at or above partition is being deleted",
      set(2),
      [...OLD.slice(0, 2), ["db-2", "new", "deleting"]],
      "db-2 is already being replaced. Wait until it is ready.",
    ],
    [
      // Advancing creates db-2 with the new revision along with db-1.
      "there is no higher-numbered Pod",
      set(3),
      OLD.slice(0, 2),
      "db-2 is being created or deleted. Wait until it is running.",
    ],
    [
      "a Pod of the same name has another owner",
      set(3),
      [...OLD.slice(0, 2), ["db-2", "old", "stranger"]],
      "db-2 is being created or deleted. Wait until it is running.",
    ],
    [
      "all are new",
      set(3),
      OLD.map(([name]): Pod => [name, "new"]),
      "Every pod is already on the new revision.",
    ],
    [
      "the update is not stopped",
      set(0),
      OLD,
      "Updates are not held. Use Hold updates first.",
    ],
    [
      "OnDelete",
      set(null, { updateStrategy: { type: "OnDelete" } }),
      OLD,
      "Update strategy is OnDelete. Pods are updated only when you delete them.",
    ],
    [
      "no revision is reported",
      set(3, {}, { updateRevision: undefined }),
      OLD,
      "The new revision has not been reported yet.",
    ],
  ])("does not advance when %s", (_, object, pods, blocked) => {
    expect(next(object, pods)).toEqual({ blocked })
  })

  it("does not advance when the Pod list is cut off or unreadable", () => {
    expect(next(set(3), OLD, true)).toEqual({
      blocked:
        "Could not check which pods are on the new revision: there are too many pods",
    })
    expect(
      nextUpdate(set(3), { state: "unread", reason: "Forbidden" }),
    ).toEqual({
      blocked: "Could not check which pods are on the new revision: Forbidden",
    })
  })
})

it("refuses stopping and releasing when nothing would change, with OnDelete, or with an unread change", () => {
  expect(holdBlocker(set(0))).toBeNull()
  expect(holdBlocker(set(2))).toBeNull()
  expect(holdBlocker(set(3))).toBe("Updates are already held.")
  expect(releaseBlocker(set(3))).toBeNull()
  expect(releaseBlocker(set(0))).toBe("Updates are not held.")
  for (const blocker of [holdBlocker, releaseBlocker]) {
    expect(blocker(set(1, {}, {}, 2))).toContain("has not picked up")
    expect(blocker(set(1, { updateStrategy: { type: "OnDelete" } }))).toContain(
      "OnDelete",
    )
  }
})

it("changes only partition, testing the update strategy, template and replicas, and can be sent without rollingUpdate", () => {
  const object = set(2)
  expect(partitionChange(object, 1)).toEqual({
    patch: {
      type: "json",
      body: [
        {
          op: "add",
          path: "/spec/updateStrategy/rollingUpdate",
          value: { partition: 1, maxUnavailable: 2 },
        },
      ],
    },
    expect: [
      { pointer: "/spec/updateStrategy", value: object.spec.updateStrategy },
      { pointer: "/spec/template", value: object.spec.template },
      { pointer: "/spec/replicas", value: 3 },
    ],
  })
  const [operation] = partitionChange(set(null), 3).patch.body as {
    value: unknown
  }[]
  expect(operation.value).toEqual({ partition: 3 })
  expect(partitionChangedText(set(2), 2)).toBeNull()
  expect(partitionChangedText(set(0), 2)).toBe(
    "The partition changed from 2 to 0 since you opened this. The change was not applied.",
  )
})

describe("cautions in the question", () => {
  const notes = (object: unknown, pods: Pod[]) =>
    updateNotes(object, { name: "db-2", partition: 2 }, read(object, pods))

  it("writes for the last one that the stop setting is removed too", () => {
    const object = set(1)
    const released =
      "This also releases updates: later template changes reach every pod."
    expect(
      updateNotes(object, { name: "db-0", partition: 0 }, read(object, OLD)),
    ).toContain(released)
    expect(notes(set(3), OLD)).not.toContain(released)
  })

  it("does not write that it could not be checked before Pods finish loading", () => {
    expect(nextUpdate(set(3), null)).toEqual({ blocked: "Reading pods…" })
    // Reasons that do not depend on Pods are shown before reading finishes.
    expect(nextUpdate(set(0), null)).toEqual({
      blocked: "Updates are not held. Use Hold updates first.",
    })
  })

  it("writes the Pod that will be replaced and how to revert if it does not become Ready", () => {
    expect(notes(set(3), OLD)).toEqual([
      "db-2 is deleted and created again on the new revision. No other pod is replaced.",
      "If db-2 does not become ready, roll back in Revisions, then delete db-2.",
    ])
    // With Parallel, reverting makes the controller replace the broken Pod. No deletion is needed.
    expect(notes(set(3, { podManagementPolicy: "Parallel" }), OLD)[1]).toBe(
      "If db-2 does not become ready, roll back in Revisions. The controller then replaces db-2.",
    )
  })

  it("writes that with ordered updates it does not proceed while any Pod, including the target, is not ready", () => {
    const broken: Pod[] = [
      ["db-0", "old", "unready"],
      ["db-1", "old"],
      ["db-2", "old", "unready"],
    ]
    expect(notes(set(3), broken)[1]).toBe(
      "db-0, db-2 are not ready. With the OrderedReady policy, the controller may not update db-2 until they are ready or deleted.",
    )
    // With Parallel, broken targets are replaced first.
    const parallel = set(3, { podManagementPolicy: "Parallel" })
    expect(notes(parallel, broken)[1]).toBe(
      "db-0 is not ready. The controller may not update db-2 until it is ready.",
    )
  })

  it("the release question lists the Pods to be replaced, in replacement order", () => {
    const object = set(3)
    expect(releaseNotes(object, read(object, DB2_NEW))).toEqual([
      "Replaces 2 pods, from the highest ordinal down: db-1, db-0.",
    ])
    expect(
      releaseNotes(
        object,
        read(
          object,
          OLD.map(([name]): Pod => [name, "new"]),
        ),
      ),
    ).toEqual([
      "No pods are replaced now. Later template changes reach every pod.",
    ])
    expect(
      releaseNotes(object, { state: "unread", reason: "Forbidden" }),
    ).toEqual(["Could not check which pods will be replaced: Forbidden."])
  })
})

it("after reverting the template, does not write done until the count increases, since low-numbered Pods are already new", () => {
  const counts = (partition: number, updatedReplicas: number) =>
    set(
      partition,
      {},
      { replicas: 3, readyReplicas: 3, availableReplicas: 3, updatedReplicas },
    )
  const before = counts(3, 2)
  expect(updateLine(counts(2, 2), before, "db-2")).toEqual({
    tone: "progress",
    text: "Waiting for db-2 to be replaced",
  })
  expect(updateLine(counts(2, 3), before, "db-2")).toMatchObject({
    tone: "done",
    text: expect.stringMatching(/^db-2 updated/),
  })
})

it("writes about deleting after reverting the template only when a new-revision Pod is failing under ordered updates", () => {
  const pods = (health: string, terminating = false, isNew = true) =>
    ({
      pods: [{ row: { name: "db-2" }, isNew, health, terminating }],
    }) as unknown as WorkloadPods
  const failing = pods("failing")
  expect(brokenUpdateNote(set(2), failing)).toContain(
    "roll back in Revisions, then delete db-2.",
  )
  expect(brokenUpdateNote(set(2), pods("progressing"))).toBeNull()
  expect(brokenUpdateNote(set(2), pods("failing", true))).toBeNull()
  expect(brokenUpdateNote(set(2), null)).toBeNull()
  // Reverting the template makes the current and update revisions the same, but the broken Pod
  // remains until deleted.
  const back = pods("failing", false, false)
  const same = { currentRevision: "new" }
  expect(brokenUpdateNote(set(2, {}, same), back)).toContain(
    "until it becomes ready or you delete it",
  )
  expect(brokenUpdateNote(set(3, {}, same), back)).toBeNull()
  // No revision to revert to, cannot advance in order, the latest change not read.
  for (const object of [
    set(2, {}, { currentRevision: "new" }),
    set(2, { podManagementPolicy: "Parallel" }),
    set(2, {}, {}, 2),
  ])
    expect(brokenUpdateNote(object, failing)).toBeNull()
})
