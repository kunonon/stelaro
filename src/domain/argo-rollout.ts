// The steps and current position of an Argo Rollouts Rollout, why it is stopped, the stable and
// canary Pod counts, and AnalysisRun results.
// It is read-only and has no promote or abort actions. What cannot be decided from status is
// written as undecidable.
// The way of reading follows rollout/canary.go, rollout/pause.go and utils/rollout/rolloututil.go
// of argo-rollouts v1.8.3.
import type { Health } from "@/domain/cluster-map"
import { isRecord, list, record, text } from "@/domain/json"
import { controllerOf, isControlledBy } from "@/domain/owners"
import { apiGroupOf } from "@/domain/resource"
import type { Stage, StageState } from "@/domain/stages"
import type { WorkloadPods } from "@/domain/workload-pods"

export const ARGO_ROLLOUTS_GROUP = "argoproj.io"
const POD_HASH = "rollouts-pod-template-hash"

export const isArgoRollout = (object: unknown): boolean => {
  const { apiVersion, kind } = record(object)
  return (
    kind === "Rollout" && apiGroupOf(text(apiVersion)) === ARGO_ROLLOUTS_GROUP
  )
}

const metadataOf = (object: unknown) => record(record(object).metadata)
const specOf = (object: unknown) => record(record(object).spec)
const statusOf = (object: unknown) => record(record(object).status)
const count = (value: unknown) => (typeof value === "number" ? value : 0)

// The pause length (seconds). Like the controller, read as a number, a number-only string
// (seconds), or Go notation (1h30m). null if unreadable.
export function pauseSeconds(duration: unknown): number | null {
  if (typeof duration === "number") return duration
  const typed = text(duration)
  if (/^[+-]?\d+$/.test(typed)) return Number(typed)
  if (!/^(\d+(\.\d+)?(ns|us|µs|ms|s|m|h))+$/.test(typed)) return null
  const UNITS: Record<string, number> = {
    ns: 1e-9,
    us: 1e-6,
    µs: 1e-6,
    ms: 1e-3,
    s: 1,
    m: 60,
    h: 3600,
  }
  return [...typed.matchAll(/(\d+(?:\.\d+)?)([a-zµ]+)/g)].reduce(
    (sum, [, value, unit]) => sum + Number(value) * UNITS[unit],
    0,
  )
}

export interface RolloutState {
  tone: Health
  text: string
  // The end time of a timed pause (UNIX milliseconds). null otherwise.
  until: number | null
  detail: string
}

export interface RolloutVersion {
  hash: string
  // Stable, Canary, Active, Preview, New
  role: string
  // The name of the ReplicaSet that owns the Pods. Empty if there are no Pods.
  replicaSet: string
  // The number of Pods. null if it cannot be counted.
  pods: number | null
  ready: number | null
}

export interface ArgoRollout {
  strategy: "canary" | "blueGreen" | null
  state: RolloutState
  stages: Stage[]
  // The id of the current step. null if undecidable or all done.
  current: string | null
  // The traffic weight reported by the controller. Empty if not reported.
  traffic: string
  versions: RolloutVersion[]
  notes: string[]
}

const OBSERVED = /^\d+$/

// Whether the controller has read the current generation. A non-numeric value (a revision hash of
// old versions) is treated as read, like the controller.
const isObserved = (object: unknown): boolean => {
  const observed = text(statusOf(object).observedGeneration)
  return (
    !OBSERVED.test(observed) ||
    Number(observed) >= count(metadataOf(object).generation)
  )
}

const state = (
  tone: Health,
  text: string,
  {
    until = null,
    detail = "",
  }: { until?: number | null; detail?: string } = {},
): RolloutState => ({ tone, text, until, detail })

// A timed pause. duration is the configured value, startTime the time it stopped.
function timedPause(duration: unknown, startTime: unknown): RolloutState {
  const seconds = pauseSeconds(duration)
  const start = Date.parse(text(startTime))
  return seconds === null || seconds < 0 || Number.isNaN(start)
    ? state("progressing", "Paused for a set time. Can't tell when it ends.")
    : state("progressing", "Paused for a set time", {
        until: start + seconds * 1000,
      })
}

const FOR_PERSON = "Paused until someone promotes it"

