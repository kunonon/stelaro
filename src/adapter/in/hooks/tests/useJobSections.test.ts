import { act, cleanup, renderHook, waitFor } from "@testing-library/react"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { useCronJobRuns } from "@/adapter/in/hooks/useCronJobRuns"
import type { DetailContext } from "@/adapter/in/hooks/useDetailSections"
import { useJobCleanup } from "@/adapter/in/hooks/useJobCleanup"
import { useKueueQueue } from "@/adapter/in/hooks/useKueueQueue"
import { useQueueMarks } from "@/adapter/in/hooks/useQueueMarks"
import type { MapObject } from "@/domain/cluster-map"

beforeEach(() => {
  vi.useFakeTimers({
    shouldAdvanceTime: true,
    now: new Date("2026-12-01T00:10:00Z"),
  })
})
afterEach(() => {
  cleanup()
  vi.useRealTimers()
})

const row = (name: string, object: unknown) => ({
  key: name,
  name,
  namespace: "shop",
  cells: [],
  object,
})
const read = (rows: unknown[]) => ({
  kind: "read" as const,
  readAt: Date.now(),
  table: { columns: [], rows, truncated: false },
})
const refused = (code: number, error: string) => ({
  kind: "refused" as const,
  code,
  error,
  retryable: false,
})

const context = (over: Record<string, unknown>) =>
  ({
    connectionId: "c1",
    target: {
      kind: { group: "batch", version: "v1", kind: "Job" },
      namespace: "shop",
      name: "load",
    },
    kinds: [],
    live: true,
    tab: "overview",
    visible: true,
    reconnects: 0,
    brief: (reason: string) => reason,
    ...over,
  }) as unknown as DetailContext

const cronTarget = {
  kind: { group: "batch", version: "v1", plural: "cronjobs", kind: "CronJob" },
  namespace: "shop",
  name: "report",
}
const cronJob = {
  apiVersion: "batch/v1",
  kind: "CronJob",
  metadata: { uid: "c1", name: "report" },
  spec: {},
}
const ownedJob = row("report-1", {
  metadata: {
    uid: "j1",
    ownerReferences: [
      {
        apiVersion: "batch/v1",
        kind: "CronJob",
        name: "report",
        uid: "c1",
        controller: true,
      },
    ],
  },
  status: {
    startTime: "2026-12-01T00:00:00Z",
    conditions: [
      {
        type: "Failed",
        status: "True",
        lastTransitionTime: "2026-12-01T00:01:00Z",
      },
    ],
  },
})

describe("useCronJobRuns", () => {
  const show = (tab: string, readObjects: unknown) =>
    renderHook(() =>
      useCronJobRuns(
        context({
          api: { readObjects },
          target: cronTarget,
          object: cronJob,
          tab,
        }),
      ),
    )

  it("does not read until the Runs tab is shown, and reads every 60 seconds while shown", async () => {
    const readObjects = vi.fn(async (_id: string, kind: { kind: string }) =>
      read(kind.kind === "Job" ? [ownedJob] : []),
    )
    show("overview", readObjects)
    expect(readObjects).not.toHaveBeenCalled()

    const { result } = show("runs", readObjects)
    await waitFor(() => expect(result.current?.runs).toHaveLength(1))
    expect(result.current?.runs?.[0].lastExit).toBe("Its pods are gone")
    expect(readObjects).toHaveBeenCalledTimes(2)
    await act(() => vi.advanceTimersByTimeAsync(60_000))
    expect(readObjects).toHaveBeenCalledTimes(4)
  })

  it("shows the Job row and states the reason even without permission to read Pods", async () => {
    const readObjects = vi.fn(async (_id: string, kind: { kind: string }) =>
      kind.kind === "Job"
        ? read([ownedJob])
        : refused(403, "pods is forbidden"),
    )
    const { result } = show("runs", readObjects)
    await waitFor(() => expect(result.current?.runs).toHaveLength(1))
    expect(result.current?.runs?.[0].lastExit).toBe("Not allowed to list pods")
    expect(result.current?.notes).toEqual([
      "Not allowed to list pods, so the last exit is unknown: pods is forbidden",
    ])
  })
})

