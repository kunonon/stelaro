import {
  type Selecting,
  type SelectorKind,
  selectingLabels,
} from "@/domain/applied"
import type { JsonPatchOperation, ObjectChange } from "@/domain/change"
import type { Forecast } from "@/domain/forecast"
import { list, record, text } from "@/domain/json"
import { matchesSelector, policyTypesOf } from "@/domain/network-policy"
import type { Controller } from "@/domain/owners"
import { type Listed, listedNote } from "@/domain/read-note"
import type { Check } from "@/domain/references"
import {
  podSelectorForecasts,
  type SelectorReads,
  selectorChanges,
} from "@/domain/selector-impact"
import { labelsOf, podPortsOf } from "@/domain/service-ports"

// Removes labels from a running Pod to take it out of Service routing and workload management.

export const ISOLATION_OWNER_FIELDS: readonly string[] = [
  "metadata/uid",
  "spec/selector",
]

export interface IsolationReads {
  services: Listed
  budgets: Listed
  policies: Listed
  pods: Listed
}

// The condition by which an owner selects Pods. opaque is a kind whose selection is unknown,
// unknown is one that could not be read.
export type IsolationOwner =
  | { state: "none" }
  | { state: "known"; name: string; selector: Record<string, unknown> }
  | { state: "opaque"; name: string }
  | { state: "unknown"; name: string; reason: string }

export function isolationOwner(
  owner: Controller | null,
  read: Check,
): IsolationOwner {
  if (!owner) return { state: "none" }
  const { group, kind, uid } = owner
  const name = `${kind} ${owner.name}`
  const isMap = group === "" && kind === "ReplicationController"
  if (
    !isMap &&
    !(
      group === "apps" &&
      ["ReplicaSet", "StatefulSet", "DaemonSet"].includes(kind)
    ) &&
    !(group === "batch" && kind === "Job")
  )
    return { state: "opaque", name }
  if (read.state === "unknown")
    return { state: "unknown", name, reason: read.reason }
  // Does not say something unverified is already gone.
  if (read.state === "unchecked" || read.state === "checking")
    return { state: "unknown", name, reason: "it has not been read" }
  // An owner that is already gone does not manage this Pod.
  if (
    read.state === "missing" ||
    record(record(read.object).metadata).uid !== uid
  )
    return { state: "none" }
  const { selector } = record(record(read.object).spec)
  return {
    state: "known",
    name,
    selector: isMap ? { matchLabels: record(selector) } : record(selector),
  }
}

export type IsolationChoice = "traffic" | "owner"

// blocked is why it cannot be chosen. If it can, the label keys to remove.
export type IsolationPlan = { blocked: string } | { remove: string[] }

// ponytail: brute-forces the subsets of candidate keys (1,024 with 10). Selectors beyond that are
// refused.
const MAX_KEYS = 10

// Keys the selector requires to be present.
const keysOf = (selector: unknown): string[] => [
  ...Object.keys(labelsOf(record(selector).matchLabels)),
  ...list(record(selector).matchExpressions).flatMap((value) => {
    const { key, operator } = record(value)
    return operator === "In" || operator === "Exists" ? [text(key)] : []
  }),
]

const without = (labels: Record<string, string>, keys: readonly string[]) =>
  Object.fromEntries(
    Object.entries(labels).filter(([key]) => !keys.includes(key)),
  )

const count = (entries: readonly Selecting[], kind: SelectorKind) =>
  entries.filter((entry) => entry.kind === kind).length

const sentence = (reason: string) =>
  /[.!?]$/.test(reason) ? reason : `${reason}.`

// The labels removed by the two ways of isolating. traffic removes only from the Service, owner
// also removes from workload management. Among the sets that meet the goal, picks the one with the
// fewest newly matching targets, then NetworkPolicies that stop applying, then PodDisruptionBudgets
// that stop applying, then labels removed.
export function isolationPlans(
  labels: Record<string, string>,
  owner: IsolationOwner,
  reads: IsolationReads,
): Record<IsolationChoice, IsolationPlan> {
  const both = (blocked: string) => ({
    traffic: { blocked },
    owner: { blocked },
  })
  // A Service that was not listed may still select the Pod thought to be isolated.
  const gap = listedNote("Services", reads.services)
  if (reads.services.items === null || gap) return both(sentence(gap))
  const items: SelectorReads = {
    services: reads.services.items,
    budgets: reads.budgets.items,
    policies: reads.policies.items,
  }
  const services = selectingLabels(labels, items).filter(
    ({ kind }) => kind === "Service",
  )
  const serviceKeys = (service: Selecting) =>
    Object.keys(labelsOf(record(record(service.object).spec).selector))
  const ownerKeys = owner.state === "known" ? keysOf(owner.selector) : []
  const candidates = [
    ...new Set([...services.flatMap(serviceKeys), ...ownerKeys]),
  ].filter((key) => key in labels)
  if (candidates.length > MAX_KEYS)
    return both(
      `The selectors use more than ${MAX_KEYS} labels of this pod. Edit the labels in YAML instead.`,
    )

  const best = (leavesOwner: boolean): string[] | null => {
    let found: { remove: string[]; cost: number[] } | null = null
    for (let bits = 1; bits < 2 ** candidates.length; bits++) {
      const remove = candidates.filter((_, at) => bits & (1 << at))
      const after = without(labels, remove)
      const { leaves, joins } = selectorChanges(labels, after, items)
      if (count(leaves, "Service") < services.length) continue
      if (
        owner.state === "known" &&
        matchesSelector(owner.selector, after) === leavesOwner
      )
        continue
      const cost = [
        joins.length,
        count(leaves, "NetworkPolicy"),
        count(leaves, "PodDisruptionBudget"),
        remove.length,
      ]
      const at = cost.findIndex((value, at) => value !== found?.cost[at])
      if (!found || (at >= 0 && cost[at] < found.cost[at]))
        found = { remove, cost }
    }
    return found && (found as { remove: string[] }).remove
  }

  const plan = (choice: IsolationChoice): IsolationPlan => {
    if (choice === "traffic" && services.length === 0)
      return { blocked: "No Service selects this pod." }
    if (owner.state === "unknown")
      return {
        blocked: sentence(`Could not check ${owner.name}: ${owner.reason}`),
      }
    if (choice === "owner" && owner.state === "none")
      return { blocked: "No controller manages this pod." }
    if (choice === "owner" && owner.state === "opaque")
      return { blocked: `How ${owner.name} selects its pods is not known.` }
    const remove = best(choice === "owner")
    if (remove) return { remove }
    if (choice === "traffic" && owner.state === "known") {
      // If some Service selects only by labels the owner also uses, they cannot be separated.
      const shared = services.find((service) =>
        serviceKeys(service).every((key) => ownerKeys.includes(key)),
      )
      return {
        blocked: shared
          ? `Service ${shared.name} selects only by ${serviceKeys(shared).join(", ")}, which ${owner.name} also uses.`
          : `No set of labels leaves the Services and stays with ${owner.name}.`,
      }
    }
    return { blocked: "Removing labels does not take this pod out." }
  }
  return { traffic: plan("traffic"), owner: plan("owner") }
}

