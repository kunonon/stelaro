import { describe, expect, it } from "vitest"
import type { ResourceTable } from "@/domain/resource"
import {
  conditionRows,
  type EventSubject,
  eventQueries,
  eventRows,
  eventTimeOf,
  lastExitRows,
  sortTimeline,
  unmatchedNote,
} from "@/domain/workload-events"

const NOW = Date.parse("2026-01-01T01:00:00Z")

const subject = (
  kind: string,
  name: string,
  uid: string,
  group = "",
): EventSubject => ({ group, kind, namespace: "shop", name, uid })

const events = (
  ...found: {
    kind: string
    name: string
    uid?: string
    apiVersion?: string
    reason: string
    at?: string
  }[]
): ResourceTable => ({
  columns: ["Last Seen", "Type", "Reason", "Object", "Message"],
  rows: found.map(({ kind, name, uid, apiVersion = "v1", reason, at }) => ({
    key: `${name}/${reason}`,
    name: `${name}.1`,
    namespace: "shop",
    cells: ["5m", "Warning", reason, `${kind.toLowerCase()}/${name}`, "m"],
    object: {
      involvedObject: { apiVersion, kind, name, uid },
      lastTimestamp: at ?? "2026-01-01T00:55:00Z",
    },
  })),
  truncated: false,
})

describe("eventRows", () => {
  it("shows only uid-matching events, only counting earlier events of a Pod recreated under the same name", () => {
    const { rows, unmatched } = eventRows(
      [
        subject("StatefulSet", "db", "set", "apps"),
        subject("Pod", "db-0", "new"),
      ],
      [
        events(
          { kind: "Pod", name: "db-0", uid: "new", reason: "Pulled" },
          { kind: "Pod", name: "db-0", uid: "old", reason: "BackOff" },
        ),
      ],
      NOW,
    )
    expect(rows.map(({ reason }) => reason)).toEqual(["Pulled"])
    expect(rows[0].target).toMatchObject({ name: "db-0", uid: "new" })
    expect(unmatched).toEqual({ self: 0, owned: 1 })
  })

  it("events of vanished Jobs and ReplicaSets are neither shown nor counted, even with similar names", () => {
    const { rows, unmatched } = eventRows(
      [
        subject("CronJob", "backup", "cron", "batch"),
        subject("Job", "backup-2", "job", "batch"),
      ],
      [
        events(
          {
            kind: "Job",
            name: "backup-1",
            apiVersion: "batch/v1",
            uid: "gone",
            reason: "BackoffLimitExceeded",
          },
          {
            kind: "ReplicaSet",
            name: "backup-2",
            apiVersion: "apps/v1",
            uid: "rs",
            reason: "FailedCreate",
          },
        ),
      ],
      NOW,
    )
    expect(rows).toEqual([])
    expect(unmatched).toEqual({ self: 0, owned: 0 })
  })

  it("TaintManagerEviction without object uid is not shown but counted", () => {
    const { rows, unmatched } = eventRows(
      [
        subject("Deployment", "web", "dep", "apps"),
        subject("Pod", "web-a", "a"),
      ],
      [
        events({
          kind: "Pod",
          name: "web-a",
          reason: "TaintManagerEviction",
        }),
      ],
      NOW,
    )
    expect(rows).toEqual([])
    expect(unmatched).toEqual({ self: 0, owned: 1 })
    const note = unmatchedNote(1, true)
    expect(note).toContain("a different UID or none")
    expect(note).not.toMatch(/not found|no longer|gone/i)
  })

  it("the object's own row is not pressable", () => {
    const { rows } = eventRows(
      [subject("Job", "sync", "job", "batch")],
      [
        events({
          kind: "Job",
          name: "sync",
          apiVersion: "batch/v1",
          uid: "job",
          reason: "Completed",
        }),
      ],
      NOW,
    )
    expect(rows[0]).toMatchObject({ target: null, owned: false })
  })
})

it("uses series, lastTimestamp, firstTimestamp then eventTime for time", () => {
  const all = {
    series: { lastObservedTime: "a" },
    lastTimestamp: "b",
    firstTimestamp: "c",
    eventTime: "d",
  }
  expect(eventTimeOf(all)).toBe("a")
  expect(eventTimeOf({ ...all, series: undefined })).toBe("b")
  expect(eventTimeOf({ eventTime: "d", lastTimestamp: null })).toBe("d")
})

it("reads children one at a time by name up to 10 of a kind, and by kind from 11", () => {
  const pods = (count: number) => [
    subject("ReplicaSet", "web-1", "rs", "apps"),
    ...Array.from({ length: count }, (_, at) =>
      subject("Pod", `web-${at}`, `uid-${at}`),
    ),
  ]
  expect(eventQueries(pods(10))).toHaveLength(11)
  expect(eventQueries(pods(11))).toEqual([
    { kind: "ReplicaSet", name: "web-1" },
    { kind: "Pod", name: null },
  ])
})

it("combines Conditions changed at the same time into one row and omits ones without time", () => {
  const rows = conditionRows(
    subject("Pod", "web-a", "a"),
    {
      status: {
        conditions: [
          {
            type: "Initialized",
            status: "True",
            lastTransitionTime: "2026-01-01T00:00:00Z",
          },
          {
            type: "PodScheduled",
            status: "True",
            lastTransitionTime: "2026-01-01T00:00:00Z",
          },
          {
            type: "Ready",
            status: "False",
            reason: "ContainersNotReady",
            message: "containers with unready status: [app]",
            lastTransitionTime: "2026-01-01T00:30:00Z",
          },
          { type: "Unknown", status: "True" },
        ],
      },
    },
    true,
    NOW,
  )
  expect(rows).toMatchObject([
    {
      type: "Condition",
      reason: "2 conditions",
      lastSeen: "60m",
      message: "Initialized is True; PodScheduled is True",
    },
    {
      reason: "Ready",
      message:
        "Ready is False (ContainersNotReady: containers with unready status: [app])",
    },
  ])
})

it("shows only each container's last termination, with reason, exit code and time", () => {
  const rows = lastExitRows(
    {
      ...subject("Pod", "web-a", "a"),
      object: {
        status: {
          containerStatuses: [
            {
              name: "app",
              state: { running: {} },
              lastState: {
                terminated: {
                  reason: "OOMKilled",
                  exitCode: 137,
                  finishedAt: "2026-01-01T00:59:00Z",
                },
              },
            },
            { name: "proxy", state: { terminated: { exitCode: 1 } } },
          ],
        },
      },
    },
    NOW,
  )
  expect(rows).toMatchObject([
    {
      type: "Last exit",
      reason: "OOMKilled",
      lastSeen: "60s",
      object: "pod/web-a",
      message: "Container app exited with code 137",
    },
  ])
})

it("sorts oldest first, with rows without time first", () => {
  const row = (key: string, at: number | null) => ({
    key,
    at,
    lastSeen: "",
    type: "Normal",
    reason: "",
    object: "",
    target: null,
    owned: false,
    message: "",
  })
  expect(
    sortTimeline([row("b", 2), row("none", null), row("a", 1)]).map(
      ({ key }) => key,
    ),
  ).toEqual(["none", "a", "b"])
})
