import type { MapRowMarks } from "@/adapter/in/components/map/map-result"
import type { KnownFailures } from "@/adapter/in/hooks/useClusterNotices"
import type { WorkloadNode } from "@/domain/cluster-map"

export type KnownMarks = Pick<KnownFailures, "ids" | "mark" | "unmark">

export const KNOWN_MARK = "known"

// Adds known failure marks to the row marks
export function withKnownMarks(
  marks: MapRowMarks | undefined,
  known: readonly WorkloadNode[],
): MapRowMarks | undefined {
  if (known.length === 0) return marks
  const all = new Map(marks)
  for (const { key } of known)
    all.set(key, [
      ...(all.get(key) ?? []),
      { id: KNOWN_MARK, text: "known", title: "Marked as a known failure" },
    ])
  return all
}
