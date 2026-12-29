import { type FieldChange, fieldChanges } from "@/domain/field-changes"
import {
  type Forecast,
  type ForecastInput,
  isServerField,
  type ManifestChange,
} from "@/domain/forecast"
import { record, text } from "@/domain/json"
import {
  CHECKING_MANAGERS,
  type ManagedBy,
  type Manager,
} from "@/domain/managed-by"
import { managersOf } from "@/domain/managed-fields"
import { fieldNames } from "@/domain/pod-impact"

// The names a manager uses when writing (managedFields manager).
const WRITERS: Record<Manager["kind"], readonly string[]> = {
  argoCd: ["argocd-controller", "argocd-application-controller"],
  fluxKustomization: ["kustomize-controller"],
  fluxHelmRelease: ["helm-controller"],
  helm: ["helm"],
}

// A warning that a manager may later revert the change being saved. object is the loaded resource
// (with managedFields). Not shown while there are no changes. While the body has errors, only the
// manager is shown, without fields. That the HPA may revert replicas is shown in a separate warning
// by autoscaler.ts.
export function revertForecasts(
  managed: { checking: boolean; value: ManagedBy } | null,
  change: ForecastInput,
  object: unknown,
): Forecast[] {
  if (!managed || change === "unchanged") return []
  const { owners, managers, unknown } = managed.value
  const line = (
    id: string,
    tone: Forecast["tone"],
    text: string,
    details: string[] = [],
  ): Forecast => ({
    id: `reverts:${id}`,
    group: "reverts",
    tone,
    text,
    details,
  })

  // Those beyond the owner do not rewrite this resource directly, so keep only the nearest owner.
  if (owners.length > 0) {
    const [{ kind, name }] = owners
    const own = text(record(object).kind)
    return [
      line(
        "owner",
        "effect",
        `${kind} ${name} owns this ${own}. It may revert this change, or replace the ${own} without it`,
      ),
    ]
  }
  if (managed.checking)
    return [{ ...line("checking", "note", CHECKING_MANAGERS), reading: true }]

  const changes =
    typeof change === "string" ? [] : writtenFields(change, object)
  return [
    ...managers
      .filter(({ effect }) => effect !== "")
      .map(({ kind, name, effect }) => {
        const written = changes.filter(({ writers }) =>
          writers.some((writer) => WRITERS[kind].includes(writer)),
        )
        return line(
          name,
          "effect",
          `${name} ${effect}`,
          written.length > 0
            ? [`Changed fields it set: ${fieldNames(written)}`]
            : [],
        )
      }),
    ...unknown.map(({ what, reason }) =>
      line(what, "note", "Can't tell if this change may be reverted", [
        `${what}: ${reason}`,
      ]),
    ),
  ]
}

// The changed fields and the names of who wrote them.
function writtenFields(
  { before, after }: ManifestChange,
  object: unknown,
): (FieldChange & { writers: string[] })[] {
  const { managedFields } = record(record(object).metadata)
  // A field's location is within after (within before for removed fields), so put the records on
  // whichever side's array positions match and look them up.
  const recorded = (version: unknown) => ({
    ...record(version),
    metadata: { ...record(record(version).metadata), managedFields },
  })
  const from = recorded(before)
  const to = recorded(after)
  return fieldChanges(before, after)
    .filter(({ path }) => !isServerField(path))
    .map((item) => ({
      ...item,
      writers: managersOf(item.after === undefined ? from : to, item.path).map(
        ({ manager }) => manager,
      ),
    }))
}
