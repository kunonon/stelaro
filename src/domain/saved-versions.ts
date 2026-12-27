// Versions saved in this tab. Builds the body restored to the values before saving, and the diff
// text.
import { diffText } from "@/domain/diff-text"
import { fieldChanges } from "@/domain/field-changes"
import { record } from "@/domain/json"
import { editableManifest, toYaml } from "@/domain/manifest"
import { withoutStringData } from "@/domain/manifest-review"
import { withoutServerFields } from "@/domain/server-fields"
import { compareThree, mergeText } from "@/domain/three-way"

// Keys changed by the save. For Secrets, values are not held; only names are kept.
export interface ChangedKey {
  label: string
  change: "added" | "changed" | "removed"
}

// at is the time the save succeeded (local clock milliseconds). before and after are the whole
// objects before and after saving.
export type SavedVersion =
  | { at: number; before: unknown; after: unknown }
  | { at: number; keys: ChangedKey[] }

// Makes a save into a record. Secret values are not kept even in memory.
export const savedVersion = (
  at: number,
  before: unknown,
  after: unknown,
  secret: boolean,
): SavedVersion =>
  secret ? { at, keys: changedKeys(before, after) } : { at, before, after }

function changedKeys(before: unknown, after: unknown): ChangedKey[] {
  // Also lists per key when a key is first added to a Secret without data.
  const plain = (object: unknown) => ({
    data: {},
    ...record(withoutServerFields(withoutStringData(object))),
  })
  return fieldChanges(plain(before), plain(after)).map(
    ({ label, before, after }) => ({
      label,
      change:
        before === undefined
          ? "added"
          : after === undefined
            ? "removed"
            : "changed",
    }),
  )
}

export type Restoration =
  | {
      text: string
      // Fields restored to their previous values.
      restored: string[]
      // Fields not restored because they changed elsewhere after saving.
      skipped: string[]
    }
  | { error: string }

// The body with only the fields that save changed, taken from the current contents, restored to
// their pre-save values. Restoring the whole previous version would also revert fields changed by
// others and controllers after saving.
export function restoreSave(
  { before, after }: { before: unknown; after: unknown },
  current: unknown,
): Restoration {
  // Version, status and controller annotations stay as in the current contents.
  const base = withoutServerFields(after)
  const theirs = withoutServerFields(before)
  const now = editableManifest(current)
  const items = compareThree(base, now, theirs)
  const labels = (side: "theirs" | "both") =>
    items.filter((item) => item.side === side).map(({ label }) => label)
  const merged = mergeText({
    text: toYaml(now),
    base,
    theirs,
    taken: new Set(),
  })
  return "error" in merged
    ? merged
    : {
        text: merged.text,
        restored: labels("theirs"),
        skipped: labels("both"),
      }
}

// The text to copy. Starts with what was saved, where and when. Removes status and server-written
// fields and aligns the key order of the two bodies.
export function saveDiffText(
  version: SavedVersion,
  {
    resource,
    cluster,
    savedAt,
  }: { resource: string; cluster: string; savedAt: string },
): string {
  const heading = [`${resource} on ${cluster}`, `Saved at ${savedAt}`]
  if ("keys" in version)
    return `${[
      ...heading,
      "Secret values are not included. Changed fields:",
      ...version.keys.map(({ label, change }) => `  ${label}: ${change}`),
    ].join("\n")}\n`
  const text = (object: unknown) =>
    toYaml(withoutServerFields(object), { sortKeys: true })
  return `${[
    ...heading,
    "--- Before saving",
    "+++ After saving",
    diffText(text(version.before), text(version.after)),
  ].join("\n")}\n`
}
