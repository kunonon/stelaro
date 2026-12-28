import { act, cleanup, renderHook } from "@testing-library/react"
import { afterEach, expect, it, vi } from "vitest"
import type { DetailWorkContext } from "@/adapter/in/hooks/useDetailWorks"
import { useRunWork } from "@/adapter/in/hooks/useRunWork"
import type { RunOutcome } from "@/domain/container-run"
import type { ResourceKind, ResourceTable } from "@/domain/resource"
import { POD_TABLE_FIELDS } from "@/domain/row-fields"
import type { WorkloadPod } from "@/domain/workload-pods"
import type { ClusterApi } from "@/port/cluster-api"

afterEach(cleanup)

const finished = (stdout: string): RunOutcome => ({
  kind: "finished",
  readAt: 1,
  exitCode: 0,
  stdout,
  stderr: "",
  truncated: false,
})
const cancelled: RunOutcome = {
  kind: "stopped",
  reason: "cancelled",
  stopped: true,
  stdout: "",
  stderr: "",
  truncated: false,
}

const DEPLOYMENT_KIND: ResourceKind = {
  group: "apps",
  version: "v1",
  kind: "Deployment",
  plural: "deployments",
  label: "Deployments",
  namespaced: true,
}

const member = (name: string, extra: Partial<WorkloadPod> = {}) =>
  ({
    row: {
      key: name,
      name,
      namespace: "shop",
      object: {
        metadata: { name, uid: `uid-${name}` },
        spec: { containers: [{ name: "app" }, { name: "side" }] },
        status: {
          phase: "Running",
          containerStatuses: [
            { name: "app", state: { running: {} } },
            { name: "side", state: { waiting: {} } },
          ],
        },
      },
    },
    owned: true,
    terminating: false,
    finished: false,
    ...extra,
  }) as unknown as WorkloadPod

const table = () =>
  ({ columns: [], rows: [], truncated: false }) as ResourceTable

// The screen after the lists requested on open have arrived. Passing `first` returns it still in
// the before-arrival state.
function show(pods: WorkloadPod[], first?: Partial<DetailWorkContext>) {
  const old = table()
  const fresh = table()
  let endReload = () => {}
  const reloadPods = vi.fn(
    () =>
      new Promise<void>((resolve) => {
        endReload = resolve
      }),
  )
  const reloadOwners = vi.fn()
  const runInPod = vi.fn<ClusterApi["runInPod"]>(async () => finished("ok"))
  const closeWork = vi.fn()
  const context = (more: Partial<DetailWorkContext> = {}) =>
    ({
      api: { runInPod },
      connectionId: "c1",
      connectionName: "dev",
      target: { kind: DEPLOYMENT_KIND, namespace: "shop", name: "web" },
      object: {
        apiVersion: "apps/v1",
        kind: "Deployment",
        metadata: { name: "web", uid: "d1" },
      },
      podTable: fresh,
      podsError: "",
      reloadPods,
      reloadOwners,
      readOnly: false,
      open: "run",
      workload: { pods, others: 1, checking: false },
      closeWork,
      ...more,
    }) as unknown as DetailWorkContext
  const { result, rerender, unmount } = renderHook(
    (props: DetailWorkContext) => useRunWork(props),
    { initialProps: context({ podTable: old, ...first }) },
  )
  if (!first) rerender(context())
  const work = () => {
    if (!result.current) throw new Error("there is no screen")
    return result.current
  }
  return {
    runInPod,
    reloadPods,
    endReload: () => act(async () => endReload()),
    reloadOwners,
    closeWork,
    work,
    unmount,
    update: (more: Partial<DetailWorkContext>) => rerender(context(more)),
    type: (command: string) => act(() => work().onCommandChange(command)),
    run: () => act(async () => work().onRun()),
  }
}

const untilAborted = (...[, , , signal]: Parameters<ClusterApi["runInPod"]>) =>
  new Promise<RunOutcome>((resolve) =>
    signal.addEventListener("abort", () => resolve(cancelled)),
  )

