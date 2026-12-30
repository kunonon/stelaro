import { act, cleanup, renderHook } from "@testing-library/react"
import { afterEach, beforeEach, expect, it, vi } from "vitest"
import { useDeleteAction } from "@/adapter/in/hooks/useDeleteAction"
import type { DetailActionContext } from "@/adapter/in/hooks/useDetailActions"
import {
  APPLICATION_KIND,
  NAMESPACE_KIND,
  POD_KIND,
  RESOURCE_KINDS,
  type ResourceKind,
} from "@/domain/resource"

const CONFIG_MAP_KIND = RESOURCE_KINDS.find(
  ({ kind }) => kind === "ConfigMap",
) as ResourceKind

beforeEach(() => vi.useFakeTimers())
afterEach(() => {
  cleanup()
  vi.useRealTimers()
})

const object = (uid = "u1", metadata: object = {}) => ({
  metadata: { name: "web", namespace: "shop", uid, ...metadata },
})
const found = (value: unknown) => ({ kind: "read", readAt: 1, object: value })
const MISSING = {
  kind: "refused",
  code: 404,
  error: "not found",
  retryable: false,
}
const KEPT = object("u1", {
  deletionTimestamp: "2026-12-23T00:00:00Z",
  finalizers: ["example.com/keep"],
})

function show(more: object = {}) {
  const readObject = vi.fn(async (): Promise<unknown> => MISSING)
  const deleteObject = vi.fn(
    async (): Promise<unknown> => ({ kind: "done", object: {}, warnings: [] }),
  )
  const calls = { onDeleted: vi.fn(), onChanged: vi.fn(), onRead: vi.fn() }
  const contextOf = (more: object) =>
    ({
      api: { readObject, deleteObject },
      connectionId: "c1",
      connectionName: "dev",
      target: { kind: CONFIG_MAP_KIND, namespace: "shop", name: "web" },
      object: object(),
      kinds: RESOURCE_KINDS,
      readError: "",
      lossNote: "",
      managedBy: null,
      editing: false,
      losesWork: false,
      readOnly: false,
      busy: false,
      active: true,
      refusals: new Map(),
      reconnects: 0,
      brief: (reason: string) => reason,
      ...calls,
      ...more,
    }) as unknown as DetailActionContext
  const view = renderHook(
    (props: DetailActionContext) => useDeleteAction(props),
    { initialProps: contextOf(more) },
  )
  return {
    ...calls,
    readObject,
    deleteObject,
    unmount: view.unmount,
    update: (next: object) => view.rerender(contextOf({ ...more, ...next })),
    action: () => view.result.current[0],
    remove: async () => {
      act(() => view.result.current[0].select())
      await act(async () => view.result.current[0].question?.onConfirm())
    },
  }
}

it("deletes with uid and propagation, and closes the pane once gone", async () => {
  const view = show()
  expect(view.action().needs).toEqual({ verb: "delete" })
  act(() => view.action().select())
  expect(view.action().question?.question).toBe(
    "Delete configmap web in namespace shop on dev?",
  )
  await act(async () => view.action().question?.onConfirm())
  expect(view.deleteObject).toHaveBeenCalledWith(
    "c1",
    { kind: CONFIG_MAP_KIND, namespace: "shop", name: "web", uid: "u1" },
    { propagation: "background", purpose: "delete" },
  )
  expect(view.onDeleted).toHaveBeenCalledTimes(1)
})

it.each([
  [false, 1],
  [true, 0],
])(
  "if a finalizer keeps it, shows names without closing, closes once gone unless %s was started meanwhile",
  async (losesWork, closed) => {
    const view = show({ losesWork })
    view.readObject.mockResolvedValue(found(KEPT))
    await view.remove()
    expect(view.action().result).toMatchObject({
      tone: "progress",
      text: "Terminating. Waiting for finalizers: example.com/keep",
    })
    view.readObject.mockResolvedValue(MISSING)
    await act(async () => vi.advanceTimersByTimeAsync(2_000))
    expect(view.action().result).toMatchObject({
      tone: "done",
      text: "Deleted",
    })
    expect(view.onDeleted).toHaveBeenCalledTimes(closed)
  },
)

