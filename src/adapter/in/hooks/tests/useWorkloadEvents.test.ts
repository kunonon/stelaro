import { act, cleanup, renderHook, waitFor } from "@testing-library/react"
import { afterEach, expect, it, vi } from "vitest"
import type { DetailContext } from "@/adapter/in/hooks/useDetailSections"
import { useWorkloadEvents } from "@/adapter/in/hooks/useWorkloadEvents"
import type { ResourceKind, ResourceTable } from "@/domain/resource"
import type { ClusterApi } from "@/port/cluster-api"

afterEach(cleanup)

const kindOf = (group: string, kind: string): ResourceKind => ({
  group,
  version: "v1",
  plural: `${kind.toLowerCase()}s`,
  kind,
  namespaced: true,
  label: `${kind}s`,
})

type Item = { name: string; object: unknown }

const table = (items: Item[], truncated = false): ResourceTable => ({
  columns: ["Last Seen", "Type", "Reason", "Object", "Message"],
  rows: items.map(({ name, object }) => ({
    key: name,
    name,
    namespace: "shop",
    cells: ["1m", "Warning", name, "", ""],
    object,
  })),
  truncated,
})

const owned = (uid: string, owner: string, status = {}) => ({
  name: uid,
  object: {
    metadata: {
      uid,
      name: uid,
      ownerReferences: [{ uid: owner, controller: true }],
    },
    status,
  },
})

const event = (kind: string, name: string, uid: string) => ({
  name: `${kind}/${name}/${uid}`,
  object: {
    involvedObject: {
      apiVersion: kind === "Pod" ? "v1" : "apps/v1",
      kind,
      name,
      uid,
    },
    lastTimestamp: "2026-01-01T00:00:00Z",
  },
})

type Answer = Item[] | { refused: string } | { items: Item[]; truncated: true }

// A fake port that answers per thing read. The key of answer is the plural, or the fieldSelector
// for events.
function fakeApi(answers: Record<string, Answer>) {
  const calls: { what: string; labelSelector?: string }[] = []
  const readObjects = vi.fn(
    async (_id: string, kind: ResourceKind, options) => {
      const what =
        kind.kind === "Event" ? String(options.fieldSelector) : kind.plural
      calls.push({ what, labelSelector: options.labelSelector })
      const answer = answers[what] ?? []
      if ("refused" in answer)
        return {
          kind: "refused" as const,
          code: 403,
          error: answer.refused,
          retryable: false,
        }
      return {
        kind: "read" as const,
        readAt: Date.parse("2026-01-01T00:05:00Z"),
        table: Array.isArray(answer)
          ? table(answer)
          : table(answer.items, answer.truncated),
      }
    },
  )
  return { api: { readObjects } as unknown as ClusterApi, calls }
}

const run = (
  api: ClusterApi,
  kind: ResourceKind,
  object: unknown = {
    metadata: { uid: "top", namespace: "shop" },
    spec: {
      selector: { matchLabels: { app: "web" } },
      template: { spec: {} },
    },
  },
  tab: DetailContext["tab"] = "events",
) => {
  const context = {
    api,
    connectionId: "c1",
    target: { kind, namespace: "shop", name: "web" },
    object,
    tab,
    visible: true,
    reconnects: 0,
    brief: (reason: string) => reason,
  } as unknown as DetailContext
  return renderHook(() => useWorkloadEvents(context))
}

const DEPLOYMENT = kindOf("apps", "Deployment")
const of = (kind: string, name: string) =>
  `involvedObject.kind=${kind},involvedObject.name=${name}`

it("is null for kinds that do not apply, and reads nothing until the Events tab is opened", () => {
  const { api, calls } = fakeApi({})
  expect(run(api, kindOf("", "Pod")).result.current).toBeNull()
  expect(run(api, DEPLOYMENT, undefined, "overview").result.current?.rows).toBe(
    null,
  )
  expect(calls).toEqual([])
})

it("decides descendants by owner uid for a Deployment, then reads events by name", async () => {
  const { api, calls } = fakeApi({
    replicasets: [owned("web-1", "top"), owned("other-1", "another")],
    pods: [owned("web-1-a", "web-1"), owned("other-1-a", "other-1")],
    [of("Deployment", "web")]: [event("Deployment", "web", "top")],
    [of("Pod", "web-1-a")]: [
      event("Pod", "web-1-a", "web-1-a"),
      event("Pod", "web-1-a", "earlier"),
    ],
  })
  const { result } = run(api, DEPLOYMENT)
  await waitFor(() => expect(result.current?.rows).toHaveLength(2))
  expect(calls.map(({ what }) => what)).toEqual([
    "replicasets",
    "pods",
    of("Deployment", "web"),
    of("ReplicaSet", "web-1"),
    of("Pod", "web-1-a"),
  ])
  expect(calls[1].labelSelector).toBe("app=web")
  expect(result.current?.unmatched).toEqual({ self: 0, owned: 1 })
  expect(result.current?.notes).toEqual([])

  act(() => result.current?.refresh())
  await waitFor(() => expect(calls).toHaveLength(10))
})

