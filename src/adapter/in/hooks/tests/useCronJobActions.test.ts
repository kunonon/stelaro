import { act, cleanup, renderHook } from "@testing-library/react"
import { afterEach, beforeEach, expect, it, vi } from "vitest"
import { useCronJobActions } from "@/adapter/in/hooks/useCronJobActions"
import type { DetailActionContext } from "@/adapter/in/hooks/useDetailActions"
import type { ChangeOutcome } from "@/domain/change"
import { CRON_JOB_KIND } from "@/domain/cronjob-runs"
import { JOB_KIND } from "@/domain/workload-events"
import type { ReadOutcome } from "@/port/cluster-api"

const NOON = new Date(2026, 11, 23, 12, 0, 0)
beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] })
  vi.setSystemTime(NOON)
})
afterEach(() => {
  cleanup()
  vi.useRealTimers()
})

const ago = (minutes: number) =>
  new Date(NOON.getTime() - minutes * 60_000).toISOString()
const cron = (spec: object = {}, uid = "c1") => ({
  apiVersion: "batch/v1",
  kind: "CronJob",
  metadata: {
    name: "nightly",
    namespace: "shop",
    uid,
    creationTimestamp: ago(600),
  },
  spec: {
    schedule: "0 * * * *",
    timeZone: "UTC",
    jobTemplate: { spec: { template: { spec: { containers: [] } } } },
    ...spec,
  },
  status: { lastScheduleTime: ago(300), active: [{ name: "nightly-1" }] },
})
const job = (owner = "c1", ended = true) => ({
  apiVersion: "batch/v1",
  kind: "Job",
  metadata: {
    name: "nightly-7",
    namespace: "shop",
    uid: "j1",
    ownerReferences: [
      {
        apiVersion: "batch/v1",
        kind: "CronJob",
        name: "nightly",
        uid: owner,
        controller: true,
      },
    ],
  },
  spec: { template: { spec: { containers: [] } } },
  status: ended ? { conditions: [{ type: "Failed", status: "True" }] } : {},
})
type Read = ReadOutcome<{ object: unknown }>
const found = (object: unknown): Read => ({ kind: "read", readAt: 1, object })

function show(object: unknown, kind = CRON_JOB_KIND) {
  const readObject = vi.fn(
    async (_id: string, target: { kind: { kind: string } }): Promise<Read> =>
      found(target.kind.kind === "CronJob" ? cron() : object),
  )
  const readObjects = vi.fn(async () => ({
    kind: "read",
    readAt: 1,
    table: { columns: [], rows: [], truncated: false },
  }))
  const changeObject = vi.fn(
    async (): Promise<ChangeOutcome> => ({
      kind: "done",
      object: null,
      warnings: [],
    }),
  )
  const openTool = vi.fn()
  const context = (more: object = {}) =>
    ({
      api: { readObject, readObjects, changeObject },
      connectionId: "c",
      connectionName: "dev",
      target: { kind, namespace: "shop", name: "nightly" },
      object,
      readError: "",
      managedBy: null,
      editing: false,
      readOnly: false,
      busy: false,
      openTool,
      onChanged: vi.fn(),
      onRead: vi.fn(),
      ...more,
    }) as unknown as DetailActionContext
  const { result, rerender } = renderHook(
    (props: DetailActionContext) => useCronJobActions(props),
    { initialProps: context() },
  )
  const of = (id: string) => {
    const action = result.current.find((action) => action.id === id)
    if (!action) throw new Error(id)
    return action
  }
  return {
    readObject,
    readObjects,
    changeObject,
    openTool,
    of,
    labels: () => result.current.map(({ label }) => label),
    update: (more: object) => rerender(context(more)),
    press: (id: string) => act(async () => of(id).select()),
    confirm: () => act(async () => of("suspend").question?.onConfirm()),
  }
}

it("shows Run now and Suspend or Resume on CronJobs, Run again only on finished Jobs, with permissions", () => {
  const view = show(cron())
  expect(view.labels()).toEqual(["Run now…", "Suspend"])
  expect(view.of("run-now").needs).toEqual({
    verb: "create",
    on: { group: "batch", plural: "jobs" },
  })
  expect(view.of("suspend").needs).toEqual({ verb: "patch" })
  expect(show(cron({ suspend: true })).labels()).toEqual(["Run now…", "Resume"])
  expect(show(job(), JOB_KIND).labels()).toEqual(["Run again…"])
  expect(show(job("c1", false), JOB_KIND).labels()).toEqual([])
})

it("re-reads and asks before suspending, and changes only spec.suspend with the uid attached", async () => {
  const view = show(cron())
  view.readObject.mockResolvedValue(found(cron()))
  await view.press("suspend")
  expect(view.of("suspend").question).toMatchObject({
    question: "Suspend cronjob nightly in namespace shop on dev?",
    confirm: "Suspend cronjob",
  })
  expect(view.of("suspend").question?.notes?.[0]).toMatch(/nightly-1/)
  expect(view.changeObject).not.toHaveBeenCalled()
  view.readObject.mockResolvedValue(found(cron({ suspend: true })))
  await view.confirm()
  expect(view.changeObject).toHaveBeenCalledWith(
    "c",
    expect.objectContaining({ uid: "c1", name: "nightly" }),
    {
      patch: {
        type: "json",
        body: [{ op: "add", path: "/spec/suspend", value: true }],
      },
    },
  )
  await vi.waitFor(() =>
    expect(view.of("suspend").result).toMatchObject({
      tone: "done",
      text: "Suspended",
    }),
  )
})

