// Turns a draft written while read-only into text to hand to someone.
import { isMap, isScalar, parseAllDocuments } from "yaml"
import { diffText } from "@/domain/diff-text"
import { isSameValue } from "@/domain/field-changes"
import { record } from "@/domain/json"
import { parseManifest, toYaml, YAML_OPTIONS } from "@/domain/manifest"
import { withoutServerFields } from "@/domain/server-fields"
import { usesAnchors } from "@/domain/three-way"

// Removes only server-added fields from the body. Written comments and order are kept.
export function draftYaml(text: string): string {
  const [document] = parseAllDocuments(text, YAML_OPTIONS)
  if (!document) return ""
  const kept = withoutServerFields(document.toJS())
  // A body with aliases (&, *) is rebuilt from values, since a removed field may be an alias
  // source.
  if (usesAnchors(document)) return toYaml(kept)
  prune(document.contents, kept)
  const copied = document.toString({ lineWidth: 0 })
  // If a specially written key was missed, content takes priority over comments and it is rebuilt
  // from values.
  return isSameValue(parseManifest(copied).value, kept) ? copied : toYaml(kept)
}

// Removes from the body the fields not in kept.
function prune(node: unknown, kept: unknown) {
  if (!isMap(node)) return
  const fields = record(kept)
  node.items = node.items.filter(({ key, value }) => {
    const name = String(isScalar(key) ? key.value : key)
    if (!Object.keys(fields).includes(name)) return false
    prune(value, fields[name])
    return true
  })
}

// The difference between the original version and the draft. Starts with what is proposed to change
// and where, and that it is not applied yet. The original version may have changed in the cluster
// since writing began, so it is not described as the current content.
export function draftDiffText(
  source: unknown,
  draft: unknown,
  { resource, cluster }: { resource: string; cluster: string },
): string {
  const text = (object: unknown) =>
    toYaml(withoutServerFields(object), { sortKeys: true })
  return `${[
    `${resource} on ${cluster}`,
    "Draft, not applied",
    "--- Read from the cluster",
    "+++ Draft",
    diffText(text(source), text(draft)),
  ].join("\n")}\n`
}
