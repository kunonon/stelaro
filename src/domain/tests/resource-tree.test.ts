import { describe, expect, it } from "vitest"
import {
  type Owned,
  ownerUidsOf,
  readinessOf,
  treeBelow,
} from "@/domain/resource-tree"

const item = (uid: string, ...owners: string[]): Owned => ({
  owners,
  ref: { group: "", kind: "Pod", namespace: "shop", name: uid, uid },
})
const shape = (root: string, items: Owned[], limit?: number) =>
  treeBelow(root, items, limit).entries.map(
    ({ ref, depth }) => `${depth}:${ref.name}`,
  )

describe("treeBelow", () => {
  it("places children right after their parent, sorted by name within a level", () => {
    const items = [
      item("b", "root"),
      item("a2", "a"),
      item("a", "root"),
      item("a1", "a"),
      item("other", "elsewhere"),
    ]
    expect(shape("root", items)).toEqual(["1:a", "2:a1", "2:a2", "1:b"])
  })

  it("shows an object with two owners once, and terminates even with cyclic references", () => {
    const items = [item("a", "root", "b"), item("b", "a"), item("root", "b")]
    expect(shape("root", items)).toEqual(["1:a", "2:b"])
  })

  it("drops what exceeds the limit and reports it", () => {
    const items = ["a", "b", "c"].map((uid) => item(uid, "root"))
    expect(treeBelow("root", items, 2)).toMatchObject({ omitted: true })
    expect(shape("root", items, 2)).toEqual(["1:a", "1:b"])
    expect(treeBelow("root", items, 3)).toMatchObject({ omitted: false })
  })

  it("ignores references whose owner uid is missing", () => {
    expect(
      ownerUidsOf({
        metadata: { ownerReferences: [{ uid: "a" }, { name: "x" }] },
      }),
    ).toEqual(["a"])
  })
})

describe("readinessOf", () => {
  const conditions = (...entries: object[]) => ({
    status: { conditions: entries },
  })

  it("kinds with Pod counts show replicas even without Conditions", () => {
    expect(
      readinessOf("apps", "ReplicaSet", {
        spec: { replicas: 3 },
        status: { replicas: 3, readyReplicas: 1 },
      }),
    ).toMatchObject({ status: "1 of 3 ready", abnormal: true })
    expect(
      readinessOf("apps", "StatefulSet", {
        spec: { replicas: 2 },
        status: { replicas: 0 },
      }),
    ).toMatchObject({ status: "0 of 2 ready", abnormal: true })
    expect(
      readinessOf("apps", "DaemonSet", {
        status: { desiredNumberScheduled: 2, numberReady: 2 },
      }),
    ).toMatchObject({ status: "2 of 2 ready", abnormal: false })
  })

  it("custom resources show replicas only when they write readyReplicas", () => {
    const pool = (status: object) =>
      readinessOf("kafka.strimzi.io", "KafkaNodePool", {
        spec: { replicas: 3 },
        status: {
          replicas: 3,
          conditions: [{ type: "Ready", status: "True" }],
          ...status,
        },
      })
    expect(pool({})).toMatchObject({ status: "Ready", abnormal: false })
    expect(pool({ readyReplicas: 1 })).toMatchObject({
      status: "1 of 3 ready",
      abnormal: true,
    })
  })

  it("with a bad Condition, shows one of them as text even when replicas match and there is no reason", () => {
    expect(
      readinessOf("apps", "Deployment", {
        spec: { replicas: 1 },
        status: {
          replicas: 1,
          readyReplicas: 1,
          conditions: [{ type: "Available", status: "False" }],
        },
      }),
    ).toMatchObject({
      status: "1 of 1 ready",
      reason: "Available: False",
      abnormal: true,
    })
  })

  it("does not read spec.replicas of a resource without status as 0 replicas", () => {
    expect(
      readinessOf("example.com", "Widget", { spec: { replicas: 3 } }),
    ).toMatchObject({ status: "No status", abnormal: false })
  })

  it("without phase or Conditions shows status.state, and otherwise distinguishes whether status exists", () => {
    const statusOf = (status: unknown) =>
      readinessOf("example.com", "Widget", { status }).status
    expect(statusOf({ state: "pending" })).toBe("pending")
    expect(statusOf({ state: { running: {} } })).toBe("No conditions")
    expect(statusOf({ observedGeneration: 1 })).toBe("No conditions")
  })

  it("returns the representative Condition's reason and last transition time", () => {
    expect(
      readinessOf(
        "cert-manager.io",
        "Certificate",
        conditions(
          {
            type: "Issuing",
            status: "True",
            lastTransitionTime: "2026-12-02T00:00:00Z",
          },
          {
            type: "Ready",
            status: "False",
            reason: "Pending",
            message: "waiting",
            lastTransitionTime: "2026-12-01T00:00:00Z",
          },
        ),
      ),
    ).toEqual({
      status: "Not ready",
      reason: "Pending: waiting",
      changedAt: "2026-12-02T00:00:00Z",
      abnormal: true,
    })
  })

  it("Failed being False is not a state; uses the phase or No status", () => {
    expect(
      readinessOf(
        "batch",
        "Job",
        conditions({ type: "Failed", status: "False" }),
      ).status,
    ).toBe("No status")
    expect(
      readinessOf("", "PersistentVolumeClaim", { status: { phase: "Bound" } })
        .status,
    ).toBe("Bound")
  })

  it("a finished Pod shows its phase and is not marked bad even if Ready is False", () => {
    expect(
      readinessOf("", "Pod", {
        status: {
          phase: "Succeeded",
          conditions: [
            { type: "Ready", status: "False", reason: "PodCompleted" },
          ],
        },
      }),
    ).toMatchObject({ status: "Succeeded", abnormal: false })
  })
})