it("shows what was read and the missing kind with its reason when a descendant kind cannot be read", async () => {
  const { api, calls } = fakeApi({
    replicasets: { refused: "replicasets is forbidden" },
    [of("Deployment", "web")]: [event("Deployment", "web", "top")],
  })
  const { result } = run(api, DEPLOYMENT)
  await waitFor(() => expect(result.current?.rows).toHaveLength(1))
  expect(result.current?.notes).toEqual([
    "Couldn't read ReplicaSets, so events from ReplicaSets and Pods are missing: replicasets is forbidden",
  ])
  expect(calls.map(({ what }) => what)).not.toContain("pods")
})

it("reports when events of Pods and descendants cannot be read or are cut off at the limit", async () => {
  const { api } = fakeApi({
    pods: {
      items: Array.from({ length: 11 }, (_, at) => owned(`web-${at}`, "top")),
      truncated: true,
    },
    "involvedObject.kind=Pod": { refused: "events is forbidden" },
  })
  const { result } = run(api, kindOf("apps", "StatefulSet"))
  await waitFor(() => expect(result.current?.rows).toEqual([]))
  expect(result.current?.notes).toEqual([
    "Only the first 5,000 Pods were read. Events from other Pods may be missing.",
    "Couldn't read all Pod events: events is forbidden. Some events may be missing.",
  ])

  const capped = fakeApi({
    pods: Array.from({ length: 11 }, (_, at) => owned(`web-${at}`, "top")),
    "involvedObject.kind=Pod": { items: [], truncated: true },
  })
  const second = run(capped.api, kindOf("apps", "DaemonSet"))
  await waitFor(() =>
    expect(second.result.current?.notes).toEqual([
      "Only the first 5,000 Pod events in this namespace were read. Some events may be missing.",
    ]),
  )
})

it("shows only the reason when no event is readable and no line can be shown, plus own Conditions if any", async () => {
  const { api } = fakeApi({
    [of("ReplicaSet", "web")]: { refused: "events is forbidden" },
  })
  const { result } = run(api, kindOf("apps", "ReplicaSet"))
  await waitFor(() => expect(result.current?.error).toBe("events is forbidden"))
  expect(result.current?.rows).toBeNull()

  const second = run(api, kindOf("apps", "ReplicaSet"), {
    metadata: { uid: "top" },
    status: {
      conditions: [
        {
          type: "ReplicaFailure",
          status: "True",
          lastTransitionTime: "2026-01-01T00:00:00Z",
        },
      ],
    },
  })
  await waitFor(() =>
    expect(second.result.current?.error).toBe("events is forbidden"),
  )
  expect(second.result.current?.rows).toHaveLength(1)
})

it("shows what was read of descendants and the missing reason when only own events cannot be read", async () => {
  const { api } = fakeApi({
    pods: [owned("web-0", "top")],
    [of("Pod", "web-0")]: [event("Pod", "web-0", "web-0")],
    [of("StatefulSet", "web")]: { refused: "timed out." },
  })
  const { result } = run(api, kindOf("apps", "StatefulSet"))
  await waitFor(() => expect(result.current?.rows).toHaveLength(1))
  expect(result.current?.error).toBe("")
  // Shown even when descendants are not included.
  expect(result.current?.selfNotes).toEqual([
    "Couldn't read all StatefulSet events: timed out. Some events may be missing.",
  ])
  expect(result.current?.notes).toEqual([])
})

it("shows the last termination and Condition lines even with no events at all", async () => {
  const at = "2026-01-01T00:00:00Z"
  const { api } = fakeApi({
    pods: [
      owned("web-a", "top", {
        conditions: [
          { type: "Ready", status: "False", lastTransitionTime: at },
        ],
        containerStatuses: [
          {
            name: "app",
            lastState: {
              terminated: { reason: "Error", exitCode: 1, finishedAt: at },
            },
          },
        ],
      }),
    ],
  })
  const { result } = run(api, kindOf("batch", "Job"), {
    metadata: { uid: "top", namespace: "shop" },
    spec: {
      selector: { matchLabels: { app: "web" } },
      template: { spec: {} },
    },
    status: {
      conditions: [{ type: "Failed", status: "True", lastTransitionTime: at }],
    },
  })
  await waitFor(() =>
    expect(
      result.current?.rows?.map(({ type, object, owned }) => [
        type,
        object,
        owned,
      ]),
    ).toEqual([
      ["Condition", "pod/web-a", true],
      ["Last exit", "pod/web-a", true],
      ["Condition", "job/web", false],
    ]),
  )
})

it("selects Jobs by owner for a CronJob, reads Pods by job-name label, and reads no Pods without Jobs", async () => {
  const cron = { metadata: { uid: "top" }, spec: {} }
  const { api, calls } = fakeApi({
    jobs: [owned("sync-1", "top"), owned("sync-2", "top"), owned("x", "y")],
  })
  const { result } = run(api, kindOf("batch", "CronJob"), cron)
  await waitFor(() => expect(result.current?.rows).toEqual([]))
  expect(calls[1]).toEqual({
    what: "pods",
    labelSelector: "job-name in (sync-1,sync-2)",
  })

  const empty = fakeApi({})
  const second = run(empty.api, kindOf("batch", "CronJob"), cron)
  await waitFor(() => expect(second.result.current?.rows).toEqual([]))
  expect(empty.calls.map(({ what }) => what)).toEqual([
    "jobs",
    of("CronJob", "web"),
  ])
})