const WHEN = "Takes effect as soon as the labels are removed."

const policyTypes = (entries: readonly Selecting[]) =>
  new Set(
    entries
      .filter(({ kind }) => kind === "NetworkPolicy")
      .flatMap(({ object }) => policyTypesOf(record(object).spec)),
  )

// What changes on removal. When traffic restrictions go away, and when that cannot be confirmed, it
// is a warning and comes first.
export function isolationEffects(
  pod: unknown,
  remove: readonly string[],
  reads: IsolationReads,
): Forecast[] {
  const before = labelsOf(record(record(pod).metadata).labels)
  const after = without(before, remove)
  const items: SelectorReads = {
    services: reads.services.items,
    budgets: reads.budgets.items,
    policies: reads.policies.items,
  }
  const { leaves, joins, stays } = selectorChanges(before, after, items)
  const kept = policyTypes([...stays, ...joins])
  const lost = [...policyTypes(leaves)].filter((type) => !kept.has(type))
  const warning = (id: string, text: string): Forecast => ({
    id,
    group: "traffic",
    tone: "warning",
    text,
    details: [],
  })
  const policyGap = listedNote("NetworkPolicies", reads.policies)
  const gaps = [
    listedNote("PodDisruptionBudgets", reads.budgets),
    listedNote("other Pods", reads.pods),
  ].filter((gap) => gap !== "")
  const ports = podPortsOf(pod)
  return [
    ...(lost.length > 0
      ? [
          warning(
            "policy-lost",
            `No NetworkPolicy restricts the ${lost.map((type) => type.toLowerCase()).join(" and ")} traffic of this pod after that`,
          ),
        ]
      : []),
    ...(policyGap
      ? [
          warning(
            "policy-unknown",
            `The restrictions on the traffic of this pod may be lifted. ${policyGap}`,
          ),
        ]
      : []),
    ...podSelectorForecasts(
      { ...record(pod), apiVersion: "v1", kind: "Pod" },
      {
        type: "pods",
        before: { labels: before, ports },
        after: { labels: after, ports },
        labels: true,
      },
      items,
      { items: reads.pods.items, gap: listedNote("Pods", reads.pods) },
      policyGap === "" && gaps.length === 0,
      WHEN,
    )
      .filter(({ id }) => id !== "selector:none")
      .map((item) => ({
        ...item,
        // The forecast refers to the workload's Pods together, but only one is changed here.
        text: item.text
          .replace(/^Selector impact: /, "")
          .replace("these pods do not", "this pod does not")
          .replace("these pods", "this pod"),
      })),
    ...gaps.map(
      (text): Forecast => ({
        id: text,
        group: "traffic",
        tone: "note",
        text,
        details: [],
      }),
    ),
  ]
}

// What happens after removal. The part that does not change even when checked.
export function isolationNotes(
  choice: IsolationChoice,
  owner: Controller | null,
  name: string,
): string[] {
  const who = owner && `${owner.kind} ${owner.name}`
  return [
    ...(who && choice === "owner"
      ? [
          owner.group === "apps" && owner.kind === "StatefulSet"
            ? `${who} can't create another ${name} until this pod is deleted.`
            : `${who} may start another pod in its place.`,
          "This pod keeps running until you delete it.",
          // A Pod without an owner is adopted by a controller whose selector matches the remaining
          // labels.
          "Another controller whose selector matches the remaining labels can take this pod over. That was not checked.",
        ]
      : []),
    ...(who && choice === "traffic" && owner.group === "apps"
      ? [`${who} still counts this pod, so it does not start another one.`]
      : []),
    "Connections that are already open may stay open.",
  ]
}

const pointer = (key: string) =>
  `/metadata/labels/${key.replace(/~/g, "~0").replace(/\//g, "~1")}`

// Removes only while the value is still as shown. Rewriting it to another value could make it match
// another selector, so it is deleted.
export const isolationChange = (
  labels: Record<string, string>,
  remove: readonly string[],
): ObjectChange => ({
  patch: {
    type: "json",
    body: remove.map(
      (key): JsonPatchOperation => ({ op: "remove", path: pointer(key) }),
    ),
  },
  expect: remove.map((key) => ({ pointer: pointer(key), value: labels[key] })),
})

export const labelText = (
  labels: Record<string, string>,
  keys: readonly string[],
) => keys.map((key) => `${key}=${labels[key]}`)
