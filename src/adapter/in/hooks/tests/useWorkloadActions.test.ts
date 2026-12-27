import { act, cleanup, renderHook } from "@testing-library/react"
import { afterEach, expect, it, vi } from "vitest"
import type { DetailActionContext } from "@/adapter/in/hooks/useDetailActions"
import { PROGRESS_LIMIT_MS } from "@/adapter/in/hooks/useProgress"
import { useWorkloadActions } from "@/adapter/in/hooks/useWorkloadActions"
import type { ChangeOutcome } from "@/domain/change"
import type { ReadOutcome } from "@/port/cluster-api"

afterEach(cleanup)

const kindOf = (kind: string, plural: string) => ({
  group: "apps",
  version: "v1",
  kind,
  plural,
  namespaced: true,
  label: `${kind}s`,
})
const DEPLOYMENT = kindOf("Deployment", "deployments")
const HPA_KIND = {
  ...kindOf("HorizontalPodAutoscaler", "horizontalpodautoscalers"),
  group: "autoscaling",
}

type Fields = Record<string, unknown>
const web = (spec: Fields = {}, status: Fields = {}, uid = "u1") => ({
  apiVersion: "apps/v1",
  kind: "Deployment",
  metadata: { name: "web", namespace: "shop", uid, generation: 1 },
  spec: { replicas: 3, ...spec },
  status: {
    observedGeneration: 1,
    replicas: 3,
    updatedReplicas: 3,
    readyReplicas: 3,
    availableReplicas: 3,
    ...status,
  },
})

type Read = ReadOutcome<{ object: unknown }>
const found = (object: unknown): Read => ({ kind: "read", readAt: 1, object })
const refused = (code: number, error: string): Read => ({
  kind: "refused",
  code,
  error,
  retryable: false,
})
const DONE: ChangeOutcome = { kind: "done", object: null, warnings: [] }

function show(extra: Partial<DetailActionContext> = {}) {
  const readObject = vi.fn(async (): Promise<Read> => found(web()))
  const changeObject = vi.fn(async (): Promise<ChangeOutcome> => DONE)
  const readObjects = vi.fn(async () => ({
    kind: "refused" as const,
    code: 403,
    error: "forbidden",
    retryable: false,
  }))
  const onChanged = vi.fn()
  const onRead = vi.fn()
  const context = (more: Partial<DetailActionContext> = {}) =>
    ({
      api: { readObject, changeObject, readObjects },
      connectionId: "c1",
      connectionName: "dev",
      target: { kind: DEPLOYMENT, namespace: "shop", name: "web" },
      kinds: [HPA_KIND],
      kindList: { unread: false, error: "", failed: [] },
      object: web(),
      readError: "",
      managedBy: null,
      autoscalers: null,
      refusals: new Map(),
      editing: false,
      readOnly: false,
      visible: true,
      reconnects: 0,
      brief: (reason: string) => reason,
      onChanged,
      onRead,
      ...extra,
      ...more,
    }) as unknown as DetailActionContext
  const { result, rerender } = renderHook(
    (props: DetailActionContext) => useWorkloadActions(props),
    { initialProps: context() },
  )
  const action = (id: string) => {
    const action = result.current.find((action) => action.id === id)
    if (!action) throw new Error(`${id} is missing`)
    return action
  }
  return {
    readObject,
    readObjects,
    changeObject,
    onChanged,
    onRead,
    action,
    ids: () => result.current.map(({ id }) => id),
    result: () => result.current.find(({ result }) => result)?.result ?? null,
    asking: () => result.current.find(({ question }) => question) ?? null,
    update: (more: Partial<DetailActionContext>) => rerender(context(more)),
    press: (id: string) => act(async () => action(id).select()),
    confirm: () =>
      act(async () => {
        result.current.find(({ question }) => question)?.question?.onConfirm()
      }),
  }
}

