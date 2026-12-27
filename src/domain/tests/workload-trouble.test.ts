import { describe, expect, it } from "vitest"
import type { ResourceTable } from "@/domain/resource"
import { fakeRevision } from "@/domain/tests/fake-revision"
import { workloadPods } from "@/domain/workload-pods"
import {
  type CreateEvents,
  latestCreateEvent,
  readsCreateEvents,
  shortageOf,
  workloadTrouble,
} from "@/domain/workload-trouble"

const NOW = Date.parse("2026-12-20T12:00:00Z")
const secondsAgo = (seconds: number) =>
  new Date(NOW - seconds * 1000).toISOString()

const objectOf = (
  kind: string,
  spec: object = {},
  status: object = {},
  apiVersion = "apps/v1",
) => ({
  apiVersion,
  kind,
  metadata: { uid: "w1", generation: 1 },
  spec: { replicas: 3, ...spec },
  status: { observedGeneration: 1, ...status },
})
const refusal = {
  type: "ReplicaFailure",
  status: "True",
  reason: "FailedCreate",
  message: 'pods "web-" is forbidden: exceeded quota: few',
  lastTransitionTime: "2026-12-20T11:55:00Z",
}
const READ: CreateEvents = { read: true, error: "", latest: null }

interface Fake {
  name: string
  status?: string
  since?: string
  revision?: string
  phase?: string
}
const podsOf = (object: object, pods: Fake[], newest = "db-2") => {
  const table: ResourceTable = {
    columns: ["Status", "Ready"],
    truncated: false,
    rows: pods.map(({ name, status = "Running", since, revision, phase }) => ({
      key: name,
      name,
      namespace: "shop",
      cells: [status, status === "Running" ? "1/1" : "0/1"],
      object: {
        metadata: {
          labels: { "controller-revision-hash": revision ?? "db-2" },
          creationTimestamp: since,
          ownerReferences: [{ controller: true, uid: "w1" }],
        },
        status: {
          phase: phase ?? "Pending",
          conditions:
            status === "Running" ? [{ type: "Ready", status: "True" }] : [],
          containerStatuses: [
            { name: "app", state: { waiting: { reason: status } } },
          ],
        },
      },
    })),
  }
  return workloadPods(object, table, null, { newest })
}
const troubleOf = (
  object: object,
  pods: Fake[] | null = [],
  events: CreateEvents = READ,
  lasting = false,
) =>
  workloadTrouble(
    object,
    pods && podsOf(object, pods),
    {
      owned: [fakeRevision("db-1", 1), fakeRevision("db-2", 2)],
    },
    events,
    { now: NOW, lasting },
  )

