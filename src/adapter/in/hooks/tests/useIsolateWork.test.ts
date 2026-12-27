import { act, cleanup, renderHook } from "@testing-library/react"
import { afterEach, expect, it, vi } from "vitest"
import type { DetailActionContext } from "@/adapter/in/hooks/useDetailActions"
import type { DetailWorkContext } from "@/adapter/in/hooks/useDetailWorks"
import {
  isolateActions,
  useIsolateWork,
} from "@/adapter/in/hooks/useIsolateWork"
import { POD_KIND, RESOURCE_KINDS } from "@/domain/resource"

afterEach(() => {
  cleanup()
  vi.useRealTimers()
})

const labels = { app: "web", role: "front", hash: "7d9f" }
const OWNER = {
  apiVersion: "apps/v1",
  kind: "ReplicaSet",
  name: "web-7d9f",
  uid: "rs",
  controller: true,
}
const pod = (more: object = {}) => ({
  metadata: {
    name: "web",
    uid: "u1",
    labels,
    ownerReferences: [OWNER],
    ...more,
  },
  spec: {},
  status: { phase: "Running" },
})
const SET = {
  metadata: { uid: "rs" },
  spec: { selector: { matchLabels: { app: "web", hash: "7d9f" } } },
}
const SERVICE = {
  metadata: { name: "web" },
  spec: { selector: { app: "web", role: "front" } },
}

function show({ kinds = RESOURCE_KINDS } = {}) {
  let current: object = pod()
  const readObject = vi.fn(
    async (_: string, { kind }: { kind: { kind: string } }) => ({
      kind: "read",
      readAt: 1,
      object: kind.kind === "Pod" ? current : SET,
    }),
  )
  const readObjects = vi.fn(async (_: string, kind: { kind: string }) => ({
    kind: "read",
    readAt: 1,
    table: {
      columns: [],
      truncated: false,
      rows: kind.kind === "Service" ? [{ object: SERVICE }] : [],
    },
  }))
  const changeObject = vi.fn(async () => ({
    kind: "done",
    object: null,
    warnings: [],
  }))
  const refusals = new Map<string, string>()
  const calls = { closeWork: vi.fn(), onSent: vi.fn() }
  const contextOf = (open: string | null) =>
    ({
      api: { readObject, readObjects, changeObject },
      connectionId: "c1",
      connectionName: "dev",
      target: { kind: POD_KIND, namespace: "shop", name: "web" },
      object: pod(),
      kinds,
      kindList: { unread: false, error: "", failed: [] },
      active: true,
      readOnly: false,
      unsaved: false,
      managedBy: null,
      refusals,
      reconnects: 0,
      brief: (reason: string) => reason,
      open,
      onChanged: vi.fn(),
      onRead: vi.fn(),
      ...calls,
    }) as unknown as DetailWorkContext
  const { result, rerender } = renderHook(
    (props: DetailWorkContext) => useIsolateWork(props),
    { initialProps: contextOf(null) },
  )
  return {
    ...calls,
    readObject,
    readObjects,
    changeObject,
    become: (object: object) => {
      current = object
    },
    open: async (id: string | null = "isolate") => {
      await act(async () => rerender(contextOf(id)))
    },
    work: () => {
      if (!result.current) throw new Error("has no work screen")
      return result.current
    },
  }
}

it("reads nothing until opened; on open, selects removing from Services only, and sends after verifying the shown values", async () => {
  const view = show()
  expect(view.readObjects).not.toHaveBeenCalled()
  await view.open()
  // Services, NetworkPolicies and Pods. PodDisruptionBudget is not among the kinds in this list.
  expect(view.readObjects).toHaveBeenCalledTimes(3)
  expect(view.work().choice).toBe("traffic")
  expect(view.work().removes).toEqual(["role=front"])

  await act(async () => view.work().onConfirm())
  expect(view.changeObject).toHaveBeenCalledWith(
    "c1",
    { kind: POD_KIND, namespace: "shop", name: "web", uid: "u1" },
    {
      patch: {
        type: "json",
        body: [{ op: "remove", path: "/metadata/labels/role" }],
      },
      expect: [{ pointer: "/metadata/labels/role", value: "front" }],
    },
  )
  expect(view.onSent).toHaveBeenCalledWith("isolate")
  expect(view.closeWork).toHaveBeenCalledTimes(1)
  // Keeps the removed labels and values in the result so that they can be restored later.
  expect(view.work().result).toMatchObject({
    tone: "done",
    text: "Removed role=front",
  })
})