function pausedState(
  condition: Record<string, unknown>,
  strategy: Record<string, unknown>,
  step: Record<string, unknown> | null,
): RolloutState {
  const reason = text(condition.reason)
  if (reason === "CanaryPauseStep" && isRecord(step?.pause)) {
    const { duration } = step.pause
    return duration === undefined || duration === null
      ? state("idle", FOR_PERSON)
      : timedPause(duration, condition.startTime)
  }
  if (reason === "BlueGreenPause") {
    const { autoPromotionEnabled, autoPromotionSeconds } = record(
      strategy.blueGreen,
    )
    if (autoPromotionEnabled === false) return state("idle", FOR_PERSON)
    if (count(autoPromotionSeconds) > 0)
      return timedPause(autoPromotionSeconds, condition.startTime)
  }
  if (reason === "InconclusiveAnalysisRun")
    return state("idle", `${FOR_PERSON}: an analysis run was inconclusive`)
  if (reason === "InconclusiveExperiment")
    return state("idle", `${FOR_PERSON}: an experiment was inconclusive`)
  return state(
    "idle",
    `Paused${reason && ` (${reason})`}. Can't tell whether it continues by itself.`,
  )
}

// The first that applies, from the top.
function stateOf(
  object: unknown,
  step: Record<string, unknown> | null,
): RolloutState {
  const spec = specOf(object)
  const status = statusOf(object)
  const detail = text(status.message)
  if (!isObserved(object))
    return state(
      "progressing",
      "Waiting for the controller to observe the latest change",
    )
  const invalid = list(status.conditions)
    .map(record)
    .find(({ type, status }) => type === "InvalidSpec" && status !== "False")
  if (invalid)
    return state("failing", "The spec is not valid", {
      detail: text(invalid.message),
    })
  if (status.abort === true) return state("failing", "Aborted", { detail })
  if (spec.paused === true)
    return state("idle", "Paused by hand (spec.paused is true)")
  // Conditions can be alongside each other (when the analysis did not settle in the middle of a
  // timed step).
  // If even one waits for a person or is undecidable, do not say it advances with time.
  const pauses = list(status.pauseConditions)
    .filter(isRecord)
    .map((condition) => pausedState(condition, record(spec.strategy), step))
  const pause =
    pauses.find(({ text }) => text.startsWith(FOR_PERSON)) ??
    pauses.find(({ tone }) => tone === "idle") ??
    pauses[0]
  if (pause) return pause
  // Just resumed. Only the pause condition disappears first.
  if (status.controllerPause === true)
    return state(
      "progressing",
      "Resumed. Waiting for the controller to continue",
    )
  switch (status.phase) {
    case "Healthy":
      return state("ok", "Up to date")
    case "Progressing":
      return state("progressing", "Updating", { detail })
    case "Degraded":
      return state("failing", "Degraded", { detail })
    default:
      return state("idle", "Can't tell the state from the status", { detail })
  }
}

// Shows a number or string value as written.
const shown = (value: unknown) =>
  typeof value === "number" ? String(value) : text(value)
const lengthText = (duration: unknown) =>
  /^\d+$/.test(shown(duration)) ? `${shown(duration)}s` : shown(duration)

const names = (entries: unknown, key: string) =>
  list(entries)
    .map((entry) => text(record(entry)[key]))
    .filter((name) => name !== "")
    .join(", ")

function stepTitle(step: Record<string, unknown>): string {
  if (step.setWeight !== undefined)
    return `Set weight ${shown(step.setWeight)}%`
  if (step.pause !== undefined) {
    const { duration } = record(step.pause)
    return duration === undefined || duration === null
      ? "Pause until promoted"
      : `Pause ${lengthText(duration)}`
  }
  if (step.analysis !== undefined) {
    const templates = names(record(step.analysis).templates, "templateName")
    return templates ? `Analysis ${templates}` : "Analysis"
  }
  if (step.experiment !== undefined) return "Experiment"
  if (step.setCanaryScale !== undefined) {
    const { weight, replicas, matchTrafficWeight } = record(step.setCanaryScale)
    return weight !== undefined
      ? `Set canary scale ${shown(weight)}%`
      : matchTrafficWeight === true
        ? "Set canary scale to match the traffic weight"
        : `Set canary scale to ${shown(replicas)} pods`
  }
  if (step.setHeaderRoute !== undefined)
    return `Set header route ${text(record(step.setHeaderRoute).name)}`
  if (step.setMirrorRoute !== undefined)
    return `Set mirror route ${text(record(step.setMirrorRoute).name)}`
  if (step.plugin !== undefined)
    return `Plugin ${text(record(step.plugin).name)}`
  return "Unknown step"
}

