// Judges whether each row of status.conditions is normal or abnormal. Only kinds and types whose
// meaning is known are judged,
// and unknown ones are unknown (counted as neither abnormal nor normal).
import { plural } from "@/domain/plural"

export type ConditionState = "normal" | "abnormal" | "unknown"

export interface Condition {
  type: string
  status: string
  reason: string
}

// good means True is normal and False is abnormal; bad is the reverse.
// done means True is normal, but False is "not yet" or "on purpose", so it cannot be called
// abnormal.
// limit means False is normal, but True cannot be called abnormal either.
type Meaning = "good" | "bad" | "done" | "limit"

const MEANINGS: Record<Meaning, Record<string, ConditionState>> = {
  good: { True: "normal", False: "abnormal" },
  bad: { True: "abnormal", False: "normal" },
  done: { True: "normal", False: "unknown" },
  limit: { True: "unknown", False: "normal" },
}

// Conditions of the Gateway API Gateway, ListenerSet, their listeners, and Route parents.
const GATEWAY_CONDITIONS: Record<string, Meaning> = {
  Accepted: "good",
  Programmed: "good",
  ResolvedRefs: "good",
  PartiallyInvalid: "bad",
  Conflicted: "bad",
  OverlappingTLSConfig: "limit",
}

// The meaning of types per kind. The key is "group/kind". Ready=True is normal for every kind.
const TYPES: Record<string, Record<string, Meaning>> = {
  "/Pod": {
    PodScheduled: "good",
    Initialized: "good",
    ContainersReady: "good",
    // Becomes False on a finished Pod.
    PodReadyToStartContainers: "done",
    DisruptionTarget: "bad",
  },
  "/Node": {
    MemoryPressure: "bad",
    DiskPressure: "bad",
    PIDPressure: "bad",
    NetworkUnavailable: "bad",
  },
  "/Namespace": {
    NamespaceDeletionDiscoveryFailure: "bad",
    NamespaceDeletionGroupVersionParsingFailure: "bad",
    NamespaceDeletionContentFailure: "bad",
    // Indicates that something remains during deletion.
    NamespaceContentRemaining: "bad",
    NamespaceFinalizersRemaining: "bad",
  },
  "apps/Deployment": {
    Available: "good",
    Progressing: "good",
    ReplicaFailure: "bad",
  },
  "apps/ReplicaSet": { ReplicaFailure: "bad" },
  "batch/Job": {
    Complete: "done",
    SuccessCriteriaMet: "done",
    Failed: "bad",
    FailureTarget: "bad",
    Suspended: "limit",
  },
  "autoscaling/HorizontalPodAutoscaler": {
    AbleToScale: "good",
    ScalingActive: "good",
    ScalingLimited: "limit",
  },
  "policy/PodDisruptionBudget": { DisruptionAllowed: "done" },
  "apiextensions.k8s.io/CustomResourceDefinition": {
    Established: "good",
    NamesAccepted: "good",
    NonStructuralSchema: "bad",
    Terminating: "limit",
  },
  "apiregistration.k8s.io/APIService": { Available: "good" },
  "gateway.networking.k8s.io/GatewayClass": { Accepted: "good" },
  "gateway.networking.k8s.io/Gateway": GATEWAY_CONDITIONS,
  "gateway.networking.k8s.io/ListenerSet": GATEWAY_CONDITIONS,
  "argoproj.io/ApplicationSet": {
    ErrorOccurred: "bad",
    ParametersGenerated: "done",
    ResourcesUpToDate: "done",
  },
  "argoproj.io/Rollout": {
    Available: "good",
    Progressing: "good",
    ReplicaFailure: "bad",
    InvalidSpec: "bad",
    Paused: "limit",
    Healthy: "done",
    Completed: "done",
  },
}

export function conditionState(
  group: string,
  kind: string,
  { type, status, reason }: Condition,
): ConditionState {
  const key = `${group}/${kind}`
  // Argo CD Application Conditions have no status and are listed only when there is a problem. They
  // are told apart by the end of type.
  if (key === "argoproj.io/Application")
    return /(Error|Warning)$/.test(type) ? "abnormal" : "unknown"
  // A finished Pod has Ready and ContainersReady as False. This is not a failure.
  if (key === "/Pod" && reason === "PodCompleted") return "normal"
  // HPA stops autoscaling when the target has 0 replicas. This is a deliberate stop, not a failure.
  if (type === "ScalingActive" && reason === "ScalingDisabled") return "unknown"
  // A Node whose kubelet reports have stopped has all Conditions as Unknown.
  if (key === "/Node" && type === "Ready" && status === "Unknown")
    return "abnormal"
  const meaning =
    type === "Ready"
      ? "good"
      : Object.entries(TYPES[key] ?? {}).find(([name]) => name === type)?.[1]
  return (meaning && MEANINGS[meaning][status]) || "unknown"
}

export interface ConditionSummary {
  // The summary shown next to the heading.
  text: string
  // Whether there are abnormal rows.
  abnormal: boolean
}

export function summarizeConditions(
  group: string,
  kind: string,
  conditions: readonly Condition[],
): ConditionSummary {
  const states = conditions.map((entry) => conditionState(group, kind, entry))
  const abnormal = states.filter((state) => state === "abnormal").length
  const count = plural(states.length, "condition")
  if (abnormal > 0)
    return { text: `${abnormal} of ${count} not normal`, abnormal: true }
  const allNormal = states.every((state) => state === "normal")
  return {
    text: !allNormal
      ? count
      : states.length === 1
        ? `${count}, normal`
        : `${count}, all normal`,
    abnormal: false,
  }
}
