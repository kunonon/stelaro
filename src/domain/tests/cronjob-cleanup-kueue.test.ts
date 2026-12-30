import { describe, expect, it } from "vitest"
import {
  cronRuns,
  ownedRuns,
  RUN_POD_FIELDS,
  type RunPods,
  retentionLine,
  runPodsNote,
} from "@/domain/cronjob-runs"
import { cleanupLines, cronOwnerOf } from "@/domain/job-cleanup"
import {
  currentWorkload,
  kueueKind,
  kueueWorkloadOf,
  positionText,
} from "@/domain/kueue"
import type { ResourceRow, ResourceTable } from "@/domain/resource"

const at = (minute: number) =>
  `2026-12-01T00:${String(minute).padStart(2, "0")}:00Z`

const rowOf = (name: string, object: unknown): ResourceRow => ({
  key: name,
  name,
  namespace: "shop",
  cells: [name],
  object,
})
const tableOf = (rows: ResourceRow[], truncated = false): ResourceTable => ({
  columns: ["Name"],
  rows,
  truncated,
})

const cronOwner = (uid = "c1") => ({
  apiVersion: "batch/v1",
  kind: "CronJob",
  name: "report",
  uid,
  controller: true,
})

const run = (
  name: string,
  minute: number,
  result: "Complete" | "Failed" | null,
  {
    spec = {},
    meta = {},
  }: { spec?: Record<string, unknown>; meta?: Record<string, unknown> } = {},
) =>
  rowOf(name, {
    metadata: { uid: name, ownerReferences: [cronOwner()], ...meta },
    spec,
    status: {
      startTime: at(minute),
      ...(result && {
        conditions: [
          {
            type: result,
            status: "True",
            lastTransitionTime: at(minute + 1),
            reason: result === "Failed" ? "BackoffLimitExceeded" : "",
          },
        ],
      }),
    },
  })

const podOf = (job: string, exitCode: number) =>
  rowOf(`${job}-pod`, {
    metadata: {
      ownerReferences: [{ kind: "Job", uid: job, controller: true, name: job }],
    },
    status: {
      phase: "Failed",
      containerStatuses: [
        {
          name: "app",
          state: {
            terminated: { exitCode, finishedAt: at(9), reason: "Error" },
          },
        },
      ],
    },
  })