it("preselects only running Pods with a verified owner, and runs each once with uid and group marker", async () => {
  const view = show([
    member("a"),
    member("b"),
    member("lost", { owned: false }),
    member("old", { terminating: true }),
  ])
  expect(
    view
      .work()
      .pods?.map(({ name, selected, problem }) => [name, selected, problem]),
  ).toEqual([
    ["a", true, ""],
    ["b", true, ""],
    ["lost", false, ""],
    ["old", false, "Terminating"],
  ])
  expect(view.work().podsNote).toMatch(/another owner is left out/)
  expect(view.work().question).toBe(
    "Run a command in pods of deployment web in namespace shop on dev?",
  )
  expect(view.work().blocked).toBe("Enter a command first")
  view.type("cat /etc/app")
  expect(view.work().dirty).toBe(true)
  await view.run()
  expect(view.runInPod.mock.calls.map(([, target]) => target)).toEqual([
    { namespace: "shop", pod: "a", uid: "uid-a", container: "app" },
    { namespace: "shop", pod: "b", uid: "uid-b", container: "app" },
  ])
  const [first, second] = view.runInPod.mock.calls.map(([, , run]) => run)
  expect(first).toMatchObject({ command: "cat /etc/app", seconds: 60 })
  expect(first.batch).toEqual(second.batch)
  expect(first.batch?.label).toBe("Run a command in 2 pods")
  expect(view.work().results?.outputs).toMatchObject([
    { pods: ["a", "b"], stdout: "ok" },
  ])
  expect(view.work()).toMatchObject({
    running: false,
    dirty: false,
    stops: null,
  })
})

it("reads the uid used for matching from the list of child Pods", () => {
  expect(POD_TABLE_FIELDS).toContain("metadata/uid")
})

it("cannot select Pods whose selected container is not running", () => {
  const view = show([member("a")])
  act(() => view.work().onContainerChange("side"))
  expect(view.work().pods?.[0]).toMatchObject({
    selected: false,
    problem: "Container side is not running",
  })
})

it("on cancel, stops the running ones and does not start on the remaining Pods", async () => {
  const names = ["a", "b", "c", "d", "e", "f"]
  const view = show(names.map((name) => member(name)))
  view.runInPod.mockImplementation(untilAborted)
  view.type("sleep 100")
  await view.run()
  // At most 4 run at once.
  expect(view.runInPod).toHaveBeenCalledTimes(4)
  expect(view.work().stops).toBe(
    "The command is running in 4 pods. Leaving stops it there, and it does not start in the other 2.",
  )
  await act(async () => view.work().onStop())
  expect(view.runInPod).toHaveBeenCalledTimes(4)
  expect(view.work().results).toMatchObject({
    notRun: ["e", "f"],
    running: 0,
    waiting: 0,
  })
  expect(view.work().results?.stopped).toHaveLength(4)
  expect(view.work().running).toBe(false)
})

it.each([
  "leaving the screen",
  "the pane is closed",
  "switching to another object",
])(
  "%s stops the running ones and does not start on the rest of the Pods",
  async (how) => {
    const names = ["a", "b", "c", "d", "e"]
    const view = show(names.map((name) => member(name)))
    view.runInPod.mockImplementation(untilAborted)
    view.type("sleep 100")
    await view.run()
    await act(async () => {
      if (how === "leaving the screen") view.work().discard()
      else if (how === "the pane is closed") view.unmount()
      else
        view.update({
          object: {
            apiVersion: "apps/v1",
            kind: "Deployment",
            metadata: { name: "web", uid: "d2" },
          },
        })
    })
    expect(view.runInPod).toHaveBeenCalledTimes(4)
    for (const [, , , signal] of view.runInPod.mock.calls)
      expect(signal.aborted).toBe(true)
  },
)

