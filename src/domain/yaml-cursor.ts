import type { FieldPath } from "@/domain/field-changes"

// Decides the field at the cursor from the body's indentation. A half-written body has broken
// syntax and the yaml syntax tree cannot be built or is off. Reading line by line is not affected
// by errors on other lines. ponytail: does not read { } and [ ] within one line, multiline quotes,
// tags or anchors (returns null inside them). API server bodies as YAML and most hand-written
// manifests are indentation-based.

// A range in the body. Lines and columns are 1-based, and end points just after the range.
export interface TextRange {
  startLine: number
  startColumn: number
  endLine: number
  endColumn: number
}

// One line with a key.
export interface FieldLine {
  path: FieldPath
  key: TextRange
  // The value after the colon. If not on the same line, an empty range pointing to where to write
  // (after colon and space).
  value: TextRange
  // The value text, including quotes and symbols.
  text: string
}

export interface CursorField {
  // For key and value, that field. For new, the map or list about to be written.
  path: FieldPath
  at: "key" | "value" | "new"
  // Range of key, value or half-typed text. The cursor position on an empty line.
  range: TextRange
  // The field on the cursor line. null for new.
  line: FieldLine | null
  // Keys already in the same map (for key, excluding this line's).
  siblings: string[]
  // Characters from the line's indentation to the column where writing starts (the "- " part).
  hanging: number
}

interface Level {
  // Column (0-based).
  column: number
  // Key name or list position.
  segment: string | number
  // Whether children can be written under it. Not if the value is on the same line.
  open: boolean
  // The column where the list element's content starts. null if not written yet.
  content: number | null
  // Column of the first child.
  children: number | null
}

// Results of reading the body line by line.
export interface TextFields {
  lines: string[]
  fields: FieldLine[]
  // Per line, the depth (parent chain) before reading it and the field read. null for lines whose
  // content is not read (block strings and so on). block is the parent column when an empty line
  // continues a block string. Anything to the right is still inside the string.
  rows: ({
    before: Level[]
    field: FieldLine | null
    block: number | null
  } | null)[]
}

const KEY =
  /^(?:"((?:[^"\\]|\\.)*)"|'((?:[^']|'')*)'|([^\s"'#{}[\],&*!|>%@`][^:]*(?::(?=\S)[^:]*)*?))[ \t]*:(?=[ \t]|$)/

function keyOf(match: RegExpExecArray): string {
  const [, double, single, plain] = match
  if (double !== undefined) {
    try {
      return String(JSON.parse(`"${double}"`))
    } catch {
      return double
    }
  }
  return single !== undefined ? single.replace(/''/g, "'") : plain.trimEnd()
}

// Length excluding comment and spaces after the value.
function valueLength(text: string): number {
  const quoted = /^(?:"(?:[^"\\]|\\.)*"|'(?:[^']|'')*')/.exec(text)
  if (quoted) return quoted[0].length
  const comment = text.startsWith("#") ? 0 : text.search(/[ \t]#/)
  return (comment === -1 ? text : text.slice(0, comment)).trimEnd().length
}

// The number of unclosed { and [. Those inside quotes do not count.
const openBrackets = (text: string) =>
  [...text.replace(/"(?:[^"\\]|\\.)*"|'(?:[^']|'')*'/g, "")].reduce(
    (depth, character) =>
      "{[".includes(character)
        ? depth + 1
        : "}]".includes(character)
          ? depth - 1
          : depth,
    0,
  )

const pathOf = (levels: Level[]): FieldPath =>
  levels.map(({ segment }) => segment)

const isSeq = (level: Level | undefined) => typeof level?.segment === "number"