it("watches until the controller lets go when removing from management too", async () => {
  vi.useFakeTimers()
  const view = show()
  await view.open()
  act(() => view.work().onChoose("owner"))
  expect(view.work().removes).toEqual(["app=web"])
  await act(async () => view.work().onConfirm())
  expect(view.work().result).toMatchObject({
    tone: "progress",
    text: "Waiting for ReplicaSet web-7d9f to release it",
  })
  view.become(pod({ ownerReferences: [] }))
  await act(async () => vi.advanceTimersByTimeAsync(2_000))
  expect(view.work().result).toMatchObject({
    tone: "done",
    text: "Removed app=web",
  })
})

it("does not send if it was recreated while open", async () => {
  const view = show()
  view.become(pod({ uid: "u2" }))
  await view.open()
  expect(view.work().error).toContain("deleted and created again")
  await act(async () => view.work().onConfirm())
  expect(view.changeObject).not.toHaveBeenCalled()
})

it("shows the reason and disables it for finished Pods, Pods being deleted and static Pods", () => {
  const reason = (object: object) =>
    isolateActions({
      target: { kind: POD_KIND, namespace: "shop", name: "web" },
      object,
      readError: "",
      busy: false,
    } as unknown as DetailActionContext)[0].disabled
  expect(reason(pod())).toBeNull()
  expect(reason({ ...pod(), status: { phase: "Failed" } })).toBe(
    "This pod has finished",
  )
  expect(reason(pod({ deletionTimestamp: "2026-12-23T00:00:00Z" }))).toBe(
    "This pod is being deleted",
  )
  expect(
    reason(
      pod({
        ownerReferences: [{ ...OWNER, apiVersion: "v1", kind: "Node" }],
      }),
    ),
  ).toBe("The kubelet manages this static pod")
})

it("sends refused lists again on Read again, and moves to a selectable option if the chosen one is no longer selectable", async () => {
  const view = show()
  view.readObjects.mockResolvedValue({
    kind: "refused",
    code: 403,
    error: "forbidden",
  } as never)
  await view.open()
  expect(view.work().blocked).toBe("Neither choice is possible for this pod")
  const sent = view.readObjects.mock.calls.length
  view.readObjects.mockImplementation(
    async (_: string, kind: { kind: string }) => ({
      kind: "read",
      readAt: 1,
      table: {
        columns: [],
        truncated: false,
        rows: kind.kind === "Service" ? [{ object: SERVICE }] : [],
      },
    }),
  )
  await act(async () => view.work().onReadAgain())
  expect(view.readObjects).toHaveBeenCalledTimes(sent * 2)
  expect(view.work().blocked).toBeNull()

  act(() => view.work().onChoose("owner"))
  view.become(pod({ ownerReferences: [] }))
  await act(async () => view.work().onReadAgain())
  expect(view.work().choice).toBe("traffic")
  expect(view.work().blocked).toBeNull()
})

it("does not say there is no owner when the owner's kind cannot be looked up, and lets neither option be chosen", async () => {
  const view = show({
    kinds: RESOURCE_KINDS.filter(({ kind }) => kind !== "ReplicaSet"),
  })
  await view.open()
  expect(view.work().choices.map(({ blocked }) => blocked)).toEqual([
    "Could not check ReplicaSet web-7d9f: the cluster does not list the kind ReplicaSet.",
    "Could not check ReplicaSet web-7d9f: the cluster does not list the kind ReplicaSet.",
  ])
})
