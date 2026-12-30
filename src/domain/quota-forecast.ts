import type { Forecast, ForecastInput } from "@/domain/forecast"
import { list, record } from "@/domain/json"
import {
  gapText,
  limitViolations,
  withLimitDefaults,
} from "@/domain/limit-range"
import { plural } from "@/domain/plural"
import { planOf, replicaCount } from "@/domain/pod-impact"
import {
  countsClaims,
  isQuotaCounted,
  missingForQuota,
  podDemand,
  quotaAmount,
  quotaCounts,
  quotaCovers,
  quotaItems,
  quotaName,
} from "@/domain/resource-quota"
import {
  isObserved,
  rolloutCounts,
  rolloutKindOf,
  rolloutSettings,
} from "@/domain/rollout"
import { changesResources, templateSpecOf } from "@/domain/template-resources"

// Estimates whether the Pods after a save fit within the remainder of the namespace's ResourceQuota
// and the ranges of its LimitRange.

const forecast = (
  id: string,
  tone: Forecast["tone"],
  text: string,
  details: string[] = [],
): Forecast => ({ id: `quota:${id}`, group: "counts", tone, text, details })

export const quotaUnknown = (reason: string, name = ""): Forecast =>
  forecast(
    `unknown:${name}`,
    "note",
    `Can't estimate whether the pods fit the quota. ${reason}`,
  )

// Whether the change needs an estimate. Looks only at changes to requests and limits, and increases
// in replicas, of Deployments and StatefulSets. Reducing replicas alone can never make the quota
// run short, so nothing is read for it.
export function changesQuotaUse(change: ForecastInput): boolean {
  if (typeof change === "string") return false
  const kind = rolloutKindOf(change.before)
  const replicas = (object: unknown) =>
    replicaCount(record(record(object).spec)) ?? 0
  return (
    (kind === "Deployment" || kind === "StatefulSet") &&
    (changesResources(change) ||
      replicas(change.after) > replicas(change.before))
  )
}

const fewest = (needs: readonly { perPod: number; left: number }[]) =>
  Math.min(
    ...needs
      .filter(({ perPod }) => perPod > 0)
      .map(({ perPod, left }) => Math.floor(Math.max(0, left) / perPod)),
  )

