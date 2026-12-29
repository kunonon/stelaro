import { act, cleanup, renderHook } from "@testing-library/react"
import { afterEach, expect, it, vi } from "vitest"
import { useClaimActions } from "@/adapter/in/hooks/useClaimActions"
import type { DetailActionContext } from "@/adapter/in/hooks/useDetailActions"
import type { ChangeOutcome } from "@/domain/change"
import type { Check } from "@/domain/references"
import { PERSISTENT_VOLUME_CLAIM_KIND } from "@/domain/resource"
import type { ReadOutcome } from "@/port/cluster-api"

afterEach(() => {
  cleanup()
  vi.useRealTimers()
})

type Fields = Record<string, unknown>
const pvc = (requested = "10Gi", status: Fields = {}, uid = "u1") => ({
  apiVersion: "v1",
  kind: "PersistentVolumeClaim",
  metadata: { name: "data-db-0", namespace: "shop", uid },
  spec: {
    storageClassName: "fast",
    resources: { requests: { storage: requested } },
  },
  status: { phase: "Bound", capacity: { storage: "10Gi" }, ...status },
})
type Read = ReadOutcome<{ object: unknown }>
const found = (object: unknown): Read => ({ kind: "read", readAt: 1, object })
const ALLOWED: Check = {
  state: "found",
  object: { allowVolumeExpansion: true },
}
const rejected = (extra: object = {}): ChangeOutcome => ({
  kind: "rejected",
  code: 422,
  error: "the server rejected our request",
  conflict: false,
  replaced: false,
  changed: false,
  causes: [],
  ...extra,
})

function show(extra: object = {}) {
  const readObject = vi.fn(async (): Promise<Read> => found(pvc()))
  const changeObject = vi.fn(
    async (): Promise<ChangeOutcome> => ({
      kind: "done",
      object: null,
      warnings: [],
    }),
  )
  const openWork = vi.fn()
  const storage = {
    storageClass: ALLOWED,
    template: null,
    templateGap: "",
    snapshots: null,
    expandBlocker: null,
    pods: [],
    podsNote: "",
    podsReadAt: 0,
    ...extra,
  }
  const context = (more: object = {}) =>
    ({
      api: { readObject, changeObject },
      connectionId: "c1",
      connectionName: "dev",
      target: {
        kind: PERSISTENT_VOLUME_CLAIM_KIND,
        namespace: "shop",
        name: "data-db-0",
      },
      object: pvc(),
      readError: "",
      managedBy: null,
      storage,
      editing: false,
      readOnly: false,
      openWork,
      onChanged: vi.fn(),
      onRead: vi.fn(),
      ...more,
    }) as unknown as DetailActionContext
  const { result, rerender } = renderHook(
    (props: DetailActionContext) => useClaimActions(props),
    { initialProps: context() },
  )
  const expand = () => result.current[0]
  return {
    readObject,
    changeObject,
    openWork,
    actions: () => result.current,
    expand,
    update: (more: object) => rerender(context(more)),
    press: () => act(async () => expand().select()),
    type: (typed: string) =>
      act(async () => expand().question?.input?.onChange(typed)),
    confirm: () => act(async () => expand().question?.onConfirm()),
  }
}

it("on press, re-reads the current state, then asks, stating target, connection and that it cannot shrink", async () => {
  const view = show()
  await view.press()
  expect(view.expand().question).toMatchObject({
    question:
      "Expand persistentvolumeclaim data-db-0 in namespace shop on dev?",
    notes: ["A volume can't be made smaller after it grows."],
    input: { kind: "quantity", value: "10Gi" },
    blocked: "This volume already has 10Gi. Enter a larger size.",
  })
  // While it cannot be pressed, confirming does not send
  await view.confirm()
  expect(view.changeObject).not.toHaveBeenCalled()
})

