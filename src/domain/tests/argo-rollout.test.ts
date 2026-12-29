import { describe, expect, it } from "vitest"
import {
  analysisRunsOf,
  argoRolloutOf,
  pauseSeconds,
} from "@/domain/argo-rollout"
import type { WorkloadPods } from "@/domain/workload-pods"

const STEPS = [
  { setWeight: 20 },
  { pause: { duration: "10m" } },
  { setWeight: 50 },
  { pause: {} },
]
const START = "2026-12-23T12:00:00Z"
const rollout = (status: object = {}, spec: object = {}) => ({
  apiVersion: "argoproj.io/v1alpha1",
  kind: "Rollout",
  metadata: { name: "web", namespace: "shop", uid: "r1", generation: 4 },
  spec: { strategy: { canary: { steps: STEPS } }, ...spec },
  status: {
    observedGeneration: "4",
    stableRS: "aaa",
    currentPodHash: "bbb",
    ...status,
  },
})
const paused = (index: number, reason = "CanaryPauseStep") => ({
  phase: "Paused",
  controllerPause: true,
  currentStepIndex: index,
  pauseConditions: [{ reason, startTime: START }],
})
const of = (status?: object, spec?: object) => {
  const value = argoRolloutOf(rollout(status, spec), null)
  if (!value) throw new Error("not recognized as a Rollout")
  return value
}
const states = (value: ReturnType<typeof of>) =>
  value.stages.map(({ state }) => state)

describe("the reason it is stopped", () => {
  it("a timed pause has an end time, and an indefinite pause says it waits for a person", () => {
    const timed = of(paused(1))
    expect(timed.state).toMatchObject({
      text: "Paused for a set time",
      until: Date.parse(START) + 600_000,
    })
    expect(states(timed)).toEqual(["done", "waiting", "unreached", "unreached"])
    expect(timed.current).toBe("1")
    const manual = of(paused(3))
    expect(manual.state).toMatchObject({
      text: "Paused until someone promotes it",
      until: null,
    })
    expect(manual.stages.map(({ title }) => title)).toEqual([
      "1. Set weight 20%",
      "2. Pause 10m",
      "3. Set weight 50%",
      "4. Pause until promoted",
    ])
  })

  it("with several conditions, says it advances with time only when all of them do", () => {
    const both = (reason: string, index = 1) => ({
      ...paused(index),
      pauseConditions: [
        { reason: "CanaryPauseStep", startTime: START },
        { reason, startTime: START },
      ],
    })
    expect(of(both("InconclusiveAnalysisRun")).state).toMatchObject({
      tone: "idle",
      text: "Paused until someone promotes it: an analysis run was inconclusive",
      until: null,
    })
    expect(of(both("Other")).state.text).toBe(
      "Paused (Other). Can't tell whether it continues by itself.",
    )
    // A pause with no deadline waits for a person even if undecidable conditions are alongside.
    expect(of(both("Other", 3)).state.text).toBe(
      "Paused until someone promotes it",
    )
  })

  it("on abort, does not show the index reset to 0 as the current position", () => {
    const value = of({
      abort: true,
      phase: "Degraded",
      message: "RolloutAborted: metric failed",
      currentStepIndex: 0,
    })
    expect(value.state).toMatchObject({
      tone: "failing",
      text: "Aborted",
      detail: "RolloutAborted: metric failed",
    })
    expect(value.current).toBeNull()
    expect(states(value)).toEqual(["unknown", "unknown", "unknown", "unknown"])
    expect(value.notes).toContain(
      "The step where it was aborted is not recorded.",
    )
  })

  it.each<[string, object, object, string]>([
    [
      "a change not yet read",
      { ...paused(1), observedGeneration: "3" },
      {},
      "Waiting for the controller to observe the latest change",
    ],
    [
      "spec.paused",
      { phase: "Paused", currentStepIndex: 0 },
      { paused: true },
      "Paused by hand (spec.paused is true)",
    ],
    [
      "just resumed",
      { controllerPause: true, phase: "Paused", currentStepIndex: 1 },
      {},
      "Resumed. Waiting for the controller to continue",
    ],
    [
      "an unreadable length",
      paused(0),
      {
        strategy: { canary: { steps: [{ pause: { duration: "soon" } }] } },
      },
      "Paused for a set time. Can't tell when it ends.",
    ],
    [
      "a step that is not a pause",
      paused(0),
      {},
      "Paused (CanaryPauseStep). Can't tell whether it continues by itself.",
    ],
    [
      "an inconclusive AnalysisRun",
      paused(0, "InconclusiveAnalysisRun"),
      {},
      "Paused until someone promotes it: an analysis run was inconclusive",
    ],
    [
      "an unknown reason",
      paused(1, "Other"),
      {},
      "Paused (Other). Can't tell whether it continues by itself.",
    ],
    [
      "an invalid spec",
      { conditions: [{ type: "InvalidSpec", status: "True", message: "x" }] },
      {},
      "The spec is not valid",
    ],
    [
      "in progress",
      { phase: "Progressing", currentStepIndex: 0 },
      {},
      "Updating",
    ],
    ["finished", { phase: "Healthy", currentStepIndex: 4 }, {}, "Up to date"],
    ["an empty status", {}, {}, "Can't tell the state from the status"],
  ])("%s", (_, status, spec, text) => {
    expect(of(status, spec).state.text).toBe(text)
  })

  it("Blue/Green is split by whether it is set to promote automatically", () => {
    const blueGreen = (strategy: object) =>
      of(paused(0, "BlueGreenPause"), { strategy: { blueGreen: strategy } })
    expect(blueGreen({ autoPromotionEnabled: false }).state.text).toBe(
      "Paused until someone promotes it",
    )
    expect(blueGreen({ autoPromotionSeconds: 30 }).state.until).toBe(
      Date.parse(START) + 30_000,
    )
    expect(blueGreen({}).state.text).toContain("Can't tell")
    expect(blueGreen({}).stages).toEqual([])
  })
})