describe("why Pods cannot be created", () => {
  it("Deployment and ReplicaSet show the full ReplicaFailure text with the replica counts", () => {
    for (const kind of ["Deployment", "ReplicaSet"]) {
      const object = objectOf(kind, {}, { replicas: 1, conditions: [refusal] })
      expect(readsCreateEvents(object)).toBe(false)
      expect(troubleOf(object)).toMatchObject({
        shortage: { desired: 3, created: 1 },
        reasons: [
          {
            text: "Pods could not be created",
            message: refusal.message,
            source: `${kind} condition`,
            at: refusal.lastTransitionTime,
          },
        ],
        noReason: false,
      })
    }
  })

  it("an expired deadline shows the Condition value and text", () => {
    const object = objectOf(
      "Deployment",
      {},
      {
        replicas: 3,
        conditions: [
          {
            type: "Progressing",
            status: "False",
            reason: "ProgressDeadlineExceeded",
            message: 'ReplicaSet "web-1" has timed out progressing.',
          },
        ],
      },
    )
    expect(troubleOf(object)?.reasons).toEqual([
      {
        text: "Progressing is False (ProgressDeadlineExceeded)",
        message: 'ReplicaSet "web-1" has timed out progressing.',
        source: "Deployment condition",
        at: "",
      },
    ])
  })

  it("other kinds show the latest FailedCreate event with its time only while replicas are short", () => {
    const events = {
      ...READ,
      latest: { message: "exceeded quota", at: "2026-12-20T11:59:00Z" },
    }
    for (const kind of ["StatefulSet", "DaemonSet"]) {
      const short = objectOf(
        kind,
        {},
        { replicas: 1, desiredNumberScheduled: 3, currentNumberScheduled: 1 },
      )
      expect(readsCreateEvents(short)).toBe(true)
      expect(troubleOf(short, [], events)?.reasons).toEqual([
        {
          text: "Pods could not be created",
          message: "exceeded quota",
          source: "an event",
          at: "2026-12-20T11:59:00Z",
        },
      ])
      // Once replicas suffice, leftover events are not the current reason.
      const full = objectOf(
        kind,
        {},
        { replicas: 3, desiredNumberScheduled: 3, currentNumberScheduled: 3 },
      )
      expect(readsCreateEvents(full)).toBe(false)
      expect(troubleOf(full, [], events)).toBeNull()
    }
  })

  it("says there is no reason only after the shortage persists and events are read", () => {
    const object = objectOf(
      "StatefulSet",
      { podManagementPolicy: "Parallel" },
      { replicas: 1 },
    )
    expect(troubleOf(object)).toBeNull()
    expect(troubleOf(object, [], READ, true)).toMatchObject({
      reasons: [],
      noReason: true,
      ordered: false,
      summary: "3 desired, 1 created",
    })
    for (const events of [
      { ...READ, read: false },
      { ...READ, error: "forbidden" },
    ])
      expect(troubleOf(object, [], events, true)?.noReason).toBe(false)
    // With OrderedReady, it may just be waiting its turn.
    expect(
      troubleOf(objectOf("StatefulSet", {}, { replicas: 1 }), [], READ, true)
        ?.ordered,
    ).toBe(true)
  })

  it("does not call it short while the latest change is unread or at 0 replicas", () => {
    expect(
      shortageOf(objectOf("Deployment", {}, { observedGeneration: 0 })),
    ).toBeNull()
    expect(shortageOf(objectOf("StatefulSet", { replicas: 0 }))).toBeNull()
  })

  it("a Job is short when active is below the number that should be running", () => {
    const job = (spec: object, status: object) =>
      shortageOf(objectOf("Job", spec, status, "batch/v1"))
    const startTime = "2026-12-20T11:00:00Z"
    expect(job({}, { startTime })).toEqual({
      desired: 1,
      created: 0,
      unit: "created",
    })
    expect(
      job({ parallelism: 5, completions: 2 }, { startTime })?.desired,
    ).toBe(2)
    expect(job({}, {})).toBeNull()
    expect(job({ suspend: true }, { startTime })).toBeNull()
    expect(job({}, { startTime, active: 1 })).toBeNull()
    expect(job({ parallelism: 3 }, { startTime, active: 1 })).toEqual({
      desired: 3,
      created: 1,
      unit: "created",
    })
    // Do not run more than the remaining number.
    const rest = { parallelism: 3, completions: 4 }
    expect(job(rest, { startTime, active: 1, succeeded: 3 })).toBeNull()
    expect(job(rest, { startTime, succeeded: 3, failed: 1 })).toEqual({
      desired: 1,
      created: 0,
      unit: "active",
    })
    // A Job without completions does not add more once one succeeds.
    expect(
      job({ parallelism: 3 }, { startTime, active: 1, succeeded: 1 }),
    ).toBeNull()
    // Waiting for terminating Pods only when podReplacementPolicy is Failed.
    const terminating = { startTime, terminating: 1 }
    expect(job({ podReplacementPolicy: "Failed" }, terminating)).toBeNull()
    expect(
      job({ podReplacementPolicy: "TerminatingOrFailed" }, terminating)
        ?.created,
    ).toBe(0)
    for (const type of ["Complete", "Failed"])
      expect(
        job({}, { startTime, conditions: [{ type, status: "True" }] }),
      ).toBeNull()
  })

  it("a Job only partly short is shown only when creation was recently rejected", () => {
    const job = (status: object) =>
      objectOf(
        "Job",
        { parallelism: 3, completions: 3 },
        { startTime: secondsAgo(3000), ...status },
        "batch/v1",
      )
    const refusedAt = (seconds: number) => ({
      ...READ,
      latest: { message: "exceeded quota", at: secondsAgo(seconds) },
    })
    const part = job({ active: 1 })
    expect(readsCreateEvents(part)).toBe(true)
    expect(troubleOf(part, [], refusedAt(60))).toMatchObject({
      summary: "Pods could not be created",
      shortage: { desired: 3, created: 1, unit: "created" },
      noPods: false,
      reasons: [{ message: "exceeded quota" }],
    })
    // It may just be waiting to retry, so not shown even if it continues.
    expect(troubleOf(part, [], READ, true)).toBeNull()
    expect(troubleOf(job({ failed: 1 }), [], READ, true)).toBeNull()
    expect(troubleOf(part, [], refusedAt(3000), true)).toBeNull()
    expect(troubleOf(job({}), [], READ, true)).toMatchObject({
      noPods: true,
      noReason: true,
    })
  })

  it("old events do not show the section until the shortage persists, and are not the gist when shown", () => {
    const object = objectOf("StatefulSet", {}, { replicas: 2 })
    const old = {
      ...READ,
      latest: { message: "exceeded quota", at: secondsAgo(3000) },
    }
    expect(troubleOf(object, [], old)).toBeNull()
    expect(troubleOf(object, [], old, true)).toMatchObject({
      summary: "3 desired, 2 created",
      reasons: [{ message: "exceeded quota", at: secondsAgo(3000) }],
      noReason: false,
    })
  })

  it("picks the latest from events with different time formats", () => {
    const row = (name: string, object: object) => ({
      key: name,
      name,
      namespace: null,
      cells: [],
      object,
    })
    expect(
      latestCreateEvent({
        columns: [],
        truncated: false,
        rows: [
          row("a", { message: "a", lastTimestamp: "2026-12-20T11:00:00Z" }),
          row("b", {
            message: "b",
            eventTime: "2026-12-20T11:00:00.500000Z",
            lastTimestamp: null,
          }),
          row("c", { message: "c", firstTimestamp: "2026-12-20T10:00:00Z" }),
        ],
      }),
    ).toEqual({ message: "b", at: "2026-12-20T11:00:00.500000Z" })
  })
})

