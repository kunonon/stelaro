import { decodeBase64, encodeText, readText } from "@/domain/base64"
import { isRecord } from "@/domain/json"

// Per-key values of ConfigMap and Secret.

export type DataField = "data" | "binaryData" | "stringData"

export interface DataEntry {
  key: string
  // The field holding the value.
  field: DataField
  // The value written in the body.
  raw: string
  // The content size (bytes). null if it cannot be read as base64.
  size: number | null
  // The content text. null if it cannot be read as text.
  text: string | null
}

// The total of values the API server accepts (key names and base64 overhead are not counted).
export const DATA_LIMIT = 1024 * 1024

export const TLS_TYPE = "kubernetes.io/tls"
export const TLS_CERTIFICATE = "tls.crt"
export const TLS_KEY = "tls.key"

export type DataKind = "ConfigMap" | "Secret"

// The kind if the body is a core ConfigMap or Secret.
export function dataKindOf(value: unknown): DataKind | null {
  if (!isRecord(value) || value.apiVersion !== "v1") return null
  return value.kind === "ConfigMap" || value.kind === "Secret"
    ? value.kind
    : null
}

// The kind if the cluster kind is a core ConfigMap or Secret.
export const dataKindOfKind = (kind: {
  group: string
  kind: string
}): DataKind | null =>
  kind.group === "" && (kind.kind === "ConfigMap" || kind.kind === "Secret")
    ? kind.kind
    : null

// Later fields win over the same key in earlier ones (the API server overwrites data with
// stringData).
const FIELDS: Record<DataKind, readonly DataField[]> = {
  ConfigMap: ["data", "binaryData"],
  Secret: ["data", "stringData"],
}

// Whether the field's values are base64.
export const isEncoded = (kind: DataKind, field: DataField): boolean =>
  field === "binaryData" || (kind === "Secret" && field === "data")

// Values per key. A key without a value (null) reads as empty, and a non-string value reads as the
// text as written.
export function dataEntries(value: unknown): DataEntry[] {
  const kind = dataKindOf(value)
  if (!kind || !isRecord(value)) return []
  const found = new Map<string, DataEntry>()
  for (const field of FIELDS[kind]) {
    const values = value[field]
    if (!isRecord(values)) continue
    for (const [key, written] of Object.entries(values)) {
      const raw = written === null ? "" : String(written)
      const bytes = isEncoded(kind, field)
        ? decodeBase64(raw)
        : new TextEncoder().encode(raw)
      found.set(key, {
        key,
        field,
        raw,
        size: bytes?.length ?? null,
        text: bytes && readText(bytes),
      })
    }
  }
  return [...found.values()]
}

export const dataSize = (value: unknown): number =>
  dataEntries(value).reduce(
    (total, { raw, size }) => total + (size ?? raw.length),
    0,
  )

// The text when the total of values exceeds the limit. Empty if within.
export function dataSizeProblem(kind: DataKind, size: number): string {
  return size > DATA_LIMIT
    ? `The values add up to ${size.toLocaleString("en-US")} bytes. A ${kind} can hold at most ${DATA_LIMIT.toLocaleString("en-US")} bytes (1 MiB).`
    : ""
}

// Keys added, changed and deleted between before and after. If content is the same, it does not
// count as changed even if written in a different field.
export function changedKeys(
  before: unknown,
  after: unknown,
): { added: string[]; changed: string[]; removed: string[] } {
  const old = new Map(dataEntries(before).map((entry) => [entry.key, entry]))
  const now = new Map(dataEntries(after).map((entry) => [entry.key, entry]))
  return {
    added: [...now.keys()].filter((key) => !old.has(key)),
    changed: [...now].flatMap(([key, entry]) => {
      const previous = old.get(key)
      return previous && contentOf(before, previous) !== contentOf(after, entry)
        ? [key]
        : []
    }),
    removed: [...old.keys()].filter((key) => !now.has(key)),
  }
}

// The content in a form comparable regardless of field (base64).
export function contentOf(value: unknown, entry: DataEntry): string {
  const kind = dataKindOf(value)
  return kind && isEncoded(kind, entry.field)
    ? entry.raw
    : encodeText(entry.raw)
}

// The text naming changed keys, shown on the confirmation screen. Empty if nothing changed.
export function changedKeysNote(before: unknown, after: unknown): string {
  const { added, changed, removed } = changedKeys(before, after)
  return [
    { label: "Keys changed", keys: changed },
    { label: "Keys added", keys: added },
    { label: "Keys removed", keys: removed },
  ]
    .filter(({ keys }) => keys.length > 0)
    .map(({ label, keys }) => `${label}: ${keys.join(", ")}.`)
    .join(" ")
}

export const endsWithNewline = (value: string): boolean => /[\r\n]$/.test(value)

// The line ending style of a value. Input fields replace CRLF and CR with LF, so mixed values
// cannot be edited in an input field.
export function lineEndings(value: string): "lf" | "crlf" | "mixed" {
  const rest = value.split("\r\n").join("")
  if (!value.includes("\r")) return "lf"
  return /[\r\n]/.test(rest) ? "mixed" : "crlf"
}

// The form shown in an input field, and the input value restored to the original line ending style.
export const forInput = (value: string): string => value.replace(/\r\n/g, "\n")
export const fromInput = (typed: string, before: string): string =>
  lineEndings(before) === "crlf" ? typed.replace(/\n/g, "\r\n") : typed

// Errors in a key name. Empty if valid. The rules are the same as the API server's.
export function dataKeyProblem(key: string): string {
  if (key === "") return "Enter a key"
  if (key.length > 253) return "A key can have at most 253 characters"
  if (!/^[-._a-zA-Z0-9]+$/.test(key))
    return "Use only letters, digits, '-', '_', and '.'"
  return key === "." || key.startsWith("..")
    ? "A key cannot be '.' or start with '..'"
    : ""
}

// Removes Secret values (as is, base64, escaped form, and each line of multi-line values) from
// text.
// API server and webhook reasons may include the values sent.
// ponytail: values shorter than 4 characters remain because they cannot be told apart from the rest
// of the text.
export function withoutValues(
  message: string,
  versions: readonly unknown[],
): string {
  const values = new Set<string>()
  for (const version of versions) {
    if (dataKindOf(version) !== "Secret") continue
    // The overridden data value is also in the body being sent.
    const all = [
      version,
      isRecord(version) ? { ...version, stringData: undefined } : null,
    ].flatMap(dataEntries)
    for (const entry of all) {
      values.add(entry.raw).add(contentOf(version, entry))
      if (entry.text === null) continue
      values.add(entry.text).add(entry.text.trim())
      values.add(JSON.stringify(entry.text).slice(1, -1))
      for (const line of entry.text.split(/[\r\n]+/)) values.add(line.trim())
    }
  }
  return [...values]
    .filter((value) => value.length >= 4)
    .sort((a, b) => b.length - a.length)
    .reduce((rest, value) => rest.split(value).join("<hidden>"), message)
}
