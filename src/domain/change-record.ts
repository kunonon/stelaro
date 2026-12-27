// The change record of one open resource. On each read it compares with the previous body and adds
// one if the content changed.
// Not used for Secrets (because values would enter the record).
import { diffText } from "@/domain/diff-text"
import type { FieldChange } from "@/domain/field-changes"
import { toYaml } from "@/domain/manifest"
import { valuePair } from "@/domain/manifest-review"
import { contentChanges, writersSince } from "@/domain/object-drift"
import { resourceVersionOf } from "@/domain/overview"
import { generationOf } from "@/domain/save-progress"

export interface RecordedField {
  label: string
  // Short values before and after. A missing field is null.
  before: string | null
  after: string | null
  // The diff of multi-line values. Empty for single-line values.
  diff: string
}

export interface ChangeEntry {
  // The time of the read that noticed the change, and the time of the previous read.
  at: number
  since: number
  writers: string[]
  fields: RecordedField[]
  // Whether it is known that it changed two or more times between two reads. Known only for kinds
  // whose API server counts changes (generation).
  several: boolean
}

export interface ChangeRecording {
  startedAt: number
  // The last read body and time used as the comparison base.
  object: unknown
  readAt: number
  // Newest first.
  entries: ChangeEntry[]
  // Whether old records were discarded for exceeding the limit.
  dropped: boolean
}

export const RECORD_LIMIT = 200
// The length of diff kept per field, so that a long body of a ConfigMap that keeps changing does
// not exhaust memory.
const DIFF_LIMIT = 4_000

export const startRecording = (
  object: unknown,
  at: number,
): ChangeRecording => ({
  startedAt: at,
  object,
  readAt: at,
  entries: [],
  dropped: false,
})

export function recordRead(
  recording: ChangeRecording,
  object: unknown,
  readAt: number,
): ChangeRecording {
  if (readAt <= recording.readAt && object === recording.object)
    return recording
  const { object: before, entries } = recording
  const version = resourceVersionOf(object)
  const changes =
    object === before ||
    (version !== "" && version === resourceVersionOf(before))
      ? []
      : contentChanges(before, object)
  const next = { ...recording, object, readAt }
  if (changes.length === 0) return next
  const entry: ChangeEntry = {
    at: readAt,
    since: recording.readAt,
    writers: writersSince(before, object),
    fields: changes.map(recordedField),
    several: generationOf(object) - generationOf(before) > 1,
  }
  return {
    ...next,
    entries: [entry, ...entries].slice(0, RECORD_LIMIT),
    dropped: recording.dropped || entries.length === RECORD_LIMIT,
  }
}

function recordedField({ label, before, after }: FieldChange): RecordedField {
  const bodies = [before, after].map((value) =>
    value === undefined || typeof value === "string"
      ? (value ?? "")
      : toYaml(value).trimEnd(),
  )
  const long = bodies.some((body) => body.includes("\n"))
  const diff = long ? diffText(bodies[0], bodies[1]) : ""
  const [from, to] = valuePair(before, after)
  return {
    label,
    before: before === undefined ? null : from,
    after: after === undefined ? null : to,
    diff:
      diff.length > DIFF_LIMIT
        ? `${diff.slice(0, DIFF_LIMIT)}\n… (the rest of the diff is not kept)`
        : diff,
  }
}
