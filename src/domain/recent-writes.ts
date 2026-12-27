// The most recently written resources in a namespace. Built from managedFields times, so deletions
// and intermediate changes do not appear.
import { type FieldManager, fieldManagersOf } from "@/domain/managed-fields"
import { isSecretKind } from "@/domain/manifest"
import {
  kindKey,
  type ResourceKind,
  type ResourceTable,
  searchableKinds,
} from "@/domain/resource"

export const RECENT_FIELDS = ["metadata/managedFields"]

// Kinds that controllers keep writing, burying human changes.
const NOISY = [
  "coordination.k8s.io/Lease",
  "discovery.k8s.io/EndpointSlice",
  "/Endpoints",
]

// Kinds to read. Secrets are read separately only when clicked, so they are not included here.
export const recentKinds = (kinds: readonly ResourceKind[]): ResourceKind[] =>
  searchableKinds(kinds).filter(
    (kind) =>
      kind.namespaced &&
      !isSecretKind(kind) &&
      !NOISY.includes(`${kind.group}/${kind.kind}`),
  )

export interface RecentWrite {
  key: string
  kind: ResourceKind
  name: string
  // The API time.
  at: string
  time: number
  manager: string
  // The writer's record of the fields it owns. There are many, so the names (ownedFields) are built
  // when the row is opened.
  fields: FieldManager["fields"]
}

// Builds the last write per resource (excluding subresources) from the table of one kind. untimed
// is the number of resources that cannot be ordered because they have no write record.
export function writesOf(
  kind: ResourceKind,
  table: ResourceTable,
): { writes: RecentWrite[]; untimed: number } {
  const writes: RecentWrite[] = []
  let untimed = 0
  for (const row of table.rows) {
    const managers = fieldManagersOf(row.object)
    const last = managers.find(
      ({ subresource, time }) => subresource === "" && Date.parse(time),
    )
    if (last)
      writes.push({
        key: `${kindKey(kind)}/${row.name}`,
        kind,
        name: row.name,
        at: last.time,
        time: Date.parse(last.time),
        manager: last.manager,
        fields: last.fields,
      })
    // Resources with only subresource records are writes that were excluded, so they are not
    // counted.
    else if (managers.every(({ subresource }) => subresource === ""))
      untimed += 1
  }
  return { writes, untimed }
}

export const PERIODS = { hour: 3600, day: 86_400, week: 604_800, all: 0 }
export type Period = keyof typeof PERIODS

// The number of entries rendered in the list.
export const SHOWN_WRITES = 500

// Sorts the writes within the period, newest first.
export function recentWrites(
  writes: readonly RecentWrite[],
  period: Period,
  now: number,
): { rows: RecentWrite[]; total: number } {
  const since = PERIODS[period] ? now - PERIODS[period] * 1000 : 0
  const found = writes
    .filter(({ time }) => time >= since)
    .sort((a, b) => b.time - a.time)
  return { rows: found.slice(0, SHOWN_WRITES), total: found.length }
}
