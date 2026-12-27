import { describe, expect, it } from "vitest"
import {
  finishedAt,
  finishedGroups,
  hasJobPods,
  RECENT_MS,
} from "@/domain/finished-pods"

const NOW = Date.parse("2026-12-23T12:00:00Z")
const at = (ago: number) => new Date(NOW - ago).toISOString()
const OLD = at(2 * RECENT_MS)
const listed = (items: unknown[] | null, more: object = {}) => ({
  items,
  error: "",
  truncated: false,
  ...more,
})
const NONE = listed([])

const pod = (
  name: string,
  {
    phase = "Failed",
    reason,
    ended = OLD,
    exit = "Error",
    job,
    ...metadata
  }: {
    phase?: string
    reason?: string
    ended?: string | null
    exit?: string
    job?: string
    deletionTimestamp?: string
  } = {},
) => ({
  metadata: {
    uid: `uid-${name}`,
    name,
    namespace: "shop",
    ...(job && {
      ownerReferences: [
        {
          apiVersion: "batch/v1",
          kind: "Job",
          name: job,
          uid: `uid-${job}`,
          controller: true,
        },
      ],
    }),
    ...metadata,
  },
  status: {
    phase,
    reason,
    containerStatuses:
      ended === null
        ? []
        : [{ state: { terminated: { reason: exit, finishedAt: ended } } }],
  },
})
const shape = (groups: ReturnType<typeof finishedGroups>) =>
  groups.map(({ reason, owner, held, items }) => [
    reason,
    owner,
    held,
    items.map(({ name }) => name).join(","),
  ])

it("groups by reason and owner, excluding unfinished and terminating Pods", () => {
  const groups = finishedGroups(
    [
      pod("a", { exit: "OOMKilled" }),
      pod("b", { reason: "Evicted" }),
      pod("c", { reason: "Evicted" }),
      pod("d", { phase: "Succeeded", exit: "Completed", job: "load" }),
      // Status is Error, but phase is Running.
      pod("e", { phase: "Running" }),
      pod("f", { deletionTimestamp: OLD }),
    ],
    NONE,
    NOW,
  )
  expect(shape(groups)).toEqual([
    ["Evicted", null, null, "b,c"],
    ["Completed", "Job load", null, "d"],
    ["OOMKilled", null, null, "a"],
  ])
  expect(groups[0].items[0]).toMatchObject({
    namespace: "shop",
    uid: "uid-b",
  })
})

describe("Pods not selected initially", () => {
  const held = (object: object, jobs = NONE) =>
    finishedGroups([object], jobs, NOW)[0].held

  it("recently finished ones, with the boundary at 1 hour", () => {
    expect(held(pod("a", { ended: at(RECENT_MS - 1) }))).toBe(
      "Finished within the last hour",
    )
    expect(held(pod("a", { ended: at(RECENT_MS) }))).toBeNull()
  })

  it("ones with an unknown finish time, decided by the condition time when there is one", () => {
    const evicted = pod("a", { reason: "Evicted", ended: null })
    expect(held(evicted)).toBe("The time it finished is not recorded")
    const conditions = [{ type: "Ready", lastTransitionTime: OLD }]
    const recorded = { ...evicted, status: { ...evicted.status, conditions } }
    expect(finishedAt(recorded)).toBe(Date.parse(OLD))
    expect(held(recorded)).toBeNull()
  })

  it("unfinished Jobs, and Pods of Jobs that cannot be checked", () => {
    const job = (status: string) =>
      listed([
        {
          metadata: { uid: "uid-load" },
          status: { conditions: [{ type: "Complete", status }] },
        },
      ])
    const target = pod("a", { job: "load" })
    expect(held(target, job("False"))).toBe("The job has not finished")
    expect(held(target, job("True"))).toBeNull()
    const unknown = "Could not check whether the job has finished"
    expect(held(target, listed(null, { error: "forbidden" }))).toBe(unknown)
    expect(held(target, listed([], { truncated: true }))).toBe(unknown)
    // A Job not in a fully read list is already gone.
    expect(held(target)).toBeNull()
  })
})

it("reads Jobs only when there are Job Pods", () => {
  expect(hasJobPods([pod("a")])).toBe(false)
  expect(hasJobPods([pod("a"), pod("b", { job: "load" })])).toBe(true)
})
