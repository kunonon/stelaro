// Starts a new body from an existing (or formerly existing) resource.
import { record, text } from "@/domain/json"
import { cluesOf } from "@/domain/managed-by"
import { forCreate } from "@/domain/server-fields"

// What is passed to the add-resource pane instead of a template.
export interface CreateStart {
  manifest: unknown
  // Names of fields removed from the original object.
  removed: string[]
  // Things to know before creating.
  notes: string[]
}

export const UNSAVED = "Your unsaved edits are not included."

// The body that recreates a disappeared resource from the last read content.
export function startRecreation(
  object: unknown,
  unsaved: boolean,
): CreateStart {
  const { manifest, removed, notes } = forCreate(object)
  return { manifest, removed, notes: unsaved ? [...notes, UNSAVED] : notes }
}

// The body of a copy. namespace is null for kinds without one.
// samePlace is whether to create in the same place as the original. It cannot be created with the
// same name, so the name is changed.
export function startCopy(
  object: unknown,
  {
    namespace,
    samePlace,
    unsaved,
  }: { namespace: string | null; samePlace: boolean; unsaved: boolean },
): CreateStart {
  const { manifest, removed, notes } = forCreate(object)
  const metadata = record(record(manifest).metadata)
  const name = text(metadata.name)
  // Whether it has labels to be selected by, or a selector to select with.
  const matched =
    Object.keys(record(metadata.labels)).length > 0 ||
    record(record(manifest).spec).selector !== undefined
  return {
    manifest: {
      ...record(manifest),
      metadata: {
        ...metadata,
        ...(namespace === null ? {} : { namespace }),
        name: samePlace ? `${name}-copy` : name,
      },
    },
    removed,
    notes: [
      ...notes,
      ...managedCopyNotes(object),
      ...(samePlace && matched
        ? [
            "Labels and selectors are copied unchanged. Anything that selects the original also selects the copy, so change them before you create it if that is not what you want.",
          ]
        : []),
      ...(unsaved ? [UNSAVED] : []),
    ],
  }
}

// What may happen to a copy that keeps manager marks.
export function managedCopyNotes(object: unknown): string[] {
  const managers = managersIn(object)
  return managers.length > 0
    ? [
        `${managers.join(" and ")} may manage the original. The copy keeps its labels and annotations, but it is not part of what they manage. They may still treat it as their own and delete it.`,
      ]
    : []
}

// Managers whose names remain in annotations and labels. app.kubernetes.io/instance alone is not
// counted, since it does not tell which tool added it.
function managersIn(object: unknown): string[] {
  const clues = cluesOf(object)
  if (!clues) return []
  return [
    ...(clues.argoCd?.marked ? ["Argo CD"] : []),
    ...(clues.fluxKustomization || clues.fluxHelmRelease ? ["Flux"] : []),
    ...(clues.helm ? ["Helm"] : []),
  ]
}
