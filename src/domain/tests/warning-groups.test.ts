import { expect, it } from "vitest"
import type { ResourceTable } from "@/domain/resource"
import { warningGroups, workloadNames } from "@/domain/warning-groups"

const table = (objects: unknown[]): ResourceTable => ({
  columns: ["Name"],
  rows: objects.map((object, at) => ({
    key: String(at),
    name: String(at),
    namespace: "shop",
    cells: [],
    object,
  })),
  truncated: false,
})

const event = (
  reason: string,
  name: string,
  message: string,
  extra: Record<string, unknown> = {},
  kind = "Pod",
) => ({
  reason,
  message,
  involvedObject: {
    apiVersion: kind === "Pod" ? "v1" : "apps/v1",
    kind,
    namespace: "shop",
    name,
    uid: `uid-${name}`,
  },
  lastTimestamp: "2026-01-01T00:00:00Z",
  ...extra,
})

it("one row per reason and object kind, showing object count, occurrences and last time, newest first", () => {
  const groups = warningGroups(
    table([
      event("BackOff", "web-a", "restarting app", { count: 5 }),
      event("BackOff", "web-a", "restarting app", { count: 2 }),
      event("BackOff", "web-b", "restarting proxy", {
        series: { count: 3, lastObservedTime: "2026-01-01T00:10:00Z" },
      }),
      event("BackOff", "web", "other kind", {}, "Deployment"),
      event("Failed", "web-a", "pull failed", {
        lastTimestamp: "2026-01-01T00:20:00Z",
      }),
    ]),
  )
  expect(
    groups.map(({ reason, kind, objects, count }) => [
      reason,
      kind,
      objects,
      count,
    ]),
  ).toEqual([
    ["Failed", "Pod", 1, 1],
    ["BackOff", "Pod", 2, 10],
    ["BackOff", "Deployment", 1, 1],
  ])
  // Different text is split, listed newest first.
  expect(
    groups[1].messages.map(({ message, count, objects }) => [
      message,
      count,
      objects.map(({ name }) => name),
    ]),
  ).toEqual([
    ["restarting proxy", 3, ["web-b"]],
    ["restarting app", 7, ["web-a"]],
  ])
})

it("Node counts as one whether the event uid is real, the Node name or empty, and passes no uid", () => {
  const onNode = (uid: string, apiVersion = "") =>
    event("NotReady", "n1", "node is not ready", {
      involvedObject: { apiVersion, kind: "Node", name: "n1", uid },
    })
  const [group, ...others] = warningGroups(
    table([onNode("n1"), onNode("", "v1"), onNode("uid-n1", "v1")]),
  )
  expect(others).toEqual([])
  expect(group.objects).toBe(1)
  expect(group.messages[0].objects).toMatchObject([
    { kind: "Node", name: "n1", uid: "", count: 3 },
  ])
  // Another kind (CRD) named Node is split by uid.
  const [custom] = warningGroups(
    table([
      onNode("uid-1", "example.com/v1"),
      onNode("uid-2", "example.com/v1"),
    ]),
  )
  expect(custom.objects).toBe(2)
})

it("adds workload names only when Pods with the same uid remain so owners can be traced", () => {
  const owned = (uid: string, kind: string, name: string, owner: string) => ({
    metadata: {
      uid,
      name,
      ownerReferences: [
        {
          apiVersion: "apps/v1",
          kind,
          name: owner,
          uid: owner,
          controller: true,
        },
      ],
    },
  })
  const names = workloadNames(
    table([
      owned("uid-web-a", "ReplicaSet", "web-a", "web-1"),
      owned("uid-db-0", "StatefulSet", "db-0", "db"),
      owned("uid-static", "Node", "static", "node-1"),
      { metadata: { uid: "uid-bare", name: "bare" } },
    ]),
    [table([owned("web-1", "Deployment", "web-1", "web")])],
  )
  expect([...names]).toEqual([
    ["uid-web-a", "deployment/web"],
    ["uid-db-0", "statefulset/db"],
  ])
})
