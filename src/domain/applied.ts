import { type Autoscaler, autoscalersOf } from "@/domain/autoscaler"
import { isRecord, record, text } from "@/domain/json"
import { matchesSelector, policyTypesOf } from "@/domain/network-policy"
import { labelSelectorText } from "@/domain/overview"
import { plural } from "@/domain/plural"
import {
  NETWORK_POLICY_KIND,
  type RelatedRef,
  type ResourceKind,
  SERVICE_KIND,
} from "@/domain/resource"
import {
  labelsOf,
  selectorQuery,
  selectsLabels,
  servicePortsOf,
  servicePortsText,
} from "@/domain/service-ports"

// The settings in effect on a workload. Service, PodDisruptionBudget and NetworkPolicy are decided
// by the Pod template labels,
// and HorizontalPodAutoscaler by scaleTargetRef.

export const DISRUPTION_BUDGET = {
  group: "policy",
  kind: "PodDisruptionBudget",
}

export const APPLIED_SERVICE_FIELDS: readonly string[] = [
  "metadata/name",
  "spec/selector",
  "spec/type",
  "spec/ports",
]
export const DISRUPTION_BUDGET_FIELDS: readonly string[] = [
  "metadata/name",
  "metadata/generation",
  "spec",
  "status/disruptionsAllowed",
  "status/observedGeneration",
]
export const NETWORK_POLICY_FIELDS: readonly string[] = [
  "metadata/name",
  "spec/podSelector",
  "spec/policyTypes",
  "spec/egress",
]

export interface AppliedLine {
  key: string
  target: RelatedRef
  // The basis for the match.
  why: string
  // The gist of how it takes effect.
  effect: string
}

// The kinds that show the section. Only the 3 that users often write directly are open from the
// start.
const OPEN_KINDS = ["Deployment", "StatefulSet", "DaemonSet"]
export function appliedSectionOf({
  group,
  kind,
}: ResourceKind): { initiallyOpen: boolean } | null {
  if (group === "apps" && OPEN_KINDS.includes(kind))
    return { initiallyOpen: true }
  return (group === "apps" && kind === "ReplicaSet") ||
    (group === "batch" && kind === "Job") ||
    (group === "argoproj.io" && kind === "Rollout")
    ? { initiallyOpen: false }
    : null
}

// The template labels used for matching. null when there is no template (Argo Rollout using
// workloadRef);
// unlike having no labels, whether it matches cannot be decided.
export function templateLabelsOf(
  object: unknown,
): Record<string, string> | null {
  const { metadata } = record(record(record(object).spec).template)
  return isRecord(metadata) ? labelsOf(metadata.labels) : null
}

// The lists that could be read. An unread kind is null.
export interface AppliedReads {
  services: readonly unknown[] | null
  budgets: readonly unknown[] | null
  policies: readonly unknown[] | null
  autoscalers: readonly Autoscaler[] | null
}

const selectorWhy = (selector: unknown) => {
  const query = labelSelectorText(selector)
  return query
    ? `Selector ${query} matches the pod labels`
    : "Empty selector, which matches every pod in the namespace"
}

// How many more may be stopped. null if not counted yet. Right after a rewrite, the value counted
// with the previous settings remains.
export function disruptionsAllowedOf(budget: unknown): number | null {
  const { metadata, status } = record(budget)
  const { disruptionsAllowed, observedGeneration } = record(status)
  return typeof disruptionsAllowed === "number" &&
    Number(observedGeneration ?? 0) >= Number(record(metadata).generation ?? 0)
    ? disruptionsAllowed
    : null
}

function budgetEffect(object: unknown): string {
  const { minAvailable, maxUnavailable } = record(record(object).spec)
  const rule =
    minAvailable !== undefined
      ? ` (min available ${minAvailable})`
      : maxUnavailable !== undefined
        ? ` (max unavailable ${maxUnavailable})`
        : ""
  const allowed = disruptionsAllowedOf(object)
  return allowed === null
    ? `Allowed disruptions are not reported yet${rule}`
    : `Allows ${plural(allowed, "disruption")} now${rule}`
}

