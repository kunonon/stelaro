import { act, cleanup, renderHook } from "@testing-library/react"
import { afterEach, expect, it, vi } from "vitest"
import type { DetailActionContext } from "@/adapter/in/hooks/useDetailActions"
import { useServiceDraft } from "@/adapter/in/hooks/useServiceDraft"
import type { CreateStart } from "@/domain/create-start"
import { REPLICA_SET_KIND, RESOURCE_KINDS } from "@/domain/resource"
import type { ClusterApi, ReadOutcome } from "@/port/cluster-api"

afterEach(cleanup)

const kindOf = (name: string) => {
  const kind = RESOURCE_KINDS.find(({ kind }) => kind === name)
  if (!kind) throw new Error(name)
  return kind
}
const workload = (metadata: object = {}) => ({
  apiVersion: "apps/v1",
  kind: "Deployment",
  metadata: { name: "web", namespace: "shop", uid: "d1", ...metadata },
  spec: {
    selector: { matchLabels: { app: "web", tier: "front" } },
    template: {
      spec: { containers: [{ name: "app", ports: [{ containerPort: 80 }] }] },
    },
  },
})
const owner = (kind: string, name: string, uid: string) => ({
  ownerReferences: [
    { apiVersion: "apps/v1", kind, name, uid, controller: true },
  ],
})
const row = (name: string, metadata: object) => ({
  key: name,
  name,
  namespace: "shop",
  cells: [],
  object: {
    metadata: { uid: name, ...metadata },
    status: { phase: "Running" },
  },
})
type Listed = Awaited<ReturnType<ClusterApi["readObjects"]>>
const listed = (...rows: ReturnType<typeof row>[]): Listed => ({
  kind: "read",
  readAt: 1,
  table: { columns: [], rows, truncated: false },
})
const refused: ReadOutcome<never> = {
  kind: "refused",
  code: 403,
  error: "no list",
  retryable: false,
}

function show(
  object: unknown,
  { pods, sets = listed() }: { pods: Listed; sets?: Listed },
  kind = kindOf("Deployment"),
) {
  const readObjects = vi.fn<ClusterApi["readObjects"]>(async (_id, kind) =>
    kind.kind === REPLICA_SET_KIND.kind ? sets : pods,
  )
  const openTool = vi.fn()
  const context = (object: unknown) =>
    ({
      api: { readObjects },
      connectionId: "c",
      target: { kind, namespace: "shop", name: "web" },
      object,
      readError: "",
      editing: false,
      openTool,
    }) as unknown as DetailActionContext
  const { result, rerender } = renderHook(
    (props: DetailActionContext) => useServiceDraft(props),
    { initialProps: context(object) },
  )
  return {
    readObjects,
    openTool,
    actions: () => result.current,
    replace: (object: unknown) => rerender(context(object)),
    press: () => act(async () => result.current[0].select()),
    start: () => openTool.mock.calls[0][0].start as CreateStart,
  }
}

it("reads Pods matching the same selector only once and opens the create screen with a filled-in body", async () => {
  const shown = show(workload(), {
    pods: listed(
      row("web-1", owner("ReplicaSet", "web-5d", "r1")),
      row("seed", owner("Job", "seed", "j1")),
    ),
    sets: listed({
      ...row("web-5d", owner("Deployment", "web", "d1")),
      object: {
        metadata: { uid: "r1", ...owner("Deployment", "web", "d1") },
        status: { phase: "" },
      },
    }),
  })
  expect(shown.actions()[0]).toMatchObject({
    label: "Create service…",
    changes: true,
    disabled: null,
    needs: { verb: "create", on: { group: "", plural: "services" } },
  })
  expect(shown.readObjects).not.toHaveBeenCalled()
  await shown.press()
  expect(shown.readObjects.mock.calls.map((call) => call[2])).toMatchObject([
    { namespace: "shop", labelSelector: "app=web,tier=front" },
    { namespace: "shop", labelSelector: "app=web,tier=front" },
  ])
  expect(shown.openTool.mock.calls[0][0]).toMatchObject({
    kind: "create",
    resource: { kind: "Service" },
  })
  expect(shown.start().manifest).toMatchObject({
    metadata: { name: "web", namespace: "shop" },
    spec: { selector: { app: "web", tier: "front" } },
  })
  expect(shown.start().notes).toEqual([
    "This selector also matches pods that are not part of this workload: Job seed. The Service will send traffic to them too.",
  ])
})

it("if Pods or owners cannot be read, opens saying that it could not check", async () => {
  const unread = show(workload(), { pods: refused })
  await unread.press()
  expect(unread.start().notes).toEqual([
    "Could not check whether pods of other workloads match this selector: No list",
  ])
  cleanup()
  // A Pod of a ReplicaSet whose owner cannot be read is not said to belong to another workload.
  const unowned = show(workload(), {
    pods: listed(row("web-1", owner("ReplicaSet", "web-5d", "r1"))),
  })
  await unowned.press()
  expect(unowned.start().notes[0]).toContain("Could not check")
})

it("does not open the create screen if switched to another object while reading", async () => {
  let answer: (table: Listed) => void = () => {}
  const shown = show(workload(), { pods: listed() })
  shown.readObjects.mockReturnValue(
    new Promise((resolve) => {
      answer = resolve
    }),
  )
  await shown.press()
  expect(shown.actions()[0].disabled).toBe("Checking which pods match")
  shown.replace(workload({ uid: "d2" }))
  await act(async () => answer(listed()))
  expect(shown.openTool).not.toHaveBeenCalled()
  expect(shown.actions()[0].disabled).toBeNull()
})

it("is not shown for kinds such as Pod, and is disabled with a reason for a ReplicaSet owned by a Deployment", () => {
  expect(
    show(workload(), { pods: listed() }, kindOf("DaemonSet")).actions(),
  ).toEqual([])
  cleanup()
  const [action] = show(
    { ...workload(owner("Deployment", "web", "d1")), kind: "ReplicaSet" },
    { pods: listed() },
    kindOf("ReplicaSet"),
  ).actions()
  expect(action.disabled).toContain("Deployment web manages this replicaset")
})
