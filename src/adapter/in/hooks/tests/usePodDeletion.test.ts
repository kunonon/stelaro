import { act, cleanup, renderHook } from "@testing-library/react"
import { afterEach, expect, it, vi } from "vitest"
import { usePodDeletion } from "@/adapter/in/hooks/usePodDeletion"
import type { ChangeOutcome } from "@/domain/change"
import { POD_KIND } from "@/domain/resource"

afterEach(cleanup)

// A delete that waits until a response is returned.
function slowDeletion() {
  let finish: (outcome: ChangeOutcome) => void = () => {}
  const deleteObject = vi.fn(
    () =>
      new Promise<ChangeOutcome>((resolve) => {
        finish = resolve
      }),
  )
  return {
    api: { deleteObject },
    finish: () => finish({ kind: "done", object: null, warnings: [] }),
  }
}

const target = { kind: POD_KIND, namespace: "shop", name: "web", uid: "uid-1" }

it("holds the kind while deleting, and calls onDeleted once deleted", async () => {
  const { api, finish } = slowDeletion()
  const onDeleted = vi.fn()
  const { result } = renderHook(() =>
    usePodDeletion(api, "c1", "shop", "web", "uid-1", onDeleted),
  )

  act(() => void result.current.remove(true))
  expect(result.current.pending).toBe("kill")
  expect(api.deleteObject).toHaveBeenCalledWith("c1", target, {
    gracePeriodSeconds: 0,
    purpose: "kill",
  })
  await act(async () => finish())
  expect(result.current.pending).toBeNull()
  expect(onDeleted).toHaveBeenCalledTimes(1)
})

it("for Delete, the kind while deleting is delete, and requests without a grace period", async () => {
  const { api, finish } = slowDeletion()
  const { result } = renderHook(() =>
    usePodDeletion(api, "c1", "shop", "web", "uid-1", () => {}),
  )

  act(() => void result.current.remove(false))
  expect(result.current.pending).toBe("delete")
  expect(api.deleteObject).toHaveBeenCalledWith("c1", target, {
    purpose: "delete",
  })
  await act(async () => finish())
  expect(result.current.pending).toBeNull()
})

it("does not call onDeleted even after deleting finishes when removed mid-delete", async () => {
  const { api, finish } = slowDeletion()
  const onDeleted = vi.fn()
  const { result, unmount } = renderHook(() =>
    usePodDeletion(api, "c1", "shop", "web", "uid-1", onDeleted),
  )

  act(() => void result.current.remove(false))
  unmount()
  await act(async () => finish())

  expect(onDeleted).not.toHaveBeenCalled()
})

it.each<[string, string, () => Promise<ChangeOutcome>]>([
  [
    "failure before sending",
    "The change was not sent",
    async () => {
      throw "read-only mode is on; turn it off to make changes"
    },
  ],
  [
    "an API server rejection",
    "The cluster rejected the change",
    async () => ({
      kind: "rejected",
      code: 403,
      error: "read-only mode is on; turn it off to make changes",
      conflict: false,
      replaced: false,
      changed: false,
      causes: [],
    }),
  ],
  [
    "an unknown outcome",
    "Could not confirm the result of the change",
    async () => ({
      kind: "unanswered",
      error: "read-only mode is on; turn it off to make changes",
    }),
  ],
])(
  "keeps the reason and does not call onDeleted for %s",
  async (_, text, deleteObject) => {
    const onDeleted = vi.fn()
    const { result } = renderHook(() =>
      usePodDeletion({ deleteObject }, "c1", "shop", "web", "uid-1", onDeleted),
    )

    await act(() => result.current.remove(false))
    expect(result.current.failure).toEqual({
      tone: "failed",
      text,
      detail: "Read-only mode is on; turn it off to make changes",
    })
    expect(result.current.pending).toBeNull()
    expect(onDeleted).not.toHaveBeenCalled()
  },
)

it("passes an empty uid for Rust to reject when the uid is unknown, and shows that reason", async () => {
  // Like Rust, rejects an empty uid without sending anything.
  const deleteObject = async (
    _: string,
    { uid }: { uid: string },
  ): Promise<ChangeOutcome> => {
    if (uid === "") throw "the UID of this resource is not known"
    return { kind: "done", object: null, warnings: [] }
  }
  const onDeleted = vi.fn()
  const { result } = renderHook(() =>
    usePodDeletion({ deleteObject }, "c1", "shop", "web", null, onDeleted),
  )

  await act(() => result.current.remove(false))
  expect(result.current.failure).toEqual({
    tone: "failed",
    text: "The change was not sent",
    detail: "The UID of this resource is not known",
  })
  expect(onDeleted).not.toHaveBeenCalled()
})

it("does not return the rejection reason after a re-read replaces it with a different Pod", async () => {
  const deleteObject = async (): Promise<ChangeOutcome> => {
    throw "refused"
  }
  const { result, rerender } = renderHook(
    ({ uid }) =>
      usePodDeletion({ deleteObject }, "c1", "shop", "web", uid, () => {}),
    { initialProps: { uid: "uid-1" } },
  )
  await act(() => result.current.remove(false))
  rerender({ uid: "uid-1" })
  expect(result.current.failure?.detail).toBe("Refused")

  rerender({ uid: "uid-2" })
  expect(result.current.failure).toBeNull()
})
