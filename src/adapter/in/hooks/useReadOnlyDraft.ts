import { useMemo, useState } from "react"
import { isSameValue } from "@/domain/field-changes"
import { draftDiffText, draftYaml } from "@/domain/manifest-draft"
import { withoutServerFields } from "@/domain/server-fields"

// Draft while changes are not possible. Values passed to the UI.
export interface ReadOnlyDraft {
  // Whether Draft a change was clicked to allow typing in the text.
  on: boolean
  onStart: () => void
  // Reason it cannot be copied. null if it can.
  yamlBlocked: string | null
  diffBlocked: string | null
  yaml: () => string
  diff: () => string
  onCopy: (text: string) => Promise<void>
}

// Allows rewriting only the text while still read-only. Sends nothing. Rejecting a save is done by
// Rust, and it is not loosened here. Ends when it becomes Writable, and the text remains as a
// saveable edit. If it becomes read-only again, it returns to read-only viewing.
export function useReadOnlyDraft({
  readOnly,
  secret,
  editor,
  resource,
  cluster,
  copy,
}: {
  readOnly: boolean
  // No draft is offered for a Secret, because values would go into the copied text.
  secret: boolean
  editor: { text: string; value: unknown; source: unknown; hasErrors: boolean }
  // Target and connection written at the head of the diff text.
  resource: string
  cluster: string
  copy: (text: string) => Promise<void>
}): ReadOnlyDraft | null {
  const [on, setOn] = useState(false)
  if (on && !readOnly) setOn(false)
  const { text, value, source, hasErrors } = editor
  const same = useMemo(
    () =>
      on &&
      isSameValue(withoutServerFields(source), withoutServerFields(value)),
    [on, source, value],
  )
  if (!readOnly || secret) return null
  const yamlBlocked = hasErrors ? "Fix the errors in the manifest first" : null
  return {
    on,
    onStart: () => setOn(true),
    yamlBlocked,
    // Changes only to comments or ordering do not appear in the diff.
    diffBlocked: yamlBlocked ?? (same ? "No fields are changed yet" : null),
    yaml: () => draftYaml(text),
    diff: () => draftDiffText(source, value, { resource, cluster }),
    onCopy: copy,
  }
}
