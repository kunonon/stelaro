import { act, cleanup, renderHook } from "@testing-library/react"
import { afterEach, describe, expect, it, vi } from "vitest"
import type { DetailActionContext } from "@/adapter/in/hooks/useDetailActions"
import { useWorkloadActions } from "@/adapter/in/hooks/useWorkloadActions"
import type { ChangeOutcome } from "@/domain/change"

afterEach(cleanup)

const KIND = {
  group: "apps",
  version: "v1",
  kind: "StatefulSet",
  plural: "statefulsets",
  namespaced: true,
  label: "StatefulSets",
}
const set = (
  partition: number,
  {
    spec = {},
    status = {},
    generation = 1,
  }: Record<string, object | number> = {},
) => ({
  apiVersion: "apps/v1",
  kind: "StatefulSet",
  metadata: { name: "db", namespace: "shop", uid: "s1", generation },
  spec: {
    replicas: 3,
    selector: { matchLabels: { app: "db" } },
    template: { spec: { containers: [] } },
    updateStrategy: { type: "RollingUpdate", rollingUpdate: { partition } },
    ...(spec as object),
  },
  status: {
    observedGeneration: 1,
    replicas: 3,
    readyReplicas: 3,
    availableReplicas: 3,
    updatedReplicas: 0,
    currentRevision: "old",
    updateRevision: "new",
    ...(status as object),
  },
})
const podRow = (ordinal: number, revision: string) => ({
  key: `db-${ordinal}`,
  name: `db-${ordinal}`,
  namespace: "shop",
  cells: [],
  wideCells: [],
  object: {
    metadata: {
      labels: { "controller-revision-hash": revision },
      ownerReferences: [
        {
          apiVersion: "apps/v1",
          kind: "StatefulSet",
          uid: "s1",
          controller: true,
        },
      ],
    },
    status: { conditions: [{ type: "Ready", status: "True" }] },
  },
})
const tableOf = (...revisions: string[]) => ({
  columns: [],
  wideColumns: [],
  rows: revisions.map((revision, at) => podRow(at, revision)),
  truncated: false,
})
const OLD = tableOf("old", "old", "old")

function show(
  object: ReturnType<typeof set>,
  podTable: typeof OLD | null = OLD,
  more: Partial<DetailActionContext> = {},
) {
  let now: ReturnType<typeof set> = object
  let pods = OLD
  const readObjects = vi.fn(async () => ({
    kind: "read" as const,
    readAt: 1,
    table: pods,
  }))
  const changeObject = vi.fn(
    async (..._: unknown[]): Promise<ChangeOutcome> => ({
      kind: "done",
      object: null,
      warnings: [],
    }),
  )
  const context = (object: unknown) =>
    ({
      api: {
        readObject: async () => ({ kind: "read", readAt: 1, object: now }),
        readObjects,
        changeObject,
      },
      connectionId: "c1",
      connectionName: "dev",
      target: { kind: KIND, namespace: "shop", name: "db" },
      kinds: [],
      kindList: { unread: false, error: "", failed: [] },
      object,
      podTable,
      podsError: "",
      readError: "",
      managedBy: null,
      autoscalers: { autoscalers: [], error: "", truncated: false },
      refusals: new Map(),
      editing: false,
      readOnly: false,
      visible: true,
      reconnects: 0,
      brief: (reason: string) => reason,
      onChanged: () => {},
      onRead: () => {},
      ...more,
    }) as unknown as DetailActionContext
  const { result, rerender } = renderHook(
    (props: DetailActionContext) => useWorkloadActions(props),
    { initialProps: context(object) },
  )
  const steps = () => result.current.filter(({ section }) => section === "pods")
  return {
    readObjects,
    changeObject,
    steps,
    labels: () => steps().map(({ label }) => label),
    step: (id: string) => steps().find((action) => action.id === id),
    result: () => result.current.find(({ result }) => result)?.result ?? null,
    question: () =>
      result.current.find(({ question }) => question)?.question ?? null,
    press: (id: string) =>
      act(async () =>
        steps()
          .find((action) => action.id === id)
          ?.select(),
      ),
    confirm: () =>
      act(async () =>
        result.current.find(({ question }) => question)?.question?.onConfirm(),
      ),
    // Changes only the cluster's state (it has not reached the UI yet).
    setCluster: (object: ReturnType<typeof set>, table = pods) => {
      now = object
      pods = table
    },
    update: (object: unknown) => rerender(context(object)),
  }
}

it("shows stop and advance actions on the ordinal table, the remove action only while stopped, and nothing with 0 replicas", () => {
  expect(show(set(0)).labels()).toEqual(["Hold updates", "Update next pod"])
  const held = show(set(3))
  expect(held.labels()).toEqual([
    "Hold updates",
    "Update db-2 only",
    "Release updates",
  ])
  expect(held.step("hold-updates")?.disabled).toBe("Updates are already held.")
  expect(held.steps().map(({ needs }) => needs?.verb)).toEqual([
    "patch",
    "patch",
    "patch",
  ])
  expect(show(set(3, { spec: { replicas: 0 } })).labels()).toEqual([])
  const manual = show(
    set(0, { spec: { updateStrategy: { type: "OnDelete" } } }),
  )
  expect(manual.steps().map(({ disabled }) => disabled)).toEqual([
    expect.stringContaining("OnDelete"),
    expect.stringContaining("OnDelete"),
  ])
  expect(show(set(3), null).step("update-next")?.disabled).toBe("Reading pods…")
  expect(
    show(set(3), null, { podsError: "pods is forbidden" }).step("update-next")
      ?.disabled,
  ).toBe(
    "Could not check which pods are on the new revision: pods is forbidden",
  )
})

