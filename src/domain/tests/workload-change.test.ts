import { expect, it } from "vitest"
import { autoscalerOf } from "@/domain/autoscaler"
import {
  pauseBlocker,
  pauseChange,
  pauseLine,
  replicasOf,
  restartBlocker,
  restartChange,
  restartNotes,
  resumeNotes,
  rolloutLine,
  scaleLine,
  scaleNotes,
} from "@/domain/workload-change"

type Fields = Record<string, unknown>

// A settled 3-replica workload.
const workload = (
  kind: "Deployment" | "StatefulSet" | "DaemonSet",
  spec: Fields = {},
  status: Fields = {},
) => ({
  apiVersion: "apps/v1",
  kind,
  metadata: { name: "web", uid: "u1", generation: 2 },
  spec: {
    ...(kind !== "DaemonSet" && { replicas: 3 }),
    template: { spec: { containers: [{ name: "app", image: "web:1" }] } },
    ...spec,
  },
  status: {
    observedGeneration: 2,
    ...(kind === "DaemonSet"
      ? {
          desiredNumberScheduled: 3,
          currentNumberScheduled: 3,
          updatedNumberScheduled: 3,
          numberAvailable: 3,
          numberReady: 3,
        }
      : {
          replicas: 3,
          updatedReplicas: 3,
          readyReplicas: 3,
          availableReplicas: 3,
        }),
    ...status,
  },
})

const condition = (type: string, status: string, message: string) => ({
  type,
  status,
  message,
})

const partition = (value: number) => ({
  updateStrategy: {
    type: "RollingUpdate",
    rollingUpdate: { partition: value },
  },
})

it("restart sends only the kubectl annotation, pause and resume only paused", () => {
  expect(restartChange("2026-12-23T00:00:00.000Z")).toEqual({
    patch: {
      type: "merge",
      body: {
        spec: {
          template: {
            metadata: {
              annotations: {
                "kubectl.kubernetes.io/restartedAt": "2026-12-23T00:00:00.000Z",
              },
            },
          },
        },
      },
    },
  })
  expect(pauseChange(true)).toEqual({
    patch: {
      type: "json",
      body: [{ op: "add", path: "/spec/paused", value: true }],
    },
  })
  // Resume verifies in the same request that it is paused.
  expect(pauseChange(false).expect).toEqual([
    { pointer: "/spec/paused", value: true },
  ])
})

it.each([
  [workload("Deployment"), null],
  [
    workload("Deployment", { paused: true }),
    "This deployment is paused. Resume it before restarting.",
  ],
  [
    workload("DaemonSet", { updateStrategy: { type: "OnDelete" } }),
    "Update strategy is OnDelete. Pods are replaced only when you delete them.",
  ],
  [
    workload("StatefulSet", { updateStrategy: { type: "OnDelete" } }),
    "Update strategy is OnDelete. Pods are replaced only when you delete them.",
  ],
  [workload("Deployment", { replicas: 0 }), "There are no pods to restart."],
  [
    workload("DaemonSet", {}, { desiredNumberScheduled: 0 }),
    "There are no pods to restart.",
  ],
  [
    workload("StatefulSet", partition(3)),
    "Partition 3: a restart replaces no pods.",
  ],
  [workload("StatefulSet", partition(2)), null],
  // Changing the start ordinal keeps the number kept at the partition.
  [
    workload("StatefulSet", { ...partition(3), ordinals: { start: 2 } }),
    "Partition 3: a restart replaces no pods.",
  ],
  [workload("StatefulSet", { ...partition(2), ordinals: { start: 2 } }), null],
])(
  "returns a reason only when a restart would replace no Pods (%#)",
  (object, expected) => {
    expect(restartBlocker(object)).toBe(expected)
  },
)

it("restart notes say the replacement count and that no usable Pods may remain", () => {
  expect(restartNotes(workload("Deployment"))).toEqual([
    "Replaces all 3 pods, new pods start first",
  ])
  expect(
    restartNotes(workload("Deployment", { strategy: { type: "Recreate" } })),
  ).toEqual(["Stops all 3 pods before starting new ones (Recreate)"])
  expect(restartNotes(workload("StatefulSet", partition(2)))).toEqual([
    "Replaces 1 of 3 pods (partition 2), up to 1 unavailable",
    "Only pods with ordinal 2 and above are replaced.",
  ])
  expect(
    restartNotes(
      workload("StatefulSet", { ...partition(2), ordinals: { start: 5 } }),
    ),
  ).toContain("Only pods with ordinal 7 and above are replaced.")
  // If the previous update is not finished, do not assert the replacement count.
  expect(
    restartNotes(
      workload(
        "Deployment",
        { strategy: { type: "Recreate" } },
        { updatedReplicas: 1 },
      ),
    ),
  ).toEqual([
    "Rollout not finished. Replaces all pods, including the ones already updated",
    "All pods may be unavailable at the same time.",
  ])
})

