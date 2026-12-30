import { encodeText } from "@/domain/base64"
import type { ChangeOutcome } from "@/domain/change"
import { changedKeysNote } from "@/domain/data-entries"
import {
  type FieldChange,
  fieldChanges,
  isSameValue,
} from "@/domain/field-changes"
import { isRecord } from "@/domain/json"
import { LAST_APPLIED, toYaml } from "@/domain/manifest"
import { plural } from "@/domain/plural"
import { isSameQuantity } from "@/domain/quantity"
import { HIDDEN_VALUE } from "@/domain/secret-values"

// The contents shown in the confirmation before saving. The number of changed fields and whether
// anything changed are decided from the comparison here, not from the diff display.
export interface ManifestReview {
  // The two bodies shown in the diff. Secret values are masked.
  before: string
  after: string
  changes: FieldChange[]
  // The fields the API server changed, and sentences describing them.
  serverChanges: { label: string; text: string }[]
  notes: string[]
}

export interface ReviewInput {
  // The loaded current version.
  current: unknown
  sent: unknown
  // The form after saving as returned by the API server. Null when showing without checking.
  returned: unknown | null
  // Whether it is a Secret. Values are masked, leaving only key names and whether they changed
  // readable.
  secret: boolean
}

export function reviewManifest(input: ReviewInput): ManifestReview {
  const { secret } = input
  const notes: string[] = []
  if (secret && hasStringData(input.sent))
    notes.push("Values in stringData are stored in data (base64).")
  const prepare = (value: unknown) =>
    comparable(secret ? withoutStringData(value) : value)
  const plain = {
    current: prepare(input.current),
    sent: prepare(input.sent),
    returned: input.returned === null ? null : prepare(input.returned),
  }
  const keys = changedKeysNote(plain.current, plain.returned ?? plain.sent)
  if (keys) notes.push(keys)
  const { current, sent, returned } = secret ? hideValues(plain) : plain
  const after = returned ?? sent
  return {
    before: toYaml(current, { sortKeys: true }),
    after: toYaml(after, { sortKeys: true }),
    changes: fieldChanges(current, after),
    serverChanges:
      returned === null
        ? []
        : fieldChanges(sent, returned, current).map((change) => ({
            label: change.label,
            text: serverChange(change),
          })),
    notes,
  }
}

// Whether the failure is one where the check may not have run. Only then is a way to proceed
// without checking offered. A 400 covers both webhooks that do not support dry-run and unknown
// fields. The text is not used to tell them apart. Insufficient permission (403), invalid field
// values (422) and conflicts (409) would be rejected for the same reason on save, so it is not
// offered.
export function canSkipCheck(outcome: ChangeOutcome): boolean {
  if (outcome.kind === "done") return false
  if (outcome.kind === "unanswered") return true
  const { code } = outcome
  return code === 400 || code === 408 || code === 429 || code >= 500
}

// Fields not decided by saving. Not compared.
const UNCOMPARED = ["managedFields", "resourceVersion", "generation"]

function comparable(value: unknown): unknown {
  if (!isRecord(value) || !isRecord(value.metadata)) return value
  return {
    ...value,
    metadata: Object.fromEntries(
      Object.entries(value.metadata).filter(
        ([key]) => !UNCOMPARED.includes(key),
      ),
    ),
  }
}

// The sentence for a field the API server changed. before is the value sent, after the value
// returned, others the value of the current version.
function serverChange({ before, after, others }: FieldChange): string {
  const [current] = others
  // An edit of quantity notation alone was not discarded; it was normalized to the same quantity.
  if (isSameValue(after, current) && !isSameQuantity(before, after))
    return "your change is not kept"
  // Both being arrays and becoming one change happens only when just the order of name-matched
  // elements differs.
  if (Array.isArray(before) && Array.isArray(after))
    return "returned in a different order"
  const [sent, returned] = valuePair(before, after)
  if (before === undefined) return `added ${returned}`
  if (after === undefined) return `removed (sent ${sent})`
  return `sent ${sent}, returned ${returned}`
}

// Maximum length of values shown in the list. The full text can be read in the diff.
const VALUE_LIMIT = 80

// Turns two values into short texts whose difference can be read.
export function valuePair(before: unknown, after: unknown): [string, string] {
  const pair: [string, string] = [valueText(before), valueText(after)]
  if (pair[0] !== pair[1]) return pair
  // Values written the same way, such as the number 5 and the string "5", are told apart by quotes.
  // If they are still the same (long strings that start identically), they are told apart by
  // length.
  const quoted: [string, string] = [
    clipped(JSON.stringify(before) ?? ""),
    clipped(JSON.stringify(after) ?? ""),
  ]
  if (quoted[0] !== quoted[1]) return quoted
  return [
    `${quoted[0]} (${lengthOf(before)})`,
    `${quoted[1]} (${lengthOf(after)})`,
  ]
}

