import type { Autoscaler } from "@/domain/autoscaler"
import { record, text } from "@/domain/json"
import { plural } from "@/domain/plural"
import { holdsResources } from "@/domain/pod-requests"
import {
  isQuotaCounted,
  missingForQuota,
  podDemand,
  quotaAmount,
  quotaCovers,
  quotaItems,
  quotaName,
} from "@/domain/resource-quota"

// The number of Pods needed for the HPA to scale to maxReplicas, and the number the ResourceQuota
// remainder allows.

export interface RoomLine {
  quota: string
  item: string
  left: string
  perPod: string
  room: number
  // The item that runs out first.
  first: boolean
}

export interface RoomToGrow {
  text: string
  lines: RoomLine[]
  notes: string[]
}

export const TARGET_POD_FIELDS: readonly string[] = [
  "spec/containers/name",
  "spec/containers/resources",
  "spec/initContainers/name",
  "spec/initContainers/resources",
  "spec/initContainers/restartPolicy",
  "spec/resources",
  "spec/overhead",
  "spec/priorityClassName",
  "spec/activeDeadlineSeconds",
  "spec/affinity/podAffinity",
  "spec/affinity/podAntiAffinity",
  "metadata/deletionTimestamp",
  "status/phase",
]

// How many more replicas until maxReplicas.
export function podsToMax({
  current,
  max,
}: Pick<Autoscaler, "current" | "max">): string {
  if (max === null || current === null)
    return "The current number of replicas is not reported yet."
  const more = max - current
  return more > 0
    ? `${more} more ${more === 1 ? "pod" : "pods"} to reach maxReplicas (${max}).`
    : `Already at maxReplicas (${max}).`
}

// quotas and pods are what could be read. Neither says it is enough; only the count that can be
// created is written.
export function roomToGrow(
  pods: readonly unknown[],
  quotas: readonly unknown[],
): RoomToGrow {
  const say = (text: string): RoomToGrow => ({ text, lines: [], notes: [] })
  if (quotas.length === 0)
    return say("There is no ResourceQuota in this namespace to compare with.")
  // The sizes of finished and terminating Pods are not used.
  const running = pods.filter(
    (pod) =>
      holdsResources(pod) &&
      text(record(record(pod).metadata).deletionTimestamp) === "",
  )
  if (running.length === 0)
    return say(
      "Can't tell how many pods fit the quota: the target has no pods to take the size from.",
    )
  const notes: string[] = []
  const lines: RoomLine[] = []
  let mixed = false
  // There is a quota whose applicability or usage is unknown, or one that requires a value the Pod
  // lacks.
  let unsure = false
  for (const quota of quotas) {
    const name = quotaName(quota)
    const covers = running.map((pod) => quotaCovers(quota, pod, true))
    if (covers.every((answer) => answer === false)) continue
    if (covers.includes(null)) {
      unsure = true
      notes.push(`Can't tell if quota ${name} applies to these pods.`)
      continue
    }
    if (!isQuotaCounted(quota)) {
      unsure = true
      notes.push(`Usage of quota ${name} is not calculated yet.`)
      continue
    }
    const counted = running.filter((_, at) => covers[at])
    const missing = new Set(
      counted.flatMap((pod) => missingForQuota(quota, pod)),
    )
    // Items with missing required values do not appear in the table below. Do not claim it can be
    // created from the other items' counts alone.
    if (missing.size > 0) unsure = true
    for (const reason of missing)
      notes.push(`${reason}. New pods may be rejected.`)
    const demands = counted.map(podDemand)
    for (const { item, left } of quotaItems(quota)) {
      const sizes = demands.map((demand) => demand(item))
      const perPod = Math.max(...sizes)
      if (perPod === 0) continue
      mixed ||= sizes.some((size) => size !== perPod)
      lines.push({
        quota: name,
        item,
        left: quotaAmount(item, Math.max(0, left)),
        perPod: quotaAmount(item, perPod),
        room: Math.floor(Math.max(0, left) / perPod),
        first: false,
      })
    }
  }
  if (mixed)
    notes.push(
      "The running pods have different sizes. The largest value of each item is used.",
    )
  if (lines.length === 0)
    return {
      text: unsure
        ? "Can't tell how many pods fit the quota."
        : "No ResourceQuota in this namespace counts these pods.",
      lines,
      notes,
    }
  const least = Math.min(...lines.map(({ room }) => room))
  return {
    text: `Quota has room for ${least === 0 ? "no more pods" : `${unsure ? "at most " : ""}${plural(least, "more pod")}`}.`,
    lines: lines
      .map((line) => ({ ...line, first: line.room === least }))
      .sort((a, b) => a.room - b.room),
    notes,
  }
}