it("offers Restart and Scale on Deployment and StatefulSet, only Restart on DaemonSet, none on other kinds or CRDs", () => {
  const idsOf = (kind: ReturnType<typeof kindOf>) =>
    show({
      target: { kind, namespace: "shop", name: "web" },
      object: null,
    }).ids()
  expect(idsOf(DEPLOYMENT)).toEqual(["restart", "scale"])
  expect(idsOf(kindOf("StatefulSet", "statefulsets"))).toEqual([
    "restart",
    "scale",
  ])
  expect(idsOf(kindOf("DaemonSet", "daemonsets"))).toEqual(["restart"])
  expect(idsOf(kindOf("ReplicaSet", "replicasets"))).toEqual([])
  expect(idsOf({ ...DEPLOYMENT, group: "example.com" })).toEqual([])
})

it("re-reads the current state before asking, sends only the annotation with the uid, and watches to the end", async () => {
  const view = show()
  await view.press("restart")
  expect(view.readObject).toHaveBeenCalledTimes(1)
  const question = view.action("restart").question
  expect(question?.question).toBe(
    "Restart deployment web in namespace shop on dev?",
  )
  expect(question?.notes).toEqual(["Replaces all 3 pods, new pods start first"])
  expect(question?.confirm).toBe("Restart deployment")

  await view.confirm()
  expect(view.changeObject).toHaveBeenCalledExactlyOnceWith(
    "c1",
    expect.objectContaining({ name: "web", namespace: "shop", uid: "u1" }),
    {
      patch: {
        type: "merge",
        body: {
          spec: {
            template: {
              metadata: {
                annotations: {
                  "kubectl.kubernetes.io/restartedAt": expect.stringMatching(
                    /^\d{4}-\d\d-\d\dT.*Z$/,
                  ),
                },
              },
            },
          },
        },
      },
    },
  )
  expect(view.asking()).toBeNull()
  expect(view.result()).toMatchObject({
    tone: "done",
    text: "Restarted. Up to date: 3 of 3 available",
  })
  // Right after it finishes, and when watching ends.
  expect(view.onChanged).toHaveBeenCalledTimes(2)
  act(() => view.result()?.onDismiss?.())
  expect(view.result()).toBeNull()
})

it("cannot be pressed while a work screen is sending a change", () => {
  const view = show({ busy: true })
  expect(view.action("restart").disabled).toBe("A change is being sent")
  view.update({ busy: false })
  expect(view.action("restart").disabled).toBeNull()
})

it.each([
  [
    web({ paused: true }),
    "This deployment is paused. Resume it before restarting.",
  ],
  [web({ replicas: 0 }), "There are no pods to restart."],
])(
  "neither asks nor sends and shows only the reason when the Pods would not be replaced (%#)",
  async (object, text) => {
    const view = show()
    view.readObject.mockResolvedValue(found(object))
    await view.press("restart")
    expect(view.asking()).toBeNull()
    expect(view.result()).toMatchObject({ tone: "note", text })
    expect(view.changeObject).not.toHaveBeenCalled()
  },
)

it("stops without sending and shows the API server reason when it was recreated or cannot be read", async () => {
  const view = show()
  view.readObject.mockResolvedValueOnce(found(web({}, {}, "u2")))
  await view.press("scale")
  expect(view.result()?.text).toBe(
    "Nothing was changed: this resource was deleted and created again. Refresh to see the new one",
  )
  view.readObject.mockResolvedValueOnce(refused(403, "forbidden by RBAC"))
  await view.press("scale")
  expect(view.result()).toMatchObject({
    tone: "failed",
    text: "Nothing was sent: could not read the current state of this deployment",
    detail: "Forbidden by RBAC",
  })
  expect(view.asking()).toBeNull()
})