it("resume notes say replacement may happen, without text assuming on-screen editing", () => {
  const paused = workload(
    "Deployment",
    { paused: true },
    { updatedReplicas: 1 },
  )
  expect(resumeNotes(paused)).toEqual([
    "Rollout not finished. May replace pods that don't match the template",
  ])
  expect(resumeNotes(workload("Deployment", { paused: true }))).toEqual([
    "Does not restart pods",
  ])
})

const HPA = autoscalerOf({
  metadata: { name: "web" },
  spec: {
    scaleTargetRef: { apiVersion: "apps/v1", kind: "Deployment", name: "web" },
    minReplicas: 2,
    maxReplicas: 4,
  },
})

it("scale notes are ordered as the change in count, PVC, HPA; when unchanged they show only the HPA range", () => {
  const web = workload("Deployment")
  for (const same of [3, null])
    expect(scaleNotes(web, same, [HPA])).toEqual([
      "HorizontalPodAutoscaler web keeps between 2 and 4 replicas.",
    ])
  expect(scaleNotes(web, 5, [HPA])).toEqual([
    "Scales from 3 to 5 pods",
    "HorizontalPodAutoscaler web sets spec.replicas and may change it back. Its range is between 2 and 4 replicas. To keep a different count, edit its min and max.",
  ])
  // At 0 replicas the HPA does not restore, so no continued guidance to change the range.
  expect(scaleNotes(web, 0, [HPA])[1]).toBe(
    "Setting replicas to 0 stops HorizontalPodAutoscaler web from scaling this resource until replicas is raised again. Its range is between 2 and 4 replicas.",
  )
  const stateful = workload("StatefulSet", {
    persistentVolumeClaimRetentionPolicy: { whenScaled: "Delete" },
  })
  expect(scaleNotes(stateful, 1, [HPA])).toEqual([
    "Scales from 3 to 1 pod",
    "Also deletes the volume claims of the removed pods (whenScaled: Delete).",
  ])
  expect(scaleNotes(stateful, 5, [])).toEqual(["Scales from 3 to 5 pods"])
})

it.each([
  ["5", 5],
  ["0", 0],
  ["", null],
  ["-1", null],
  ["1.5", null],
  ["1e3", null],
  ["12345678901", null],
])(
  "accepts only integer replica counts of 0 or more: %s",
  (typed, expected) => {
    expect(replicasOf(typed)).toBe(expected)
  },
)

const RESTART = { verb: "Restarting", done: "Restarted" }

it.each([
  [
    workload("Deployment", {}, { observedGeneration: 1 }),
    {
      tone: "progress",
      text: "Waiting for the controller to pick up the change",
    },
  ],
  [
    workload("Deployment", {}, { updatedReplicas: 1 }),
    { tone: "progress", text: "Restarting: 1 of 3 updated" },
  ],
  [
    workload("Deployment", {}, { availableReplicas: 2 }),
    { tone: "progress", text: "All pods are updated, 2 of 3 available" },
  ],
  [
    workload("Deployment"),
    { tone: "done", text: "Restarted. Up to date: 3 of 3 available" },
  ],
  [
    workload("StatefulSet", partition(2), { updatedReplicas: 1 }),
    {
      tone: "done",
      text: "Restarted. Partition 2: 1 of 1 pods updated as configured",
    },
  ],
  // Even with a partition, not finished until replaced Pods are Ready.
  [
    workload("StatefulSet", partition(2), {
      updatedReplicas: 1,
      readyReplicas: 2,
      availableReplicas: 2,
    }),
    {
      tone: "progress",
      text: "Partition 2: 1 of 1 pods updated as configured, 2 of 3 available",
    },
  ],
  // Someone else paused after sending.
  [
    workload("Deployment", { paused: true }, { updatedReplicas: 1 }),
    { tone: "note", text: "Paused: 1 of 3 updated" },
  ],
  // An expired deadline reports it stalled.
  [
    workload(
      "Deployment",
      {},
      {
        updatedReplicas: 1,
        conditions: [condition("Progressing", "False", "timed out")],
      },
    ),
    {
      tone: "failed",
      text: "The rollout stopped",
      detail: "timed out",
      // It progresses once Pods are Ready, so keep watching.
      recoverable: true,
    },
  ],
  // If Pods just cannot be created, a fix lets it progress, so keep waiting.
  [
    workload(
      "Deployment",
      {},
      {
        updatedReplicas: 1,
        conditions: [condition("ReplicaFailure", "True", "exceeded quota")],
      },
    ),
    {
      tone: "progress",
      text: "1 of 3 updated",
      detail: "exceeded quota",
    },
  ],
])(
  "restart progress is decided by the update judgment (%#)",
  (object, expected) => {
    expect(rolloutLine(object, RESTART)).toEqual(expected)
  },
)