describe("Pods that are not ready", () => {
  const full = { replicas: 3, updatedReplicas: 3, availableReplicas: 1 }

  it("groups Pods with the same reason and revision, failing ones first", () => {
    const trouble = troubleOf(objectOf("StatefulSet", {}, full), [
      { name: "a", status: "ContainerCreating", since: secondsAgo(5) },
      { name: "b", status: "ImagePullBackOff" },
      { name: "c", status: "ImagePullBackOff" },
      { name: "d", status: "ImagePullBackOff", revision: "db-1" },
      { name: "e" },
      { name: "gone", status: "Evicted", phase: "Failed" },
    ])
    expect(
      trouble?.groups.map(({ summary, revision, isNew, pods }) => [
        summary,
        revision,
        isNew,
        pods.map(({ target }) => target.name),
      ]),
    ).toEqual([
      ["ImagePullBackOff in container app", "2", true, ["b", "c"]],
      ["ImagePullBackOff in container app", "1", false, ["d"]],
      ["ContainerCreating in container app", "2", true, ["a"]],
    ])
  })

  it("not shown for only starting Pods, shown if still not ready after a minute", () => {
    const object = objectOf("StatefulSet", {}, full)
    const pod = { name: "a", status: "ContainerCreating" }
    expect(troubleOf(object, [{ ...pod, since: secondsAgo(59) }])).toBeNull()
    expect(
      troubleOf(object, [{ ...pod, since: secondsAgo(60) }])?.groups,
    ).toHaveLength(1)
  })

  it("adds the delete-Pod note only to OrderedReady StatefulSets waiting on old-revision Pods", () => {
    const updating = { replicas: 3, updatedReplicas: 0, availableReplicas: 0 }
    const old = [{ name: "a", status: "ImagePullBackOff", revision: "db-1" }]
    const note = (spec: object, pods = old) =>
      troubleOf(objectOf("StatefulSet", spec, updating), pods)?.groups[0].note
    expect(note({})).toBe(
      "The StatefulSet may keep waiting for this pod. If it never becomes ready, delete it.",
    )
    expect(note({ podManagementPolicy: "Parallel" })).toBe("")
    expect(note({ updateStrategy: { type: "OnDelete" } })).toBe("")
    expect(note({}, [{ ...old[0], revision: "db-2" }])).toBe("")
  })

  it("not shown for Job Pod failures or kinds not covered", () => {
    const failing = [{ name: "a", status: "Error" }]
    expect(
      troubleOf(objectOf("Job", {}, { active: 1 }, "batch/v1"), failing),
    ).toBeNull()
    expect(
      troubleOf(objectOf("Deployment", {}, {}, "example.com/v1"), failing),
    ).toBeNull()
  })

  it("even if Pods are unreadable, shows replica and Condition reasons", () => {
    expect(
      troubleOf(objectOf("Deployment", {}, { conditions: [refusal] }), null),
    ).toMatchObject({ groups: [], reasons: [{ message: refusal.message }] })
  })
})