it("ignores a second press while reading, and does not ask on a read that arrives after cancellation", async () => {
  const view = show()
  let answer: (read: Read) => void = () => {}
  const later = () =>
    view.readObject.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          answer = resolve
        }),
    )
  later()
  await view.press("restart")
  expect(view.action("scale").disabled).toBe("Checking the current state")
  expect(view.result()).toMatchObject({
    tone: "progress",
    text: "Checking the current state…",
  })
  // Asked about something else.
  act(() => view.action("restart").withdraw?.())
  await act(async () => answer(found(web())))
  expect(view.asking()).toBeNull()
  // Switched to read-only.
  later()
  await view.press("restart")
  view.update({ readOnly: true })
  await act(async () => answer(found(web())))
  view.update({ readOnly: false })
  expect(view.asking()).toBeNull()
  expect(view.result()).toBeNull()
})

it("uses the HPA list the overview section has read for the Scale question, without reading separately", async () => {
  const view = show({
    autoscalers: {
      autoscalers: null,
      readAt: null,
      error: "from the section",
      truncated: false,
      refresh: () => {},
    },
  })
  await view.press("scale")
  const notes = () => view.action("scale").question?.notes?.join()
  expect(notes()).toContain("from the section")
  expect(view.readObjects).not.toHaveBeenCalled()
  // If it leaves the overview and the section stops reading, read it itself.
  await act(async () => view.update({ autoscalers: null }))
  expect(view.readObjects).toHaveBeenCalledTimes(1)
  expect(notes()).toContain("forbidden")
})

it("starts the replicas from the re-read value, and on confirm checks the current count and sends only scale", async () => {
  const view = show()
  view.readObject.mockResolvedValue(found(web({ replicas: 4 })))
  await view.press("scale")
  const question = () => view.action("scale").question
  expect(question()?.input?.value).toBe("4")
  expect(question()?.blocked).toBe(
    "This deployment already has 4 replicas. Enter a different number.",
  )
  // Do not stop even if the HPA cannot be read.
  expect(question()?.notes?.join()).toContain("forbidden")
  act(() => question()?.input?.onChange("x"))
  expect(question()?.blocked).toBe("Enter a whole number, 0 or more.")
  act(() => question()?.input?.onChange("0"))
  expect(question()?.confirm).toBe("Stop all pods")
  act(() => question()?.input?.onChange("6"))
  expect(question()?.blocked).toBeNull()
  expect(question()?.confirm).toBe("Scale to 6")
  expect(question()?.notes?.[0]).toBe("Scales from 4 to 6 pods")

  view.readObject.mockResolvedValue(
    found(web({ replicas: 6 }, { replicas: 6, readyReplicas: 6 })),
  )
  await view.confirm()
  expect(view.changeObject.mock.calls[0]).toEqual([
    "c1",
    expect.objectContaining({ uid: "u1" }),
    {
      subresource: "scale",
      patch: {
        type: "json",
        body: [{ op: "add", path: "/spec/replicas", value: 6 }],
      },
      expect: [{ pointer: "/spec/replicas", value: 4 }],
    },
  ])
  expect(view.result()?.text).toBe("Scaled to 6. 6 of 6 ready")
})

it("cannot be pressed with unsaved YAML edits, and withdraws the question if editing starts while asking", async () => {
  const view = show({
    object: web({}, { updatedReplicas: 1 }),
  })
  await view.press("scale")
  expect(view.asking()?.id).toBe("scale")
  view.update({ editing: true })
  expect(view.asking()).toBeNull()
  for (const id of ["restart", "scale", "pause-rollout"])
    expect(view.action(id).disabled).toBe("Save or revert your edits first")
  view.update({ editing: false })
  expect(view.asking()).toBeNull()
  expect(view.action("scale").disabled).toBeNull()
})

