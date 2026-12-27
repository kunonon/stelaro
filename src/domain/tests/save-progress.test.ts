import { expect, it } from "vitest"
import {
  isWatchedSave,
  savedChange,
  saveProgress,
  stuckReason,
} from "@/domain/save-progress"
import type { WorkloadTrouble } from "@/domain/workload-trouble"

const deployment = (
  generation: number,
  status: Record<string, unknown> = {},
  spec: Record<string, unknown> = {},
  uid = "u1",
) => ({
  apiVersion: "apps/v1",
  kind: "Deployment",
  metadata: { uid, generation },
  spec: { replicas: 2, ...spec },
  status: { observedGeneration: generation, ...status },
})
const FULL = { replicas: 2, updatedReplicas: 2, availableReplicas: 2 }
const saved = savedChange(0, deployment(2))

it("watches only the three kinds controllers roll out, and saves that advanced the generation", () => {
  expect(isWatchedSave(deployment(1), deployment(2))).toBe(true)
  expect(isWatchedSave(deployment(1), deployment(1))).toBe(false)
  const map = (generation: number) => ({
    apiVersion: "v1",
    kind: "ConfigMap",
    metadata: { generation },
  })
  expect(isWatchedSave(map(1), map(2))).toBe(false)
})

it("shows progress until rolled out, then ends", () => {
  expect(
    saveProgress(saved, deployment(2, { observedGeneration: 1 })).tone,
  ).toBe("progress")
  expect(
    saveProgress(saved, deployment(2, { ...FULL, updatedReplicas: 1 })),
  ).toMatchObject({ tone: "progress", text: "Updating: 1 of 2 updated" })
  expect(saveProgress(saved, deployment(2, FULL))).toEqual({
    tone: "done",
    text: "Up to date: 2 of 2 available",
  })
})

it("ends without failure when progress is not made by design, and fails when stalled", () => {
  expect(
    saveProgress(
      saved,
      deployment(2, { ...FULL, updatedReplicas: 0 }, { paused: true }),
    ),
  ).toMatchObject({ tone: "done", text: "Paused: 0 of 2 updated" })
  expect(
    saveProgress(
      saved,
      deployment(2, {
        ...FULL,
        updatedReplicas: 1,
        conditions: [
          {
            type: "Progressing",
            status: "False",
            reason: "ProgressDeadlineExceeded",
          },
        ],
      }),
    ).tone,
  ).toBe("failed")
})

it("a deadline expiry already in the save response is from the previous revision, so not called stalled", () => {
  const expired = (lastUpdateTime: string) => ({
    ...FULL,
    updatedReplicas: 1,
    conditions: [
      {
        type: "Progressing",
        status: "False",
        reason: "ProgressDeadlineExceeded",
        lastUpdateTime,
      },
    ],
  })
  const reverted = savedChange(0, deployment(2, expired("T1")))
  expect(saveProgress(reverted, deployment(2, expired("T1")))).toMatchObject({
    tone: "progress",
    text: "Updating: 1 of 2 updated",
  })
  // The deadline expired after saving.
  expect(saveProgress(reverted, deployment(2, expired("T2"))).tone).toBe(
    "failed",
  )
})

it("distinguishes changed again, recreated and deleted after saving", () => {
  expect(saveProgress(saved, deployment(3, FULL)).detail).toBe(
    "This resource changed again after this save.",
  )
  expect(saveProgress(saved, deployment(1, FULL, {}, "u2"))).toEqual({
    tone: "failed",
    text: "This resource was deleted and created again",
  })
  expect(saveProgress(saved, null)).toEqual({
    tone: "failed",
    text: "This resource no longer exists",
  })
})

it("when the new revision is known, failures only in old-revision Pods are not a reason for not progressing", () => {
  const trouble = (isNew: boolean, reasons: unknown[] = []) =>
    ({
      summary: "ErrImagePull in container web",
      reasons,
      groups: [{ isNew }],
    }) as unknown as WorkloadTrouble
  const reason = "ErrImagePull in container web"
  expect(stuckReason(null, true)).toBe("")
  expect(stuckReason(trouble(true), true)).toBe(reason)
  expect(stuckReason(trouble(false), true)).toBe("")
  expect(stuckReason(trouble(false), false)).toBe(reason)
  expect(stuckReason(trouble(false, [{}]), true)).toBe(reason)
})
