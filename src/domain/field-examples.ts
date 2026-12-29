import { type FieldPath, pathLabel } from "@/domain/field-changes"
import { toYaml } from "@/domain/manifest"
import {
  cursorField,
  type FieldLine,
  isInside,
  readFields,
  spaced,
  type TextRange,
  wholeValue,
} from "@/domain/yaml-cursor"

// How resources of the same kind write the field under the cursor. Collecting and excluding values
// is done in Rust (examples.rs).

export interface FieldExample {
  // The key in label and annotation blocks. Null elsewhere.
  key: string | null
  value: string | number | boolean
  // The number of resources using this value, and the names of some of them.
  count: number
  names: { namespace: string | null; name: string }[]
}

export interface FieldExamples {
  // Ordered by count, highest first.
  values: FieldExample[]
  // Numbers of values that did not fit in the number that can be passed, values excluded as looking
  // secret, and values excluded as long or multi-line.
  more: number
  withheld: number
  long: number
  // The number of resources read, and whether the list limit cut it off.
  read: number
  truncated: boolean
  // The reason the rest could not be read.
  incomplete: string | null
  // The range read. Null means all namespaces.
  namespace: string | null
}

// The field to look up examples for.
export interface ExampleTarget {
  path: FieldPath
  label: string
  // The place and body when looked up from an empty line or a half-typed name. Null for a field
  // with a value.
  cursor: { range: TextRange; text: string } | null
}

const NOT_SINGLE =
  "Examples are available only for single values, labels and annotations"

// Names of blocks that list pairs (same as is_pairs in examples.rs).
const isPairs = (path: FieldPath) =>
  ["labels", "annotations", "matchLabels"].includes(
    String(path[path.length - 1]),
  )

const childrenOf = (fields: FieldLine[], parent: FieldPath) =>
  fields.filter(({ path }) => isInside(path, parent))

// The field at the cursor (starting at 1). Where lookup is not possible, the reason.
export function exampleTarget(
  text: string,
  line: number,
  column: number,
): ExampleTarget | { error: string } {
  const read = readFields(text)
  const found = cursorField(read, line, column)
  if (!found) return { error: "Place the cursor on a field first" }
  const { path, at, range } = found
  const label = pathLabel(path)
  if (at === "new")
    return isPairs(path)
      ? { path, label, cursor: { range, text } }
      : { error: NOT_SINGLE }
  const single =
    found.line && !/^[|>]/.test(found.line.text) && wholeValue(read, found.line)
  return !single && !isPairs(path)
    ? { error: NOT_SINGLE }
    : { path, label, cursor: null }
}

// The path passed to Rust. Elements at any position count as the same field.
export const examplePath = (path: FieldPath): string[] =>
  path.map((segment) => (typeof segment === "number" ? "*" : segment))

export const exampleText = ({ key, value }: FieldExample) =>
  key === null
    ? toYaml(value).trim()
    : `${toYaml(key).trim()}: ${toYaml(value).trim()}`

// The replacement that inserts the chosen example into the body. Null if the insertion point is no
// longer in the body.
export function placeExample(
  text: string,
  { path, cursor }: ExampleTarget,
  example: FieldExample,
): { range: TextRange; text: string } | null {
  const read = readFields(text)
  const { fields, lines } = read
  const written = exampleText(example)
  const at = (path: FieldPath) =>
    fields.find((field) => pathLabel(field.path) === pathLabel(path))
  const intoValue = (line: FieldLine, written: string) => {
    const range = wholeValue(read, line)
    return range && { range, text: spaced(read, range, written) }
  }
  if (example.key === null) {
    const line = at(path)
    return line ? intoValue(line, written) : null
  }
  // If the same key exists, its value is replaced.
  const same = at([...path, example.key])
  if (same) return intoValue(same, toYaml(example.value).trim())
  if (cursor?.text === text)
    return { range: cursor.range, text: spaced(read, cursor.range, written) }
  const parent = at(path)
  if (!parent) return null
  const [child] = childrenOf(fields, path)
  if (child) {
    // Adding from the end of the previous line puts the cursor after the inserted pair.
    const line = child.key.startLine - 1
    const column = lines[line - 1].length + 1
    return {
      range: {
        startLine: line,
        startColumn: column,
        endLine: line,
        endColumn: column,
      },
      text: `\n${" ".repeat(child.key.startColumn - 1)}${written}`,
    }
  }
  if (parent.text !== "" && parent.text !== "{}") return null
  if (parent.text === "" && !wholeValue(read, parent)) return null
  // A following comment stays on the key line.
  const { startLine, endColumn } = parent.value
  const line = lines[startLine - 1]
  return {
    range: { ...parent.value, endColumn: line.length + 1 },
    text: `${line.slice(endColumn - 1).trimStart()}\n${" ".repeat(parent.key.startColumn + 1)}${written}`,
  }
}
