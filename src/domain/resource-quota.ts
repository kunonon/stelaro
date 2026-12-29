import { isRecord, list, record, text, texts } from "@/domain/json"
import {
  amountsOf,
  formatAmount,
  scheduledLimits,
  scheduledRequests,
} from "@/domain/pod-requests"
import { ceilQuantity } from "@/domain/quantity"
import type { ResourceKind } from "@/domain/resource"

// The remainder of a ResourceQuota and how Pod usage is counted (the same rules as the API server's
// quota check).

export const RESOURCE_QUOTA_KIND: ResourceKind = {
  group: "",
  version: "v1",
  kind: "ResourceQuota",
  plural: "resourcequotas",
  namespaced: true,
  label: "ResourceQuotas",
}
// Fields passed to list rows and readObjects.
export const RESOURCE_QUOTA_FIELDS: readonly string[] = [
  "metadata/name",
  "spec/scopes",
  "spec/scopeSelector",
  "status/hard",
  "status/used",
]

// The share at which an item is full enough to report.
export const NEARLY_FULL = 0.9

export interface QuotaItem {
  // requests.cpu and the like.
  item: string
  // cpu in millicores, others in base units.
  used: number
  hard: number
  left: number
  // The share filled. Items with a limit of 0 and usage of 0 are intentionally forbidden, so they
  // have none.
  share: number | null
}

export const quotaName = (quota: unknown) =>
  text(record(record(quota).metadata).name)

// The resource an item counts. Both requests.cpu and cpu are a cpu quantity.
const resourceOf = (item: string) =>
  item.endsWith("/requests.storage")
    ? "storage"
    : item.replace(/^(requests|limits)\./, "")

export const quotaAmount = (item: string, amount: number) =>
  formatAmount(resourceOf(item), amount)

// Whether usage has not been calculated yet. A just-created quota has no status.
export const isQuotaCounted = (quota: unknown) =>
  isRecord(record(record(quota).status).hard)

// Sorts items by how full they are.
export function quotaItems(quota: unknown): QuotaItem[] {
  const status = record(record(quota).status)
  const used = record(status.used)
  const amount = (item: string, value: unknown) =>
    ceilQuantity(value, resourceOf(item) === "cpu" ? 1000 : 1)
  return Object.entries(record(status.hard))
    .flatMap(([item, value]): QuotaItem[] => {
      const hard = amount(item, value)
      if (hard === null) return []
      const now = amount(item, used[item]) ?? 0
      return [
        {
          item,
          used: now,
          hard,
          left: hard - now,
          share: hard === 0 && now === 0 ? null : now / hard,
        },
      ]
    })
    .sort(
      (a, b) =>
        (b.share ?? -1) - (a.share ?? -1) || a.item.localeCompare(b.item),
    )
}

// The percentage text. Truncates so it does not say 100% before the limit is reached. Multiplying
// share by 100 can come out 1% low due to rounding error.
export const shareOf = ({ share, used, hard }: QuotaItem) =>
  share === null
    ? "Not allowed (limit 0)"
    : Number.isFinite(share)
      ? `${Math.floor((used * 100) / hard)}%`
      : "over the limit of 0"

// "95% used (7.6 of 8)"
export const usedText = (item: QuotaItem) =>
  item.share === null
    ? shareOf(item)
    : !Number.isFinite(item.share)
      ? `${shareOf(item)} (${quotaAmount(item.item, item.used)} used)`
      : `${shareOf(item)} used (${quotaAmount(item.item, item.used)} of ${quotaAmount(item.item, item.hard)})`

interface Scope {
  name: string
  operator: string
  values: string[]
}

const scopesOf = (quota: unknown): Scope[] => {
  const spec = record(record(quota).spec)
  return [
    ...texts(spec.scopes).map((name) => ({
      name,
      operator: "Exists",
      values: [],
    })),
    ...list(record(spec.scopeSelector).matchExpressions).map((entry) => {
      const { scopeName, operator, values } = record(entry)
      return {
        name: text(scopeName),
        operator: text(operator),
        values: texts(values),
      }
    }),
  ]
}

// Text for the conditions that narrow what is counted. Empty if not narrowed.
export function quotaScopeText(quota: unknown): string {
  const scopes = scopesOf(quota).map(({ name, operator, values }) =>
    operator === "Exists"
      ? name
      : `${name} ${operator}${values.length > 0 ? ` (${values.join(", ")})` : ""}`,
  )
  return scopes.length > 0
    ? `Counts only what matches: ${scopes.join(" and ")}`
    : ""
}

const containersOf = (spec: Record<string, unknown>) => [
  ...list(spec.containers),
  ...list(spec.initContainers),
]

// Whether the QoS class is BestEffort. No cpu or memory requests or limits are written anywhere.
const isBestEffort = (spec: Record<string, unknown>) =>
  [spec, ...containersOf(spec)].every((part) => {
    const { requests, limits } = record(record(part).resources)
    return [amountsOf(requests), amountsOf(limits)].every(
      (amounts) => !amounts.get("cpu") && !amounts.get("memory"),
    )
  })

