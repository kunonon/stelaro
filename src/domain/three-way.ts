// Compares three versions (base, mine, theirs) field by field and writes back into mine the fields
// only theirs changed. Used both for merging save conflicts and for undoing saved changes (when
// undoing, base is after the save, mine is the current contents, and theirs is before the save).
import {
  type Document,
  isAlias,
  isMap,
  isNode,
  isScalar,
  isSeq,
  type Pair,
  parseAllDocuments,
  visit,
  type YAMLMap,
  type YAMLSeq,
} from "yaml"
import {
  entry,
  isSameValue,
  keyLabel,
  namesOf,
  present,
} from "@/domain/field-changes"
import { isRecord } from "@/domain/json"
import { LAST_APPLIED, YAML_OPTIONS } from "@/domain/manifest"
import { withoutStringData } from "@/domain/manifest-review"
import { isControllerField } from "@/domain/server-fields"

// The location of a field. List elements are referred to by name, not index.
export type ItemPath = readonly (string | { name: string })[]

export interface MergeItem {
  // The location as a JSON string. label is not used as a selection key because keys containing
  // dots and nested fields can give the same text.
  key: string
  label: string
  path: ItemPath
  // Who changed it. both means both changed it to different values.
  side: "mine" | "theirs" | "both"
  // Absent fields are undefined.
  base: unknown
  mine: unknown
  theirs: unknown
  // When choosing a list as a whole, the names of elements that disappear if that side is chosen.
  removes?: { mine: string[]; theirs: string[] }
  // Whether both added elements at the same place. Both are kept, but whether the order matters
  // cannot be decided.
  order: boolean
  // Whether it is a field written by the API server or controllers.
  controller: boolean
}

// Groups whose keys the user chooses. Both sides can be kept per key even if both newly create
// them. Absent and empty are not distinguished.
const KEYED = new Set([
  "labels",
  "annotations",
  "data",
  "binaryData",
  "nodeSelector",
  "matchLabels",
])
// Lists whose elements are settings of "exactly one of". Splitting into fields and merging would
// keep both settings.
const WHOLE_ELEMENTS = new Set(["env", "volumes"])
// Group names and the fields inside that cannot be written together (strategy's rollingUpdate
// cannot be written depending on type). If both switched to different choices, conflict over the
// whole group. If only one side switched or the choice is the same, fields may be split.
const HANDLERS = ["httpGet", "tcpSocket", "exec", "grpc", "sleep"]
const ROLLING = ["rollingUpdate"]
const ONE_OF = new Map([
  ["livenessProbe", HANDLERS],
  ["readinessProbe", HANDLERS],
  ["startupProbe", HANDLERS],
  ["postStart", HANDLERS],
  ["preStop", HANDLERS],
  ["defaultBackend", ["service", "resource"]],
  ["strategy", ROLLING],
  ["updateStrategy", ROLLING],
  // PodDisruptionBudget
  ["spec", ["minAvailable", "maxUnavailable"]],
])
// Fields not compared. managedFields is not in the on-screen body, and the other two always take
// theirs.
const VERSION_FIELDS = ["resourceVersion", "generation"]

export const isLastApplied = ({ path }: Pick<MergeItem, "path">): boolean =>
  path.length === 3 &&
  path[0] === "metadata" &&
  path[1] === "annotations" &&
  path[2] === LAST_APPLIED

const element = (items: unknown, name: string): unknown =>
  Array.isArray(items)
    ? items.find((item) => isRecord(item) && item.name === name)
    : undefined

// Whether both switched mutually exclusive fields to different choices.
function isRivalChoice(name: unknown, values: unknown[]): boolean {
  const keys = typeof name === "string" ? ONE_OF.get(name) : undefined
  if (!keys) return false
  const [base, mine, theirs] = values.map((value) =>
    keys.map((key) => entry(value, key)),
  )
  return (
    !isSameValue(base, mine) &&
    !isSameValue(base, theirs) &&
    mine.some(
      (value, at) => (value === undefined) !== (theirs[at] === undefined),
    )
  )
}

