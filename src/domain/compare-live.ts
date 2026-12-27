// The difference between the local body and the live object in the cluster. Only fields written in
// the body are compared, and fields only in the live object are returned separately by name.
import { fieldChanges } from "@/domain/field-changes"
import { isServerField } from "@/domain/forecast"
import { isRecord, record } from "@/domain/json"
import { writtenChanges } from "@/domain/last-applied"
import { LAST_APPLIED } from "@/domain/manifest"
import { valuePair, withoutStringData } from "@/domain/manifest-review"

export interface LiveDifference {
  // The same notation as Kubernetes field.Path.
  field: string
  file: string
  live: string
}

export interface LiveComparison {
  differences: LiveDifference[]
  // Names of fields only in the live object. Whether they are defaults or fields dropped locally
  // cannot be decided.
  onlyLive: string[]
}

// Secret values that are the same are treated as equal even if written differently (stringData vs.
// base64, line breaks inside base64).
function normalSecret(value: unknown): unknown {
  const plain = withoutStringData(value)
  if (!isRecord(plain) || !isRecord(plain.data)) return plain
  return {
    ...plain,
    data: Object.fromEntries(
      Object.entries(plain.data).map(([key, value]) => [
        key,
        typeof value === "string" ? value.replace(/\s+/g, "") : (value ?? ""),
      ]),
    ),
  }
}

// The annotation left by kubectl apply is a copy of the previously applied body and may contain
// Secret plaintext, so it is neither compared nor shown.
function withoutApplyRecord(value: unknown): unknown {
  const { annotations, ...metadata } = record(record(value).metadata)
  if (!isRecord(annotations) || !(LAST_APPLIED in annotations)) return value
  const { [LAST_APPLIED]: _, ...rest } = annotations
  return {
    ...record(value),
    metadata:
      Object.keys(rest).length === 0
        ? metadata
        : { ...metadata, annotations: rest },
  }
}

// For a secret, every value is masked and only the names of differing keys are returned.
export function compareLive(
  written: unknown,
  live: unknown,
  secret: boolean,
): LiveComparison {
  const file = withoutApplyRecord(secret ? normalSecret(written) : written)
  const now = withoutApplyRecord(secret ? normalSecret(live) : live)
  return {
    differences: writtenChanges(file, now).map(
      ({ label, path, before, after }) => {
        const [mine, theirs] =
          secret && ["data", "stringData"].includes(String(path[0]))
            ? ["Hidden", "Hidden"]
            : valuePair(before, after)
        return {
          field: label,
          file: mine,
          live: after === undefined ? "Not set" : theirs,
        }
      },
    ),
    onlyLive: fieldChanges(file, now)
      .filter(
        ({ path, before }) => before === undefined && !isServerField(path),
      )
      .map(({ label }) => label),
  }
}