describe("when there is a manager that may revert the change", () => {
  const PUT_BACK =
    "The partition may be put back, and then every pod not on the new revision is updated."
  const NAME =
    "Managed by Argo CD application shop (sync policy: auto-sync, self-heal)"
  const argo: Partial<DetailActionContext> = {
    managedBy: {
      checking: false,
      value: {
        owners: [],
        references: [],
        managers: [
          {
            kind: "argoCd",
            name: "Argo CD application shop",
            note: "sync policy: auto-sync, self-heal",
            target: null,
            confirmed: true,
            effect: "may revert this change (self-heal is on)",
          },
        ],
        unknown: [],
      },
      lines: [],
      summary: [{ text: NAME }],
      refresh: () => {},
    },
  }

  it("writes in the stop and advance questions, after the manager, that the rest is updated if reverted", async () => {
    const hold = show(set(0), OLD, argo)
    await hold.press("hold-updates")
    expect(hold.question()?.notes?.slice(-2)).toEqual([NAME, PUT_BACK])
    const next = show(set(3), OLD, argo)
    await next.press("update-next")
    expect(next.question()?.notes?.slice(-2)).toEqual([NAME, PUT_BACK])
  })

  it("does not write it in the question advancing the last one, while checking the manager, or when it could not be checked", async () => {
    const last = show(set(1), tableOf("old", "new", "new"), argo)
    last.setCluster(set(1), tableOf("old", "new", "new"))
    await last.press("update-next")
    expect(last.question()?.confirm).toBe("Update db-0 only")
    expect(last.question()?.notes).not.toContain(PUT_BACK)

    const managedBy = argo.managedBy as NonNullable<typeof argo.managedBy>
    const value = {
      ...managedBy.value,
      managers: [],
      unknown: [{ what: "Could not check Argo CD applications", reason: "" }],
    }
    for (const section of [
      { ...managedBy, checking: true },
      { ...managedBy, value },
    ]) {
      const view = show(set(0), OLD, { managedBy: section })
      await view.press("hold-updates")
      expect(view.question()).not.toBeNull()
      expect(view.question()?.notes).not.toContain(PUT_BACK)
    }
  })
})

it("sends Hold with partition set to the replicas, verifying the uid and the strategy, template and replicas as read", async () => {
  const object = set(0)
  const view = show(object)
  await view.press("hold-updates")
  expect(view.question()?.question).toBe(
    "Hold updates of statefulset db in namespace shop on dev?",
  )
  await view.confirm()
  expect(view.changeObject).toHaveBeenCalledExactlyOnceWith(
    "c1",
    expect.objectContaining({ name: "db", uid: "s1" }),
    {
      patch: {
        type: "json",
        body: [
          {
            op: "add",
            path: "/spec/updateStrategy/rollingUpdate",
            value: { partition: 3 },
          },
        ],
      },
      expect: [
        { pointer: "/spec/updateStrategy", value: object.spec.updateStrategy },
        { pointer: "/spec/template", value: object.spec.template },
        { pointer: "/spec/replicas", value: 3 },
      ],
    },
  )
  expect(view.result()).toMatchObject({ tone: "done", text: "Updates held" })
})

it("decides the targets of Update from Pods re-read on click, and lowers by only one", async () => {
  const view = show(set(3))
  // db-2 had finished while the UI was stale.
  view.setCluster(set(2), tableOf("old", "old", "new"))
  await view.press("update-next")
  expect(view.question()?.question).toBe(
    "Update db-1 of statefulset db in namespace shop on dev?",
  )
  expect(view.question()?.notes?.join("\n")).toContain("then delete db-1")
  await view.confirm()
  expect(view.changeObject.mock.calls[0][2]).toMatchObject({
    patch: { body: [{ value: { partition: 1 } }] },
  })
})

it("refuses without asking when the latest change has not been read right after changing the template", async () => {
  const view = show(set(3))
  view.setCluster(set(2, { generation: 2 }), tableOf("old", "old", "new"))
  await view.press("update-next")
  expect(view.question()).toBeNull()
  expect(view.result()).toMatchObject({
    tone: "note",
    text: "The controller has not picked up the latest change yet. Try again.",
  })
  expect(view.changeObject).not.toHaveBeenCalled()
})

it("does not send when a Pod in between is recreated at the previous revision while asking, so that the two are not swapped", async () => {
  const view = show(set(3))
  view.setCluster(set(3), tableOf("old", "old", "new"))
  await view.press("update-next")
  expect(view.question()?.confirm).toBe("Update db-1 only")
  view.setCluster(set(3), OLD)
  await view.confirm()
  expect(view.changeObject).not.toHaveBeenCalled()
  expect(view.result()).toMatchObject({
    tone: "failed",
    text: "The change was not sent",
    detail: "The pods changed since you opened this. db-2 is next now.",
  })
})

it("reports the changed value when rejected because partition was changed elsewhere", async () => {
  const view = show(set(3))
  await view.press("release-updates")
  expect(view.question()?.notes).toEqual([
    "Replaces 3 pods, from the highest ordinal down: db-2, db-1, db-0.",
  ])
  view.changeObject.mockResolvedValue({
    kind: "rejected",
    code: 422,
    error: "testing value failed",
    conflict: false,
    replaced: false,
    changed: true,
    causes: [],
  })
  view.setCluster(set(1))
  await view.confirm()
  expect(view.result()).toMatchObject({
    tone: "failed",
    text: "The partition changed from 3 to 1 since you opened this. The change was not applied.",
  })
  // The result row remains even after the button disappears once everything is removed.
  view.update(set(0))
  expect(view.labels()).not.toContain("Release updates")
  expect(view.result()?.tone).toBe("failed")
})