describe("CronJob run history", () => {
  const jobs = tableOf([
    run("old", 1, "Complete"),
    run("broken", 5, "Failed"),
    run("running", 9, null),
    rowOf("other", { metadata: { ownerReferences: [cronOwner("c2")] } }),
  ])
  const runsWith = (pods: RunPods) => cronRuns(ownedRuns(jobs, "c1"), pods)

  it("lists owned Jobs newest first with result, reason and exit code", () => {
    const runs = runsWith({ table: tableOf([podOf("broken", 3)]) })
    expect(
      runs.map(({ name, result, reason, lastExit }) => [
        name,
        result,
        reason,
        lastExit,
      ]),
    ).toEqual([
      ["running", "Running", "", "—"],
      ["broken", "Failed", "BackoffLimitExceeded", "exit code 3, Error (app)"],
      ["old", "Succeeded", "", "Its pods are gone"],
    ])
  })

  it("if both the current and previous runs failed, shows the current one only once in Last exit", () => {
    const pod = rowOf("retried", {
      metadata: {
        ownerReferences: [{ kind: "Job", uid: "broken", controller: true }],
      },
      status: {
        phase: "Running",
        containerStatuses: [
          {
            name: "app",
            state: { terminated: { exitCode: 2, reason: "Error" } },
            lastState: {
              terminated: { exitCode: 1, finishedAt: at(9), reason: "Error" },
            },
          },
        ],
      },
    })
    expect(runsWith({ table: tableOf([pod]) })[1].lastExit).toBe(
      "exit code 2, Error (app)",
    )
  })

  it("uses separate messages for no read permission, other failures, and Jobs with a set selector", () => {
    expect(
      runsWith({ error: "pods is forbidden", code: 403 })[2].lastExit,
    ).toBe("Not allowed to list pods")
    expect(runsWith({ error: "timed out", code: null })[2].lastExit).toBe(
      "Couldn't read pods",
    )
    expect(runPodsNote("pods is forbidden", 403)).toBe(
      "Not allowed to list pods, so the last exit is unknown: pods is forbidden",
    )
    const manual = cronRuns(
      [run("m", 1, "Complete", { spec: { manualSelector: true } })],
      { table: tableOf([]) },
    )
    expect(manual[0].lastExit).toBe("Cannot match its pods")
    const cut = cronRuns([run("t", 1, "Complete")], {
      table: tableOf([], true),
    })
    expect(cut[0].lastExit).toBe("Not all pods were read")
  })

  it("even with Pods trimmed to read fields, a sidecar stopped on a successful run is not shown in Last exit", () => {
    const status: Record<string, unknown> = {
      phase: "Succeeded",
      initContainerStatuses: [
        {
          name: "proxy",
          state: { terminated: { exitCode: 137, finishedAt: at(3) } },
        },
      ],
    }
    // Rust drops fields not listed in fields.
    const kept = Object.fromEntries(
      Object.entries(status).filter(([key]) =>
        RUN_POD_FIELDS.includes(`status/${key}`),
      ),
    )
    const [ended] = cronRuns([run("ok", 1, "Complete")], {
      table: tableOf([
        rowOf("ok-pod", {
          metadata: {
            ownerReferences: [{ kind: "Job", uid: "ok", controller: true }],
          },
          status: kept,
        }),
      ]),
    })
    expect(ended.lastExit).toBe("—")
  })

  it("shows default values for unwritten history limits", () => {
    expect(retentionLine({ spec: {} })).toBe(
      "Keeps the last 3 successful runs and 1 failed run. Older runs are not in the cluster.",
    )
    expect(
      retentionLine({
        spec: { successfulJobsHistoryLimit: 1, failedJobsHistoryLimit: 0 },
      }),
    ).toContain("1 successful run and 0 failed runs")
  })
})

describe("conditions for finished Jobs to disappear", () => {
  const cronJob = (spec = {}, uid = "c1") => ({ metadata: { uid }, spec })
  const history = (rows: ResourceRow[], spec = {}) => ({
    cronJob: cronJob(spec),
    jobs: tableOf(rows),
  })
  const now = Date.parse(at(10))
  const lines = (
    job: ResourceRow,
    read: Parameters<typeof cleanupLines>[1] = null,
  ) => cleanupLines(job.object, read, now)

  it("not shown for unfinished Jobs", () => {
    expect(lines(run("r", 1, null))).toEqual([])
  })

  it("before TTL shows time left, after it time passed, and does not say it will disappear", () => {
    const meta = { ownerReferences: [] }
    expect(
      lines(
        run("j", 1, "Complete", {
          meta,
          spec: { ttlSecondsAfterFinished: 1200 },
        }),
      ),
    ).toEqual(["Deleted in 12m (TTL)"])
    expect(
      lines(
        run("j", 1, "Complete", {
          meta,
          spec: { ttlSecondsAfterFinished: 60 },
        }),
      ),
    ).toEqual(["Deletion was due 7m ago (TTL)"])
    expect(lines(run("j", 1, "Complete", { meta }))).toEqual([
      "Not deleted automatically",
    ])
  })

  it("shows from the number of newer runs with the same result how many more until it disappears", () => {
    const job = run("j", 1, "Failed")
    expect(cronOwnerOf(job.object)?.name).toBe("report")
    expect(lines(job, history([job, run("ok", 3, "Complete")]))).toEqual([
      "Deleted after the next failed run (history limit 1)",
    ])
    expect(lines(job, history([job], { failedJobsHistoryLimit: 3 }))).toEqual([
      "Deleted after 3 more failed runs (history limit 3)",
    ])
    expect(lines(job, history([job, run("f", 3, "Failed")]))).toEqual([
      "Due for deletion (history limit 1)",
    ])
  })

  it("says so as is when the CronJob cannot be read or does not exist", () => {
    const job = run("j", 1, "Failed")
    expect(lines(job, { error: "forbidden" })).toEqual([
      "The history limit can't be determined: forbidden",
    ])
    expect(lines(job, { gone: true })[0]).toContain("which was not found")
    expect(
      lines(job, { cronJob: cronJob({}, "new"), jobs: tableOf([]) })[0],
    ).toContain("which was not found")
  })

  it("with both TTL and history limit, notes that it disappears at the earlier one", () => {
    const job = run("j", 1, "Failed", {
      spec: { ttlSecondsAfterFinished: 1200 },
    })
    expect(lines(job, history([job]))).toEqual([
      "Deleted in 12m (TTL)",
      "Deleted after the next failed run (history limit 1)",
      "Whichever comes first",
    ])
  })

  it("with an owner other than the CronJob, says it may be deleted with the owner", () => {
    const job = run("j", 1, "Complete", {
      meta: {
        ownerReferences: [
          { apiVersion: "example.com/v1", kind: "Pipeline", name: "p" },
        ],
      },
    })
    expect(lines(job)).toEqual(["May be deleted with its owner Pipeline/p"])
  })
})

