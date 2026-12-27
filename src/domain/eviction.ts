// Predicts whether a Pod can be evicted, and reads the reason for a rejection. The API server
// decides whether to allow it; this only mirrors the same rules to show them in advance (Kubernetes
// pkg/registry/core/pod/storage/eviction.go).
import {
  DISRUPTION_BUDGET_FIELDS,
  disruptionsAllowedOf,
  selectingLabels,
} from "@/domain/applied"
import type { ChangeOutcome } from "@/domain/change"
import { list, record, text } from "@/domain/json"
import { plural } from "@/domain/plural"
import { holdsResources } from "@/domain/pod-requests"
import { type Listed, listedNote } from "@/domain/read-note"
import { labelsOf } from "@/domain/service-ports"

// PodDisruptionBudget fields needed for the eviction decision. They are read from all namespaces,
// so namespace is needed too.
export const EVICTION_BUDGET_FIELDS: readonly string[] = [
  ...DISRUPTION_BUDGET_FIELDS,
  "metadata/namespace",
  "status/currentHealthy",
  "status/desiredHealthy",
]

// Fields needed on the Pod side.
export const EVICTION_POD_FIELDS: readonly string[] = [
  "metadata/name",
  "metadata/namespace",
  "metadata/uid",
  "metadata/labels",
  "metadata/deletionTimestamp",
  "status/phase",
  "status/conditions/type",
  "status/conditions/status",
]

export interface BudgetState {
  namespace: string
  name: string
  // How many more may be disrupted. Null if not counted yet.
  allowed: number | null
}

export type EvictionCheck =
  // budget is the PodDisruptionBudget whose allowed count drops by 1 with this Pod's eviction.
  | { state: "open"; budget: BudgetState | null; note: string }
  // Not allowed now. It may be allowed after waiting.
  | { state: "blocked"; budget: BudgetState; reason: string }
  // Two or more PodDisruptionBudgets match. Waiting does not make it allowed.
  | { state: "refused"; names: string[]; reason: string }
  | { state: "unknown"; reason: string }

const isReady = (pod: unknown) =>
  list(record(record(pod).status).conditions)
    .map(record)
    .some(({ type, status }) => type === "Ready" && status === "True")

export const isDeleting = (pod: unknown) =>
  text(record(record(pod).metadata).deletionTimestamp) !== ""

// Pods that are deleted without checking PodDisruptionBudgets.
const isExempt = (pod: unknown) =>
  isDeleting(pod) ||
  !holdsResources(pod) ||
  record(record(pod).status).phase === "Pending"

// "PodDisruptionBudget web allows 0 disruptions now (needs 2 healthy pods, has 2)"
export function budgetText(budget: unknown): string {
  const name = text(record(record(budget).metadata).name)
  const allowed = disruptionsAllowedOf(budget)
  const { currentHealthy, desiredHealthy } = record(record(budget).status)
  if (allowed === null)
    return `PodDisruptionBudget ${name} has not reported how many disruptions it allows yet`
  const counts =
    typeof currentHealthy === "number" && typeof desiredHealthy === "number"
      ? ` (needs ${plural(desiredHealthy, "healthy pod")}, has ${currentHealthy})`
      : ""
  return `PodDisruptionBudget ${name} allows ${plural(allowed, "disruption")} now${counts}`
}

export function evictionCheck(pod: unknown, budgets: Listed): EvictionCheck {
  // Pods that are not counted can be deleted however many PodDisruptionBudgets match, even if
  // unreadable.
  if (isExempt(pod)) return { state: "open", budget: null, note: "" }
  const { metadata } = record(pod)
  const namespace = text(record(metadata).namespace)
  const matched = selectingLabels(labelsOf(record(metadata).labels), {
    services: null,
    policies: null,
    budgets: budgets.items,
  })
    .map(({ name, object }) => ({
      name,
      object,
      namespace: text(record(record(object).metadata).namespace),
    }))
    .filter((entry) => entry.namespace === "" || entry.namespace === namespace)
  if (matched.some((entry) => entry.namespace === ""))
    return {
      state: "unknown",
      reason:
        "The namespace of a PodDisruptionBudget that selects this pod could not be read",
    }
  if (matched.length > 1) {
    const names = matched.map(({ name }) => name)
    return {
      state: "refused",
      names,
      reason: `${names.length} PodDisruptionBudgets cover this pod (${names.join(", ")}), so the API server refuses to evict it`,
    }
  }
  // Even with a cut-off list, if one matching budget does not allow it, it can be said to be
  // disallowed. It cannot be said to be allowed.
  const missing = listedNote("PodDisruptionBudgets", budgets)
  const [found] = matched
  if (!found)
    return budgets.items === null || missing
      ? { state: "unknown", reason: missing || "PodDisruptionBudgets not read" }
      : { state: "open", budget: null, note: "" }
  const { object } = found
  const budget: BudgetState = {
    namespace,
    name: found.name,
    allowed: disruptionsAllowedOf(object),
  }
  const verdict = singleCheck(pod, object, budget)
  return missing && verdict.state === "open"
    ? { state: "unknown", reason: missing }
    : verdict
}

function singleCheck(
  pod: unknown,
  object: unknown,
  budget: BudgetState,
): EvictionCheck {
  if (!isReady(pod)) {
    const { spec, status } = record(object)
    const { currentHealthy, desiredHealthy } = record(status)
    if (record(spec).unhealthyPodEvictionPolicy === "AlwaysAllow")
      return {
        state: "open",
        budget: null,
        note: `Not ready, and PodDisruptionBudget ${budget.name} always allows that`,
      }
    if (
      typeof currentHealthy !== "number" ||
      typeof desiredHealthy !== "number"
    )
      return {
        state: "unknown",
        reason: `The number of healthy pods of PodDisruptionBudget ${budget.name} could not be read`,
      }
    if (currentHealthy >= desiredHealthy && desiredHealthy > 0)
      return {
        state: "open",
        budget: null,
        note: `Not ready, and PodDisruptionBudget ${budget.name} has enough healthy pods without it`,
      }
  }
  const reason = budgetText(object)
  return budget.allowed !== null && budget.allowed > 0
    ? { state: "open", budget, note: reason }
    : { state: "blocked", budget, reason }
}

// The sentence the API server returns with a 500 when two or more PodDisruptionBudgets match.
const MULTIPLE_BUDGETS = "more than one PodDisruptionBudget"

type Rejected = Extract<ChangeOutcome, { kind: "rejected" }>

const isBudgetCause = ({ reason }: Rejected["causes"][number]) =>
  reason === "DisruptionBudget"

// The eviction result. Adds the sentence of the rejecting PodDisruptionBudget to the reason. A 500
// normally leaves it unknown whether it was done, but the 500 with this sentence alone deleted
// nothing.
export function evictionOutcome(outcome: ChangeOutcome): ChangeOutcome {
  if (outcome.kind !== "rejected") return outcome
  const why = outcome.causes.filter(isBudgetCause).map(({ message }) => message)
  return {
    ...outcome,
    error: [outcome.error, ...why].join(" "),
    ...(outcome.code === 500 &&
      outcome.error.includes(MULTIPLE_BUDGETS) && { unchanged: true }),
  }
}

// Whether a PodDisruptionBudget rejected it, as distinct from a 429 that limits the request rate.
export const isBudgetRefusal = (outcome: ChangeOutcome): boolean =>
  outcome.kind === "rejected" &&
  outcome.code === 429 &&
  outcome.causes.some(isBudgetCause)