it("pause waits for the controller to read it, then keeps the count at that point", () => {
  const paused = { paused: true }
  expect(
    pauseLine(workload("Deployment", paused, { observedGeneration: 1 })).tone,
  ).toBe("progress")
  expect(
    pauseLine(workload("Deployment", paused, { updatedReplicas: 1 })),
  ).toEqual({
    tone: "done",
    text: "Rollout paused",
    detail: "Paused: 1 of 3 updated",
  })
})

it.each([
  // Right after scaling down, wait while remaining Pods exist even if updated and Ready counts
  // match.
  [
    5,
    2,
    { replicas: 2 },
    { replicas: 5, updatedReplicas: 5, readyReplicas: 5 },
    { tone: "progress", text: "Scaling to 2: 5 pods remaining" },
  ],
  [
    5,
    2,
    { replicas: 2 },
    { replicas: 2, readyReplicas: 2 },
    {
      tone: "done",
      text: "Scaled to 2. Pods that are still shutting down may not be counted.",
    },
  ],
  [
    3,
    0,
    { replicas: 0 },
    { replicas: 1, readyReplicas: 1 },
    { tone: "progress", text: "Scaling to 0: 1 pod remaining" },
  ],
  [
    3,
    0,
    { replicas: 0 },
    { replicas: undefined, readyReplicas: undefined },
    {
      tone: "done",
      text: "Scaled to 0. Pods that are still shutting down may not be counted.",
    },
  ],
  // When scaling up, wait for Ready too.
  [
    3,
    5,
    { replicas: 5 },
    { replicas: 5, readyReplicas: 3 },
    { tone: "progress", text: "Scaling to 5: 5 pods, 3 ready" },
  ],
  [
    3,
    5,
    { replicas: 5 },
    { replicas: 5, readyReplicas: 5 },
    { tone: "done", text: "Scaled to 5. 5 of 5 ready" },
  ],
  // Finishes regardless of the updated count even while paused or OnDelete.
  [
    3,
    5,
    { replicas: 5, paused: true },
    { replicas: 5, readyReplicas: 5, updatedReplicas: 1 },
    { tone: "done", text: "Scaled to 5. 5 of 5 ready" },
  ],
  // A previous update's expired condition does not fail a replica change.
  [
    3,
    5,
    { replicas: 5 },
    {
      replicas: 3,
      conditions: [condition("Progressing", "False", "timed out")],
    },
    { tone: "progress", text: "Scaling to 5: 3 pods, 3 ready" },
  ],
  [
    3,
    5,
    { replicas: 5 },
    {
      replicas: 3,
      conditions: [condition("ReplicaFailure", "True", "exceeded quota")],
    },
    {
      tone: "progress",
      text: "Scaling to 5: 3 pods, 3 ready",
      detail: "exceeded quota",
    },
  ],
  // Not decided by numbers from before the controller read it.
  [
    3,
    5,
    { replicas: 5 },
    { observedGeneration: 1, replicas: 5, readyReplicas: 5 },
    {
      tone: "progress",
      text: "Waiting for the controller to pick up the change",
    },
  ],
  [
    3,
    8,
    { replicas: 4 },
    {},
    {
      tone: "note",
      text: "Replicas are now 4, not 8. Something else changed them.",
    },
  ],
])(
  "progress from %i to %i replicas (%#)",
  (from, to, spec, status, expected) => {
    expect(scaleLine(workload("Deployment", spec, status), from, to)).toEqual(
      expected,
    )
  },
)

it("an OnDelete StatefulSet also finishes once replicas match", () => {
  const object = workload(
    "StatefulSet",
    { replicas: 1, updateStrategy: { type: "OnDelete" } },
    { replicas: 1, updatedReplicas: 0, readyReplicas: 1 },
  )
  expect(scaleLine(object, 3, 1).tone).toBe("done")
})

it("pause and resume give a reason not to send if nothing to stop or already in that state", () => {
  const updating = workload("Deployment", {}, { updatedReplicas: 1 })
  const paused = workload("Deployment", { paused: true })
  expect(pauseBlocker(updating, true)).toBeNull()
  expect(pauseBlocker(workload("Deployment"), true)).toBe(
    "The rollout is no longer in progress.",
  )
  expect(pauseBlocker(paused, true)).toBe("This deployment is already paused.")
  expect(
    pauseBlocker(workload("Deployment", {}, { observedGeneration: 1 }), true),
  ).toContain("not picked up")
  expect(pauseBlocker(paused, false)).toBeNull()
  expect(pauseBlocker(updating, false)).toBe(
    "This deployment is no longer paused.",
  )
})
