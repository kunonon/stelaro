// The expected order in which the kubelet evicts Pods when a Node runs short of memory.
import { record, text } from "@/domain/json"
import {
  formatAmount,
  holdsResources,
  scheduledRequests,
} from "@/domain/pod-requests"

// The kubelet does not evict Pods with a priority at or above this (such as
// system-cluster-critical).
const CRITICAL_PRIORITY = 2_000_000_000

const isExempt = (pod: unknown): boolean => {
  const annotations = record(record(record(pod).metadata).annotations)
  const source = text(annotations["kubernetes.io/config.source"])
  return (
    text(annotations["kubernetes.io/config.mirror"]) !== "" ||
    (source !== "" && source !== "api") ||
    priorityOf(pod) >= CRITICAL_PRIORITY
  )
}

const priorityOf = (pod: unknown): number =>
  Number(record(record(pod).spec).priority ?? 0)

export interface EvictionPlace<T> {
  pod: T
  // The excess amount, or a sentence on why it was placed there.
  note: string
}

// Ordered by whether requests are exceeded, then lower priority, then larger excess. Pods with
// unknown usage come after those, and Pods that are not evicted and finished Pods go last.
export function evictionOrder<T>(
  pods: readonly T[],
  objectOf: (pod: T) => unknown,
  // Memory usage (bytes). Null if unknown.
  usageOf: (pod: T) => number | null,
): EvictionPlace<T>[] {
  return pods
    .map((pod) => {
      const object = objectOf(pod)
      const usage = usageOf(pod)
      const place = { pod, priority: priorityOf(object), over: 0 }
      if (!holdsResources(object))
        return { ...place, rank: 4, note: "Finished" }
      if (isExempt(object))
        return { ...place, rank: 3, note: "Not evicted by the kubelet" }
      if (usage === null) return { ...place, rank: 2, note: "Usage unknown" }
      const over = usage - (scheduledRequests(object).get("memory") ?? 0)
      return over > 0
        ? {
            ...place,
            rank: 0,
            over,
            note: `Over request by ${formatAmount("memory", over)}`,
          }
        : { ...place, rank: 1, over, note: "Within request" }
    })
    .sort(
      (a, b) => a.rank - b.rank || a.priority - b.priority || b.over - a.over,
    )
    .map(({ pod, note }) => ({ pod, note }))
}
