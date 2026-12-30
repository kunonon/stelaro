import { act, cleanup, renderHook, waitFor } from "@testing-library/react"
import { afterEach, expect, it, vi } from "vitest"
import type { DetailWorkContext } from "@/adapter/in/hooks/useDetailWorks"
import { useSnapshotWork } from "@/adapter/in/hooks/useSnapshotWork"

afterEach(cleanup)

const kind = (name: string) => ({
  group: "snapshot.storage.k8s.io",
  version: "v1",
  kind: name,
  plural: `${name.toLowerCase()}s`,
  namespaced: name === "VolumeSnapshot",
  label: name,
})
const CLASSES = [
  { metadata: { name: "a" }, driver: "d1", deletionPolicy: "Delete" },
  { metadata: { name: "b" }, driver: "d2", deletionPolicy: "Retain" },
]

function setup({
  driver = "d1",
  denied = false,
  open = "snapshot" as string | null,
} = {}) {
  const readObjects = vi.fn(async () =>
    denied
      ? { kind: "refused", code: 403, error: "forbidden", retryable: false }
      : {
          kind: "read",
          readAt: 1,
          table: {
            rows: CLASSES.map((object) => ({ object })),
            truncated: false,
          },
        },
  )
  const openTool = vi.fn()
  const closeWork = vi.fn()
  const context = {
    api: { readObjects },
    connectionId: "c1",
    target: { kind: kind("x"), namespace: "shop", name: "data" },
    kinds: [kind("VolumeSnapshotClass")],
    active: true,
    reconnects: 0,
    refusals: new Map(),
    brief: (reason: string) => reason,
    open,
    openTool,
    closeWork,
    storage: {
      claim: { name: "data" },
      snapshots: { kind: kind("VolumeSnapshot"), driver, blocker: null },
    },
  } as unknown as DetailWorkContext
  const view = renderHook(() => useSnapshotWork(context))
  return {
    readObjects,
    openTool,
    closeWork,
    now: () => {
      const work = view.result.current
      if (!work) throw new Error("has no work screen")
      return work
    },
  }
}

it("reads no classes until opened", () => {
  expect(setup({ open: null }).readObjects).not.toHaveBeenCalled()
})

it("offers only classes matching the driver, adds the deletion policy, and passes the body to New", async () => {
  const view = setup()
  await waitFor(() => expect(view.now().blocked).toBeNull())
  expect(view.now().classes?.map(({ name }) => name)).toEqual(["a"])
  expect(view.now().policy).toMatch(/also deletes the stored snapshot/)
  expect(view.now().dirty).toBe(false)
  act(() => view.now().onNameChange("before-upgrade"))
  expect(view.now().dirty).toBe(true)
  act(() => view.now().onOpen())
  expect(view.closeWork).toHaveBeenCalled()
  expect(view.openTool).toHaveBeenCalledExactlyOnceWith(
    expect.objectContaining({
      kind: "create",
      start: expect.objectContaining({
        manifest: expect.objectContaining({
          metadata: { name: "before-upgrade", namespace: "shop" },
          spec: {
            volumeSnapshotClassName: "a",
            source: { persistentVolumeClaimName: "data" },
          },
        }),
      }),
    }),
  )
})

it("when classes cannot be read, says compatibility cannot be checked and has it written by hand", async () => {
  const view = setup({ denied: true })
  await waitFor(() => expect(view.now().reading).toBe(false))
  expect(view.now().classes).toBeNull()
  expect(view.now().notes[0]).toBe(
    "Could not read VolumeSnapshotClasses: forbidden",
  )
  expect(view.now().blocked).toBe("Enter a VolumeSnapshotClass first")
  act(() => view.now().onClassNameChange("mine"))
  expect(view.now().blocked).toBeNull()
  expect(view.now().policy).toMatch(/could not be read/)
})

it("does not proceed without a matching class, and offers all of them if the driver is unknown", async () => {
  const none = setup({ driver: "d9" })
  await waitFor(() =>
    expect(none.now().blocked).toBe(
      "No VolumeSnapshotClass uses the driver d9",
    ),
  )
  expect(none.now().notes[0]).toBe("No VolumeSnapshotClass uses the driver d9.")
  const unknown = setup({ driver: "" })
  await waitFor(() => expect(unknown.now().classes).toHaveLength(2))
  expect(unknown.now().notes).toEqual([
    "The driver of this volume could not be determined.",
    "Whether a class matches this volume was not checked. Choose one whose driver manages it.",
  ])
  // Compatibility has not been verified, so does not proceed until one is chosen.
  expect(unknown.now()).toMatchObject({
    className: "",
    policy: "",
    blocked: "Choose a VolumeSnapshotClass first",
  })
  act(() => unknown.now().onClassNameChange("b"))
  expect(unknown.now().blocked).toBeNull()
})
