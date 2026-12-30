import { act, cleanup, renderHook } from "@testing-library/react"
import { createElement, type ReactNode } from "react"
import { afterEach, expect, it, vi } from "vitest"
import type { DetailWorkContext } from "@/adapter/in/hooks/useDetailWorks"
import {
  type RefreshMode,
  RefreshModeContext,
} from "@/adapter/in/hooks/useRefreshMode"
import { useResizeWork } from "@/adapter/in/hooks/useResizeWork"
import type { ChangeOutcome } from "@/domain/change"
import { POD_KIND } from "@/domain/resource"
import type { ReadOutcome } from "@/port/cluster-api"

afterEach(cleanup)

const pod = (limit = "100m", uid = "p1", status: object = {}) => {
  const resources = {
    requests: { cpu: "20m", memory: "16Mi" },
    limits: { cpu: limit, memory: "32Mi" },
  }
  return {
    apiVersion: "v1",
    kind: "Pod",
    metadata: {
      name: "web",
      namespace: "shop",
      uid,
      resourceVersion: "9",
      generation: 1,
    },
    spec: { containers: [{ name: "app", resources }] },
    status: {
      phase: "Running",
      qosClass: "Burstable",
      containerStatuses: [{ name: "app", state: { running: {} }, resources }],
      ...status,
    },
  }
}

function show(
  extra: Partial<DetailWorkContext> = {},
  mode: RefreshMode = "auto",
) {
  const state = {
    pod: pod() as unknown,
    resized: pod("150m") as unknown,
    outcome: { kind: "done", object: null, warnings: [] } as ChangeOutcome,
  }
  const readObject = vi.fn(
    async (): Promise<ReadOutcome<{ object: unknown }>> => ({
      kind: "read",
      readAt: 1,
      object: state.pod,
    }),
  )
  const hasSubresource = vi.fn(async () => true)
  const podResourceUsage = vi.fn(async () => ({
    containers: [{ name: "app", memory: 40 * 1024 * 1024, cpu: 3 }],
    usageError: null,
  }))
  // Once done, has a Pod read with the sent values.
  const changeObject = vi.fn(async (..._: unknown[]) => {
    if (state.outcome.kind === "done") state.pod = state.resized
    return state.outcome
  })
  const calls = {
    closeWork: vi.fn(),
    onSent: vi.fn(),
    onChanged: vi.fn(),
    onRead: vi.fn(),
  }
  const context = (more: Partial<DetailWorkContext> = {}) =>
    ({
      api: { readObject, hasSubresource, podResourceUsage, changeObject },
      connectionId: "c1",
      connectionName: "dev",
      target: { kind: POD_KIND, namespace: "shop", name: "web" },
      object: pod(),
      active: true,
      readOnly: false,
      unsaved: false,
      managedBy: null,
      open: "resize",
      brief: (reason: string) => reason,
      ...calls,
      ...extra,
      ...more,
    }) as unknown as DetailWorkContext
  const { result, rerender } = renderHook(
    (props: DetailWorkContext) => useResizeWork(props),
    {
      initialProps: context(),
      wrapper: ({ children }: { children: ReactNode }) =>
        createElement(RefreshModeContext, { value: mode }, children),
    },
  )
  const work = () => {
    if (!result.current) throw new Error("not a Pod")
    return result.current
  }
  return {
    state,
    readObject,
    hasSubresource,
    podResourceUsage,
    changeObject,
    ...calls,
    work,
    settle: () => act(async () => {}),
    edit: (value: string) =>
      act(() => work().onEdit("app", "limits.cpu", value)),
    confirm: () => act(async () => work().onConfirm()),
    update: (more: Partial<DetailWorkContext>) => rerender(context(more)),
  }
}

it("does not read while closed, and on opening reads the object, usage and subresource availability once each", async () => {
  const { readObject, hasSubresource, podResourceUsage, work, settle, update } =
    show({ open: null })
  await settle()
  expect(readObject).not.toHaveBeenCalled()
  update({ open: "resize" })
  expect(work().blocked).toBe("Reading the current values")
  await settle()
  expect(readObject).toHaveBeenCalledTimes(1)
  expect(podResourceUsage).toHaveBeenCalledTimes(1)
  expect(hasSubresource).toHaveBeenCalledWith("c1", "v1", "pods/resize")
  expect(work().containers?.[0].values["limits.cpu"]).toBe("100m")
  expect(work().blocked).toBe("Change a value first")
})

