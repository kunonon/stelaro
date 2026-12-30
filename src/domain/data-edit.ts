import { isMap, isNode, parseAllDocuments } from "yaml"
import { decodeUtf8, encodeBase64, encodeText } from "@/domain/base64"
import {
  contentOf,
  type DataEntry,
  type DataField,
  dataEntries,
  dataKindOf,
  isEncoded,
} from "@/domain/data-entries"
import { YAML_OPTIONS } from "@/domain/manifest"
import { usesAnchors, write } from "@/domain/three-way"

// A change to one key of the body.
// text is typed characters, written to the field where the value currently is. bytes is file
// content, and the field is decided by the content.
// restore returns to the value in the given version (deletes the key if absent there).
export type DataEdit =
  | { key: string; text: string }
  | { key: string; bytes: Uint8Array }
  | { key: string; restore: unknown }

type Written = Pick<DataEntry, "field" | "raw">

// The field file content goes into. data for Secret; for ConfigMap, data if UTF-8, else binaryData.
export function fieldOfFile(
  kind: "ConfigMap" | "Secret",
  bytes: Uint8Array,
): DataField {
  return kind === "Secret" || decodeUtf8(bytes) !== null ? "data" : "binaryData"
}

// Rewrites values in a ConfigMap or Secret body. Other lines and comments in unchanged places
// remain.
// If type is passed, the Secret type is written too.
// The rewritten body is re-read, and error is returned unless only the requested keys changed.
// Values are not put in the error text.
export function editData(
  text: string,
  edits: readonly DataEdit[],
  type?: string,
): { text: string } | { error: string } {
  const [document, ...rest] = parseAllDocuments(text, YAML_OPTIONS)
  if (
    !document ||
    rest.length > 0 ||
    document.errors.length > 0 ||
    !isMap(document.contents)
  )
    return { error: "Fix the errors in the manifest first." }
  if (usesAnchors(document))
    return {
      error: "This manifest uses YAML anchors. Change the value in the text.",
    }
  const before: unknown = document.toJS()
  const kind = dataKindOf(before)
  if (!kind) return { error: "This manifest is not a ConfigMap or a Secret." }

  const entries = new Map(
    dataEntries(before).map((entry) => [entry.key, entry]),
  )
  const encoded = (field: DataField, bytes: string): Written => ({
    field,
    raw: isEncoded(kind, field) ? encodeText(bytes) : bytes,
  })
  const wanted = new Map(
    edits.map((edit): [string, Written | undefined] => {
      const { key } = edit
      if ("restore" in edit)
        return [key, dataEntries(edit.restore).find((old) => old.key === key)]
      if ("text" in edit) {
        const fallback = kind === "Secret" ? "stringData" : "data"
        return [key, encoded(entries.get(key)?.field ?? fallback, edit.text)]
      }
      const field = fieldOfFile(kind, edit.bytes)
      return [
        key,
        {
          field,
          raw: isEncoded(kind, field)
            ? encodeBase64(edit.bytes)
            : (decodeUtf8(edit.bytes) ?? ""),
        },
      ]
    }),
  )
  if (type !== undefined) write(document, ["type"], type, null)
  for (const [key, target] of wanted) {
    // If the same key remains in another field, the API server overwrites with one of the values or
    // rejects.
    for (const field of ["data", "binaryData", "stringData"] as const) {
      const values = document.get(field)
      if (field === target?.field || !isMap(values) || !values.has(key))
        continue
      values.delete(key)
      if (values.items.length === 0) document.delete(field)
    }
    if (!target) continue
    const comment = (put?: string) => {
      const node = document.getIn([target.field, key], true)
      if (!isNode(node)) return undefined
      if (put) node.comment = put
      return node.comment ?? undefined
    }
    const kept = comment()
    write(document, [target.field, key], target.raw, null)
    comment(kept)
  }
  // By default, values over 80 characters are folded.
  const written = document.toString({ lineWidth: 0 })

  const [check] = parseAllDocuments(written, YAML_OPTIONS)
  const after: unknown = check?.errors.length === 0 ? check.toJS() : null
  const found = new Map(dataEntries(after).map((entry) => [entry.key, entry]))
  const sound = [...new Set([...entries.keys(), ...found.keys()])].every(
    (key) => {
      const now = found.get(key)
      if (wanted.has(key)) {
        const target = wanted.get(key)
        return now?.field === target?.field && now?.raw === target?.raw
      }
      const old = entries.get(key)
      return (
        now !== undefined &&
        old !== undefined &&
        contentOf(after, now) === contentOf(before, old)
      )
    },
  )
  return sound &&
    [...wanted].every(([key, target]) => !target || found.has(key))
    ? { text: written }
    : { error: "The value could not be written. Change it in the text." }
}