it("does not send twice while sending, and says the result cannot be seen after leaving", async () => {
  const view = show()
  let finish: (outcome: ChangeOutcome) => void = () => {}
  view.changeObject.mockImplementation(
    () =>
      new Promise((resolve) => {
        finish = resolve
      }),
  )
  await view.press("restart")
  const confirm = view.action("restart").question?.onConfirm
  await act(async () => {
    confirm?.()
    confirm?.()
  })
  expect(view.changeObject).toHaveBeenCalledTimes(1)
  expect(view.action("restart").pending).toContain("still being sent")
  expect(view.action("scale").disabled).toBe("A change is being sent")

  // If it is unknown whether it finished, re-read the current state without sending again.
  await act(async () => finish({ kind: "unanswered", error: "timed out" }))
  expect(view.action("restart").pending).toBeNull()
  expect(view.result()).toMatchObject({
    tone: "failed",
    text: "Could not confirm the result of the change",
  })
  expect(view.onChanged).toHaveBeenCalledTimes(1)
  expect(view.changeObject).toHaveBeenCalledTimes(1)
})

it("shows Pause only on a Deployment mid-update, and turns the same spot into Resume while paused", async () => {
  const updating = web({}, { updatedReplicas: 1 })
  const view = show()
  expect(view.ids()).toEqual(["restart", "scale"])
  view.update({ object: updating })
  expect(view.action("pause-rollout")).toMatchObject({
    label: "Pause rollout",
    section: "rollout",
  })
  view.readObject.mockResolvedValue(found(updating))
  await view.press("pause-rollout")
  expect(view.asking()?.question?.question).toBe(
    "Pause the rollout of deployment web in namespace shop on dev?",
  )
  expect(view.asking()?.question?.notes).toEqual([
    "New pods that are already running keep receiving traffic.",
    "To go back while paused, use Resume and roll back in Revisions.",
  ])
  const paused = web({ paused: true }, { updatedReplicas: 1 })
  // Someone else paused it while asking. Do not turn the same question into Resume.
  view.update({ object: paused })
  expect(view.asking()).toBeNull()

  expect(view.action("pause-rollout").label).toBe("Resume rollout")
  view.readObject.mockResolvedValue(found(paused))
  await view.press("pause-rollout")
  expect(view.asking()?.question?.confirm).toBe("Resume rollout")
  view.readObject.mockResolvedValue(found(web()))
  await view.confirm()
  expect(view.changeObject.mock.calls[0].slice(2)).toEqual([
    {
      patch: {
        type: "json",
        body: [{ op: "add", path: "/spec/paused", value: false }],
      },
      expect: [{ pointer: "/spec/paused", value: true }],
    },
  ])
  // Even if the update finishes and the button disappears, keep the result line.
  view.update({ object: web() })
  expect(view.ids()).toEqual(["restart", "scale"])
  expect(view.result()?.text).toBe(
    "Rollout resumed. Up to date: 3 of 3 available",
  )
})

it("adds the owner warning to the question, including while it is being confirmed", async () => {
  const view = show()
  const managed = (checking: boolean, summary: unknown) =>
    ({
      checking,
      summary,
      value: { owners: [], references: [], managers: [], unknown: [] },
    }) as unknown as DetailActionContext["managedBy"]
  view.update({ managedBy: managed(true, null) })
  await view.press("restart")
  expect(view.asking()?.question?.notes).toContain(
    "Checking what manages this resource…",
  )
  view.update({
    managedBy: managed(false, [
      { text: "Managed by " },
      { text: "Argo CD application shop" },
    ]),
  })
  expect(view.asking()?.question?.notes).toContain(
    "Managed by Argo CD application shop",
  )
})

it("neither asks nor sends a pause when the UI is stale and the update has already finished", async () => {
  const view = show({ object: web({}, { updatedReplicas: 1 }) })
  await view.press("pause-rollout")
  expect(view.asking()).toBeNull()
  expect(view.result()).toMatchObject({
    tone: "note",
    text: "The rollout is no longer in progress.",
  })
  expect(view.changeObject).not.toHaveBeenCalled()
})