const finishedJob = {
  apiVersion: "batch/v1",
  kind: "Job",
  ...(ownedJob.object as object),
}

describe("useJobCleanup", () => {
  it("reads the CronJob and Jobs once and shows the conditions when a CronJob is the owner", async () => {
    const readObject = vi.fn(async () => ({
      kind: "read" as const,
      readAt: Date.now(),
      object: cronJob,
    }))
    const readObjects = vi.fn(async () => read([ownedJob]))
    const { result } = renderHook(() =>
      useJobCleanup(
        context({ api: { readObject, readObjects }, object: finishedJob }),
      ),
    )
    await waitFor(() =>
      expect(result.current?.lines).toEqual([
        "Deleted after the next failed run (history limit 1)",
      ]),
    )
    await act(() => vi.advanceTimersByTimeAsync(120_000))
    expect(readObject).toHaveBeenCalledTimes(1)
    expect(readObjects).toHaveBeenCalledTimes(1)
  })

  it("says it is undeterminable when the CronJob cannot be read", async () => {
    const readObject = vi.fn(async () => refused(403, "cronjobs is forbidden"))
    const { result } = renderHook(() =>
      useJobCleanup(context({ api: { readObject }, object: finishedJob })),
    )
    await waitFor(() =>
      expect(result.current?.lines).toEqual([
        "The history limit can't be determined: cronjobs is forbidden",
      ]),
    )
  })

  it("returns nothing and does not read for a running Job", () => {
    const readObject = vi.fn()
    const { result } = renderHook(() =>
      useJobCleanup(
        context({
          api: { readObject },
          object: { ...finishedJob, status: {} },
        }),
      ),
    )
    expect(result.current).toBeNull()
    expect(readObject).not.toHaveBeenCalled()
  })
})

const kueueKinds = ["Workload", "LocalQueue"].map((kind) => ({
  group: "kueue.x-k8s.io",
  version: "v1beta2",
  plural: `${kind.toLowerCase()}s`,
  kind,
  namespaced: true,
  label: kind,
}))
const workload = row("job-load-abc", {
  metadata: { labels: { "kueue.x-k8s.io/job-uid": "j1" } },
  spec: { queueName: "team-a" },
  status: {},
})
const queuedJob = (labels: Record<string, string> = {}) => ({
  apiVersion: "batch/v1",
  kind: "Job",
  metadata: { uid: "j1", name: "load", labels },
})

