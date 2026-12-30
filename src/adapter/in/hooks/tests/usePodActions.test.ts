import { act, cleanup, renderHook } from "@testing-library/react"
import { afterEach, expect, it, vi } from "vitest"
import type { DetailActionContext } from "@/adapter/in/hooks/useDetailActions"
import { usePodActions } from "@/adapter/in/hooks/usePodActions"
import { POD_KIND, RESOURCE_KINDS } from "@/domain/resource"

afterEach(cleanup)

const contextOf = (
  object: unknown,
  readError = "",
  api = {},
  refusals = new Map<string, string>(),
) =>
  ({
    api: {
      readObject: () => new Promise(() => {}),
      readObjects: () => new Promise(() => {}),
      ...api,
    },
    kinds: RESOURCE_KINDS,
    kindList: { unread: false, error: "", failed: [] },
    refusals,
    reconnects: 0,
    active: true,
    brief: (reason: string) => reason,
    connectionId: "c1",
    connectionName: "dev",
    target: { kind: POD_KIND, namespace: "shop", name: "web" },
    object,
    readError,
    lossNote: "",
    onDeleted: () => {},
  }) as unknown as DetailActionContext

const reasons = (object: unknown, readError: string) => {
  const context = contextOf(object, readError)
  const { result } = renderHook(() => usePodActions(context))
  return result.current.map(({ disabled }) => disabled)
}

it("disables Delete and Kill until the uid is known, with different reasons before reading and when unreadable", () => {
  expect(reasons(null, "")).toEqual([
    "This pod has not been read yet",
    "This pod has not been read yet",
  ])
  expect(reasons(null, "pods is forbidden")).toEqual([
    "This pod could not be read",
    "This pod could not be read",
  ])
  expect(reasons({ metadata: { uid: "u1" } }, "")).toEqual([null, null])
})

it("withdraws the question when a re-read while asking replaces it with a different Pod", () => {
  const { result, rerender } = renderHook(
    ({ uid, resourceVersion }) =>
      usePodActions(contextOf({ metadata: { uid, resourceVersion } })),
    { initialProps: { uid: "u1", resourceVersion: "1" } },
  )
  const question = () => result.current[0].question?.question
  act(() => result.current[0].select())
  expect(question()).toContain("Delete pod web")

  rerender({ uid: "u1", resourceVersion: "2" })
  expect(question()).toContain("Delete pod web")
  rerender({ uid: "u2", resourceVersion: "3" })
  expect(question()).toBeUndefined()
})

it.each([
  ["rejected", { kind: "rejected" }, "The cluster rejected the change"],
  [
    "recreated as a different Pod",
    { kind: "rejected", replaced: true },
    "Nothing was changed: this resource was deleted and created again. Refresh to see the new one",
  ],
  [
    "could not be verified",
    { kind: "unanswered" },
    "Could not confirm the result of the change",
  ],
])(
  "shows the same text and API server reason as other changes when the delete result is '%s', and can be closed",
  async (_, outcome, text) => {
    const api = { deleteObject: async () => ({ ...outcome, error: "reset" }) }
    const { result } = renderHook(() =>
      usePodActions(contextOf({ metadata: { uid: "u1" } }, "", api)),
    )
    act(() => result.current[0].select())
    await act(async () => result.current[0].question?.onConfirm())
    expect(result.current[0].result).toMatchObject({
      tone: "failed",
      text,
      detail: "Reset",
    })
    act(() => result.current[0].result?.onDismiss?.())
    expect(result.current[0].result).toBeNull()
  },
)

const NOTHING = { editing: false, losesWork: false }
const TERMINAL = { editing: false, losesWork: true }
const EDITS = { editing: true, losesWork: true }

it.each([
  ["nothing was started", NOTHING, NOTHING, true],
  ["the terminal in the question is still open", TERMINAL, TERMINAL, true],
  ["the edits in the question are still there", EDITS, EDITS, true],
  ["a terminal was opened meanwhile", NOTHING, TERMINAL, false],
  ["edits were started meanwhile", NOTHING, EDITS, false],
  ["edits were added to the terminal in the question", TERMINAL, EDITS, false],
])(
  "once deleted, closes the pane only if nothing was started since confirming: %s",
  async (_, before, after, closes) => {
    for (const at of [0, 1]) {
      let finish = (_: unknown) => {}
      const api = {
        deleteObject: () =>
          new Promise((resolve) => {
            finish = resolve
          }),
      }
      const calls = { onDeleted: vi.fn(), onChanged: vi.fn() }
      const { result, rerender } = renderHook(
        (state: typeof NOTHING) =>
          usePodActions({
            ...contextOf({ metadata: { uid: "u1" } }, "", api),
            ...state,
            ...calls,
          }),
        { initialProps: before },
      )
      act(() => result.current[at].select())
      await act(async () => result.current[at].question?.onConfirm())
      rerender(after)
      await act(async () =>
        finish({ kind: "done", object: null, warnings: [] }),
      )
      expect(calls.onDeleted).toHaveBeenCalledTimes(closes ? 1 : 0)
      expect(calls.onChanged).toHaveBeenCalledTimes(closes ? 0 : 1)
      // The pane that stays says so on the action pressed, so that it comes before the line that
      // says the Pod no longer exists. The Pod may still be terminating, so do not say it is gone.
      const lines = result.current.map(({ result }) => result ?? null)
      expect(lines[1 - at]).toBeNull()
      if (closes) expect(lines[at]).toBeNull()
      else
        expect(lines[at]).toMatchObject({
          tone: "done",
          text: "Deletion accepted",
          removed: true,
        })
      act(() => lines[at]?.onDismiss?.())
      expect(result.current[at].result ?? null).toBeNull()
      cleanup()
    }
  },
)

