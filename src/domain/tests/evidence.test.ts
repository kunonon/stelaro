import { expect, it } from "vitest"
import { absentLogNotes, evidenceLogs } from "@/domain/evidence"

const pod = (status: unknown, spec: object = {}) => ({
  metadata: { name: "web-0", namespace: "shop", uid: "u1" },
  spec: {
    nodeName: "n1",
    containers: [{ name: "app" }],
    ...spec,
  },
  status,
})
const running = { running: {} }
const plan = (value: unknown) =>
  evidenceLogs(value).logs.map(
    ({ container, previous }) => `${container}${previous ? " previous" : ""}`,
  )

it("does not request logs that never existed, and writes that they are absent", () => {
  // It has not restarted, so there is no previous run.
  const steady = pod({
    containerStatuses: [{ name: "app", restartCount: 0, state: running }],
  })
  expect(evidenceLogs(steady)).toEqual({
    logs: [
      {
        pod: "web-0",
        namespace: "shop",
        uid: "u1",
        container: "app",
        previous: false,
      },
    ],
    noCurrent: [],
    noPrevious: ["web-0 app"],
  })
  // It has never run yet.
  const waiting = pod({
    containerStatuses: [
      { name: "app", restartCount: 0, state: { waiting: {} } },
    ],
  })
  expect(plan(waiting)).toEqual([])
  expect(plan(pod({ phase: "Pending" }, { nodeName: undefined }))).toEqual([])
  expect(absentLogNotes([evidenceLogs(steady), evidenceLogs(waiting)])).toEqual(
    [
      "Not started yet, so there is no log: web-0 app",
      "No previous run, so there is no previous log: web-0 app, web-0 app",
    ],
  )
})

it("also reads the previous run for containers that restarted, are only waiting, or have unknown status", () => {
  const crashed = {
    name: "app",
    restartCount: 3,
    state: { waiting: { reason: "CrashLoopBackOff" } },
    lastState: { terminated: { exitCode: 1 } },
  }
  expect(plan(pod({ containerStatuses: [crashed] }))).toEqual([
    "app",
    "app previous",
  ])
  // Even if the previous run has been cleaned up, it is requested when the container has restarted,
  // and the reason for the rejection is kept.
  expect(
    plan(
      pod({
        containerStatuses: [{ name: "app", restartCount: 1, state: running }],
      }),
    ),
  ).toEqual(["app", "app previous"])
  // Placed on a Node, but there is no status yet.
  expect(plan(pod({}))).toEqual(["app", "app previous"])
})

it("includes init containers and containers added by Debug", () => {
  const spec = {
    initContainers: [{ name: "init" }],
    ephemeralContainers: [{ name: "debugger" }],
  }
  const status = {
    containerStatuses: [{ name: "app", restartCount: 0, state: running }],
    initContainerStatuses: [
      { name: "init", restartCount: 0, state: { terminated: {} } },
    ],
    ephemeralContainerStatuses: [
      { name: "debugger", restartCount: 0, state: running },
    ],
  }
  expect(plan(pod(status, spec))).toEqual(["app", "init", "debugger"])
})