it("cancels the read and enables pressing again when switched to another object while reading", async () => {
  const view = show()
  let answer: (read: Read) => void = () => {}
  view.readObject.mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        answer = resolve
      }),
  )
  await view.press("restart")
  view.update({ object: web({}, {}, "u2") })
  expect(view.action("restart").disabled).toBeNull()
  await act(async () => answer(found(web())))
  expect(view.asking()).toBeNull()
  expect(view.result()).toBeNull()
})

it("says the change was sent when it is recreated after sending", async () => {
  const view = show()
  await view.press("restart")
  view.readObject.mockResolvedValue(found(web({}, {}, "u2")))
  await view.confirm()
  expect(view.result()).toMatchObject({
    tone: "note",
    text: "The change was sent, but this resource was then deleted and created again. Refresh to see the new one",
  })
})

it.each([
  [
    found(web({ replicas: 8 })),
    "Replicas changed from 3 to 8 since you opened this. The change was not applied.",
  ],
  // If what changed cannot be read, keep the common sentence.
  [
    refused(403, "forbidden"),
    "Nothing was changed: this resource changed after it was read. Refresh and try again",
  ],
])(
  "reports the current replicas when rejected by the count check (%#)",
  async (now, text) => {
    const view = show()
    await view.press("scale")
    act(() => view.action("scale").question?.input?.onChange("5"))
    view.readObject.mockResolvedValue(now)
    view.changeObject.mockResolvedValue({
      kind: "rejected",
      code: 422,
      error: "the server rejected our request",
      conflict: false,
      changed: true,
      replaced: false,
      causes: [],
    })
    await view.confirm()
    expect(view.result()).toMatchObject({ tone: "failed", text })
    expect(view.onChanged).toHaveBeenCalledTimes(1)
  },
)

it("stops watching after 10 minutes without change, and Check again re-reads and watches to the end", async () => {
  vi.useFakeTimers()
  try {
    const view = show()
    await view.press("restart")
    view.readObject.mockResolvedValue(found(web({}, { updatedReplicas: 1 })))
    await view.confirm()
    expect(view.result()?.onCheckAgain).toBeUndefined()
    await act(() => vi.advanceTimersByTimeAsync(PROGRESS_LIMIT_MS + 5_000))
    expect(view.result()).toMatchObject({
      tone: "note",
      text: "No change for 10 minutes. Stopped checking.",
      detail: "Restarting: 1 of 3 updated",
    })
    view.readObject.mockResolvedValue(found(web()))
    await act(async () => view.result()?.onCheckAgain?.())
    expect(view.result()).toMatchObject({
      tone: "done",
      text: "Restarted. Up to date: 3 of 3 available",
    })
    expect(view.result()?.onCheckAgain).toBeUndefined()
  } finally {
    vi.useRealTimers()
  }
})

it("hides the previous change line only while asking, restores it on cancel, and keeps it until something is sent", async () => {
  const view = show()
  view.readObject.mockResolvedValue(
    found(
      web(
        {},
        {
          updatedReplicas: 1,
          conditions: [
            {
              type: "Progressing",
              status: "False",
              reason: "ProgressDeadlineExceeded",
            },
          ],
        },
      ),
    ),
  )
  await view.press("restart")
  await view.confirm()
  const stopped = view.action("restart").result?.text
  expect(stopped).toMatch(/stopped/)

  for (const id of ["restart", "scale"]) {
    await view.press(id)
    expect(view.asking()?.id).toBe(id)
    expect(view.result()).toBeNull()
    act(() => view.asking()?.question?.onCancel())
    expect(view.action("restart").result?.text).toBe(stopped)
    expect(view.action("scale").result).toBeNull()
  }

  // The reason it could not be asked is attached to the action pressed. Closing returns to the
  // previous line.
  view.readObject.mockResolvedValueOnce(refused(403, "forbidden"))
  await view.press("scale")
  expect(view.action("scale").result?.text).toMatch(/^Nothing was sent/)
  expect(view.action("restart").result).toBeNull()
  act(() => view.action("scale").result?.onDismiss?.())
  expect(view.action("restart").result?.text).toBe(stopped)
})