it("on confirm, matches uid and read request, changes only the request and follows until expanded", async () => {
  const view = show()
  await view.press()
  await view.type(" 20Gi ")
  expect(view.expand().question).toMatchObject({
    blocked: null,
    confirm: "Expand to 20Gi",
  })
  view.readObject.mockResolvedValue(
    found(pvc("20Gi", { capacity: { storage: "20Gi" } })),
  )
  await view.confirm()
  expect(view.changeObject).toHaveBeenCalledExactlyOnceWith(
    "c1",
    expect.objectContaining({ name: "data-db-0", uid: "u1" }),
    {
      patch: {
        type: "json",
        body: [
          {
            op: "replace",
            path: "/spec/resources/requests/storage",
            value: "20Gi",
          },
        ],
      },
      expect: [{ pointer: "/spec/resources/requests/storage", value: "10Gi" }],
    },
  )
  expect(view.expand().question).toBeNull()
  expect(view.expand().result).toMatchObject({
    tone: "done",
    text: "Expanded to 20Gi",
  })
})

it("waiting for filesystem resize ends following only when no Pod is in the list read after sending", async () => {
  const waiting = found(
    pvc("20Gi", {
      allocatedResourceStatuses: { storage: "NodeResizePending" },
    }),
  )
  const go = async (podsReadAt: number) => {
    const view = show({ podsReadAt })
    await view.press()
    await view.type("20Gi")
    view.readObject.mockResolvedValue(waiting)
    await view.confirm()
    return view.expand().result?.tone
  }
  expect(await go(0)).toBe("progress")
  expect(await go(Number.MAX_SAFE_INTEGER)).toBe("note")
})

it("expansion after a reported failure leaves no failure row; a rejected change is not treated as expanded", async () => {
  const view = show()
  await view.press()
  await view.type("20Gi")
  view.readObject.mockResolvedValue(
    found(
      pvc("20Gi", {
        allocatedResourceStatuses: { storage: "ControllerResizeFailed" },
      }),
    ),
  )
  await view.confirm()
  expect(view.expand().result?.tone).toBe("failed")
  view.update({ object: pvc("20Gi", { capacity: { storage: "20Gi" } }) })
  expect(view.expand().result).toMatchObject({
    tone: "done",
    text: "Expanded to 20Gi",
  })

  const denied = show()
  await denied.press()
  await denied.type("20Gi")
  denied.changeObject.mockResolvedValueOnce(rejected())
  await denied.confirm()
  denied.update({ object: pvc("10Gi", { capacity: { storage: "20Gi" } }) })
  expect(denied.expand().result?.tone).toBe("failed")
})

it("notes that the StatefulSet template does not change and what could not be checked", async () => {
  const template = show({
    template: { set: "db", template: "data", size: "10Gi" },
    storageClass: { state: "unknown", reason: "forbidden" },
  })
  await template.press()
  expect(template.expand().question?.notes?.slice(1)).toEqual([
    "Could not check whether StorageClass fast allows expansion.",
    "Only this claim changes. The template in StatefulSet db still asks for 10Gi.",
  ])
  const gap = show({ templateGap: "Could not read StatefulSets: forbidden" })
  await gap.press()
  expect(gap.expand().question?.notes?.[1]).toBe(
    "Could not check whether a StatefulSet template created this claim.",
  )
})

it("when StorageClass disallows, not bound on re-read or recreated, shows the reason without asking", async () => {
  expect(
    show({
      expandBlocker: "StorageClass fast does not allow expansion",
    }).expand().disabled,
  ).toBe("StorageClass fast does not allow expansion")
  const view = show()
  view.readObject.mockResolvedValueOnce(found(pvc("10Gi", { phase: "Lost" })))
  await view.press()
  expect(view.expand().question).toBeNull()
  expect(view.expand().result).toMatchObject({ tone: "note" })
  view.readObject.mockResolvedValueOnce(found(pvc("10Gi", {}, "u2")))
  await view.press()
  expect(view.expand().result?.text).toMatch(/deleted and created again/)
})