// Lists differences of three versions. Fields equal in mine and theirs are not shown. If secret,
// the same stringData and data key is one item (the API server moves stringData into data).
export function compareThree(
  base: unknown,
  mine: unknown,
  theirs: unknown,
  { secret = false } = {},
): MergeItem[] {
  const found: MergeItem[] = []
  const add = (
    label: string,
    path: ItemPath,
    [base, mine, theirs]: unknown[],
    more: Partial<MergeItem> = {},
  ) =>
    found.push({
      key: JSON.stringify(path),
      label,
      path,
      side: isSameValue(base, mine)
        ? "theirs"
        : isSameValue(base, theirs)
          ? "mine"
          : "both",
      base,
      mine,
      theirs,
      order: false,
      controller: isControllerField(path),
      ...more,
    })

  const walk = (label: string, path: ItemPath, values: unknown[]): void => {
    const [base, mine, theirs] = values
    const last = path[path.length - 1]
    if (path.length === 2 && path[0] === "metadata") {
      if (last === "managedFields") return
      if (VERSION_FIELDS.includes(String(last))) {
        // Do not add removed lines (the version sent is taken from the loaded object, not the
        // body).
        if (mine !== undefined && theirs !== undefined && mine !== theirs)
          add(label, path, values, { side: "theirs" })
        return
      }
    }
    if (isSameValue(mine, theirs)) return
    const keyed = typeof last === "string" && KEYED.has(last)
    const list = path[path.length - 2]
    const whole =
      isRivalChoice(last, values) ||
      (typeof last === "object" &&
        typeof list === "string" &&
        WHOLE_ELEMENTS.has(list))
    if (
      !whole &&
      values.every((value) => isRecord(value) || (keyed && value === undefined))
    ) {
      for (const key of new Set(
        values.flatMap((value) => (isRecord(value) ? Object.keys(value) : [])),
      ))
        walk(
          keyLabel(label, key),
          [...path, key],
          values.map((value) => entry(value, key)),
        )
      return
    }
    // A list absent from the base is treated like an empty list. If one side removed the whole
    // list, conflict as a group.
    if (Array.isArray(mine) && Array.isArray(theirs)) {
      const names = [base === undefined ? [] : base, mine, theirs].map(
        (value) => (Array.isArray(value) ? namesOf(value) : null),
      )
      const [before, own, other] = names
      if (before && own && other) {
        if (isMoved(before, own) || isMoved(before, other)) {
          add(label, path, values, {
            removes: {
              mine: other.filter((name) => !own.includes(name)),
              theirs: own.filter((name) => !other.includes(name)),
            },
          })
          return
        }
        const contested = sharedGaps(before, own, other)
        for (const name of new Set([...other, ...own, ...before])) {
          const from = found.length
          walk(
            `${label}[${name}]`,
            [...path, { name }],
            values.map((value) => element(value, name)),
          )
          if (contested.has(name))
            for (const item of found.slice(from)) item.order = true
        }
        return
      }
    }
    add(label, path, values)
  }
  walk(
    "",
    [],
    [base, mine, theirs].map((value) =>
      present(secret ? withoutStringData(value) : value),
    ),
  )
  return found
}

// Whether the order of elements also in the base changed.
function isMoved(before: string[], after: string[]): boolean {
  const kept = after.filter((name) => before.includes(name))
  const order = before.filter((name) => after.includes(name))
  return kept.join("\n") !== order.join("\n")
}

// Names of elements both added after the same base element.
function sharedGaps(
  before: string[],
  own: string[],
  other: string[],
): Set<string> {
  // Added elements and the preceding base element. Empty if added at the start.
  const gaps = (names: string[]) => {
    let anchor = ""
    return names.flatMap((name) => {
      if (!before.includes(name)) return [{ name, anchor }]
      anchor = name
      return []
    })
  }
  const added = gaps(own).filter(({ name }) => !other.includes(name))
  const arrived = gaps(other).filter(({ name }) => !own.includes(name))
  const shared = (entries: typeof added, against: typeof added) =>
    entries.filter(({ anchor }) =>
      against.some((entry) => entry.anchor === anchor),
    )
  return new Set(
    [...shared(added, arrived), ...shared(arrived, added)].map(
      ({ name }) => name,
    ),
  )
}

const ANCHORS =
  "This text uses YAML anchors, so it cannot be merged automatically."

// The reason when the body has anchors or aliases. Rewriting one place affects other fields, so do
// not write back. Empty if none.
export function anchorNote(text: string): string {
  const [document] = parseAllDocuments(text, YAML_OPTIONS)
  return document && usesAnchors(document) ? ANCHORS : ""
}

export function usesAnchors(document: Document): boolean {
  let used = false
  visit(document, (_, node) => {
    if (!isAlias(node) && !(isNode(node) && "anchor" in node && node.anchor))
      return
    used = true
    return visit.BREAK
  })
  return used
}

// Writes back into the body the fields only theirs changed and those for which theirs was chosen in
// taken (MergeItem keys). Comments in unrewritten places remain. The written body is re-read and
// compared again; if fields that should have been taken in are missing or your changes changed,
// returns error, so a wrong merge is never shown as merged.
export function mergeText({
  text,
  base,
  theirs,
  taken,
  secret = false,
}: {
  text: string
  base: unknown
  theirs: unknown
  taken: ReadonlySet<string>
  secret?: boolean
}): { text: string } | { error: string } {
  const [document] = parseAllDocuments(text, YAML_OPTIONS)
  if (!document || document.errors.length > 0 || !isMap(document.contents))
    return { error: "Fix the errors in the manifest first" }
  if (usesAnchors(document)) return { error: ANCHORS }
  const items = compareThree(base, document.toJS(), theirs, { secret })
  const incoming = (item: MergeItem) =>
    item.side === "theirs" || (item.side === "both" && taken.has(item.key))
  const lists = secret ? withoutStringData(theirs) : theirs
  for (const item of items) {
    if (!incoming(item)) continue
    if (secret && item.path[0] === "data") dropStringData(document, item.path)
    write(document, item.path, item.theirs, lists)
  }
  // By default, values over 80 characters are folded.
  const merged = document.toString({ lineWidth: 0 })

  const [check] = parseAllDocuments(merged, YAML_OPTIONS)
  const left = compareThree(base, check?.toJS(), theirs, { secret })
  const kept = items.filter((item) => !incoming(item))
  const sound =
    check?.errors.length === 0 &&
    left.length === kept.length &&
    kept.every((item) =>
      left.some(
        ({ key, mine }) => key === item.key && isSameValue(mine, item.mine),
      ),
    )
  return sound
    ? { text: merged }
    : { error: "These versions could not be merged automatically." }
}