export function quotaForecasts(
  change: ForecastInput,
  {
    quotas,
    ranges,
  }: { quotas: readonly unknown[]; ranges: readonly unknown[] },
): Forecast[] {
  if (typeof change === "string" || !changesQuotaUse(change)) return []
  const kind = rolloutKindOf(change.before) as "Deployment" | "StatefulSet"
  const spec = record(record(change.after).spec)
  const resized = changesResources(change)
  const before = withLimitDefaults(templateSpecOf(change.before), ranges)
  const after = withLimitDefaults(templateSpecOf(change.after), ranges)
  const violations = resized ? limitViolations(after, ranges) : []
  const rejected = (reasons: string[], name = "") =>
    forecast(
      `rejected:${name}`,
      "warning",
      "New pods will be rejected",
      reasons,
    )
  if (violations.length > 0) return [rejected(violations)]
  if (quotas.length === 0) return []

  const to = replicaCount(spec)
  if (to === null)
    return [quotaUnknown("spec.replicas must be a whole number, 0 or more.")]
  const { created: from, desired, old } = rolloutCounts(change.before)
  if (!isObserved(change.before) || old > 0)
    return [
      quotaUnknown(
        "The last update has not finished, so pods of two versions are running.",
      ),
    ]
  const { paused, onDelete, partition } = rolloutSettings(change.after)
  const waits = !resized
    ? ""
    : paused
      ? "the Deployment is paused"
      : onDelete
        ? "the update strategy is OnDelete"
        : partition > 0
          ? "the update strategy has a partition"
          : ""
  // The replica count changes immediately but the size changes only on replacement, so the total
  // cannot be fixed to one value.
  if (waits && to !== desired)
    return [
      quotaUnknown(
        `Replicas and requests change at different times, because ${waits}.`,
      ),
    ]
  const pod = { spec: after.spec }
  const demand = podDemand(pod)
  const oldDemand = podDemand({ spec: before.spec })
  const plan = planOf(kind, spec, from, to)
  const surge =
    resized && !waits && to > 0 && plan?.type === "RollingUpdate"
      ? Math.max(0, to + plan.surge - from)
      : 0

  return quotas.flatMap((quota): Forecast[] => {
    const name = quotaName(quota)
    const covers = quotaCovers(quota, pod, false)
    if (covers === false) return []
    if (covers === null)
      return [
        quotaUnknown(
          `Quota ${name} counts pods by scope, and the pod template does not decide whether it applies.`,
          name,
        ),
      ]
    if (!isQuotaCounted(quota))
      return [
        quotaUnknown(`Usage of quota ${name} is not calculated yet.`, name),
      ]
    const missing = missingForQuota(quota, pod)
    if (missing.length > 0) return to > 0 ? [rejected(missing, name)] : []
    const gap = gapText(
      [...after.gaps, ...before.gaps].filter(({ side, resource }) =>
        quotaCounts(quota, side, resource),
      ),
    )
    if (gap) return [quotaUnknown(gap, name)]
    // If the quota does not count the current Pods, the replaced ones are also new usage.
    const counted = quotaCovers(quota, { spec: before.spec }, false) === true
    const needs = quotaItems(quota)
      .map(({ item, left }) => ({
        item,
        left,
        perPod: demand(item),
        // The amount freed by deleting one old Pod.
        freed: counted ? oldDemand(item) : 0,
        need: to * demand(item) - (counted ? from * oldDemand(item) : 0),
      }))
      .filter(({ perPod, need }) => perPod > 0 || need !== 0)
    // If the limit is already exceeded, new Pods are rejected even for a reducing change, as long
    // as the total after saving exceeds the limit.
    const short =
      resized || to > from
        ? needs.filter(({ perPod, need, left }) => perPod > 0 && need > left)
        : []
    const details = [
      ...[...short, ...needs.filter((entry) => !short.includes(entry))]
        .filter((entry) => entry.need !== 0 || short.includes(entry))
        .map(({ item, need, left }) =>
          need <= 0 && need > left
            ? `${item}: already over the limit by ${quotaAmount(item, -left)}, and still over by ${quotaAmount(item, need - left)} after this change`
            : `${item}: ${need > 0 ? `needs ${quotaAmount(item, need)} more` : `frees ${quotaAmount(item, -need)}`}, ${quotaAmount(item, Math.max(0, left))} left now`,
        ),
      ...(waits ? [`Applies when the pods are replaced: ${waits}.`] : []),
      ...(to > from &&
      list(spec.volumeClaimTemplates).length > 0 &&
      countsClaims(quota)
        ? ["The volume claims of new pods are not included."]
        : []),
      "Based on the pod template and the current usage. Admission webhooks and other workloads can change the result.",
    ]
    const later = waits ? " once the pods are replaced" : ""
    const result = short.length
      ? forecast(
          `fit:${name}`,
          "warning",
          `Not enough quota in ${name} for ${plural(to, "pod")}${later}`,
          details,
        )
      : forecast(`fit:${name}`, "note", `Fits quota ${name}${later}`, details)
    const room = fewest(needs)
    // While there is no room for the surge Pods, nothing progresses until old Pods are deleted.
    // With settings that do not allow deletion, it does not progress at all.
    if (short.length > 0) return [result]
    // Not a single new Pod fits even after deleting as many old Pods as may be stopped. When the
    // limit is already exceeded, this happens even with settings that allow deletion.
    const removed = (plan?.unavailable ?? 0) + Math.max(0, from - to)
    const stuck =
      resized &&
      !waits &&
      to > 0 &&
      plan?.type === "RollingUpdate" &&
      needs.some(
        ({ perPod, left, freed }) =>
          perPod > 0 && perPod > left + removed * freed,
      )
    if (!stuck && (surge === 0 || room >= surge)) return [result]
    return [
      result,
      forecast(
        `surge:${name}`,
        stuck ? "warning" : "effect",
        stuck
          ? removed === 0
            ? `The rollout may not start: quota ${name} has no room for an extra pod`
            : `The rollout may stop: quota ${name} has no room for a new pod even after ${plural(removed, "old pod")} ${removed === 1 ? "is" : "are"} removed`
          : `The rollout may pause until old pods are removed: quota ${name} has room for ${plural(room, "extra pod")} at first`,
        plan?.reasons ?? [],
      ),
    ]
  })
}
