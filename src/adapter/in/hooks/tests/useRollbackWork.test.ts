import { act, cleanup, renderHook } from "@testing-library/react"
import { afterEach, expect, it, vi } from "vitest"
import type { DetailWorkContext } from "@/adapter/in/hooks/useDetailWorks"
import { useRollbackWork } from "@/adapter/in/hooks/useRollbackWork"
import type { ChangeOutcome } from "@/domain/change"
import type { ResourceRef } from "@/domain/resource"
import { fakeRevision } from "@/domain/tests/fake-revision"
import type { ReadOutcome } from "@/port/cluster-api"

afterEach(cleanup)

const PASSWORD = "p4ss-one"
const template = (image: string, extra: object = {}) => ({
  metadata: { labels: { app: "web", ...extra } },
  spec: {
    containers: [
      {
        name: "app",
        image,
        env: [{ name: "DB_PASSWORD", value: PASSWORD }],
        envFrom: [{ configMapRef: { name: "settings" } }],
      },
    ],
    imagePullSecrets: [{ name: "pull" }],
    volumes: [{ name: "v", secret: { secretName: "certs" } }],
  },
})
const web = (image: string, spec: object = {}, uid = "u1") => ({
  apiVersion: "apps/v1",
  kind: "Deployment",
  metadata: { name: "web", namespace: "shop", uid, generation: 1 },
  spec: { replicas: 3, template: template(image), ...spec },
  status: {
    observedGeneration: 1,
    replicas: 3,
    updatedReplicas: 3,
    availableReplicas: 3,
  },
})
const OLD = template("web:1", { "pod-template-hash": "abc" })

type Read = ReadOutcome<{ object: unknown }>
const found = (object: unknown): Read => ({ kind: "read", readAt: 1, object })
const refused = (code: number): Read => ({
  kind: "refused",
  code,
  error: `code ${code}`,
  retryable: false,
})

function show(extra: Partial<DetailWorkContext> = {}) {
  const answers: Record<string, Read> = {
    Deployment: found(web("web:2")),
    ReplicaSet: found({ metadata: { uid: "rs-1" }, spec: { template: OLD } }),
    ConfigMap: found({ metadata: { name: "settings" } }),
    ServiceAccount: found({ metadata: { name: "default" } }),
  }
  const readObject = vi.fn(
    async (_: string, { kind }: ResourceRef): Promise<Read> =>
      answers[kind.kind] ?? refused(404),
  )
  const checkSecret = vi.fn(async (_: string, __: string, name: string) =>
    name === "certs" ? refused(403) : refused(404),
  )
  const rollBack = vi.fn(
    async (): Promise<ChangeOutcome> => ({
      kind: "done",
      object: null,
      warnings: [],
    }),
  )
  const calls = {
    closeWork: vi.fn(),
    onSent: vi.fn(),
    onChanged: vi.fn(),
    onRead: vi.fn(),
  }
  const context = (more: Partial<DetailWorkContext> = {}) =>
    ({
      api: { readObject, checkSecret, rollBack },
      connectionId: "c1",
      connectionName: "dev",
      target: {
        kind: {
          group: "apps",
          version: "v1",
          kind: "Deployment",
          plural: "deployments",
          namespaced: true,
          label: "Deployments",
        },
        namespace: "shop",
        name: "web",
      },
      object: web("web:2"),
      active: true,
      visible: false,
      readOnly: false,
      unsaved: false,
      managedBy: null,
      open: "rollback",
      openWork: (_: string, prepare?: () => void) => prepare?.(),
      brief: (reason: string) => reason,
      ...calls,
      ...extra,
      ...more,
    }) as unknown as DetailWorkContext
  const { result, rerender } = renderHook(
    (props: DetailWorkContext) => useRollbackWork(props),
    { initialProps: context() },
  )
  const revision = fakeRevision("rs-1", 1, { name: "web-abc", template: OLD })
  return {
    answers,
    readObject,
    checkSecret,
    rollBack,
    ...calls,
    work: () => result.current,
    preview: () => {
      const preview = result.current?.preview
      if (!preview) throw new Error("not open")
      return preview
    },
    open: () => act(async () => result.current?.open(revision)),
    confirm: () => act(async () => result.current?.preview?.onConfirm()),
    update: (more: Partial<DetailWorkContext>) => rerender(context(more)),
  }
}

