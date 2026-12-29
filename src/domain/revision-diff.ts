// Comparison of the Pod templates of two revisions. Both comparing and rendering use the form with
// controller-added fields removed.
import { type FieldChange, fieldChanges } from "@/domain/field-changes"
import { record } from "@/domain/json"
import { toYaml } from "@/domain/manifest"
import { plural } from "@/domain/plural"
import { plainTemplate } from "@/domain/rollout"
import { hideSecretValues } from "@/domain/secret-values"

// Differing fields. Values are not masked, so show only label in the UI.
export const templateChanges = (
  before: unknown,
  after: unknown,
): FieldChange[] => fieldChanges(plainTemplate(before), plainTemplate(after))

// The pair of bodies drawn in the diff. Secret-looking values are masked. creationTimestamp: null
// returned by old API servers is the same as unwritten, so it is removed.
export function revisionTexts(
  before: unknown,
  after: unknown,
): [string, string] {
  const [from, to] = hideSecretValues(
    plainTemplate(before),
    plainTemplate(after),
  )
  return [templateText(from), templateText(to)]
}

function templateText(value: unknown): string {
  const template = record(value)
  const { creationTimestamp, ...metadata } = record(template.metadata)
  return toYaml(
    {
      ...template,
      metadata:
        (creationTimestamp ?? null) === null
          ? metadata
          : { ...metadata, creationTimestamp },
    },
    { sortKeys: true },
  )
}

// Text listing up to limit names of differing fields.
export function changedFields(
  changes: readonly FieldChange[],
  limit = 3,
): string {
  const shown = changes.slice(0, limit).map(({ label }) => label)
  const rest = changes.length - shown.length
  return rest > 0
    ? `${shown.join(", ")} and ${plural(rest, "more field")}`
    : shown.join(", ")
}