it("considers it gone even if recreated with the same name", async () => {
  const view = show()
  view.readObject.mockResolvedValue(found(object("u2")))
  await view.remove()
  expect(view.onDeleted).toHaveBeenCalledTimes(1)
})

it("shows why when rejected and does not close the pane", async () => {
  const view = show()
  view.deleteObject.mockResolvedValue({
    kind: "rejected",
    code: 403,
    error: "configmaps is forbidden",
  })
  await view.remove()
  expect(view.action().result).toMatchObject({
    tone: "failed",
    text: "The cluster rejected the change",
  })
  expect(view.readObject).not.toHaveBeenCalled()
  expect(view.onDeleted).not.toHaveBeenCalled()
})

it("when gone cannot be confirmed, keeps reading without saying it is gone", async () => {
  const view = show()
  view.readObject.mockResolvedValue({ ...MISSING, code: 403, error: "denied" })
  await view.remove()
  expect(view.action().result).toMatchObject({
    tone: "progress",
    detail: "Denied",
  })
  expect(view.onDeleted).not.toHaveBeenCalled()
})

it("cannot be pressed while editing, and withdraws the question if editing starts while asking", () => {
  const view = show({ lossNote: " The pane closes and ends the terminal." })
  act(() => view.action().select())
  // Other losses are told in the question
  expect(view.action().question?.question).toContain("ends the terminal")
  view.update({ editing: true })
  expect(view.action().question).toBeNull()
  expect(view.action().disabled).toBe("Save or revert your edits first")
})

it("keeps edits started after sending, and does not close the pane if moved to another resource", async () => {
  const pending = () => {
    let settle = () => {}
    const view = show()
    view.readObject.mockImplementation(
      () =>
        new Promise((resolve) => {
          settle = () => resolve(MISSING)
        }),
    )
    return { view, settle: () => settle() }
  }
  const edited = pending()
  await edited.view.remove()
  edited.view.update({ editing: true })
  await act(async () => edited.settle())
  expect(edited.view.onDeleted).not.toHaveBeenCalled()
  expect(edited.view.action().result?.text).toBe("Deleted")

  const left = pending()
  await left.view.remove()
  left.view.unmount()
  await act(async () => left.settle())
  expect(left.view.onDeleted).not.toHaveBeenCalled()
})

it.each([
  ["was started while the delete was pending", false, 0],
  ["was already there and named in the question", true, 1],
])(
  "when it is gone at the first read, closes the pane only without work started meanwhile: work %s",
  async (_, before, closed) => {
    const view = show({ losesWork: before })
    let answer = (_: unknown) => {}
    view.deleteObject.mockImplementation(
      () =>
        new Promise((resolve) => {
          answer = resolve
        }),
    )
    await view.remove()
    view.update({ losesWork: true })
    await act(async () => answer({ kind: "done", object: {}, warnings: [] }))
    expect(view.action().result?.text).toBe("Deleted")
    expect(view.onDeleted).toHaveBeenCalledTimes(closed)
    expect(view.onChanged).toHaveBeenCalledTimes(1 - closed)
  },
)

it("for a Namespace, cannot be confirmed until the name matches", async () => {
  const view = show({
    target: { kind: NAMESPACE_KIND, namespace: null, name: "shop" },
  })
  act(() => view.action().select())
  expect(view.action().question?.blocked).toBe("The name does not match yet.")
  await act(async () => view.action().question?.onConfirm())
  expect(view.deleteObject).not.toHaveBeenCalled()
  act(() => view.action().question?.input?.onChange("shop"))
  expect(view.action().question?.blocked).toBeNull()
  await act(async () => view.action().question?.onConfirm())
  expect(view.deleteObject).toHaveBeenCalledTimes(1)
})

it("absent for Pods; Argo CD kinds and objects being deleted are disabled with a reason", () => {
  expect(
    show({
      target: { kind: POD_KIND, namespace: "shop", name: "web" },
    }).action(),
  ).toBeUndefined()
  expect(
    show({
      target: { kind: APPLICATION_KIND, namespace: "argocd", name: "web" },
    }).action().disabled,
  ).toContain("Argo CD resources can't be deleted")
  expect(show({ object: KEPT }).action().disabled).toBe("Already being deleted")
})
