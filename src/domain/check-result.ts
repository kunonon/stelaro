// Decides from the re-read object whether a save or create with no response completed.
import { fieldChanges, isSameValue } from "@/domain/field-changes"
import { isRecord, list, record, text } from "@/domain/json"
import { fieldManagersOf } from "@/domain/managed-fields"
import { withoutStringData } from "@/domain/manifest-review"
import { writersSince } from "@/domain/object-drift"
import { resourceVersionOf, uidOf } from "@/domain/overview"
import { plural } from "@/domain/plural"
import { isSameQuantity } from "@/domain/quantity"
import { withoutServerFields } from "@/domain/server-fields"

export interface SentChange {
  mode: "update" | "create"
  // The version before saving. Not used for creation.
  before: unknown
  // The body sent.
  manifest: unknown
  // The shape after saving that the API server returned in the check (dry-run). null if sent
  // without checking, or for creation.
  returned: unknown | null
  // The time sent (milliseconds of the local clock).
  at: number
}

export interface CheckResult {
  // notApplied means it had not completed at the time of reading. The request may still arrive
  // later.
  answer: "applied" | "notApplied" | "unknown"
  // What was checked against to decide.
  basis: string
}

// The fieldManager Rust attaches to save and create (FIELD_MANAGER in change.rs).
const FIELD_MANAGER = "stelaro"
// If the creation time is this much before the time pressed, it is not an object created by the
// sent request. The clock skew between cluster and local is assumed to be smaller.
const CLOCK_SKEW_MS = 5 * 60_000

const unknown = (basis: string): CheckResult => ({ answer: "unknown", basis })
const notApplied = (basis: string): CheckResult => ({
  answer: "notApplied",
  basis,
})
const applied = (basis: string): CheckResult => ({ answer: "applied", basis })

// now is the re-read object. null if absent (404).
export function checkResult(sent: SentChange, now: unknown | null) {
  return sent.mode === "create" ? checkCreate(sent, now) : checkSave(sent, now)
}

const plain = (object: unknown) =>
  withoutServerFields(withoutStringData(object))

// The time stelaro last wrote the body. null if there is no record.
// Records are split per sent apiVersion, so only the one of the same version as the sent body is
// looked at.
function writtenAt(object: unknown, manifest: unknown): number | null {
  const version = text(record(manifest).apiVersion)
  const entry = fieldManagersOf(object).find(
    ({ manager, operation, subresource, apiVersion }) =>
      manager === FIELD_MANAGER &&
      operation === "Update" &&
      subresource === "" &&
      apiVersion === version,
  )
  return entry ? Date.parse(entry.time) || 0 : null
}

// Whether the write records were erased or old ones consolidated, so the absence of a stelaro
// record cannot be used as a basis.
const isRecordLost = (object: unknown) => {
  const managers = fieldManagersOf(object)
  return (
    managers.length === 0 ||
    managers.some(({ manager }) => manager === "ancient-changes")
  )
}

// Whether the sent values are in the current values. Defaults added by the API server are not
// counted.
// rewritten is whether comparing against the body before the API server rewrote values. In that
// case differences in how quantities are written are not counted either.
function holds(now: unknown, sent: unknown, rewritten: boolean): boolean {
  if (isSameValue(now, sent) || (rewritten && isSameQuantity(now, sent)))
    return true
  if (isRecord(sent))
    return (
      isRecord(now) &&
      Object.entries(sent).every(([key, value]) =>
        holds(now[key], value, rewritten),
      )
    )
  return (
    Array.isArray(sent) &&
    Array.isArray(now) &&
    sent.length === now.length &&
    sent.every((value, at) => holds(now[at], value, rewritten))
  )
}

const NAMES_LIMIT = 5
function named(labels: string[]): string {
  const rest = labels.length - NAMES_LIMIT
  return rest > 0
    ? `${labels.slice(0, NAMES_LIMIT).join(", ")} and ${rest} more`
    : labels.join(", ")
}

const WRITE = `write by ${FIELD_MANAGER}`