function policyEffect(object: unknown, hostNetwork: boolean): string {
  const types = policyTypesOf(record(object).spec).map((type) =>
    type.toLowerCase(),
  )
  // How it acts on Pods using the node network differs by CNI (same as the map).
  return `${types.length > 0 ? `Restricts ${types.join(" and ")}` : "Restricts nothing"}${hostNetwork ? ". May not apply to host network pods, depending on the network plugin" : ""}`
}

// Kinds that select Pods by labels.
export type SelectorKind = "Service" | "PodDisruptionBudget" | "NetworkPolicy"

// One thing that selects those labels.
export interface Selecting {
  kind: SelectorKind
  name: string
  // The basis for the match.
  why: string
  object: unknown
}

const nameOf = (entry: unknown) => text(record(record(entry).metadata).name)

// The Services, PodDisruptionBudgets and NetworkPolicies that select Pods with those labels. All
// are in the same namespace as the labeled Pods.
// The list of settings in effect and the forecast of what drops out when labels change use the same
// rules.
export function selectingLabels(
  labels: Record<string, string>,
  { services, budgets, policies }: Omit<AppliedReads, "autoscalers">,
): Selecting[] {
  // Selectors other than a Service's select all Pods if empty. A PDB with the selector omitted
  // selects no Pod.
  const matched = (
    kind: SelectorKind,
    entries: readonly unknown[] | null,
    selectorOf: (spec: Record<string, unknown>) => unknown,
  ) =>
    (entries ?? []).flatMap((object): Selecting[] => {
      const selector = selectorOf(record(record(object).spec))
      return isRecord(selector) && matchesSelector(selector, labels)
        ? [{ kind, name: nameOf(object), why: selectorWhy(selector), object }]
        : []
    })
  return [
    ...(services ?? []).flatMap((object): Selecting[] => {
      const { selector, type } = record(record(object).spec)
      const wanted = labelsOf(selector)
      // An ExternalName Service selects no Pods even if a selector remains.
      return type !== "ExternalName" && selectsLabels(wanted, labels)
        ? [
            {
              kind: "Service",
              name: nameOf(object),
              why: `Selector ${selectorQuery(wanted)} matches the pod labels`,
              object,
            },
          ]
        : []
    }),
    ...matched("PodDisruptionBudget", budgets, ({ selector }) => selector),
    ...matched(
      "NetworkPolicy",
      policies,
      ({ podSelector }) => podSelector ?? {},
    ),
  ]
}

function serviceEffect(object: unknown): string {
  const { type, ports } = record(record(object).spec)
  const shown = servicePortsText(servicePortsOf({ ports }))
  return [text(type) || "ClusterIP", ...(shown ? [`port ${shown}`] : [])].join(
    ", ",
  )
}

// Lists what applies to object in the order Service, HPA, PDB, NetworkPolicy.
export function appliedLines(
  object: unknown,
  { autoscalers, ...reads }: AppliedReads,
): AppliedLine[] {
  const labels = templateLabelsOf(object)
  const namespace = text(record(record(object).metadata).namespace)
  const template = record(record(record(object).spec).template)
  const hostNetwork = record(template.spec).hostNetwork === true
  const line = (
    { group, kind }: { group: string; kind: string },
    name: string,
    why: string,
    effect: string,
  ): AppliedLine => ({
    key: `${kind}/${name}`,
    target: { group, kind, namespace, name },
    why,
    effect,
  })
  const found = labels === null ? [] : selectingLabels(labels, reads)
  const linesOf = (
    kind: SelectorKind,
    target: { group: string; kind: string },
    effectOf: (object: unknown) => string,
  ) =>
    found
      .filter((entry) => entry.kind === kind)
      .map(({ name, why, object }) => line(target, name, why, effectOf(object)))
  return [
    ...linesOf("Service", SERVICE_KIND, serviceEffect),
    ...autoscalersOf(autoscalers ?? [], object).map(
      ({ name, min, max, current }) =>
        line(
          { group: "autoscaling", kind: "HorizontalPodAutoscaler" },
          name,
          "Its scaleTargetRef is this resource",
          `Keeps ${min} to ${max ?? "unknown"} replicas, now ${current ?? "unknown"}`,
        ),
    ),
    ...linesOf("PodDisruptionBudget", DISRUPTION_BUDGET, budgetEffect),
    ...linesOf("NetworkPolicy", NETWORK_POLICY_KIND, (policy) =>
      policyEffect(policy, hostNetwork),
    ),
  ]
}