it("if rejected because the request changed elsewhere, writes the current value; else the API server's text", async () => {
  const view = show()
  await view.press()
  await view.type("20Gi")
  view.changeObject.mockResolvedValueOnce(rejected({ changed: true }))
  view.readObject.mockResolvedValueOnce(found(pvc("15Gi")))
  await view.confirm()
  expect(view.expand().result?.text).toBe(
    "Nothing was changed: this claim now asks for 15Gi, not 10Gi",
  )
  await view.press()
  await view.type("20Gi")
  view.changeObject.mockResolvedValueOnce(rejected())
  await view.confirm()
  expect(view.expand().result).toMatchObject({
    tone: "failed",
    detail: "The server rejected our request",
  })
})

it("cannot be pressed while editing YAML or sending, and withdraws the question on editing or Read-only", async () => {
  const view = show()
  await view.press()
  expect(view.expand().question).not.toBeNull()
  view.update({ editing: true })
  expect(view.expand().question).toBeNull()
  expect(view.expand().disabled).toBe("Save or revert your edits first")
  view.update({})
  await view.press()
  view.update({ readOnly: true })
  expect(view.expand().question).toBeNull()
  view.update({})
  await view.press()
  await view.type("20Gi")
  view.changeObject.mockReturnValueOnce(new Promise(() => {}))
  await view.confirm()
  expect(view.expand().disabled).toBe("A change is being sent")
  expect(view.expand().pending).toMatch(/still being sent/)
})

it("shows Take snapshot only with the VolumeSnapshot API, and pressing opens the work screen", () => {
  expect(
    show()
      .actions()
      .map(({ id }) => id),
  ).toEqual(["expand"])
  const view = show({ snapshots: { kind: {}, blocker: null } })
  const [, take] = view.actions()
  expect(take).toMatchObject({ id: "take-snapshot", changes: true })
  take.select()
  expect(view.openWork).toHaveBeenCalledWith("snapshot")
  view.update({ storage: null })
  expect(view.actions()).toEqual([])
})

it("re-requesting a failed expansion with a smaller value follows without the old failure and leaves no failure row", async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true })
  const status = (name: string, storage: string) => ({
    allocatedResourceStatuses: { storage: name },
    allocatedResources: { storage },
  })
  const view = show()
  view.readObject.mockResolvedValue(
    found(pvc("100Gi", status("ControllerResizeInfeasible", "100Gi"))),
  )
  await view.press()
  await view.type("15Gi")
  view.readObject.mockResolvedValue(
    found(pvc("15Gi", status("ControllerResizeInfeasible", "100Gi"))),
  )
  await view.confirm()
  expect(view.expand().result).toMatchObject({
    tone: "progress",
    text: "Asked for 15Gi. No progress has been reported yet.",
  })
  const next = async (object: object) => {
    view.readObject.mockResolvedValue(found(object))
    await act(async () => vi.advanceTimersByTimeAsync(2_100))
    return view.expand().result
  }
  expect(
    await next(pvc("15Gi", status("ControllerResizeInProgress", "15Gi"))),
  ).toMatchObject({ tone: "progress", text: "Expanding the volume to 15Gi" })
  // After the current request failed, the controller retried and it started progressing
  expect(
    await next(pvc("15Gi", status("ControllerResizeInfeasible", "15Gi"))),
  ).toMatchObject({ tone: "failed" })
  view.update({
    object: pvc("15Gi", status("ControllerResizeInProgress", "15Gi")),
  })
  expect(view.expand().result).toMatchObject({
    tone: "progress",
    text: "Expanding the volume to 15Gi",
  })
})

it("a continuing expansion row is hidden only while asking and restored on cancel", async () => {
  const view = show()
  await view.press()
  await view.type("20Gi")
  view.readObject.mockResolvedValue(found(pvc("20Gi")))
  await view.confirm()
  const line = view.expand().result?.text
  expect(view.expand().result?.tone).toBe("progress")

  await view.press()
  expect(view.expand().question).not.toBeNull()
  expect(view.expand().result).toBeNull()
  act(() => view.expand().question?.onCancel())
  expect(view.expand().result).toMatchObject({ tone: "progress", text: line })
})