function checkSave(sent: SentChange, now: unknown | null): CheckResult {
  if (now === null)
    return unknown("The resource no longer exists, so nothing can be compared.")
  if (uidOf(now) !== uidOf(sent.before))
    return unknown(
      "The resource was deleted and created again, so nothing can be compared.",
    )
  if (resourceVersionOf(now) === resourceVersionOf(sent.manifest))
    return notApplied(
      "The resource still has the version that your change was based on. The request may still arrive later.",
    )
  const changes = fieldChanges(
    plain(sent.before),
    plain(sent.returned ?? sent.manifest),
    plain(now),
  )
  const removed = changes.filter(({ after }) => after === undefined)
  const lost = changes.filter(
    ({ after, others }) => !holds(others[0], after, sent.returned === null),
  )
  const different = lost.map(({ label }) => label)
  const last = writtenAt(now, sent.manifest)
  const earlier = writtenAt(sent.before, sent.manifest)
  const wrote = last !== null && last > (earlier ?? -1)

  // A save that only removed fields does not advance stelaro's write time even when completed, so
  // time is not used as a basis.
  if (removed.length === changes.length) {
    if (changes.length === 0)
      return unknown(
        "The resource changed, but none of your fields can be compared.",
      )
    return different.length === 0
      ? applied(
          `The resource changed after you saved, and ${plural(removed.length, "field")} that you removed ${removed.length === 1 ? "is" : "are"} gone. The cluster does not record who removed them.`,
        )
      : unknown(
          `The resource changed after you saved, but these fields that you removed are present: ${named(different)}. Something may have added them back.`,
        )
  }
  if (wrote)
    return different.length === 0
      ? applied(
          `The cluster recorded a newer ${WRITE}, and ${plural(changes.length, "field")} that you changed ${changes.length === 1 ? "has the value" : "have the values"} you sent.`,
        )
      : unknown(
          `The cluster recorded a newer ${WRITE}, but these fields differ from what you sent: ${named(different)}.`,
        )
  if (different.length === 0)
    return unknown(
      `The fields have the values you sent, but the cluster has no newer ${WRITE}. Something else may have made the same change.`,
    )
  if (last === null && isRecordLost(now))
    return unknown(
      `These fields differ from what you sent: ${named(different)}. The cluster no longer keeps the record of earlier writes, so your change may have been applied and then replaced.`,
    )
  // When another writer rewrites all the fields of one writer, the API server deletes the previous
  // writer's record.
  // A write that only removed an added field leaves no record of the remover either.
  if (last === null) {
    const writers = writersSince(sent.before, now)
    if (
      earlier !== null ||
      writers.length > 0 ||
      lost.some(({ before }) => before === undefined)
    )
      return unknown(
        `These fields differ from what you sent: ${named(different)}. The cluster has no record of a ${WRITE}, but it drops that record when the fields are replaced or removed later, so your change may have been applied and then undone.${writers.length > 0 ? ` Last writers: ${named(writers)}.` : ""}`,
      )
  }
  return notApplied(
    `The resource changed, but the cluster has no newer ${WRITE}, and these fields differ from what you sent: ${named(different)}. If the request arrives later, it will be rejected because the version has changed.`,
  )
}

function checkCreate(sent: SentChange, now: unknown | null): CheckResult {
  if (now === null)
    return notApplied(
      "No resource with this name exists. The request may still arrive later.",
    )
  const created = Date.parse(
    text(record(record(now).metadata).creationTimestamp),
  )
  if (created < sent.at - CLOCK_SKEW_MS)
    return unknown(
      "A resource with this name exists, but it was created before you sent this one.",
    )
  // For objects without fields, such as a ConfigMap with empty data, the API server keeps no write
  // records.
  if (list(record(record(now).metadata).managedFields).length === 0)
    return unknown(
      `A resource with this name exists, but it has no record of who wrote it, so it is not known whether ${FIELD_MANAGER} created it.`,
    )
  const written = writtenAt(now, sent.manifest)
  // Both are times to the second, set one after another, so they can differ by 1 second.
  if (written === null || Math.abs(written - created) > 1000)
    return unknown(
      `A resource with this name exists, but the cluster has no record that ${FIELD_MANAGER} created it.`,
    )
  const different = fieldChanges(plain(sent.manifest), plain(now))
    .filter(
      ({ before, after }) =>
        before !== undefined && !holds(after, before, true),
    )
    .map(({ label }) => label)
  return different.length === 0
    ? applied(
        `A resource with this name exists, the cluster recorded that ${FIELD_MANAGER} created it, and it has the values you sent.`,
      )
    : unknown(
        `The cluster recorded that ${FIELD_MANAGER} created a resource with this name, but these fields differ from what you sent: ${named(different)}.`,
      )
}