it("when steps are done there is no current step, and without an index it is not decided", () => {
  const done = of({ phase: "Healthy", currentStepIndex: 4 })
  expect(done.current).toBeNull()
  expect(new Set(states(done))).toEqual(new Set(["done"]))
  const missing = of({ phase: "Progressing" })
  expect(new Set(states(missing))).toEqual(new Set(["unknown"]))
  expect(missing.notes).toContain("The current step is not in the status.")
})

it("writes weight only when the controller reports it, else says it is the step's setting", () => {
  const note =
    "No traffic weight is reported. The weights below are what the steps ask for."
  const none = of(paused(1))
  expect(none.traffic).toBe("")
  expect(none.notes).toContain(note)
  const weighted = of({
    ...paused(1),
    canary: {
      weights: {
        canary: { weight: 20 },
        stable: { weight: 80 },
        verified: false,
      },
    },
  })
  expect(weighted.traffic).toBe("canary 20%, stable 80% (not verified yet)")
  expect(weighted.notes).not.toContain(note)
})

const pod = (hash: string, health = "ok", more: object = {}) => ({
  row: {
    object: {
      metadata: {
        labels: { "rollouts-pod-template-hash": hash },
        ownerReferences: [
          {
            apiVersion: "apps/v1",
            kind: "ReplicaSet",
            name: `web-${hash}`,
            uid: hash,
            controller: true,
          },
        ],
      },
    },
  },
  health,
  finished: false,
  terminating: false,
  ...more,
})
const podsOf = (pods: object[], truncated = false) =>
  ({ pods, others: 0, unknown: 0, truncated }) as unknown as WorkloadPods

it("counts stable and canary ReplicaSets and Pods by revision hash", () => {
  const pods = [
    pod("aaa"),
    pod("aaa", "failing"),
    pod("aaa", "ok", { terminating: true }),
    pod("bbb"),
    pod("ccc"),
  ]
  const value = argoRolloutOf(rollout(paused(1)), podsOf(pods))
  expect(value?.versions).toEqual([
    { hash: "aaa", role: "Stable", replicaSet: "web-aaa", pods: 2, ready: 1 },
    { hash: "bbb", role: "Canary", replicaSet: "web-bbb", pods: 1, ready: 1 },
  ])
  expect(value?.notes).toContain("1 more pod is on neither of these revisions.")
  // Do not count from a cut-off list or an unreadable list.
  for (const members of [podsOf(pods, true), null])
    expect(
      argoRolloutOf(rollout(), members)?.versions.map(({ pods }) => pods),
    ).toEqual([null, null])
  // After it finishes there is only one revision.
  expect(
    argoRolloutOf(rollout({ stableRS: "bbb" }), podsOf(pods))?.versions,
  ).toMatchObject([{ role: "Stable", hash: "bbb" }])
  const green = argoRolloutOf(
    rollout(
      { blueGreen: { activeSelector: "aaa", previewSelector: "bbb" } },
      { strategy: { blueGreen: {} } },
    ),
    podsOf(pods),
  )
  expect(green?.versions.map(({ role }) => role)).toEqual([
    "Stable, active",
    "New, preview",
  ])
})

it.each([
  [30, 30],
  ["30", 30],
  ["10m", 600],
  ["1h30m", 5400],
  ["1.5s", 1.5],
  ["soon", null],
  ["10 m", null],
])("reads pause length %s in seconds", (value, expected) => {
  expect(pauseSeconds(value)).toBe(expected)
})

it("lists only AnalysisRuns this Rollout created, newest first, with step and numbers", () => {
  const run = (
    name: string,
    created: string,
    more: object = {},
    uid = "r1",
  ) => ({
    metadata: {
      name,
      uid: name,
      creationTimestamp: created,
      labels: { "rollout-type": "Step", "step-index": "1" },
      ownerReferences: [
        {
          apiVersion: "argoproj.io/v1alpha1",
          kind: "Rollout",
          uid,
          controller: true,
        },
      ],
    },
    status: {
      phase: "Failed",
      message: "assessed Failed",
      metricResults: [
        { name: "success", phase: "Failed", successful: 3, failed: 2 },
        { name: "slow", phase: "Error", error: 1, dryRun: true },
      ],
    },
    ...more,
  })
  const rows = analysisRunsOf(rollout(), [
    run("old", "2026-12-22T00:00:00Z", { status: {} }),
    run("new", "2026-12-23T00:00:00Z"),
    run("other", "2026-12-23T00:00:00Z", {}, "r2"),
  ])
  expect(rows.map(({ name, phase }) => [name, phase])).toEqual([
    ["new", "Failed"],
    ["old", "Pending"],
  ])
  expect(rows[0]).toMatchObject({
    source: "Step 2",
    message: "assessed Failed",
    metrics: [
      "success: Failed, 3 successful, 2 failed",
      "slow (dry run): Error, 1 error",
    ],
  })
})

it("is null for a Rollout kind that does not belong to Argo Rollouts", () => {
  expect(argoRolloutOf({ ...rollout(), apiVersion: "x/v1" }, null)).toBeNull()
})
