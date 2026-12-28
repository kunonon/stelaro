import { useMemo, useState } from "react"
import type { DetailContext } from "@/adapter/in/hooks/useDetailSections"
import { hasControlCharacter } from "@/domain/base64"
import { editData } from "@/domain/data-edit"
import {
  changedKeys,
  type DataEntry,
  dataEntries,
  dataKindOfKind,
  fromInput,
  lineEndings,
} from "@/domain/data-entries"
import { isRecord } from "@/domain/json"
import { uidOf } from "@/domain/overview"

// The draft shared by the YAML tab and the Data table. App builds it from useManifestEditor values.
export interface DetailDraft {
  // The body's value. null while there is a syntax error.
  value: unknown
  // The cluster version the edit is based on
  source: unknown
  // Texts of errors blocking the save
  errors: readonly string[]
  // Whether it is waiting for the review or save response. Cannot be changed while waiting.
  busy: boolean
  // Rewrites the body. Returns a reason if it cannot.
  edit: (
    change: (text: string) => { text: string } | { error: string },
  ) => string
  // Moves to the YAML tab and starts the review before saving
  review: () => void
}

export interface DataRow extends DataEntry {
  // Whether Secret values are masked
  hidden: boolean
  // Whether it is shown (for a ConfigMap, whether a long value is open)
  shown: boolean
  change: "added" | "changed" | null
  // Why it cannot be edited in this table. null if it can.
  fixed: string | null
}

export type DataSectionValue = NonNullable<ReturnType<typeof useDataEntries>>

const NONE: ReadonlySet<string> = new Set()

// Per-key values of a ConfigMap and Secret. Reads and writes the same draft as the YAML tab and
// sends no requests.
// A Secret value is shown only for keys the user chose to show, until the pane closes or is
// replaced by something else.
export function useDataEntries({
  target,
  object,
  draft,
  readOnly,
}: DetailContext) {
  const kind = dataKindOfKind(target.kind)
  const uid = uidOf(object)
  const [opened, setOpened] = useState({ uid, keys: NONE })
  const shown = opened.uid === uid ? opened.keys : NONE
  const value = draft?.value ?? null
  const source = draft?.source ?? null
  const changes = useMemo(
    () =>
      kind && value !== null && source !== null
        ? changedKeys(source, value)
        : null,
    [kind, source, value],
  )
  const rows = useMemo(
    () =>
      (kind ? dataEntries(value) : []).map(
        (entry): DataRow => ({
          ...entry,
          hidden: kind === "Secret" && !shown.has(entry.key),
          shown: shown.has(entry.key),
          change: changes?.added.includes(entry.key)
            ? "added"
            : changes?.changed.includes(entry.key)
              ? "changed"
              : null,
          fixed:
            entry.text === null
              ? "This value is not text. Replace it with Add from file in the YAML tab."
              : lineEndings(entry.text) === "mixed"
                ? "This value mixes line endings, which an input would change. Edit it in the YAML tab."
                : null,
        }),
      ),
    [kind, value, shown, changes],
  )
  if (!kind || !draft || object === null) return null
  return {
    kind,
    uid,
    // Whether the body has a syntax error so no table can be made
    invalid: value === null,
    rows,
    changes,
    errors: draft.errors,
    busy: draft.busy,
    readOnly,
    // Decided by the version in the cluster. If immutable: true was only added to the body, it can
    // still be changed.
    immutable: isRecord(source) && source.immutable === true,
    onShow: (key: string, show: boolean) => {
      const keys = new Set(shown)
      if (show) keys.add(key)
      else keys.delete(key)
      setOpened({ uid, keys })
    },
    // typed is the input field's value (line breaks are LF). Returns a reason if it cannot.
    onEdit: ({ key, text }: DataRow, typed: string) =>
      // Entering it would cause it to be treated as a non-text value, so the input field would
      // vanish and it could not be fixed
      hasControlCharacter(typed)
        ? "Not changed. The text contains control characters, which cannot be edited here."
        : draft.edit((body) =>
            editData(body, [{ key, text: fromInput(typed, text ?? "") }]),
          ),
    onUndo: (key: string) =>
      draft.edit((body) => editData(body, [{ key, restore: draft.source }])),
    onReview: draft.review,
    refresh: undefined,
  }
}
