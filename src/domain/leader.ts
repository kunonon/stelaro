// The current leader Pod of a controller that elects a leader with a Lease.
import { record, text } from "@/domain/json"
import { plural } from "@/domain/plural"
import type { ResourceTable } from "@/domain/resource"

// Fields read from the Lease list.
export const LEADER_LEASE_FIELDS: readonly string[] = [
  "spec/holderIdentity",
  "spec/renewTime",
  "spec/leaseTransitions",
]

export interface Leader {
  pod: string
  // Name of the Lease.
  lease: string
  // Number of times the leader changed. Null if not written.
  transitions: number | null
  renewTime: string
}

// Leases held by the Pods under it. Ties only those whose holderIdentity is the Pod name or starts
// with "name_" (a client-go convention, followed by a UUID). _ cannot be used in Pod names, so
// web-1 never matches web-10.
export function leadersOf(
  leases: ResourceTable,
  pods: ReadonlySet<string>,
): Leader[] {
  return leases.rows.flatMap((row) => {
    const spec = record(record(row.object).spec)
    const pod = text(spec.holderIdentity).split("_")[0]
    if (!pods.has(pod)) return []
    const { leaseTransitions } = spec
    return [
      {
        pod,
        lease: row.name,
        transitions:
          typeof leaseTransitions === "number" ? leaseTransitions : null,
        renewTime: text(spec.renewTime),
      },
    ]
  })
}

// One line in Details. before is the renewTime of the same Lease read earlier after an interval
// (null if read only once). Whether it is still held is shown by whether renewTime advanced between
// two reads, not by comparing with the local clock (a skewed clock would mislead).
export function leaderLine(leader: Leader, before: string | null): string {
  return [
    `${leader.pod} (Lease ${leader.lease})`,
    ...(leader.transitions === null
      ? []
      : [plural(leader.transitions, "leader change")]),
    ...(before === null
      ? []
      : [
          before === leader.renewTime
            ? "no renewal seen between two reads"
            : "renewing",
        ]),
  ].join(", ")
}
