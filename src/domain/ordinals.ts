// Pods and PersistentVolumeClaims per StatefulSet number. The number range is decided from the
// start (ordinals.start) and replicas.
import { record, text } from "@/domain/json"
import { ordinalOf } from "@/domain/pod-removal"
import type { Listed } from "@/domain/read-note"
import { claimOrdinal, claimTemplatesOf } from "@/domain/references"
import { podCounts, rolloutKindOf } from "@/domain/rollout"
import { claimOf } from "@/domain/storage"
import type { WorkloadPod, WorkloadPods } from "@/domain/workload-pods"

export interface ReplicaClaim {
  name: string
  // The state shown in the heading (Bound, Pending, Terminating). Missing if absent, Not read if
  // the list is cut off.
  status: string
  // Current capacity. "1Gi requested" if none yet. Empty if unknown.
  size: string
}

export interface ReplicaRow {
  // Null if no number can be told from the name.
  ordinal: number | null
  name: string
  // Null if there is no Pod with that number.
  pod: WorkloadPod | null
  status: string
  // Whether it is a Pod outside the replica range that is about to be removed.
  outside: boolean
  claims: ReplicaClaim[]
}

export interface ReplicaTable {
  // In number order. Null if the Pod list could not be read.
  rows: ReplicaRow[] | null
  // Numbers of the current range: "db-0 to db-2". Empty for 0 replicas.
  range: string
  // Whether it has PVC templates.
  hasClaims: boolean
  // PVCs of numbers outside the range with no Pod.
  leftover: ReplicaClaim[]
}

export function ordinalRange(object: unknown): { start: number; end: number } {
  const { start } = record(record(record(object).spec).ordinals)
  const first = typeof start === "number" ? start : 0
  return { start: first, end: first + podCounts(object).desired }
}

// ponytail: rows for numbers without Pods go up to the same number as the Pod list limit. A
// StatefulSet with a huge replicas value does not freeze the UI.
const MAX_ROWS = 5000

const claimRow = (object: unknown): ReplicaClaim => {
  const { name, phase, deleting, capacity, requested } = claimOf(object)
  return {
    name,
    status: deleting ? "Terminating" : phase || "Unknown",
    size: capacity || (requested && `${requested} requested`),
  }
}

// Null if not a StatefulSet. If claims items is null, they have not been read yet, so PVCs of every
// row are empty.
export function replicaTable(
  object: unknown,
  pods: WorkloadPods | null,
  claims: Listed,
): ReplicaTable | null {
  if (rolloutKindOf(object) !== "StatefulSet") return null
  const set = text(record(record(object).metadata).name)
  const { start, end } = ordinalRange(object)
  const templates = claimTemplatesOf(object).map(({ name }) => name)
  const found = new Map(
    (claims.items ?? []).map((claim) => {
      const row = claimRow(claim)
      return [row.name, row]
    }),
  )
  const claimsOf = (ordinal: number | null): ReplicaClaim[] =>
    claims.items === null || ordinal === null
      ? []
      : templates.map((template) => {
          const name = `${template}-${set}-${ordinal}`
          return (
            found.get(name) ?? {
              name,
              status: claims.truncated ? "Not read" : "Missing",
              size: "",
            }
          )
        })

  const present = (pods?.pods ?? []).map((pod): ReplicaRow => {
    const ordinal = ordinalOf(pod.row.name, set)
    return {
      ordinal,
      name: pod.row.name,
      pod,
      status: pod.status,
      outside: ordinal !== null && (ordinal < start || ordinal >= end),
      claims: claimsOf(ordinal),
    }
  })
  const taken = new Set(present.map(({ ordinal }) => ordinal))
  const absent: ReplicaRow[] = []
  for (
    let ordinal = start;
    ordinal < Math.min(end, start + MAX_ROWS);
    ordinal += 1
  )
    if (!taken.has(ordinal))
      absent.push({
        ordinal,
        name: `${set}-${ordinal}`,
        pod: null,
        // From a list cut off by the limit, it cannot be said to be absent.
        status: pods?.truncated ? "Not read" : "Missing",
        outside: false,
        claims: claimsOf(ordinal),
      })

  const leftover = [...found.values()].flatMap((claim) =>
    templates.flatMap((template) => {
      const ordinal = claimOrdinal(claim.name, template, set)
      return ordinal === null ||
        (ordinal >= start && ordinal < end) ||
        taken.has(ordinal)
        ? []
        : [{ claim, ordinal }]
    }),
  )
  const last = Number.POSITIVE_INFINITY
  return {
    rows:
      pods &&
      [...present, ...absent].sort(
        (a, b) => (a.ordinal ?? last) - (b.ordinal ?? last),
      ),
    range:
      end <= start
        ? ""
        : end - start === 1
          ? `${set}-${start}`
          : `${set}-${start} to ${set}-${end - 1}`,
    hasClaims: templates.length > 0,
    leftover: leftover
      .sort(
        (a, b) =>
          a.ordinal - b.ordinal || a.claim.name.localeCompare(b.claim.name),
      )
      .map(({ claim }) => claim),
  }
}
