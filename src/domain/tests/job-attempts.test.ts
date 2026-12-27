import { describe, expect, it } from "vitest"
import { batchKindOf, customBatchOf } from "@/domain/batch-kinds"
import {
  jobAttempts,
  parseIndexRanges,
  terminationsOf,
} from "@/domain/job-attempts"
import {
  defaultContainerOf,
  logContainers,
  podSelectorOf,
} from "@/domain/overview"
import type { ResourceTable } from "@/domain/resource"
import { workloadPods } from "@/domain/workload-pods"

interface Fake {
  name: string
  // Exit code. null means running.
  exit?: number | null
  at?: string
  // The end of the previous run.
  last?: { exit: number; at: string; reason?: string }
  phase?: string
  reason?: string
  restarts?: number
  index?: number
  labels?: Record<string, string>
  owner?: string
  containers?: unknown[]
}

const at = (second: number) =>
  `2026-12-01T00:00:${String(second).padStart(2, "0")}Z`

const terminated = (exitCode: number, finishedAt: string, reason?: string) => ({
  terminated: {
    exitCode,
    finishedAt,
    reason: reason ?? (exitCode === 0 ? "Completed" : "Error"),
  },
})

const tableOf = (pods: Fake[], truncated = false): ResourceTable => ({
  columns: ["Name", "Ready", "Status", "Restarts"],
  truncated,
  rows: pods.map((pod) => {
    const phase =
      pod.phase ??
      (pod.exit === undefined || pod.exit === null
        ? "Running"
        : pod.exit === 0
          ? "Succeeded"
          : "Failed")
    return {
      key: pod.name,
      name: pod.name,
      namespace: "shop",
      cells: [pod.name, "0/1", phase, String(pod.restarts ?? 0)],
      object: {
        metadata: {
          labels: pod.labels ?? {},
          annotations:
            pod.index === undefined
              ? undefined
              : {
                  "batch.kubernetes.io/job-completion-index": String(pod.index),
                },
          ownerReferences: [
            {
              apiVersion: "batch/v1",
              kind: "Job",
              controller: true,
              uid: pod.owner ?? "j1",
            },
          ],
        },
        spec: { nodeName: "n1" },
        status: {
          phase,
          reason: pod.reason,
          startTime: at(0),
          containerStatuses: pod.containers ?? [
            {
              name: "app",
              restartCount: pod.restarts ?? 0,
              state:
                pod.exit === undefined || pod.exit === null
                  ? { running: {} }
                  : terminated(pod.exit, pod.at ?? at(10)),
              lastState: pod.last
                ? terminated(pod.last.exit, pod.last.at, pod.last.reason)
                : {},
            },
          ],
        },
      },
    }
  }),
})

const job = (
  spec: Record<string, unknown> = {},
  status: Record<string, unknown> = {},
) => ({
  apiVersion: "batch/v1",
  kind: "Job",
  metadata: { uid: "j1", name: "load" },
  spec: { template: { spec: { restartPolicy: "Never" } }, ...spec },
  status,
})

const done = (type: "Complete" | "Failed") => ({
  conditions: [{ type, status: "True", lastTransitionTime: at(50) }],
})

const attemptsOf = (object: unknown, pods: Fake[], truncated = false) =>
  jobAttempts(
    object,
    workloadPods(object, tableOf(pods, truncated), null, { newest: null }),
  )

