// What remains in a Namespace being deleted. Only the kinds listed in the Namespace Conditions are
// read.
import { list, record, text } from "@/domain/json"
import { managersOf } from "@/domain/managed-fields"
import type { ResourceTable } from "@/domain/resource"

export const REMAINS_FIELDS = [
  "metadata/finalizers",
  "metadata/managedFields",
  "metadata/deletionTimestamp",
  "metadata/deletionGracePeriodSeconds",
]

export interface RemainingKind {
  // The API name (plural).
  resource: string
  group: string
  count: number
}

export interface Remaining {
  // Conditions sentences. Shown in the UI as is.
  messages: string[]
  kinds: RemainingKind[]
}

const PART = /^([a-z0-9-]+)\.([a-z0-9.-]*) has (\d+) resource instances?$/

// Reads the remaining kinds from the Namespace Conditions. Null if the controller has not reported
// anything yet.
export function remainingContent(namespace: unknown): Remaining | null {
  const conditions = list(record(record(namespace).status).conditions).map(
    record,
  )
  if (conditions.length === 0) return null
  const kinds: RemainingKind[] = []
  const messages: string[] = []
  for (const { type, status, message } of conditions) {
    if (status !== "True") continue
    const written = text(message)
    if (written) messages.push(written)
    if (type !== "NamespaceContentRemaining") continue
    for (const part of written.replace(/^[^:]*: /, "").split(", ")) {
      const found = PART.exec(part.trim())
      if (found)
        kinds.push({
          resource: found[1],
          group: found[2],
          count: Number(found[3]),
        })
    }
  }
  return { messages, kinds }
}

export interface RemainingObject {
  name: string
  finalizers: string[]
  // Same order as finalizers. The name the writer gave, or Unknown if not known.
  writtenBy: string[]
  // When deletion started (milliseconds). Null if not started yet.
  since: number | null
}

// When deletion started. deletionTimestamp is when the grace period ends, so the grace period is
// subtracted.
export function startedAt(metadata: Record<string, unknown>): number | null {
  const at = Date.parse(text(metadata.deletionTimestamp))
  if (!at) return null
  return at - (Number(metadata.deletionGracePeriodSeconds) || 0) * 1000
}

export function remainingObjects(table: ResourceTable): RemainingObject[] {
  return table.rows.map(({ name, object }) => {
    const metadata = record(record(object).metadata)
    const finalizers = list(metadata.finalizers).map(text)
    return {
      name,
      finalizers,
      writtenBy: finalizers.map((_, at) => {
        const names = managersOf(object, ["metadata", "finalizers", at])
          .map(({ manager }) => manager)
          .filter((manager) => manager !== "")
        return names.length > 0 ? [...new Set(names)].join(", ") : "Unknown"
      }),
      since: startedAt(metadata),
    }
  })
}
