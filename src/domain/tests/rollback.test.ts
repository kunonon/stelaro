import { describe, expect, it } from "vitest"
import {
  rollbackBlocker,
  rollbackChangedText,
  rollbackLine,
  rollbackNotes,
  rolledBack,
} from "@/domain/rollback"

const template = (image: string, labels: object = {}) => ({
  metadata: { labels: { app: "web", ...labels } },
  spec: { containers: [{ name: "app", image }] },
})
const workload = (kind: string, spec: object = {}, status: object = {}) => ({
  apiVersion: "apps/v1",
  kind,
  metadata: { name: "web", generation: 5 },
  spec: { replicas: 3, template: template("web:2"), ...spec },
  status: {
    observedGeneration: 5,
    replicas: 3,
    updatedReplicas: 3,
    readyReplicas: 3,
    availableReplicas: 3,
    ...status,
  },
})
const before = template("web:1", { "pod-template-hash": "abc" })

describe("notes before rolling back", () => {
  it("for OnDelete, says only that nothing is replaced until deleted, without the replacement count", () => {
    const notes = rollbackNotes(
      workload("DaemonSet", { updateStrategy: { type: "OnDelete" } }),
      before,
    )
    expect(notes).toEqual([
      "The update strategy is OnDelete. Pods keep the current template until you delete them.",
    ])
  })

  it("mentions the partition and that it keeps waiting on broken Pods", () => {
    const notes = rollbackNotes(
      workload("StatefulSet", {
        updateStrategy: {
          type: "RollingUpdate",
          rollingUpdate: { partition: 2 },
        },
      }),
      before,
    )
    expect(notes).toContain("Only pods with ordinal 2 and above are replaced.")
    expect(notes[notes.length - 1]).toContain("waiting for a broken pod")
    expect(
      rollbackNotes(
        workload("StatefulSet", { podManagementPolicy: "Parallel" }),
        before,
      ).join(),
    ).not.toContain("broken pod")
  })

  it("when paused, says first that it also resumes, without saying it is safe", () => {
    const notes = rollbackNotes(
      workload("Deployment", { paused: true }),
      before,
    )
    expect(notes[0]).toBe("This also resumes the rollout.")
    expect(notes.length).toBeGreaterThan(1)
    expect(notes.join()).not.toMatch(/safe/i)
  })
})

it("the result of rolling back excludes controller labels and changes nothing but the template", () => {
  const now = workload("Deployment")
  expect(rolledBack(now, before)).toEqual({
    ...now,
    spec: { ...now.spec, template: template("web:1") },
  })
})

it("does not roll back to the same template, treating label-only differences as the same", () => {
  const now = workload("Deployment")
  expect(rollbackBlocker(now, before, "1")).toBeNull()
  expect(
    rollbackBlocker(now, template("web:2", { "pod-template-hash": "x" }), "2"),
  ).toBe("The current template is already the same as revision 2.")
})

it("after a rejection, says what changed since it was shown", () => {
  const shown = workload("Deployment", { paused: true })
  expect(
    rollbackChangedText(
      workload("Deployment", { paused: true, template: template("web:3") }),
      shown,
    ),
  ).toContain("template changed after this preview")
  expect(rollbackChangedText(workload("Deployment"), shown)).toContain(
    "no longer paused",
  )
  expect(rollbackChangedText(shown, workload("Deployment"))).toContain(
    "was paused after this preview",
  )
  expect(rollbackChangedText(shown, shown)).toBeNull()
})

describe("progress after rolling back", () => {
  const timedOut = (lastUpdateTime: string) => ({
    conditions: [
      {
        type: "Progressing",
        status: "False",
        reason: "ProgressDeadlineExceeded",
        message: "timed out",
        lastUpdateTime,
      },
    ],
  })
  const stuck = workload(
    "Deployment",
    {},
    { updatedReplicas: 1, replicas: 4, ...timedOut("2026-12-23T10:00:00Z") },
  )

  it("keeps watching without failing if only the previous revision's deadline expiry remains", () => {
    // observedGeneration has caught up, but the Condition is still the one from before sending.
    const now = workload(
      "Deployment",
      {},
      {
        updatedReplicas: 2,
        replicas: 4,
        availableReplicas: 2,
        ...timedOut("2026-12-23T10:00:00Z"),
      },
    )
    const line = rollbackLine(now, stuck, "1")
    expect(line.tone).toBe("progress")
    expect(line.text).toContain("Rolling back: 2 of 3 updated")
  })

  it("reports a deadline expiry set again after rollback as failed, and keeps watching since it can recover", () => {
    const now = workload(
      "Deployment",
      {},
      { updatedReplicas: 1, replicas: 4, ...timedOut("2026-12-23T10:20:00Z") },
    )
    expect(rollbackLine(now, stuck, "1")).toEqual({
      tone: "failed",
      text: "The rollout stopped",
      detail: "timed out",
      recoverable: true,
    })
    // The same applies to what had not stalled before sending.
    expect(rollbackLine(now, workload("Deployment"), "1").tone).toBe("failed")
  })

  it("when done, writes the number of the restored revision", () => {
    expect(rollbackLine(workload("Deployment"), stuck, "1")).toEqual({
      tone: "done",
      text: "Rolled back to revision 1. Up to date: 3 of 3 available",
    })
  })
})