it("shows the reason for a Pod rejected before sending, as not started", async () => {
  const view = show([member("a"), member("b")])
  view.runInPod.mockImplementation(async (_, { pod }) => {
    if (pod === "b") return Promise.reject("the tab is read-only")
    return finished("ok")
  })
  view.type("id")
  await view.run()
  expect(view.work().results?.notStarted).toEqual([
    { pod: "b", text: "the tab is read-only" },
  ])
})

it("reads the list on open, and fixes the order after the list that decides owners arrives too", () => {
  const unknown = [member("a", { owned: false })]
  const view = show(unknown, {})
  expect(view.reloadPods).toHaveBeenCalledTimes(1)
  expect(view.work()).toMatchObject({ pods: null, reading: true })
  view.update({ workload: { pods: unknown, others: 0, checking: true } })
  expect(view.work().pods).toBeNull()
  view.update({ workload: { pods: [member("a")], others: 0, checking: false } })
  expect(view.work().pods).toMatchObject([{ selected: true, note: "" }])
})

it("applies an owner found after fixing, and does not add new Pods", () => {
  const view = show([member("a", { owned: false })])
  expect(view.work().pods).toMatchObject([
    { selected: false, note: expect.stringMatching(/Could not confirm/) },
  ])
  view.update({
    workload: {
      pods: [member("a"), member("late")],
      others: 0,
      checking: false,
    },
  })
  expect(view.work().pods).toMatchObject([
    { name: "a", selected: true, note: "" },
  ])
})

it("shows the reason when the list cannot be read, and does not resend until pressed", () => {
  const failed = { podTable: null, workload: null, podsError: "forbidden" }
  const view = show([member("a")], failed)
  expect(view.reloadPods).not.toHaveBeenCalled()
  expect(view.work()).toMatchObject({
    pods: null,
    reading: false,
    podsError: "Could not read pods: forbidden",
    blocked: "The pods could not be read",
  })
  act(() => view.work().onReload())
  expect(view.reloadPods).toHaveBeenCalledTimes(1)
  view.update({ podTable: null, workload: null })
  expect(view.work()).toMatchObject({ reading: true, podsError: "" })
  view.update({})
  expect(view.work()).toMatchObject({
    reading: false,
    podsError: "",
    pods: [{ name: "a" }],
  })
})

it("returns to loading on pressing Reload pods even after a failure following a success, and shows the reason when done", async () => {
  const view = show([member("a")])
  const last = table()
  const failed = { podTable: last, podsError: "timed out" }
  view.update(failed)
  act(() => view.work().onReload())
  view.update(failed)
  expect(view.work()).toMatchObject({
    reading: true,
    podsError: "",
    blocked: "The pods are being read",
  })
  await view.endReload()
  expect(view.work()).toMatchObject({
    reading: false,
    podsError: "Could not read pods: timed out",
  })
})

it("Reload pods swaps in the recreated Pods and keeps the written command", () => {
  const view = show([member("a")])
  view.type("id")
  act(() => view.work().onReload())
  expect(view.work().blocked).toBe("The pods are being read")
  const again = member("a")
  Object.assign(again.row, {
    object: {
      ...(again.row.object as object),
      metadata: { name: "a", uid: "uid-new" },
    },
  })
  view.update({
    podTable: table(),
    workload: { pods: [again], others: 0, checking: false },
  })
  expect(view.work()).toMatchObject({
    command: "id",
    blocked: null,
    pods: [{ uid: "uid-new", selected: true }],
  })
})

it("the initially selected container follows the Pod's annotation", () => {
  const pod = member("a")
  const { metadata, ...rest } = pod.row.object as { metadata: object }
  Object.assign(pod.row, {
    object: {
      ...rest,
      metadata: {
        ...metadata,
        annotations: { "kubectl.kubernetes.io/default-container": "side" },
      },
    },
  })
  const view = show([pod])
  expect(view.work().container).toBe("side")
})
