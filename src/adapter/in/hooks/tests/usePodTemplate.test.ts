import { act, cleanup, renderHook } from "@testing-library/react"
import { afterEach, expect, it, vi } from "vitest"
import type { DetailContext } from "@/adapter/in/hooks/useDetailSections"
import { useServiceAccount } from "@/adapter/in/hooks/useServiceAccount"
import { useTemplateDiff } from "@/adapter/in/hooks/useTemplateDiff"
import { POD_KIND, type ResourceRef } from "@/domain/resource"
import type { ReadOutcome } from "@/port/cluster-api"

afterEach(cleanup)

const TEMPLATE = { spec: { containers: [{ name: "app", image: "a:1" }] } }
const podOf = (kind: string, labels: object = {}) => ({
  apiVersion: "v1",
  kind: "Pod",
  metadata: {
    uid: "p1",
    name: "web-0",
    labels,
    ownerReferences: [
      {
        controller: true,
        apiVersion:
          kind === "Job" ? "batch/v1" : kind === "Node" ? "v1" : "apps/v1",
        kind,
        name: "web",
        uid: "o1",
      },
    ],
  },
  spec: { containers: [{ name: "app", image: "a:2" }] },
})
const revision = (uid: string) => ({
  metadata: { ownerReferences: [{ controller: true, uid }] },
  data: { spec: { template: TEMPLATE } },
})

type Read = ReadOutcome<{ object: unknown }>
const found = (object: unknown): Read => ({ kind: "read", readAt: 1, object })
const forbidden: Read = {
  kind: "refused",
  code: 403,
  error: "forbidden",
  retryable: false,
}

function setup(object: unknown, answer: (ref: ResourceRef) => Read) {
  const readObject = vi.fn(async (_: string, ref: ResourceRef) => answer(ref))
  const readObjects = vi.fn(async () => ({
    kind: "read" as const,
    readAt: 1,
    table: {
      columns: [],
      truncated: false,
      // A revision of another DaemonSet with the same hash may come first.
      rows: [{ object: revision("other") }, { object: revision("o1") }],
    },
  }))
  const context = (more: Partial<DetailContext> = {}) =>
    ({
      api: { readObject, readObjects },
      connectionId: "c1",
      target: { kind: POD_KIND, namespace: "shop", name: "web-0" },
      object,
      live: true,
      reconnects: 0,
      refusals: new Map(),
      isOpen: () => true,
      brief: (reason: string) => reason,
      ...more,
    }) as unknown as DetailContext
  return { readObject, readObjects, context }
}
const settle = () => act(async () => {})

const showDiff = (context: DetailContext) =>
  renderHook((props: DetailContext) => useTemplateDiff(props, null), {
    initialProps: context,
  })
const CHANGE = {
  field: "spec.containers[app].image",
  template: "a:1",
  pod: "a:2",
  source: "Source can't be determined",
}

it("does not read while closed, and when opened reads the owner's template once and compares", async () => {
  const { readObject, context } = setup(podOf("ReplicaSet"), () =>
    found({ metadata: { uid: "o1" }, spec: { template: TEMPLATE } }),
  )
  const { result, rerender } = showDiff(context({ isOpen: () => false }))
  await settle()
  expect(readObject).not.toHaveBeenCalled()
  expect(result.current?.summary).toBe("not compared")
  rerender(context())
  await settle()
  expect(
    readObject.mock.calls.map(([, { kind, name }]) => [kind.kind, name]),
  ).toEqual([["ReplicaSet", "web"]])
  expect(result.current?.diff?.changes).toEqual([CHANGE])
  expect(result.current?.summary).toBe("1 difference")
  expect(result.current?.current).toBe(true)
})

it("does not compare with a recreated owner, and shows the reason when unreadable", async () => {
  const other = setup(podOf("Job"), () =>
    found({ metadata: { uid: "o2" }, spec: { template: TEMPLATE } }),
  )
  const { result } = showDiff(other.context())
  await settle()
  expect(result.current).toMatchObject({
    diff: null,
    error: "Job web was deleted and created again",
  })
  const denied = setup(podOf("ReplicaSet"), () => forbidden)
  const second = showDiff(denied.context())
  await settle()
  expect(second.result.current).toMatchObject({
    diff: null,
    error: "forbidden",
  })
})

it("compares with the revision named by the label value for a StatefulSet, and with its own revision with the same label for a DaemonSet", async () => {
  const labels = { "controller-revision-hash": "web-abc" }
  const stateful = setup(podOf("StatefulSet", labels), () =>
    found(revision("o1")),
  )
  const first = showDiff(stateful.context())
  await settle()
  expect(stateful.readObject.mock.calls[0][1]).toMatchObject({
    name: "web-abc",
  })
  expect(first.result.current?.diff?.changes).toEqual([CHANGE])
  expect(first.result.current?.current).toBe(false)

  const daemon = setup(podOf("DaemonSet", labels), () => forbidden)
  const second = showDiff(daemon.context())
  await settle()
  expect(daemon.readObjects).toHaveBeenCalledWith(
    "c1",
    expect.objectContaining({ kind: "ControllerRevision" }),
    expect.objectContaining({
      labelSelector: "controller-revision-hash=web-abc",
    }),
  )
  expect(second.result.current?.diff?.changes).toEqual([CHANGE])

  // Even if a revision of another StatefulSet remains under the same name, it is not compared.
  const stranger = setup(podOf("StatefulSet", labels), () =>
    found(revision("o9")),
  )
  const third = showDiff(stranger.context())
  await settle()
  expect(third.result.current?.error).toBe(
    "revision web-abc of StatefulSet web no longer exists",
  )
})

it("shows no section for owners without a determined template, or Pods without an owner", () => {
  const node = setup(podOf("Node"), () => forbidden)
  expect(showDiff(node.context()).result.current).toBeNull()
  const alone = setup({ kind: "Pod", metadata: { uid: "p1" } }, () => forbidden)
  expect(showDiff(alone.context()).result.current).toBeNull()
})

const showAccount = (context: DetailContext) =>
  renderHook((props: DetailContext) => useServiceAccount(props), {
    initialProps: context,
  })
const ROLE = "arn:aws:iam::1:role/a"

it("reads only the needed fields of the ServiceAccount, and does not write that nothing is specified until read", async () => {
  const { readObject, context } = setup(podOf("ReplicaSet"), () =>
    found({
      metadata: { annotations: { "eks.amazonaws.com/role-arn": ROLE } },
    }),
  )
  const { result } = showAccount(context())
  expect(result.current?.lines).toEqual([])
  await settle()
  expect(readObject).toHaveBeenCalledWith(
    "c1",
    expect.objectContaining({ name: "default", namespace: "shop" }),
    expect.arrayContaining([
      "metadata/annotations/eks.amazonaws.com~1role-arn",
      "imagePullSecrets",
    ]),
  )
  expect(result.current?.lines[0]).toContain(ROLE)
})

it("shows the reason for an unreadable ServiceAccount, and does not resend after a refusal", async () => {
  const { readObject, context } = setup(podOf("ReplicaSet"), () => forbidden)
  const refusals = new Map<string, string>()
  const { result, unmount } = showAccount(context({ refusals }))
  await settle()
  expect(result.current).toMatchObject({ lines: [], error: "forbidden" })
  unmount()
  showAccount(context({ refusals }))
  await settle()
  expect(readObject).toHaveBeenCalledTimes(1)
})