describe("Kueue Workload", () => {
  const workload = (conditions: [string, string][]) =>
    kueueWorkloadOf(
      rowOf("job-load-abc", {
        metadata: { labels: { "kueue.x-k8s.io/job-uid": "j1" } },
        spec: { queueName: "team-a" },
        status: {
          conditions: conditions.map(([type, status]) => ({ type, status })),
        },
      }),
    )

  it("decides state from conditions; queued until quota is reserved", () => {
    expect(workload([]).state).toBe("Pending")
    expect(workload([["QuotaReserved", "False"]])).toMatchObject({
      queued: true,
      localQueue: "team-a",
      jobUid: "j1",
    })
    expect(workload([["QuotaReserved", "True"]])).toMatchObject({
      state: "Quota reserved",
      queued: false,
    })
    expect(
      workload([
        ["QuotaReserved", "False"],
        ["Evicted", "True"],
      ]).state,
    ).toBe("Evicted")
    expect(workload([["Finished", "True"]]).queued).toBe(false)
  })

  it("with several from recreation, takes the unfinished Workload", () => {
    const row = (name: string, finished: boolean) =>
      rowOf(name, {
        status: {
          conditions: [
            { type: "Finished", status: finished ? "True" : "False" },
          ],
        },
      })
    expect(currentWorkload([row("old", true), row("new", false)])?.name).toBe(
      "new",
    )
    expect(currentWorkload([row("old", true)])?.name).toBe("old")
    expect(currentWorkload([])).toBeNull()
  })

  it("counts the position from 1; when not in the list, separates unknown from not listed", () => {
    const own = workload([])
    const others = (count: number) =>
      Array.from({ length: count }, (_, position) => ({
        name: `other-${position}`,
        position,
      }))
    expect(positionText(own, [{ name: "job-load-abc", position: 0 }])).toBe(
      "1 in team-a",
    )
    expect(positionText(own, others(1000))).toBe(
      "Not among the first 1,000 pending workloads",
    )
    expect(positionText(own, others(999))).toBe("Not in the pending list")
  })

  it("selects only kueue.x-k8s.io kinds", () => {
    const kind = {
      group: "kueue.x-k8s.io",
      version: "v1beta2",
      plural: "workloads",
      kind: "Workload",
      namespaced: true,
      label: "Workloads",
    }
    expect(kueueKind([kind], "Workload")).toBe(kind)
    expect(kueueKind([{ ...kind, group: "other.io" }], "Workload")).toBeNull()
  })
})
