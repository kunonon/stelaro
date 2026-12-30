import { createElement } from "react"
import { dayTime, localTime } from "@/adapter/in/components/date-time"
import type { ExtraColumn } from "@/adapter/in/components/extra-column"
import type { ClaimColumns } from "@/adapter/in/hooks/useClaimColumns"
import { type ClaimUse, unusedSince } from "@/domain/claim-users"
import type { ResourceRow } from "@/domain/resource"

// Number of Pods listed in the cell. The rest become a count, and hovering shows all of them.
const SHOWN_PODS = 2

// The Used by column of the PVC list. If Pods are not fully read, it does not claim there are none.
// It does not say whether the claim is unneeded.
export function claimColumns({
  now,
  usersOf,
  reading,
  isPartial,
}: ClaimColumns): ExtraColumn[] {
  const uses = new WeakMap<ResourceRow, ClaimUse>()
  const claimOf = (row: ResourceRow): ClaimUse | null => {
    if (!usersOf) return null
    const known = uses.get(row)
    if (known) return known
    const found = usersOf(row.namespace ?? "", row.name)
    uses.set(row, found)
    return found
  }
  const textOf = (
    row: ResourceRow,
    limit: number,
    time: (at: number) => string,
  ) => {
    const use = claimOf(row)
    if (!use) return reading ? "…" : "Unknown"
    const { pods, workloads } = use
    const since = unusedSince(row.object)
    const rest = pods.length - limit
    const used =
      pods.length > 0
        ? `${pods.slice(0, limit).join(", ")}${rest > 0 ? ` and ${rest} more` : ""}`
        : isPartial(row.namespace)
          ? "Unknown"
          : since === null
            ? "No Pods"
            : `No Pods, unused since ${time(since)}`
    return [used, ...workloads].join("; ")
  }
  const text = (row: ResourceRow) =>
    textOf(row, SHOWN_PODS, (at) => dayTime(at, now))
  return [
    {
      name: "Used by",
      cell: (row) =>
        createElement(
          "span",
          {
            title: textOf(row, Number.POSITIVE_INFINITY, (at) =>
              localTime(new Date(at).toISOString()),
            ),
          },
          text(row),
        ),
      text,
      // Claims with no Pod using them come first. Unknown ones go last.
      sortValue: (row) => {
        const use = claimOf(row)
        if (!use || (use.pods.length === 0 && isPartial(row.namespace)))
          return null
        return use.pods.length
      },
      reading: reading ? "Reading what uses the claims…" : undefined,
      width: 24,
    },
  ]
}