// Reads the body from the top and decides the paths of lines with keys.
export function readFields(text: string): TextFields {
  const lines = text.split(/\r?\n/)
  const fields: FieldLine[] = []
  const rows: TextFields["rows"] = []
  let levels: Level[] = []
  // Inside block strings (| and >), the parent column. While { [ are unclosed, their depth.
  let block: number | null = null
  let brackets = 0
  lines.forEach((line, index) => {
    const indent = line.search(/\S/)
    if (brackets > 0) {
      brackets = Math.max(0, brackets + openBrackets(line))
      rows.push(null)
      return
    }
    if (block !== null && indent > block) {
      rows.push(null)
      return
    }
    // Depth is copied per line (the next line rewrites it).
    const before = levels.map((level) => ({ ...level }))
    const row = { before, field: null as FieldLine | null, block }
    rows.push(row)
    if (indent === -1) return
    block = null
    if (line[indent] === "#") return
    if (/^(---|\.\.\.)(\s|$)/.test(line)) {
      levels = []
      row.before = []
      return
    }
    let column = indent
    let rest = line.slice(column)
    // Go back up to the deepest parent containing the current line.
    const enter = (column: number) => {
      const parent = levels[levels.length - 1]
      if (parent && parent.children === null) parent.children = column
    }
    while (/^-(\s|$)/.test(rest)) {
      while (levels.length > 0 && levels[levels.length - 1].column > column)
        levels.pop()
      const last = levels[levels.length - 1]
      const width = rest.slice(1).search(/\S/)
      const content = width === -1 ? null : column + 1 + width
      if (isSeq(last) && last.column === column) {
        last.segment = Number(last.segment) + 1
        last.content = content
        last.children = null
      } else {
        enter(column)
        levels.push({
          column,
          segment: 0,
          open: true,
          content,
          children: null,
        })
      }
      if (content === null) return
      column = content
      rest = line.slice(column)
    }
    const match = KEY.exec(rest)
    const scalar = match ? rest.slice(match[0].length) : rest
    if (match) {
      while (levels.length > 0 && levels[levels.length - 1].column >= column)
        levels.pop()
      enter(column)
      const start =
        column + match[0].length + Math.max(0, scalar.search(/\S|$/))
      const size = valueLength(line.slice(start))
      const at = (from: number, to: number): TextRange => ({
        startLine: index + 1,
        startColumn: from + 1,
        endLine: index + 1,
        endColumn: to + 1,
      })
      const written = line.slice(start, start + size)
      levels.push({
        column,
        segment: keyOf(match),
        // With only an anchor or tag, children can be written below.
        open: written === "" || /^[&!]\S*$/.test(written),
        content: null,
        children: null,
      })
      row.field = {
        path: pathOf(levels),
        key: at(column, column + match[0].length - 1),
        value: at(start, start + size),
        text: written,
      }
      fields.push(row.field)
      if (/^(?:[&!]\S*\s+)*[|>][-+\d]*$/.test(written)) block = column
      else if (/^[{[]/.test(written))
        brackets = Math.max(0, openBrackets(written))
      return
    }
    if (/^[|>][-+\d]*\s*(#.*)?$/.test(scalar))
      block = levels[levels.length - 1]?.column ?? null
    else if (/^[{[]/.test(scalar)) brackets = Math.max(0, openBrackets(scalar))
  })
  return { lines, fields, rows }
}

const samePath = (a: FieldPath, b: FieldPath) =>
  a.length === b.length && a.every((segment, at) => segment === b[at])

// Whether path is a field inside parent.
export const isInside = (path: FieldPath, parent: FieldPath) =>
  path.length > parent.length && parent.every((key, at) => key === path[at])

// Keys written in the map.
const keysIn = (fields: FieldLine[], parent: FieldPath) =>
  fields.flatMap(({ path }) =>
    samePath(path.slice(0, -1), parent) ? [String(path[path.length - 1])] : [],
  )

// The parent when writing starts at that column. null where indentation does not match and writing
// is impossible.
function parentAt(before: Level[], column: number): FieldPath | null {
  const levels = before.map((level) => ({ ...level }))
  while (levels.length > 0 && levels[levels.length - 1].column >= column)
    levels.pop()
  const last = levels[levels.length - 1]
  if (!last) return column === 0 ? [] : null
  if (!last.open) return null
  // Only when writing aligned with the column of the previous element or child.
  const expected = last.content ?? last.children
  return expected === null || expected === column ? pathOf(levels) : null
}

// The field at the cursor (1-based). null where undecidable (inside block strings, { } and [ ],
// comments).
export function cursorField(
  { lines, fields, rows }: TextFields,
  lineNumber: number,
  column: number,
): CursorField | null {
  const line = lines[lineNumber - 1]
  const row = rows[lineNumber - 1]
  if (line === undefined || !row) return null
  const cursor = column - 1
  const indent = line.search(/\S/)
  const { before, field } = row
  const fresh = (
    parent: FieldPath | null,
    from: number,
    to: number,
    hanging = 0,
  ): CursorField | null =>
    parent && {
      path: parent,
      at: "new",
      range: {
        startLine: lineNumber,
        startColumn: from + 1,
        endLine: lineNumber,
        endColumn: to + 1,
      },
      line: null,
      siblings: keysIn(fields, parent),
      hanging,
    }
  if (field) {
    const { key, value, text, path } = field
    if (column < key.startColumn) return null
    const siblings = keysIn(fields, path.slice(0, -1))
    siblings.splice(siblings.indexOf(String(path[path.length - 1])), 1)
    const hanging = key.startColumn - 1 - indent
    // Right after the colon a value cannot be written yet (a space is needed), so include it in the
    // key.
    if (column <= key.endColumn + 1 && column < value.startColumn)
      return {
        path,
        at: "key",
        range: key,
        line: field,
        siblings,
        hanging,
      }
    if (column > value.endColumn && text !== "") return null
    // Inside a comment on a line without a value.
    if (
      text === "" &&
      line[value.startColumn - 1] === "#" &&
      column > value.startColumn
    )
      return null
    if (/^[{[|>&*!]/.test(text)) return null
    return {
      path,
      at: "value",
      // On a line without a value, write at the cursor position.
      range:
        text === ""
          ? { ...value, startColumn: column, endColumn: column }
          : value,
      line: field,
      siblings,
      hanging,
    }
  }
  if (indent === -1)
    return row.block !== null && cursor > row.block
      ? null
      : fresh(parentAt(before, cursor), cursor, cursor)
  if (line[indent] === "#" || cursor < indent) return null
  // A half-typed name or a list element value.
  const levels = before.map((level) => ({ ...level }))
  let start = indent
  while (/^-(\s|$)/.test(line.slice(start))) {
    while (levels.length > 0 && levels[levels.length - 1].column > start)
      levels.pop()
    const last = levels[levels.length - 1]
    const width = line.slice(start + 1).search(/\S/)
    if (isSeq(last) && last.column === start) {
      last.segment = Number(last.segment) + 1
      last.content = null
      last.children = null
    } else {
      levels.push({
        column: start,
        segment: 0,
        open: true,
        content: null,
        children: null,
      })
    }
    if (width === -1) {
      // After "- ".
      return cursor > start + 1
        ? fresh(pathOf(levels), cursor, cursor, cursor - indent)
        : null
    }
    start += 1 + width
  }
  if (cursor < start) return null
  const size = valueLength(line.slice(start))
  if (cursor > start + size || /^[{[|>&*!]/.test(line.slice(start))) return null
  return fresh(parentAt(levels, start), start, start + size, start - indent)
}

// Text for putting a value into a range. Adds needed spaces between it and the colon and a
// following comment.
export function spaced(
  { lines }: TextFields,
  { startLine, startColumn, endLine, endColumn }: TextRange,
  written: string,
): string {
  const before = lines[startLine - 1][startColumn - 2] === ":" ? " " : ""
  const after = lines[endLine - 1][endColumn - 1] === "#" ? " " : ""
  return `${before}${written}${after}`
}

// The whole value of the field. If block strings, quotes or plain text continue onto the next
// lines, extends to their end. null for forms that cannot be replaced with another value (maps and
// lists below, { } and [ ], anchors and tags, unclosed quotes).
export function wholeValue(
  { lines, fields }: TextFields,
  { path, key, value, text }: FieldLine,
): TextRange | null {
  if (/^[{[&*!]/.test(text)) return null
  if (text === "") {
    const next = lines
      .slice(value.endLine)
      .find((line) => /^\s*[^\s#]/.test(line))
    const indent = next?.search(/\S/) ?? -1
    // A list can also start at the same column as its key.
    const nested =
      indent >= key.startColumn ||
      (indent === key.startColumn - 1 && /^\s*-(\s|$)/.test(next ?? ""))
    return nested ? null : value
  }
  const quoted = /^["']/.test(text)
  const block = /^[|>]/.test(text)
  let last = value.endLine
  for (let at = last; at < lines.length; at++) {
    const indent = lines[at].search(/\S/)
    if (indent === -1) continue
    if (indent < key.startColumn) break
    // Plain text ends at a comment. Elsewhere, # is part of the string.
    if (!quoted && !block && lines[at][indent] === "#") break
    last = at + 1
  }
  if (quoted) {
    const rest = [
      lines[value.startLine - 1].slice(value.startColumn - 1),
      ...lines.slice(value.startLine, last),
    ].join("\n")
    const closed = /^(?:"(?:[^"\\]|\\[\s\S])*"|'(?:[^']|'')*')/.exec(rest)
    if (!closed) return null
    const inside = closed[0].split("\n")
    const size = inside[inside.length - 1].length
    return {
      ...value,
      endLine: value.startLine + inside.length - 1,
      endColumn: inside.length === 1 ? value.startColumn + size : size + 1,
    }
  }
  if (last === value.endLine) return value
  if (fields.some((field) => isInside(field.path, path))) return null
  const line = lines[last - 1]
  const indent = line.search(/\S/)
  return {
    ...value,
    endLine: last,
    endColumn:
      (block ? line.length : indent + valueLength(line.slice(indent))) + 1,
  }
}