// The status of a running AnalysisRun as written in status.
const analysisText = (value: unknown): string => {
  const { name, status, message } = record(value)
  return name
    ? `AnalysisRun ${text(name)}: ${text(status) || "Pending"}${message ? `. ${text(message)}` : ""}`
    : ""
}

function trafficOf(status: Record<string, unknown>): string {
  const { weights } = record(status.canary)
  if (!isRecord(weights)) return ""
  const part = (name: string, value: unknown) =>
    `${name} ${count(record(value).weight)}%`
  return [
    part("canary", weights.canary),
    part("stable", weights.stable),
    ...list(weights.additional).map((entry) =>
      part(text(record(entry).serviceName) || "other", entry),
    ),
  ]
    .join(", ")
    .concat(weights.verified === false ? " (not verified yet)" : "")
}

function versionsOf(
  object: unknown,
  strategy: ArgoRollout["strategy"],
  pods: WorkloadPods | null,
): { versions: RolloutVersion[]; others: number } {
  const { stableRS, currentPodHash, blueGreen } = statusOf(object)
  const { activeSelector, previewSelector } = record(blueGreen)
  const stable = text(stableRS)
  const current = text(currentPodHash)
  const live = (pods?.pods ?? []).filter(
    ({ finished, terminating }) => !finished && !terminating,
  )
  const hashOf = (pod: unknown) =>
    text(record(metadataOf(pod).labels)[POD_HASH])
  const hashes = [...new Set([stable, current])].filter((hash) => hash !== "")
  return {
    versions: hashes.map((hash) => {
      const own = live.filter(({ row }) => hashOf(row.object) === hash)
      const roles =
        strategy === "blueGreen"
          ? [
              ...(hash === stable ? ["Stable"] : ["New"]),
              ...(hash === text(activeSelector) ? ["active"] : []),
              ...(hash === text(previewSelector) &&
              hash !== text(activeSelector)
                ? ["preview"]
                : []),
            ]
          : [
              hash === stable
                ? "Stable"
                : strategy === "canary"
                  ? "Canary"
                  : "New",
            ]
      return {
        hash,
        role: roles.join(", "),
        replicaSet:
          own
            .map(({ row }) => controllerOf(row.object))
            .find((owner) => owner?.kind === "ReplicaSet")?.name ?? "",
        pods: pods && !pods.truncated ? own.length : null,
        ready:
          pods && !pods.truncated
            ? own.filter(({ health }) => health === "ok").length
            : null,
      }
    }),
    others: live.filter(({ row }) => !hashes.includes(hashOf(row.object)))
      .length,
  }
}

