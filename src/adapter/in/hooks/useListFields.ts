import { createContext, useContext, useEffect, useRef, useState } from "react"
import { annotationKeys } from "@/domain/key-columns"
import { kindKey, type ResourceKind } from "@/domain/resource"
import { listFieldsOf } from "@/domain/row-fields"

// Columns per kind saved in the settings. Hooks that read lists put on rows only the keys added as
// annotation columns.
export const SavedColumnsContext = createContext<
  Readonly<Record<string, string[]>>
>({})

// Fields requested when reading a list. fieldsOf is not recreated; it looks at the latest columns
// at the time of the call (so that the read effect is not rerun every time columns change).
export function useListFields() {
  const columns = useContext(SavedColumnsContext)
  const latest = useRef(columns)
  // Put in first so that later effects of the same hook can read with the new columns.
  useEffect(() => {
    latest.current = columns
  })
  const [fieldsOf] = useState(
    () => (kind: ResourceKind) =>
      listFieldsOf(kind, annotationKeys(latest.current[kindKey(kind)])),
  )
  const annotationsOf = (kind: ResourceKind) =>
    annotationKeys(columns[kindKey(kind)])
  // Marker of the fields requested for the columns being drawn. When it changes, the read results
  // have columns without values.
  const fieldsKeyOf = (kinds: readonly ResourceKind[]) =>
    JSON.stringify(kinds.map((kind) => listFieldsOf(kind, annotationsOf(kind))))
  return { fieldsOf, annotationsOf, fieldsKeyOf }
}