describe("Attempts order and earliest failure", () => {
  it("places failures from earliest to latest end, and marks only failures within 5 seconds", () => {
    const { rows, notes } = attemptsOf(job({}, { failed: 3, active: 1 }), [
      { name: "ok", exit: 0 },
      { name: "late", exit: 1, at: at(30) },
      { name: "close", exit: 1, at: at(15) },
      { name: "run" },
      { name: "first", exit: 1, at: at(10) },
    ])
    expect(rows.map(({ key }) => key)).toEqual([
      "first",
      "close",
      "late",
      "run",
      "ok",
    ])
    expect(rows.map(({ earliest }) => earliest)).toEqual([
      true,
      true,
      false,
      false,
      false,
    ])
    expect(notes.join(" ")).toContain("each node's clock")
  })

  it("adds no mark and no clock caveat when there is only one failure", () => {
    const { rows, notes } = attemptsOf(job({}, { failed: 1 }), [
      { name: "only", exit: 1 },
    ])
    expect(rows[0].earliest).toBe(false)
    expect(notes).toEqual([])
  })

  it("takes the exit of the container that ended first, and does not blame the one stopped as collateral", () => {
    const { rows } = attemptsOf(job({}, { failed: 1 }), [
      {
        name: "p",
        phase: "Failed",
        containers: [
          { name: "sidecar", state: terminated(143, at(20)), lastState: {} },
          { name: "app", state: terminated(2, at(12)), lastState: {} },
        ],
      },
    ])
    expect(rows[0].failure).toMatchObject({
      container: "app",
      exitCode: 2,
      previous: false,
    })
  })

  it("does not count a non-zero current run of a successfully finished Pod as a failure", () => {
    const { rows } = attemptsOf(job({}, { succeeded: 1 }), [
      {
        name: "p",
        phase: "Succeeded",
        containers: [
          { name: "sidecar", state: terminated(143, at(20)), lastState: {} },
          { name: "app", state: terminated(0, at(12)), lastState: {} },
        ],
      },
    ])
    expect(rows[0].failed).toBe(false)
  })

  it("does not treat a stopped sidecar as a failure when all main containers exited with 0, even while phase is still Running", () => {
    const pod = (phase: string, exitCode: number) => ({
      status: {
        phase,
        initContainerStatuses: [
          { name: "proxy", state: terminated(137, at(4)) },
        ],
        containerStatuses: [
          { name: "app", state: terminated(exitCode, at(2)) },
        ],
      },
    })
    expect(terminationsOf(pod("Running", 0))).toEqual([])
    expect(
      terminationsOf(pod("Running", 1)).map(({ container }) => container),
    ).toEqual(["app", "proxy"])
    // A Pod that failed through eviction or the like is not excluded even if the main container
    // exited with 0.
    expect(terminationsOf(pod("Failed", 0))).toHaveLength(1)
  })

  it("opens a running Pod that restarted as a failure of the previous run", () => {
    const { rows } = attemptsOf(job({}, { active: 2 }), [
      { name: "clean" },
      { name: "crashed", restarts: 1, last: { exit: 1, at: at(5) } },
    ])
    expect(rows.map(({ key }) => key)).toEqual(["crashed", "clean"])
    expect(rows[0].failure?.previous).toBe(true)
  })

  it("takes the current run, whose log remains, when both the current and previous runs failed", () => {
    // While waiting to retry. The kubelet has already deleted the log of the previous run.
    const { rows } = attemptsOf(job({}, { active: 1 }), [
      {
        name: "waiting",
        restarts: 2,
        exit: 2,
        at: at(30),
        last: { exit: 2, at: at(10) },
      },
    ])
    expect(rows[0].failure).toMatchObject({
      finishedAt: at(30),
      previous: false,
    })
  })

  it("shows the Pod reason for an evicted Pod, and does not compare it since it has no time", () => {
    const { rows, notes } = attemptsOf(job({}, { failed: 2 }), [
      { name: "evicted", phase: "Failed", reason: "Evicted", containers: [] },
      { name: "boom", exit: 1 },
    ])
    expect(rows.map(({ key }) => key)).toEqual(["boom", "evicted"])
    expect(rows[1].failure).toMatchObject({ reason: "Evicted", exitCode: null })
    expect(notes).toContain("Failures without an end time are not compared.")
  })
})

describe("deleted Pods", () => {
  const note = (object: unknown, pods: Fake[], truncated = false) =>
    attemptsOf(object, pods, truncated).notes.join(" ")

  it("writes that the earliest failure may be missing when there are fewer Pods than the status counts", () => {
    expect(note(job({}, { failed: 3 }), [{ name: "a", exit: 1 }])).toBe(
      "At least 2 pods are gone. The earliest failure may be missing.",
    )
  })

  it("does not double count terminating Pods under default replacement, since they are in failed", () => {
    expect(
      note(job({}, { failed: 1, terminating: 1 }), [{ name: "a", exit: 1 }]),
    ).toBe("")
  })

  it("also counts terminating Pods for a Job that waits until Failed to replace", () => {
    expect(
      note(job({ podReplacementPolicy: "Failed" }, { terminating: 2 }), [
        { name: "a" },
      ]),
    ).toContain("At least 1 pod is gone.")
  })

  it("does not write that Pods are gone when the list is cut off by the limit", () => {
    expect(note(job({}, { failed: 9 }), [{ name: "a", exit: 1 }], true)).toBe(
      "Not all pods were read. The earliest failure may be missing.",
    )
  })

  it("does not claim nothing is gone with a podFailurePolicy that has uncounted failures", () => {
    expect(
      note(
        job({ podFailurePolicy: { rules: [{ action: "Ignore" }] } }, {}),
        [],
      ),
    ).toContain("may go unnoticed")
  })
})