const pairOf = (map: YAMLMap, key: string): Pair | undefined =>
  map.items.find((item) => isScalar(item.key) && String(item.key.value) === key)

const removePair = (map: YAMLMap, key: string) => {
  const pair = pairOf(map, key)
  if (pair) map.items.splice(map.items.indexOf(pair), 1)
}

const indexOfName = (list: YAMLSeq, name: string) =>
  list.items.findIndex((item) => isMap(item) && item.get("name") === name)

// When taking a data key from theirs, remove the same key in the body's stringData. Left in place,
// the API server overwrites with that value.
function dropStringData(document: Document, path: ItemPath) {
  const root = document.contents
  if (!isMap(root)) return
  const values = pairOf(root, "stringData")?.value
  const [, key] = path
  if (isMap(values) && typeof key === "string") {
    removePair(values, key)
    if (values.items.length > 0) return
  }
  removePair(root, "stringData")
}

// Sets the field at path to value. Removes it if undefined. whole is the whole of the other
// version, used to decide where to add elements.
export function write(
  document: Document,
  path: ItemPath,
  value: unknown,
  whole: unknown,
) {
  // The same value written in two places does not become an alias (*a1).
  const create = () =>
    document.createNode(value, { aliasDuplicateObjects: false })
  let node: unknown = document.contents
  let source = whole
  for (const segment of path.slice(0, -1)) {
    if (typeof segment === "string") {
      if (!isMap(node)) return
      let pair = pairOf(node, segment)
      if (!pair) {
        pair = document.createPair(segment, {})
        append(node, pair)
      } else if (!isMap(pair.value) && !isSeq(pair.value)) {
        // A field with no value written, such as "labels:".
        pair.value = document.createNode({})
      }
      node = pair.value
      source = entry(source, segment)
    } else {
      if (!isSeq(node)) return
      node = node.items[indexOfName(node, segment.name)]
      source = element(source, segment.name)
    }
  }
  const last = path[path.length - 1]
  if (typeof last === "string") {
    if (!isMap(node)) return
    if (value === undefined) return removePair(node, last)
    const pair = pairOf(node, last)
    if (pair) pair.value = create()
    else append(node, document.createPair(last, create()))
    return
  }
  if (!last || !isSeq(node)) return
  const at = indexOfName(node, last.name)
  if (value === undefined) {
    if (at !== -1) node.items.splice(at, 1)
  } else if (at !== -1) {
    node.items[at] = create()
  } else {
    // Of the elements preceding it on the other side, insert after the nearest one also in the
    // body.
    const names = (Array.isArray(source) && namesOf(source)) || []
    const list = node
    const previous = names
      .slice(0, names.indexOf(last.name))
      .reverse()
      .map((name) => indexOfName(list, name))
      .find((index) => index !== -1)
    if (list.items.length === 0) list.flow = false
    list.items.splice((previous ?? -1) + 1, 0, create())
  }
}

// When adding to a map written as {}, stop the one-line form.
function append(map: YAMLMap, pair: Pair) {
  if (map.items.length === 0) map.flow = false
  map.items.push(pair)
}

// The form for listing. Controller fields changed only by the other side are taken in but not
// listed. Deletion starting (deletionTimestamp) goes first and annotations last.
export function groupItems(items: readonly MergeItem[]) {
  const isDeletion = ({ path }: MergeItem) =>
    path.length === 2 && path[1] === "deletionTimestamp"
  const rank = (item: MergeItem) =>
    isDeletion(item) ? 0 : item.path[1] === "annotations" ? 2 : 1
  const of = (side: MergeItem["side"]) =>
    items.filter((item) => item.side === side).sort((a, b) => rank(a) - rank(b))
  const arrived = of("theirs")
  return {
    both: of("both"),
    theirs: arrived.filter((item) => !item.controller || isDeletion(item)),
    mine: of("mine"),
    // Whether there are unlisted changes (status, version, controller annotations).
    unlisted: arrived.some((item) => item.controller && !isDeletion(item)),
  }
}

// Whether the other side's changes are only controller fields that do not touch the user's edits.
// If so, there is nothing to choose.
export const isOnlyController = (items: readonly MergeItem[]): boolean =>
  items.every((item) =>
    item.side === "mine"
      ? !item.controller
      : item.side === "theirs" &&
        item.controller &&
        item.path[1] !== "deletionTimestamp",
  )
