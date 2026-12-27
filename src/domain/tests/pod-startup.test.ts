import { expect, it } from "vitest"
import {
  pullTimesOf,
  readyWithinText,
  startupOf,
  startupSummary,
} from "@/domain/pod-startup"
import type { ResourceTable } from "@/domain/resource"

const at = (seconds: number) =>
  new Date(Date.parse("2026-12-23T00:00:00Z") + seconds * 1000).toISOString()
const running = (name: string, started: number, restartCount = 0) => ({
  name,
  restartCount,
  state: { running: { startedAt: at(started) } },
})
const ended = (name: string, from: number, to: number, exitCode = 0) => ({
  name,
  restartCount: 0,
  state: {
    terminated: { startedAt: at(from), finishedAt: at(to), exitCode },
  },
})
const condition = (
  type: string,
  status: string,
  seconds: number,
  more: object = {},
) => ({ type, status, lastTransitionTime: at(seconds), ...more })

const pod = (status: object, spec: object = {}) => ({
  kind: "Pod",
  metadata: { creationTimestamp: at(0) },
  spec: { containers: [{ name: "app" }], ...spec },
  status: { phase: "Running", ...status },
})
const INIT = {
  initContainers: [
    { name: "migrate" },
    { name: "proxy", restartPolicy: "Always" },
    { name: "seed" },
  ],
  containers: [{ name: "app" }, { name: "helper" }],
}
const lines = (object: unknown) =>
  startupOf(object)?.stages.map(({ label, from, to, state, reason }) =>
    [
      label,
      from === null ? "?" : (from - Date.parse(at(0))) / 1000,
      to === null ? "?" : (to - Date.parse(at(0))) / 1000,
      state,
      ...(reason ? [reason] : []),
    ].join(" "),
  )
const summary = (object: unknown, seconds = 600) => {
  const startup = startupOf(object)
  return startup && startupSummary(startup, Date.parse(at(seconds)))
}

it("lists placement, each init container run, main start and Ready in order", () => {
  const object = pod(
    {
      conditions: [
        condition("PodScheduled", "True", 1),
        condition("Ready", "True", 18),
      ],
      initContainerStatuses: [
        ended("migrate", 2, 6),
        running("proxy", 7),
        ended("seed", 8, 11),
      ],
      containerStatuses: [running("app", 13), running("helper", 14)],
    },
    INIT,
  )
  expect(lines(object)).toEqual([
    "Scheduling 0 1 done",
    "Init: migrate 2 6 done",
    // Sidecars do not finish, so the stage is up to when they start.
    "Start: proxy 6 7 done",
    "Init: seed 8 11 done",
    "Start: app 11 13 done",
    "Start: helper 11 14 done",
    "Ready 14 18 done",
  ])
  expect(summary(object)).toBe("Ready after 18s")
  expect(readyWithinText(object, "app")).toBe(
    "Pod ready within 5s of this container's start",
  )
})

it("shows the current reason and the time waiting since for unfinished stages", () => {
  const unscheduled = pod({
    phase: "Pending",
    conditions: [
      condition("PodScheduled", "False", 0, {
        reason: "Unschedulable",
        message: "0/1 nodes are available",
      }),
    ],
  })
  expect(lines(unscheduled)).toEqual([
    "Scheduling 0 ? waiting Unschedulable: 0/1 nodes are available",
    "Start: app ? ? waiting",
    "Ready ? ? waiting",
  ])
  const starting = pod(
    {
      phase: "Pending",
      conditions: [
        condition("PodScheduled", "True", 1),
        condition("Ready", "False", 1),
      ],
      initContainerStatuses: [
        {
          name: "migrate",
          restartCount: 0,
          state: { running: { startedAt: at(2) } },
        },
        {
          name: "proxy",
          restartCount: 0,
          state: { waiting: { reason: "PodInitializing" } },
        },
      ],
      containerStatuses: [
        {
          name: "app",
          restartCount: 0,
          state: { waiting: { reason: "PodInitializing" } },
        },
      ],
    },
    INIT,
  )
  expect(lines(starting)?.slice(1, 5)).toEqual([
    "Init: migrate 2 ? waiting running",
    "Start: proxy ? ? waiting PodInitializing",
    "Init: seed ? ? waiting",
    "Start: app ? ? waiting PodInitializing",
  ])
  expect(summary(starting, 130)).toBe("Not ready yet, 2m10s so far")
})

it("marks the first start and Ready as Unknown for restarted Pods", () => {
  const object = pod({
    conditions: [
      condition("PodScheduled", "True", 0),
      condition("Ready", "True", 90),
    ],
    containerStatuses: [running("app", 80, 2)],
  })
  expect(lines(object)?.slice(1)).toEqual([
    "Start: app ? ? unknown it restarted, so the first start is not recorded",
    "Ready ? ? unknown a container restarted",
  ])
  expect(summary(object)).toBe("Unknown, a container restarted")
  expect(readyWithinText(object, "app")).toBe(
    "The startup time can't be determined: a container restarted.",
  )
})

it("does not count a Pod that left Ready, or a Ready before start, as starting up or as startup time", () => {
  const statuses = { containerStatuses: [running("app", 5)] }
  const lost = pod({
    ...statuses,
    conditions: [
      condition("PodScheduled", "True", 0),
      condition("Ready", "False", 300),
    ],
  })
  expect(summary(lost)).toBe(
    "Unknown, the pod was ready before and is not ready now",
  )
  const early = pod({
    ...statuses,
    conditions: [
      condition("PodScheduled", "True", 0),
      condition("Ready", "True", 3),
    ],
  })
  expect(summary(early)).toBe("Unknown, the recorded times are out of order")
})

it("does not write waiting for Ready for finished Pods", () => {
  const completed = pod({
    phase: "Succeeded",
    conditions: [
      condition("PodScheduled", "True", 0),
      condition("Ready", "False", 9, { reason: "PodCompleted" }),
    ],
    containerStatuses: [ended("app", 2, 9)],
  })
  expect(lines(completed)).toEqual([
    "Scheduling 0 0 done",
    "Start: app 0 2 done",
    "Ready 2 ? unknown the pod has finished (PodCompleted)",
  ])
  // An evicted Pod may have no container statuses.
  const evicted = pod({ phase: "Failed", reason: "Evicted" })
  expect(lines(evicted)).toEqual([
    "Scheduling 0 ? unknown the pod has finished (Evicted)",
    "Start: app ? ? unknown the pod has finished (Evicted)",
    "Ready ? ? unknown the pod has finished (Evicted)",
  ])
})

it("takes image pull times per container, only from readable events", () => {
  const row = (reason: string, name: string, message: string) => ({
    cells: [reason, `spec.containers{${name}}`, message],
  })
  const events = {
    columns: ["Reason", "Subobject", "Message"],
    rows: [
      row(
        "Pulled",
        "app",
        'Successfully pulled image "a:1" in 15.981s (20.1s including waiting). Image size: 1 bytes.',
      ),
      row(
        "Pulled",
        "side",
        'Successfully pulled image "b:1" in 1m2.5s (1m2.5s including waiting)',
      ),
      row("Pulled", "old", 'Container image "c:1" already present on machine'),
    ],
  } as unknown as ResourceTable
  expect([...pullTimesOf(events)]).toEqual([
    ["app", "15.981s"],
    ["side", "1m2.5s"],
  ])
  expect(pullTimesOf(null).size).toBe(0)
})