const reachesOtherNamespaces = (spec: Record<string, unknown>) =>
  ["podAffinity", "podAntiAffinity"].some((kind) => {
    const affinity = record(record(spec.affinity)[kind])
    return [
      ...list(affinity.requiredDuringSchedulingIgnoredDuringExecution),
      ...list(affinity.preferredDuringSchedulingIgnoredDuringExecution).map(
        (entry) => record(entry).podAffinityTerm,
      ),
    ].some((term) => {
      const { namespaces, namespaceSelector } = record(term)
      return texts(namespaces).length > 0 || isRecord(namespaceSelector)
    })
  })

// Whether the quota counts the Pod. null if undecidable. created says whether the Pod was created
// by the API server. A template without priorityClassName may still get a default PriorityClass at
// creation.
export function quotaCovers(
  quota: unknown,
  pod: unknown,
  created: boolean,
): boolean | null {
  const spec = record(record(pod).spec)
  const terminating = typeof spec.activeDeadlineSeconds === "number"
  const priority = text(spec.priorityClassName)
  const answers = scopesOf(quota).map(({ name, operator, values }) => {
    switch (name) {
      case "Terminating":
        return terminating
      case "NotTerminating":
        return !terminating
      case "BestEffort":
        return isBestEffort(spec)
      case "NotBestEffort":
        return !isBestEffort(spec)
      case "CrossNamespacePodAffinity":
        return reachesOtherNamespaces(spec)
      case "VolumeAttributesClass":
        return false
      case "PriorityClass":
        if (priority === "" && !created) return null
        if (operator === "Exists") return priority !== ""
        if (operator === "DoesNotExist") return priority === ""
        if (operator === "In") return values.includes(priority)
        return operator === "NotIn" ? !values.includes(priority) : null
      default:
        return null
    }
  })
  return answers.includes(false) ? false : answers.includes(null) ? null : true
}

// How much of the item one Pod uses. Items Pods do not use (such as the number of Services) are 0.
export function podDemand(pod: unknown): (item: string) => number {
  const requests = scheduledRequests(pod)
  const limits = scheduledLimits(pod)
  return (item) => {
    if (item === "pods" || item === "count/pods") return 1
    if (item.startsWith("limits.")) return limits.get(item.slice(7)) ?? 0
    return requests.get(item.replace(/^requests\./, "")) ?? 0
  }
}

// Whether the quota counts the requests or limits of that resource. cpu is the same as
// requests.cpu.
export const quotaCounts = (
  quota: unknown,
  side: "requests" | "limits",
  resource: string,
) =>
  quotaItems(quota).some(
    ({ item }) =>
      item === `${side}.${resource}` ||
      (side === "requests" && item === resource),
  )

// When a quota counts cpu or memory, every container (init containers too) needs a value, and Pods
// missing one are rejected. Text for the missing items. With Pod-level settings, containers cannot
// be checked one by one.
const REQUIRED = /^((requests|limits)\.)?(cpu|memory)$/
export function missingForQuota(quota: unknown, pod: unknown): string[] {
  const spec = record(record(pod).spec)
  if (isRecord(spec.resources)) return []
  return quotaItems(quota)
    .filter(({ item }) => REQUIRED.test(item))
    .flatMap(({ item }) => {
      const side = item.startsWith("limits.") ? "limits" : "requests"
      const names = containersOf(spec)
        .filter(
          (container) =>
            !amountsOf(record(record(container).resources)[side]).has(
              resourceOf(item),
            ),
        )
        .map((container) => text(record(container).name))
      return names.length > 0
        ? [
            `Quota ${quotaName(quota)} requires ${side}.${resourceOf(item)}, which is not set in container ${names.join(", ")}`,
          ]
        : []
    })
}

// Whether any item counts volume quota. More StatefulSet Pods mean more PVCs, but that is not
// estimated here.
export const countsClaims = (quota: unknown) =>
  quotaItems(quota).some(
    ({ item }) =>
      resourceOf(item) === "storage" || item.includes("persistentvolumeclaims"),
  )

// Notice of items close to full. The fullest one and the count of the rest. null if none.
export function quotaNotice(
  quotas: readonly unknown[],
): { name: string; text: string } | null {
  const full = quotas
    .flatMap((quota) =>
      quotaItems(quota).map((item) => ({ name: quotaName(quota), item })),
    )
    .filter(({ item }) => (item.share ?? 0) >= NEARLY_FULL)
    .sort((a, b) => (b.item.share ?? 0) - (a.item.share ?? 0))
  if (full.length === 0) return null
  const [{ name, item }] = full
  return {
    name,
    text: `Quota ${name}: ${item.item} is ${usedText(item)}${full.length > 1 ? `, and ${full.length - 1} more` : ""}`,
  }
}
