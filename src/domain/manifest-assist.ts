import { toYaml } from "@/domain/manifest"
import { apiGroupOf } from "@/domain/resource"
import {
  describeField,
  fieldsAt,
  isListAt,
  type KindSchema,
  keyText,
  valuesAt,
} from "@/domain/schema"
import {
  cursorField,
  readFields,
  spaced,
  type TextFields,
  type TextRange,
} from "@/domain/yaml-cursor"

// The description and candidates shown at the cursor position in the body.

export type SchemaOf = (
  group: string,
  version: string,
  kind: string,
) => KindSchema | null

// One candidate. insert is the text that goes in place of range. Indentation from the second line
// is added to match the line it goes into.
export interface Completion {
  label: string
  insert: string
  // The text compared with what was typed (from the start of range to the cursor) to filter.
  filter: string
  // The short text shown to the right of the name, and the description shown while selected.
  detail: string
  info: string
}

// The definition of the kind written in the body. Decided from lines even when the half-written
// body cannot be read.
function schemaIn(fields: TextFields, schemaOf: SchemaOf): KindSchema | null {
  const read = (key: string) =>
    fields.fields
      .find(({ path }) => path.length === 1 && path[0] === key)
      ?.text.replace(/^(["'])(.*)\1$/, "$2") ?? ""
  const apiVersion = read("apiVersion")
  return schemaOf(
    apiGroupOf(apiVersion),
    apiVersion.slice(apiVersion.indexOf("/") + 1),
    read("kind"),
  )
}

// The description of a field. Shown over a key or a value.
export function hoverAt(
  text: string,
  line: number,
  column: number,
  schemaOf: SchemaOf,
): { range: TextRange; lines: string[] } | null {
  const fields = readFields(text)
  const found = cursorField(fields, line, column)
  if (!found || found.at === "new") return null
  const schema = schemaIn(fields, schemaOf)
  const lines = schema && describeField(schema, found.path)
  return lines && { range: found.range, lines }
}

// Fields that can be written at that position, or allowed values. Fields already written in the
// same map are not offered.
export function completeAt(
  text: string,
  line: number,
  column: number,
  schemaOf: SchemaOf,
): { range: TextRange; items: Completion[] } | null {
  const fields = readFields(text)
  const found = cursorField(fields, line, column)
  if (!found) return null
  const schema = schemaIn(fields, schemaOf)
  if (!schema) return null
  const { path, at, range, siblings, hanging } = found
  if (at === "value") {
    const typed = found.line?.text ?? ""
    const values = valuesAt(schema, path)
    // When an allowed value is already written, or in empty quotes, other values are shown too.
    const quote = /^["']/.exec(typed)?.[0] ?? ""
    const plain = quote ? typed.slice(1, -1) : typed
    const chosen =
      plain === "" || values.some((value) => String(value) === plain)
    return {
      range,
      items: values.map((value) => ({
        label: String(value) || '""',
        insert: spaced(fields, range, toYaml(value).trim()),
        filter: chosen ? typed || String(value) : `${quote}${value}`,
        detail: "",
        info: "",
      })),
    }
  }
  const written = at === "key"
  const parent = written ? path.slice(0, -1) : path
  // Where the contents of an array are first being written, the element marker is inserted as well.
  const list = !written && isListAt(schema, parent)
  const target = list ? [...parent, 0] : parent
  const lead = list ? "- " : ""
  const below = `\n${" ".repeat(hanging + lead.length)}  `
  const options = (fieldsAt(schema, target) ?? []).filter(
    ({ name }) => list || !siblings.includes(name),
  )
  if (options.length === 0 && !written)
    return {
      range,
      items: valuesAt(schema, target).map((value) => ({
        label: String(value) || '""',
        insert: spaced(fields, range, `${lead}${toYaml(value).trim()}`),
        filter: String(value),
        detail: "",
        info: "",
      })),
    }
  return {
    range,
    items: options.map(({ name, type, required, description, shape }) => ({
      label: name,
      // While fixing a name, the value written after it is kept.
      insert: written
        ? keyText(name)
        : `${lead}${keyText(name)}:${
            shape === "value" ? " " : shape === "map" ? below : `${below}- `
          }`,
      filter: name,
      detail: required ? `${type}, required` : type,
      info: description,
    })),
  }
}