it("tells before resuming that missed schedules start right away", async () => {
  const stopped = cron({ suspend: true })
  const view = show(stopped)
  view.readObject.mockResolvedValue(found(stopped))
  await view.press("suspend")
  expect(view.of("suspend").question?.question).toMatch(/^Resume cronjob/)
  expect(view.of("suspend").question?.notes?.[0]).toMatch(
    /^The run missed at .* local time starts immediately\.$/,
  )
})

it("if the re-read shows it is already suspended or recreated, shows why without asking", async () => {
  const view = show(cron())
  view.readObject.mockResolvedValue(found(cron({ suspend: true })))
  await view.press("suspend")
  expect(view.of("suspend").question).toBeNull()
  expect(view.of("suspend").result?.text).toBe(
    "This cronjob is already suspended.",
  )
  view.readObject.mockResolvedValue(found(cron({}, "c2")))
  await view.press("suspend")
  expect(view.of("suspend").result?.tone).toBe("failed")
  expect(view.changeObject).not.toHaveBeenCalled()
})

it("withdraws the question on Read-only or editing; Run now stays pressable while editing", async () => {
  const view = show(cron())
  await view.press("suspend")
  expect(view.of("suspend").question).not.toBeNull()
  view.update({ readOnly: true })
  expect(view.of("suspend").question).toBeNull()
  view.update({ editing: true })
  expect(view.of("suspend").disabled).toBe("Save or revert your edits first")
  expect(view.of("run-now").disabled).toBeNull()
})

it("Run now re-reads the CronJob and Job and goes as far as opening the create screen", async () => {
  const view = show(cron())
  await view.press("run-now")
  expect(view.readObjects).toHaveBeenCalledTimes(1)
  const tool = view.openTool.mock.calls[0][0]
  expect(tool).toMatchObject({ kind: "create", resource: { kind: "Job" } })
  expect(tool.start.manifest.metadata.name).toMatch(
    /^nightly-manual-[a-z0-9]{5}$/,
  )
  expect(tool.start.manifest.metadata.ownerReferences[0].uid).toBe("c1")
})

it("leaving while reading does not open the create screen", async () => {
  const view = show(cron())
  let answer = (_: Read) => {}
  view.readObject.mockReturnValue(
    new Promise<Read>((resolve) => {
      answer = resolve
    }),
  )
  await view.press("run-now")
  expect(view.of("run-now").result?.tone).toBe("progress")
  await act(async () => view.of("run-now").withdraw?.())
  await act(async () => answer(found(cron())))
  expect(view.openTool).not.toHaveBeenCalled()
})

it("Run again adds the reference only when the owner CronJob's uid is the same", async () => {
  const refs = async (owner: string) => {
    const view = show(job(owner), JOB_KIND)
    await view.press("run-now")
    return view.openTool.mock.calls[0][0].start
  }
  expect((await refs("c1")).manifest.metadata.ownerReferences).toHaveLength(1)
  const stale = await refs("c0")
  expect(stale.manifest.metadata.ownerReferences).toBeUndefined()
  expect(stale.notes[0]).toMatch(/no longer exists/)
})

it("confirming resume changes spec.suspend while having it verified as suspended", async () => {
  const stopped = cron({ suspend: true })
  const view = show(stopped)
  view.readObject.mockResolvedValue(found(stopped))
  await view.press("suspend")
  await view.confirm()
  expect(view.changeObject).toHaveBeenCalledWith(
    "c",
    expect.objectContaining({ uid: "c1" }),
    expect.objectContaining({
      patch: {
        type: "json",
        body: [{ op: "add", path: "/spec/suspend", value: false }],
      },
      expect: [{ pointer: "/spec/suspend", value: true }],
    }),
  )
})

it("Run again does not open if running again, and opens with a reason if the owner is missing or unreadable", async () => {
  const running = show(job(), JOB_KIND)
  running.readObject.mockResolvedValue(found(job("c1", false)))
  await running.press("run-now")
  expect(running.of("run-now").result?.text).toMatch(/is running again/)
  expect(running.openTool).not.toHaveBeenCalled()
  for (const [code, words] of [
    [404, /no longer exists/],
    [403, /could not be checked.*denied/],
  ] as const) {
    const view = show(job(), JOB_KIND)
    view.readObject.mockImplementation(async (_id, target) =>
      target.kind.kind === "CronJob"
        ? ({ kind: "refused", code, error: "denied" } as Read)
        : found(job()),
    )
    await view.press("run-now")
    const { start } = view.openTool.mock.calls[0][0]
    expect(start.manifest.metadata.ownerReferences).toBeUndefined()
    expect(start.notes[0]).toMatch(words)
  }
})