describe("retry count and deadline", () => {
  it("counts failed Pods against the limit under Never", () => {
    expect(
      attemptsOf(job({ backoffLimit: 6 }, { failed: 2 }), []).summary,
    ).toEqual(["2 of 6 retries used"])
    expect(
      attemptsOf(job({ backoffLimit: 1 }, { failed: 2 }), []).summary,
    ).toEqual(["1 of 1 retries used"])
  })

  it("counts the total restarts of Pending and Running Pods under OnFailure, and shows only the limit for a finished Job", () => {
    const spec = { template: { spec: { restartPolicy: "OnFailure" } } }
    expect(
      attemptsOf(job(spec, { active: 2 }), [
        { name: "a", restarts: 2 },
        { name: "b", restarts: 1 },
        { name: "gone", exit: 1, restarts: 9 },
      ]).summary,
    ).toEqual(["3 of 6 retries used (container restarts)"])
    expect(attemptsOf(job(spec, done("Failed")), []).summary).toEqual([
      "Retry limit 6. Restarts of deleted pods can't be counted.",
    ])
  })

  it("does not show the overall remainder for a Job with a per-index limit", () => {
    expect(
      attemptsOf(
        job({ completionMode: "Indexed", backoffLimitPerIndex: 3 }, {}),
        [],
      ).summary,
    ).toEqual(["Retries are limited per index (3)."])
  })

  it("shows the cutoff time only for a Job that is running and not suspended", () => {
    const status = { startTime: at(0) }
    expect(
      attemptsOf(job({ activeDeadlineSeconds: 60 }, status), []).deadline,
    ).toBe(Date.parse(at(0)) + 60_000)
    expect(
      attemptsOf(job({ activeDeadlineSeconds: 60, suspend: true }, status), [])
        .deadline,
    ).toBeNull()
    expect(
      attemptsOf(
        job({ activeDeadlineSeconds: 60 }, { ...status, ...done("Complete") }),
        [],
      ).deadline,
    ).toBeNull()
  })
})

describe("Indexed Job indexes", () => {
  it("reads index ranges, skipping broken parts", () => {
    expect(parseIndexRanges("1,3-5,x,7")).toEqual([
      [1, 1],
      [3, 5],
      [7, 7],
    ])
  })

  it("counts by failedIndexes when backoffLimitPerIndex is set, and keeps rows for indexes whose Pods are gone", () => {
    const { rows, failed, placed } = attemptsOf(
      job(
        { completionMode: "Indexed", backoffLimitPerIndex: 1 },
        { failedIndexes: "1,3-4", completedIndexes: "0", failed: 3 },
      ),
      [{ name: "p3", index: 3, exit: 1 }],
    )
    expect(placed).toBe(true)
    expect(failed?.line).toBe("3 failed indexes: 1, 3-4")
    expect([...(failed?.indexes ?? [])]).toEqual([1, 3, 4])
    expect(rows.map(({ key, status }) => [key, status])).toEqual([
      ["p3", "Failed"],
      ["gone-1", "Failed"],
      ["gone-4", "Failed"],
      ["gone-0", "Completed"],
    ])
    expect(rows.slice(1).every(({ pod }) => pod === null)).toBe(true)
  })

  it("otherwise shows only what the remaining Pods tell, and does not count indexes that later succeeded", () => {
    const { failed } = attemptsOf(
      job({ completionMode: "Indexed" }, { failed: 3 }),
      [
        { name: "a", index: 2, exit: 1 },
        { name: "b", index: 4, exit: 1 },
        { name: "c", index: 4, exit: 0 },
        { name: "d", index: 5, exit: 1 },
      ],
    )
    expect(failed?.line).toBe(
      "Failed indexes known from the remaining pods: 2, 5",
    )
  })

  it("does not treat indexes missing from the rows as gone when the list is cut off", () => {
    const { rows } = attemptsOf(
      job({ completionMode: "Indexed" }, { completedIndexes: "0-9" }),
      [],
      true,
    )
    expect(rows).toEqual([])
  })

  it("stops rows of a large range at the limit and returns the remaining count", () => {
    const { rows, dropped } = attemptsOf(
      job({ completionMode: "Indexed" }, { completedIndexes: "0-99999" }),
      [],
    )
    expect(rows).toHaveLength(1_000)
    expect(dropped).toBe(99_000)
  })
})