const lengthOf = (value: unknown) =>
  plural(typeof value === "string" ? value.length : 0, "character")
const clipped = (text: string) =>
  text.length > VALUE_LIMIT ? `${text.slice(0, VALUE_LIMIT)}…` : text

// Blocks are written as counts only, so that the list is not filled by one item when a webhook adds
// a container.
function valueText(value: unknown): string {
  if (Array.isArray(value))
    return value.length === 0
      ? "[]"
      : `a list of ${plural(value.length, "item")}`
  if (isRecord(value)) {
    const total = Object.keys(value).length
    return total === 0 ? "{}" : `a mapping of ${plural(total, "field")}`
  }
  if (value === "") return '""'
  return clipped(String(value).replace(/\n/g, "⏎"))
}

const hasStringData = (value: unknown) =>
  isRecord(value) &&
  isRecord(value.stringData) &&
  Object.keys(value.stringData).length > 0

// Moves stringData values into data as UTF-8 base64, as the API server does. For the same key,
// stringData wins.
export function withoutStringData(value: unknown): unknown {
  if (!isRecord(value) || !isRecord(value.stringData)) return value
  const { stringData, ...rest } = value
  return {
    ...rest,
    data: {
      ...(isRecord(rest.data) ? rest.data : {}),
      ...Object.fromEntries(
        Object.entries(stringData as Record<string, unknown>).map(
          ([key, text]) => [key, encodeText(String(text ?? ""))],
        ),
      ),
    },
  }
}

interface Versions {
  current: unknown
  sent: unknown
  returned: unknown | null
}

// Places where Secret values are masked: the values in data and the whole body left by kubectl
// apply.
const secretPlaces = (versions: Versions): string[][] => {
  const keys = new Set<string>()
  for (const version of Object.values(versions)) {
    if (isRecord(version) && isRecord(version.data))
      for (const key of Object.keys(version.data)) keys.add(key)
  }
  return [
    ...[...keys].map((key) => ["data", key]),
    ["metadata", "annotations", LAST_APPLIED],
  ]
}

// Replaces the Secret values of the 3 versions with markers that tell only which version's value it
// is. The same value gets the same marker and different values different markers, so comparing the
// markers gives the same result. Values enter no string afterwards.
function hideValues(versions: Versions): Versions {
  const after = versions.returned === null ? "sent" : "returned"
  const hidden = { ...versions }
  const replace = (path: string[]) => {
    const at = (version: unknown) =>
      path.reduce<unknown>(
        (value, key) => (isRecord(value) ? value[key] : undefined),
        version,
      )
    const current = at(versions.current) ?? undefined
    const next = at(versions[after]) ?? undefined
    const mark = (value: unknown) => {
      const same = (other: unknown) => isSameValue(value, other)
      if (same(current) && same(next)) return HIDDEN_VALUE
      if (same(current)) return "<hidden, current value>"
      if (same(next)) return "<hidden, new value>"
      return "<hidden, sent value>"
    }
    for (const name of ["current", "sent", "returned"] as const) {
      const value = at(versions[name])
      if (value !== undefined && value !== null)
        hidden[name] = replaced(hidden[name], path, mark(value))
    }
  }
  for (const path of secretPlaces(versions)) replace(path)
  // In a malformed body where data is not a map, values cannot be masked per key, so the whole is
  // masked.
  for (const name of ["current", "sent", "returned"] as const) {
    const version = hidden[name]
    if (isRecord(version) && version.data != null && !isRecord(version.data))
      hidden[name] = { ...version, data: HIDDEN_VALUE }
  }
  return hidden
}

function replaced(value: unknown, path: string[], mark: string): unknown {
  const [key, ...rest] = path
  if (key === undefined) return mark
  return isRecord(value)
    ? { ...value, [key]: replaced(value[key], rest, mark) }
    : value
}

// The sentence for the rejection reason. Per-field reasons are listed below, so if the full text
// merely lists them, it points to the list instead of repeating. If the full text says something
// else (a webhook explanation, for example), it is returned as is.
export function reasonText(
  reason: string,
  causes: readonly { field: string; message: string }[],
): string {
  const rest = causes
    .map(({ field, message }) => `${field}: ${message}`)
    // A short reason can be part of a long one, so longer ones are removed first.
    .sort((a, b) => b.length - a.length)
    .reduce((text, cause) => text.split(cause).join(""), reason)
  const [, subject] = /^(.+ is invalid):[[\], ]*$/.exec(rest) ?? []
  return subject && causes.length > 0
    ? `${subject}. See ${plural(causes.length, "problem")} below.`
    : reason
}
