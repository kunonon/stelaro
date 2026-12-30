import { expect, it } from "vitest"
import {
  losesOwner,
  manualJobName,
  startFromCronJob,
  startFromJob,
} from "@/domain/job-start"
import type { ResourceTable } from "@/domain/resource"

const table = (rows: { name: string; object: object }[]): ResourceTable => ({
  columns: [],
  truncated: false,
  rows: rows.map(({ name, object }) => ({
    key: name,
    name,
    namespace: "shop",
    cells: [],
    object,
  })),
})
const owned = (uid: string, status: object = {}) => ({
  metadata: { ownerReferences: [{ uid, controller: true }] },
  status,
})
const DONE = { conditions: [{ type: "Complete", status: "True" }] }
const cronJob = {
  metadata: { name: "nightly", namespace: "shop", uid: "c1" },
  spec: {
    jobTemplate: {
      metadata: {
        creationTimestamp: null,
        labels: { app: "x" },
        annotations: { note: "y" },
      },
      spec: { template: { spec: { containers: [{ name: "app" }] } } },
    },
  },
  status: { active: [{ name: "nightly-1" }] },
}
const OWNER = {
  apiVersion: "batch/v1",
  kind: "CronJob",
  name: "nightly",
  uid: "c1",
  controller: true,
}
const job = {
  apiVersion: "batch/v1",
  kind: "Job",
  metadata: {
    name: "nightly-29",
    namespace: "shop",
    uid: "j1",
    resourceVersion: "5",
    labels: { app: "x", "job-name": "nightly-29" },
    annotations: {
      "batch.kubernetes.io/cronjob-scheduled-timestamp": "2026-12-23",
    },
    ownerReferences: [OWNER],
  },
  spec: {
    selector: { matchLabels: { "batch.kubernetes.io/controller-uid": "j1" } },
    template: {
      metadata: { labels: { "batch.kubernetes.io/controller-uid": "j1" } },
      spec: { containers: [{ name: "app" }] },
    },
  },
  status: DONE,
}

it("fits the name into 63 characters, and does not keep lengthening it from a manually run Job", () => {
  expect(manualJobName("nightly", "abcde")).toBe("nightly-manual-abcde")
  expect(manualJobName("nightly-manual-zzzzz", "abcde")).toBe(
    "nightly-manual-abcde",
  )
  const long = manualJobName(`${"a".repeat(49)}-${"b".repeat(20)}`, "abcde")
  expect(long).toBe(`${"a".repeat(49)}-manual-abcde`)
  expect(long.length).toBeLessThanOrEqual(63)
})

it("builds from a CronJob a body with the same annotation and owner as kubectl create job --from", () => {
  const start = startFromCronJob(cronJob, {
    suffix: "abcde",
    jobs: {
      table: table([
        { name: "nightly-1", object: owned("c1") },
        { name: "nightly-manual-2", object: owned("c1") },
        { name: "nightly-0", object: owned("c1", DONE) },
        { name: "other", object: owned("c2") },
      ]),
    },
    unsaved: true,
  })
  expect(start.manifest).toEqual({
    apiVersion: "batch/v1",
    kind: "Job",
    metadata: {
      name: "nightly-manual-abcde",
      namespace: "shop",
      labels: { app: "x" },
      annotations: { "cronjob.kubernetes.io/instantiate": "manual", note: "y" },
      ownerReferences: [OWNER],
    },
    spec: cronJob.spec.jobTemplate.spec,
  })
  expect(start.notes[0]).toBe(
    "Not finished yet: nightly-1, nightly-manual-2. A manual run is not limited by concurrencyPolicy, so the new job can run alongside.",
  )
  expect(start.notes).toContain("Your unsaved edits are not included.")
})

it("shows only what is known and writes that it was not checked when the Job list cannot be read", () => {
  const { notes } = startFromCronJob(cronJob, {
    suffix: "abcde",
    jobs: { error: "jobs is forbidden" },
    unsaved: false,
  })
  expect(notes[0]).toMatch(/^Not finished yet: nightly-1\./)
  expect(notes[1]).toBe(
    "Other unfinished jobs could not be checked: jobs is forbidden",
  )
})

it("recreates from a finished Job with the controller marks removed, and sets an owner only when the same CronJob exists", () => {
  const start = startFromJob(job, {
    suffix: "abcde",
    owner: { kind: "current", cronJob, jobs: { table: table([]) } },
    unsaved: false,
  })
  expect(start.manifest).toEqual({
    apiVersion: "batch/v1",
    kind: "Job",
    metadata: {
      name: "nightly-29-manual-abcde",
      namespace: "shop",
      labels: { app: "x" },
      annotations: { "cronjob.kubernetes.io/instantiate": "manual" },
      ownerReferences: [OWNER],
    },
    spec: {
      template: { metadata: {}, spec: { containers: [{ name: "app" }] } },
    },
  })
  expect(start.removed).not.toContain("metadata.ownerReferences")
  expect(start.removed).toContain(
    "metadata.annotations[batch.kubernetes.io/cronjob-scheduled-timestamp]",
  )
})

it("does not add a reference and writes that it will not be cleaned up when the owner's absence cannot be confirmed", () => {
  for (const owner of [
    { kind: "gone", name: "nightly" },
    { kind: "unread", name: "nightly", error: "forbidden" },
    { kind: "none" },
  ] as const) {
    const start = startFromJob(job, { suffix: "abcde", owner, unsaved: false })
    expect(start.manifest).not.toHaveProperty("metadata.ownerReferences")
    expect(start.manifest).not.toHaveProperty("metadata.annotations")
    expect(start.notes).toContain(
      "Nothing deletes the new job after it finishes.",
    )
    expect(start.notes.join()).toContain(
      { gone: "no longer exists", unread: "forbidden", none: "" }[owner.kind],
    )
  }
})

it("detects an attempt to create in another namespace while keeping the owner reference", () => {
  const at = (namespace: string, ownerReferences: object[] = [OWNER]) => ({
    metadata: { namespace, ownerReferences },
  })
  expect(losesOwner(at("shop"), at("other"), "other")).toBe(true)
  expect(losesOwner(at("shop"), at("shop"), "shop")).toBe(false)
  expect(losesOwner(at("shop"), at("other", []), "other")).toBe(false)
  // Without a namespace in the body, compares against the actual destination.
  const bare = { metadata: { ownerReferences: [OWNER] } }
  expect(losesOwner(at("shop"), bare, "default")).toBe(true)
  expect(losesOwner(at("shop"), bare, "shop")).toBe(false)
  expect(losesOwner(undefined, at("other"), "other")).toBe(false)
})