// null if not an Argo Rollouts Rollout. pods are the Pods matching the selector. null if not read.
export function argoRolloutOf(
  object: unknown,
  pods: WorkloadPods | null,
): ArgoRollout | null {
  if (!isArgoRollout(object)) return null
  const spec = specOf(object)
  const status = statusOf(object)
  const strategies = record(spec.strategy)
  const strategy = isRecord(strategies.canary)
    ? "canary"
    : isRecord(strategies.blueGreen)
      ? "blueGreen"
      : null
  const steps = list(record(strategies.canary).steps).map(record)
  const observed = isObserved(object)
  const aborted = status.abort === true
  // Aborting resets the index to 0, so do not show step 0 as the current position.
  const index =
    observed && !aborted && typeof status.currentStepIndex === "number"
      ? status.currentStepIndex
      : null
  const now = stateOf(object, index === null ? null : (steps[index] ?? null))
  const canary = record(status.canary)
  const stateAt = (at: number): StageState =>
    index === null
      ? "unknown"
      : at < index
        ? "done"
        : at > index
          ? "unreached"
          : now.tone === "failing"
            ? "failed"
            : "waiting"
  const stages = steps.map(
    (step, at): Stage => ({
      id: String(at),
      title: `${at + 1}. ${stepTitle(step)}`,
      state: stateAt(at),
      text:
        at === index ? analysisText(canary.currentStepAnalysisRunStatus) : "",
      notes: [],
      items: [],
    }),
  )
  const traffic = trafficOf(status)
  const { versions, others } = versionsOf(object, strategy, pods)
  const blueGreen = record(status.blueGreen)
  return {
    strategy,
    state: now,
    stages,
    current: index !== null && index < steps.length ? String(index) : null,
    traffic,
    versions,
    notes: [
      ...(aborted && steps.length > 0
        ? ["The step where it was aborted is not recorded."]
        : observed && !aborted && index === null && steps.length > 0
          ? ["The current step is not in the status."]
          : []),
      ...(strategy === "canary" && steps.length === 0
        ? ["This canary has no steps."]
        : []),
      ...(!traffic && steps.some(({ setWeight }) => setWeight !== undefined)
        ? [
            "No traffic weight is reported. The weights below are what the steps ask for.",
          ]
        : []),
      ...[
        canary.currentBackgroundAnalysisRunStatus,
        blueGreen.prePromotionAnalysisRunStatus,
        blueGreen.postPromotionAnalysisRunStatus,
      ]
        .map(analysisText)
        .filter((note) => note !== ""),
      ...(isRecord(spec.workloadRef)
        ? [
            "This Rollout takes its pod template from workloadRef, so its pods are not counted here.",
          ]
        : pods?.truncated
          ? ["There are too many pods to count."]
          : others > 0
            ? [
                `${others === 1 ? "1 more pod is" : `${others} more pods are`} on neither of these revisions.`,
              ]
            : []),
    ],
  }
}

export const ANALYSIS_RUN_FIELDS: readonly string[] = [
  "metadata/name",
  "metadata/namespace",
  "metadata/uid",
  "metadata/creationTimestamp",
  "metadata/labels/rollout-type",
  "metadata/labels/step-index",
  "metadata/ownerReferences",
  "status/phase",
  "status/message",
  "status/startedAt",
  ...[
    "name",
    "phase",
    "message",
    "successful",
    "failed",
    "inconclusive",
    "error",
    "dryRun",
  ].map((field) => `status/metricResults/${field}`),
]

export interface AnalysisRunRow {
  name: string
  uid: string
  // Which step it belongs to. "Step 2", "Background". Empty if unknown.
  source: string
  phase: string
  message: string
  // The start time (API string). Empty if absent.
  startedAt: string
  // One line per thing measured.
  metrics: string[]
}

const SOURCES: Record<string, string> = {
  Background: "Background",
  PrePromotion: "Before promotion",
  PostPromotion: "After promotion",
}

const metricText = (value: unknown): string => {
  const metric = record(value)
  const counts = (["successful", "failed", "inconclusive", "error"] as const)
    .filter((key) => count(metric[key]) > 0)
    .map(
      (key) =>
        `${count(metric[key])} ${key === "error" ? (metric.error === 1 ? "error" : "errors") : key}`,
    )
  return `${text(metric.name)}${metric.dryRun === true ? " (dry run)" : ""}: ${[
    text(metric.phase) || "Pending",
    ...counts,
  ].join(", ")}${metric.message ? `. ${text(metric.message)}` : ""}`
}

// AnalysisRuns created by this Rollout, newest first.
export function analysisRunsOf(
  object: unknown,
  items: readonly unknown[],
): AnalysisRunRow[] {
  const uid = text(metadataOf(object).uid)
  return items
    .filter((run) => isControlledBy(run, uid))
    .sort((a, b) =>
      text(metadataOf(b).creationTimestamp).localeCompare(
        text(metadataOf(a).creationTimestamp),
      ),
    )
    .map((run) => {
      const { name, uid, labels } = metadataOf(run)
      const { phase, message, startedAt, metricResults } = statusOf(run)
      const type = text(record(labels)["rollout-type"])
      const step = text(record(labels)["step-index"])
      return {
        name: text(name),
        uid: text(uid),
        source:
          type === "Step" && OBSERVED.test(step)
            ? `Step ${Number(step) + 1}`
            : (SOURCES[type] ?? type),
        phase: text(phase) || "Pending",
        message: text(message),
        startedAt: text(startedAt),
        metrics: list(metricResults).map(metricText),
      }
    })
}