const table = (...objects: unknown[]) => ({
  kind: "read",
  readAt: 1,
  table: {
    columns: [],
    rows: objects.map((object) => ({ object })),
    truncated: false,
  },
})
const labels = { app: "web" }
const ready = { conditions: [{ type: "Ready", status: "True" }] }
const owned = {
  metadata: {
    uid: "u1",
    labels,
    ownerReferences: [
      {
        apiVersion: "apps/v1",
        kind: "ReplicaSet",
        name: "web-7d9f",
        uid: "rs",
        controller: true,
      },
    ],
  },
  status: ready,
}

it("reads the impact after asking, and can delete even before reading finishes", async () => {
  const deleteObject = vi.fn(() => new Promise(() => {}))
  const answers: (() => void)[] = []
  const later = <T>(value: T) =>
    new Promise<T>((resolve) => answers.push(() => resolve(value)))
  const api = {
    deleteObject,
    readObject: vi.fn(() =>
      later({
        kind: "read",
        readAt: 1,
        object: { metadata: { uid: "rs" }, spec: { replicas: 2 } },
      }),
    ),
    readObjects: vi.fn((_: string, kind: { kind: string }) =>
      later(
        kind.kind === "Service"
          ? table({ metadata: { name: "web" }, spec: { selector: labels } })
          : kind.kind === "Pod"
            ? table(owned)
            : table(),
      ),
    ),
  }
  const context = contextOf(owned, "", api)
  const { result } = renderHook(() => usePodActions(context))
  // Reads nothing until asked.
  expect(api.readObjects).not.toHaveBeenCalled()
  act(() => result.current[0].select())
  expect(result.current[0].question?.notes).toEqual([
    "Controlled by ReplicaSet web-7d9f.",
    "Checking what this affects…",
  ])
  expect(result.current[0].question?.blocked).toBeUndefined()

  await act(async () => {
    for (const answer of answers) answer()
  })
  expect(result.current[0].question?.notes).toEqual([
    "Recreated by ReplicaSet web-7d9f.",
    "This is the last ready pod of Service web.",
  ])
  await act(async () => result.current[0].question?.onConfirm())
  expect(deleteObject).toHaveBeenCalledTimes(1)
})

it("writes that it could not be checked when permission does not allow reading, and does not send the same request on asking again", async () => {
  const refused = {
    kind: "refused",
    code: 403,
    error: "forbidden",
    retryable: false,
  }
  const api = {
    readObject: vi.fn(async () => refused),
    readObjects: vi.fn(async () => refused),
  }
  const context = contextOf(owned, "", api)
  const { result } = renderHook(() => usePodActions(context))
  await act(async () => result.current[1].select())
  const notes = result.current[1].question?.notes?.join("\n") ?? ""
  expect(notes).toContain("without waiting for its containers to stop")
  expect(notes).toContain("Could not check Services: forbidden")
  const sent = api.readObjects.mock.calls.length
  act(() => result.current[1].question?.onCancel())
  await act(async () => result.current[1].select())
  expect(api.readObjects).toHaveBeenCalledTimes(sent)
})

it("shows in the question, before the impact, the labels that differ from other Pods of the same owner, so the Pod being deleted can be told apart", async () => {
  const pod = (uid: string, role: string) => ({
    ...owned,
    metadata: { ...owned.metadata, uid, labels: { ...labels, role } },
  })
  const api = {
    readObject: async () => ({ kind: "refused", code: 404, error: "gone" }),
    readObjects: vi.fn(async (_: string, kind: { kind: string }) =>
      kind.kind === "Pod"
        ? table(pod("u1", "primary"), pod("u2", "replica"))
        : table(),
    ),
  }
  const context = contextOf(owned, "", api)
  const { result } = renderHook(() => usePodActions(context))
  for (const at of [0, 1]) {
    await act(async () => result.current[at].select())
    expect(result.current[at].question?.notes?.[1]).toBe(
      "Label role=primary (other pods: replica).",
    )
    act(() => result.current[at].question?.onCancel())
  }
})