it("sends only changed values with uid and the re-read version, and closes the screen when done", async () => {
  const {
    work,
    settle,
    edit,
    confirm,
    changeObject,
    closeWork,
    onSent,
    onChanged,
  } = show()
  await settle()
  await edit("150m")
  expect(work().dirty).toBe(true)
  expect(work().blocked).toBeNull()
  expect(work().notes[0].text).toBe("Only this pod changes.")
  await confirm()
  expect(changeObject.mock.calls).toEqual([
    [
      "c1",
      expect.objectContaining({ name: "web", uid: "p1", resourceVersion: "9" }),
      {
        subresource: "resize",
        patch: {
          type: "strategic",
          body: {
            spec: {
              containers: [
                { name: "app", resources: { limits: { cpu: "150m" } } },
              ],
            },
          },
        },
      },
    ],
  ])
  expect(onSent).toHaveBeenCalledWith("resize")
  expect(onChanged).toHaveBeenCalled()
  expect(closeWork).toHaveBeenCalled()
  expect(work().dirty).toBe(false)
  expect(work().result?.text).toBe("Resized")
})

it("does not send and shows the reason, keeping the typed values, when the same value changed elsewhere after showing or it was recreated", async () => {
  const { state, work, settle, edit, confirm, changeObject, closeWork } = show()
  await settle()
  await edit("150m")
  state.pod = pod("300m")
  await confirm()
  expect(work().result).toMatchObject({
    tone: "failed",
    text: "The change was not sent",
  })
  expect(work().result?.detail).toContain("changed after they were read")
  state.pod = pod("100m", "p2")
  await confirm()
  expect(work().result?.detail).toContain("deleted and created again")
  expect(changeObject).not.toHaveBeenCalled()
  expect(closeWork).not.toHaveBeenCalled()
  expect(work().edits).toEqual({ app: { "limits.cpu": "150m" } })
})

it("keeps the screen and typed values and shows the reason when the API server rejects", async () => {
  const { state, work, settle, edit, confirm, closeWork } = show()
  await settle()
  await edit("150m")
  state.outcome = {
    kind: "rejected",
    code: 403,
    error: "node didn't have enough allocatable resources",
    conflict: false,
    replaced: false,
    changed: false,
    causes: [],
  }
  await confirm()
  expect(work().result).toMatchObject({
    tone: "failed",
    text: "The cluster rejected the change",
  })
  expect(closeWork).not.toHaveBeenCalled()
  expect(work().dirty).toBe(true)
})

it("after sending, shows the reason as in progress while Deferred", async () => {
  const { state, work, settle, edit, confirm } = show()
  await settle()
  await edit("150m")
  state.resized = pod("150m", "p1", {
    conditions: [
      {
        type: "PodResizePending",
        status: "True",
        reason: "Deferred",
        message: "OutOfcpu",
      },
    ],
  })
  await confirm()
  expect(work().result).toMatchObject({ tone: "progress", detail: "OutOfcpu" })
})

it("treats it as unavailable without the subresource, and shows the reason but allows sending when it cannot be checked", async () => {
  const missing = show()
  missing.hasSubresource.mockResolvedValue(false)
  missing.update({ connectionId: "c2" })
  await missing.settle()
  expect(missing.work().unsupported).toBe(true)

  const unread = show()
  unread.hasSubresource.mockRejectedValue("timed out")
  unread.update({ connectionId: "c2" })
  await unread.settle()
  await unread.edit("150m")
  expect(unread.work().unsupported).toBe(false)
  expect(unread.work().supportNote).toContain("timed out")
  expect(unread.work().blocked).toBeNull()
})

it("does not send with invalid values or unsaved YAML edits", async () => {
  const { work, settle, edit, confirm, update, changeObject } = show()
  await settle()
  await edit("lots")
  expect(work().problems[0]).toMatchObject({
    container: "app",
    key: "limits.cpu",
  })
  expect(work().blocked).toBe("Correct the values first")
  await edit("150m")
  update({ unsaved: true })
  expect(work().blocked).toBe("Save or revert your changes first")
  await confirm()
  expect(changeObject).not.toHaveBeenCalled()
  // Restoring the original characters means there is no change.
  await edit("100m")
  expect(work().dirty).toBe(false)
})

it("shows no values if already recreated at the time of opening", async () => {
  const { state, work, settle, update } = show({ open: null })
  state.pod = pod("100m", "p2")
  update({ open: "resize" })
  await settle()
  expect(work().containers).toBeNull()
  expect(work().error).toContain("deleted and created again")
})

it("re-reads the object and usage on reopen even while refreshing is paused", async () => {
  const { state, work, settle, update, readObject, podResourceUsage } = show(
    {},
    "paused",
  )
  await settle()
  expect(work().containers?.[0].values["limits.cpu"]).toBe("100m")
  update({ open: null })
  await settle()
  expect(readObject).toHaveBeenCalledTimes(1)
  state.pod = pod("150m")
  update({ open: "resize" })
  // Until reading finishes, does not show values from the previous opening.
  expect(work().containers).toBeNull()
  await settle()
  expect(work().containers?.[0].values["limits.cpu"]).toBe("150m")
  expect(readObject).toHaveBeenCalledTimes(2)
  expect(podResourceUsage).toHaveBeenCalledTimes(2)
})