it("re-reads the object and revisions on open, and shows a masked diff and references with missing ones first", async () => {
  const view = show()
  expect(view.work()?.preview).toBeNull()
  await view.open()
  expect(view.work()?.title).toBe("Roll back to revision 1")
  const preview = view.preview()
  expect(preview.question).toBe(
    "Roll back deployment web to revision 1 in namespace shop on dev?",
  )
  expect(preview.confirm).toBe("Roll back to revision 1")
  expect(preview.blocked).toBeNull()
  expect(preview.content?.changes).toBe(1)
  expect(preview.content?.after).toContain("image: web:1")
  expect(JSON.stringify(preview)).not.toContain(PASSWORD)
  expect(
    preview.references.lines?.map(({ key, status }) => [key, status.text]),
  ).toEqual([
    // The image can sometimes be pulled even without the pull Secret, so it is not counted as a
    // problem.
    ["Secret/pull", "Missing (image pull secret)"],
    ["Secret/certs", "Can't tell: forbidden"],
    ["ConfigMap/settings", "Found"],
    ["ServiceAccount/default", "Found"],
  ])
  expect(preview.references.lines?.some(({ status }) => status.problem)).toBe(
    false,
  )
})

it("can roll back even without a required reference, after showing it", async () => {
  const view = show()
  view.answers.ConfigMap = refused(404)
  await view.open()
  expect(view.preview().references.lines?.[0]).toMatchObject({
    key: "ConfigMap/settings",
    status: { text: "Missing", problem: true },
  })
  expect(view.preview().blocked).toBeNull()
})

it("passes the unprocessed template for matching, and on completion closes the screen and leaves the progress row", async () => {
  const view = show()
  await view.open()
  view.answers.Deployment = found(web("web:1"))
  await view.confirm()
  expect(view.rollBack).toHaveBeenCalledExactlyOnceWith(
    "c1",
    expect.objectContaining({ name: "web", uid: "u1" }),
    {
      revision: { name: "web-abc", uid: "rs-1" },
      seen: { current: template("web:2"), revision: OLD },
      resume: false,
    },
  )
  expect(view.onSent).toHaveBeenCalledWith("rollback")
  expect(view.closeWork).toHaveBeenCalledTimes(1)
  expect(view.onChanged).toHaveBeenCalled()
  expect(view.work()?.preview).toBeNull()
  expect(view.work()?.result).toMatchObject({
    tone: "done",
    text: "Rolled back to revision 1. Up to date: 3 of 3 available",
  })
  act(() => view.work()?.result?.onDismiss?.())
  expect(view.work()?.result).toBeNull()
})

it("sends one request together with resume if paused", async () => {
  const view = show()
  view.answers.Deployment = found(web("web:2", { paused: true }))
  await view.open()
  expect(view.preview().confirm).toBe("Resume and roll back to revision 1")
  expect(view.preview().question).toBe(
    "Resume and roll back deployment web to revision 1 in namespace shop on dev?",
  )
  expect(view.preview().content?.notes[0]).toBe(
    "This also resumes the rollout.",
  )
  await view.confirm()
  expect(view.rollBack).toHaveBeenCalledExactlyOnceWith(
    "c1",
    expect.anything(),
    expect.objectContaining({ resume: true }),
  )
})

it("keeps the screen with the reason when rejected because the template changed after showing, and re-reading pins again", async () => {
  const view = show()
  await view.open()
  view.rollBack.mockResolvedValueOnce({
    kind: "rejected",
    code: 422,
    error: "test failed",
    conflict: false,
    replaced: false,
    changed: true,
    causes: [],
  })
  view.answers.Deployment = found(web("web:3"))
  await view.confirm()
  expect(view.closeWork).not.toHaveBeenCalled()
  expect(view.work()?.result).toMatchObject({
    tone: "failed",
    text: "The pod template changed after this preview. Nothing was rolled back.",
  })
  // Still showing what was pinned earlier.
  expect(view.preview().content?.before).toContain("web:2")
  await act(async () => view.preview().onReadAgain())
  expect(view.work()?.result).toBeNull()
  expect(view.preview().content?.before).toContain("web:3")
})