describe("useKueueQueue", () => {
  const api = (over: Record<string, unknown> = {}) => ({
    readObjects: vi.fn(async () => read([workload])),
    readObject: vi.fn(async () => ({
      kind: "read" as const,
      readAt: Date.now(),
      object: { spec: { clusterQueue: "cluster" } },
    })),
    kueuePendingWorkloads: vi.fn(async () => ({
      kind: "read" as const,
      readAt: Date.now(),
      items: [{ name: "job-load-abc", position: 2 }],
    })),
    ...over,
  })
  const show = (
    fake: unknown,
    object: unknown = queuedJob(),
    kinds: unknown = kueueKinds,
  ) => renderHook(() => useKueueQueue(context({ api: fake, object, kinds })))

  it("shows the ClusterQueue of the waiting Workload and the position plus 1", async () => {
    const fake = api()
    const { result } = show(fake)
    await waitFor(() =>
      expect(result.current?.shown?.position).toBe("3 in team-a"),
    )
    expect(result.current?.shown?.clusterQueue).toBe("cluster")
    expect(fake.readObjects).toHaveBeenCalledWith(
      "c1",
      kueueKinds[0],
      expect.objectContaining({
        labelSelector: "kueue.x-k8s.io/job-uid=j1",
      }),
    )
  })

  it("shows the reason in that field when only the position cannot be read", async () => {
    const { result } = show(
      api({
        kueuePendingWorkloads: vi.fn(async () => refused(403, "forbidden")),
      }),
    )
    await waitFor(() =>
      expect(result.current?.shown?.position).toBe(
        "Can't read the position: forbidden",
      ),
    )
  })

  it("shows the section on Refresh once the Workload is created later, and shows later failures even without the label", async () => {
    const readObjects = vi.fn(async (): Promise<unknown> => read([]))
    const { result } = show(api({ readObjects }))
    await waitFor(() => expect(readObjects).toHaveBeenCalledTimes(1))
    await act(() => vi.advanceTimersByTimeAsync(0))
    expect(result.current?.shown).toBeNull()

    readObjects.mockResolvedValue(read([workload]))
    act(() => result.current?.refresh())
    await waitFor(() =>
      expect(result.current?.shown?.workload?.name).toBe("job-load-abc"),
    )

    readObjects.mockResolvedValue(refused(403, "forbidden"))
    act(() => result.current?.refresh())
    await waitFor(() => expect(result.current?.shown?.error).toBe("forbidden"))
    expect(result.current?.shown?.workload?.name).toBe("job-load-abc")
  })

  it("shows that it is reading only for a Job that names a queue", () => {
    const stuck = { readObjects: vi.fn(() => new Promise(() => {})) }
    expect(show(api(stuck)).result.current?.shown).toBeNull()
    const { result } = show(
      api(stuck),
      queuedJob({ "kueue.x-k8s.io/queue-name": "team-a" }),
    )
    expect(result.current?.shown).toMatchObject({
      workload: null,
      loading: true,
      error: "",
    })
  })

  it("does not read and shows no section on a cluster without Kueue", () => {
    const fake = api()
    const { result } = show(fake, queuedJob(), [])
    expect(result.current).toBeNull()
    expect(fake.readObjects).not.toHaveBeenCalled()
  })

  it("shows that it cannot be read only for a Job that names a queue", async () => {
    const readObjects = vi.fn(async () => refused(403, "forbidden"))
    const silent = show(api({ readObjects }))
    await waitFor(() => expect(readObjects).toHaveBeenCalledTimes(1))
    await act(() => vi.advanceTimersByTimeAsync(0))
    expect(silent.result.current?.shown).toBeNull()

    const shown = show(
      api({ readObjects }),
      queuedJob({ "kueue.x-k8s.io/queue-name": "team-a" }),
    )
    await waitFor(() =>
      expect(shown.result.current?.shown?.error).toBe("forbidden"),
    )
  })
})

describe("useQueueMarks", () => {
  const job = (suspend: boolean): MapObject => ({
    kind: "Job",
    metadata: { name: "load", uid: "j1" },
    spec: { suspend },
  })
  const show = (workloads: MapObject[], readObjects: unknown) =>
    renderHook(() =>
      useQueueMarks({ readObjects } as never, "c1", {
        active: true,
        scope: "shop",
        kinds: kueueKinds,
        workloads,
        reconnects: 0,
      }),
    )

  it("reads only when there is a suspended Job, and marks the rows of waiting Jobs", async () => {
    const readObjects = vi.fn(async () => read([workload]))
    show([job(false)], readObjects)
    expect(readObjects).not.toHaveBeenCalled()

    const workloads = [job(true)]
    const { result } = show(workloads, readObjects)
    await waitFor(() =>
      expect(result.current.marks?.get("j1")?.[0].text).toBe(
        "queued in team-a",
      ),
    )
    await act(() => vi.advanceTimersByTimeAsync(60_000))
    expect(readObjects).toHaveBeenCalledTimes(2)
    act(() => result.current.refresh())
    await waitFor(() => expect(readObjects).toHaveBeenCalledTimes(3))
  })

  it("shows no mark when it cannot be read", async () => {
    const readObjects = vi.fn(async () => refused(403, "forbidden"))
    const workloads = [job(true)]
    const { result } = show(workloads, readObjects)
    await waitFor(() => expect(readObjects).toHaveBeenCalled())
    await act(() => vi.advanceTimersByTimeAsync(0))
    expect(result.current.marks).toBeUndefined()
  })
})