const template = (name: string, preferred?: string) => ({
  metadata: preferred
    ? { annotations: { "kubectl.kubernetes.io/default-container": preferred } }
    : {},
  spec: { containers: [{ name }] },
})
const jobSet = {
  apiVersion: "jobset.x-k8s.io/v1alpha2",
  kind: "JobSet",
  metadata: { uid: "s1", name: "train" },
  spec: {
    replicatedJobs: [
      {
        name: "leader",
        template: { spec: { template: template("lead", "lead") } },
      },
      { name: "workers", template: { spec: { template: template("work") } } },
    ],
  },
  status: { restarts: 2 },
}
const pytorch = {
  apiVersion: "kubeflow.org/v1",
  kind: "PyTorchJob",
  metadata: { uid: "j1", name: "bert" },
  spec: {
    pytorchReplicaSpecs: {
      Worker: { replicas: 2, template: template("pytorch") },
      Master: { replicas: 1, template: template("pytorch") },
    },
  },
}

describe("JobSet and PyTorchJob", () => {
  it("selects Pods by membership labels and shows the template containers per role", () => {
    expect(podSelectorOf(jobSet)).toBe("jobset.sigs.k8s.io/jobset-name=train")
    expect(logContainers(jobSet)).toEqual(["lead", "work"])
    expect(defaultContainerOf(jobSet)).toBe("lead")
    expect(podSelectorOf(pytorch)).toBe("training.kubeflow.org/job-name=bert")
    expect(logContainers(pytorch)).toEqual(["pytorch"])
  })

  it("does not handle kinds of another API with the same name", () => {
    const volcano = { apiVersion: "batch.volcano.sh/v1alpha1", kind: "Job" }
    expect(batchKindOf(volcano)).toBeNull()
    expect(
      customBatchOf({ ...jobSet, apiVersion: "example.com/v1" }),
    ).toBeNull()
  })

  it("shows role and number in the index column for a JobSet, and distinguishes previous-run Pods from Pods of another JobSet", () => {
    const label = (uid: string) => ({
      "jobset.sigs.k8s.io/jobset-uid": uid,
      "jobset.sigs.k8s.io/replicatedjob-name": "workers",
      "jobset.sigs.k8s.io/job-index": "0",
      "jobset.sigs.k8s.io/replicatedjob-replicas": "3",
    })
    const { rows, summary, notes } = attemptsOf(jobSet, [
      { name: "mine", labels: label("s1"), owner: "child" },
      { name: "old", labels: label("s0"), owner: "child0" },
    ])
    expect(rows.map(({ key, place }) => [key, place])).toEqual([
      ["mine", "workers 0 / 3"],
    ])
    expect(summary).toEqual(["Restarted 2 times"])
    expect(notes).toContain(
      "Pods from before the 2 restarts are gone. The earliest failure may be missing.",
    )
  })

  it("tells apart multiple Pods of a JobSet child Job by index, ordered by role and number", () => {
    const pod = (name: string, role: string, job: string, index: number) => ({
      name,
      index,
      owner: `${role}-${job}`,
      labels: {
        "jobset.sigs.k8s.io/jobset-uid": "s1",
        "jobset.sigs.k8s.io/replicatedjob-name": role,
        "jobset.sigs.k8s.io/job-index": job,
        "jobset.sigs.k8s.io/replicatedjob-replicas": "11",
      },
    })
    const { rows } = attemptsOf(jobSet, [
      pod("d", "workers", "10", 0),
      pod("c", "workers", "2", 1),
      pod("b", "workers", "2", 0),
      pod("a", "driver", "0", 5),
    ])
    expect(rows.map(({ place }) => place)).toEqual([
      "driver 0 / 11, index 5",
      "workers 2 / 11, index 0",
      "workers 2 / 11, index 1",
      "workers 10 / 11, index 0",
    ])
  })

  it("shows role and number for a PyTorchJob, and writes that the comparison is incomplete when set to delete after finishing", () => {
    const labels = {
      "training.kubeflow.org/replica-type": "worker",
      "training.kubeflow.org/replica-index": "1",
    }
    expect(attemptsOf(pytorch, [{ name: "w", labels }]).rows[0].place).toBe(
      "Worker 1",
    )
    const ended = {
      ...pytorch,
      spec: { ...pytorch.spec, runPolicy: { cleanPodPolicy: "All" } },
      status: done("Failed"),
    }
    expect(attemptsOf(ended, []).notes.join(" ")).toContain(
      "cleanPodPolicy All removes pods",
    )
    expect(
      attemptsOf({ ...pytorch, status: done("Failed") }, [{ name: "w" }]).notes,
    ).toEqual([
      "At least 2 pods are gone. The earliest failure may be missing.",
    ])
  })
})