it("does not send twice while sending, warns what leaving loses, and does not close another work screen moved to", async () => {
  const view = show()
  await view.open()
  let finish = (_: ChangeOutcome) => {}
  view.rollBack.mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        finish = resolve
      }),
  )
  await view.confirm()
  await view.confirm()
  expect(view.rollBack).toHaveBeenCalledTimes(1)
  expect(view.work()?.pending).toContain("still being sent")
  expect(view.preview().blocked).toBe("The rollback is being sent")
  view.update({ open: "copy" })
  await act(async () => finish({ kind: "done", object: null, warnings: [] }))
  expect(view.closeWork).not.toHaveBeenCalled()
  expect(view.work()?.pending).toBeNull()
})

it("does not close another revision's confirmation opened while sending, even on completion", async () => {
  const view = show()
  await view.open()
  let finish = (_: ChangeOutcome) => {}
  view.rollBack.mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        finish = resolve
      }),
  )
  await view.confirm()
  act(() => view.preview().onCancel())
  expect(view.closeWork).toHaveBeenCalledTimes(1)
  await view.open()
  await act(async () => finish({ kind: "done", object: null, warnings: [] }))
  expect(view.preview().label).toBe("1")
  expect(view.closeWork).toHaveBeenCalledTimes(1)
})

it("does not treat a leftover deadline expiry from after the screen opened as a failure after rolling back", async () => {
  const view = show()
  const at = (image: string, status: string, reason: string, time: string) => {
    const object = web(image)
    return {
      ...object,
      status: {
        ...object.status,
        updatedReplicas: 0,
        conditions: [
          { type: "Progressing", status, reason, lastUpdateTime: time },
        ],
      },
    }
  }
  view.answers.Deployment = found(
    at("web:2", "True", "ReplicaSetUpdated", "2026-12-23T00:00:00Z"),
  )
  await view.open()
  const expired = [
    "False",
    "ProgressDeadlineExceeded",
    "2026-12-23T00:10:00Z",
  ] as const
  view.rollBack.mockResolvedValueOnce({
    kind: "done",
    object: at("web:1", ...expired),
    warnings: [],
  })
  view.answers.Deployment = found(at("web:1", ...expired))
  await view.confirm()
  expect(view.work()?.result?.tone).toBe("progress")
})

it("shows why it cannot roll back: unsaved edits, same template, recreated, gone revision, unreadable", async () => {
  const view = show({ unsaved: true })
  await view.open()
  expect(view.preview().blocked).toBe("Save or revert your changes first")
  view.update({ unsaved: false })
  view.answers.Deployment = found(web("web:1"))
  await act(async () => view.preview().onReadAgain())
  expect(view.preview().blocked).toBe(
    "The current template is already the same as revision 1.",
  )
  const errorFor = async (
    kind: string,
    answer: Read,
    blocked = "The current state could not be read",
  ) => {
    const view = show()
    view.answers[kind] = answer
    await view.open()
    expect(view.preview().content).toBeNull()
    expect(view.preview().blocked).toBe(blocked)
    await view.confirm()
    expect(view.rollBack).not.toHaveBeenCalled()
    return view.preview().error
  }
  const recreated =
    "This resource was deleted and created again. Go back and refresh to see the new one."
  expect(
    await errorFor("Deployment", found(web("web:2", {}, "u2")), recreated),
  ).toBe(recreated)
  expect(
    await errorFor(
      "ReplicaSet",
      found({ metadata: { uid: "rs-9" }, spec: { template: OLD } }),
      "Revision 1 no longer exists.",
    ),
  ).toBe("Revision 1 no longer exists.")
  expect(await errorFor("ReplicaSet", refused(403))).toBe(
    "Could not read the current state: code 403",
  )
})

it("re-reads the object even when reopening the same revision", async () => {
  const view = show()
  await view.open()
  act(() => view.work()?.discard())
  view.answers.Deployment = found(web("web:3"))
  await view.open()
  expect(view.preview().content?.before).toContain("web:3")
})

it("is not shown for kinds that are not targets", () => {
  const { target } = {
    target: {
      kind: {
        group: "example.com",
        version: "v1",
        kind: "Deployment",
        plural: "deployments",
        namespaced: true,
        label: "Deployments",
      },
      namespace: "shop",
      name: "web",
    },
  }
  expect(show({ target }).work()).toBeNull()
})
