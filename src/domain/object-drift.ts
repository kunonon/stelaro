// What changed between two reads of the same resource.
import {
  type FieldChange,
  fieldChanges,
  isSameValue,
} from "@/domain/field-changes"
import { isRecord, record } from "@/domain/json"
import { type FieldManager, fieldManagersOf } from "@/domain/managed-fields"
import { withoutServerFields } from "@/domain/server-fields"

// Content changes. status, version, controller annotations and the applied-body annotation (which
// can contain Secret values) are not counted. Deletion having started is counted, since it will
// disappear next.
export function contentChanges(before: unknown, after: unknown): FieldChange[] {
  const plain = (object: unknown) => {
    const content = withoutServerFields(object)
    const { deletionTimestamp } = record(record(object).metadata)
    return isRecord(content) && deletionTimestamp
      ? {
          ...content,
          metadata: { ...record(content.metadata), deletionTimestamp },
        }
      : content
  }
  return fieldChanges(plain(before), plain(after))
}

// Names of writers with records of writing after before, newest last write first. Only a clue: the
// names are self-declared by writers, and a write that only removed fields leaves no record.
export function writersSince(before: unknown, after: unknown): string[] {
  const key = ({ manager, operation, subresource, apiVersion }: FieldManager) =>
    JSON.stringify([manager, operation, subresource, apiVersion])
  const known = new Map(
    fieldManagersOf(before).map((entry) => [key(entry), entry]),
  )
  const wrote = fieldManagersOf(after).filter((entry) => {
    if (entry.subresource === "status") return false
    const last = known.get(key(entry))
    return !last || !isSameValue(last.time, entry.time)
  })
  return [...new Set(wrote.map(({ manager }) => manager))]
}
