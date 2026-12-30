import { type FieldPath, pathLabel } from "@/domain/field-changes"
import { isRecord, list, texts } from "@/domain/json"
import { toYaml } from "@/domain/manifest"

// Reads the kind definitions the cluster publishes (OpenAPI v3) and builds field descriptions,
// completions, checks and templates. Checks report only what can be decided. The API server makes
// the final call.

// The definitions needed for one kind, returned by Rust.
export interface KindDefinitions {
  // The name of this kind's definition within definitions. null if not defined.
  root: string | null
  definitions: Record<string, unknown>
}

type JsonType = "string" | "integer" | "number" | "boolean" | "array" | "object"
const JSON_TYPES: readonly unknown[] = [
  "string",
  "integer",
  "number",
  "boolean",
  "array",
  "object",
]

// The definition of one field with $ref, allOf, oneOf and anyOf resolved. Inner definitions are
// resolved when traversed.
interface Field {
  description: string
  // Writable types. null if undecidable.
  types: JsonType[] | null
  format: string
  // Writable values. null if not restricted.
  values: unknown[] | null
  // The value the API server fills in if not written. undefined if none or an empty object.
  fallback: unknown
  properties: Map<string, unknown>
  required: string[]
  // The value definition of a map with free keys. null if keys are not free.
  members: unknown
  items: unknown
  // Whether fields not in the definition are explicitly writable.
  open: boolean
}

export interface KindSchema {
  group: string
  version: string
  kind: string
  root: Field
  resolve: (raw: unknown) => Field
}

const REFERENCE = "#/components/schemas/"
// The depth at which to stop even if definition references are cyclic.
const MAX_REFERENCES = 20
// Embedded resources may write these even if not in the definition.
const EMBEDDED = ["apiVersion", "kind", "metadata"]

const union = <T>(a: readonly T[], b: readonly T[]) => [
  ...new Set([...a, ...b]),
]

function resolveWith(
  definitions: Record<string, unknown>,
  raw: unknown,
  depth: number,
): Field {
  const own = isRecord(raw) ? raw : {}
  const parts: Field[] = []
  if (depth > 0) {
    if (typeof own.$ref === "string") {
      const name = own.$ref.replace(REFERENCE, "")
      parts.push(resolveWith(definitions, definitions[name], depth - 1))
    }
    for (const part of list(own.allOf))
      parts.push(resolveWith(definitions, part, depth - 1))
  }
  const branches =
    depth > 0
      ? [...list(own.oneOf), ...list(own.anyOf)].map((part) =>
          resolveWith(definitions, part, depth - 1),
        )
      : []
  const first = <T>(own: T | null, of: (part: Field) => T | null): T | null =>
    own ?? parts.map(of).find((value) => value !== null) ?? null
  const intOrString =
    own["x-kubernetes-int-or-string"] === true || own.format === "int-or-string"
  const written = JSON_TYPES.includes(own.type) ? [own.type as JsonType] : null
  // A CRD oneOf often only adds conditions to a field that has type. Branch types are combined only
  // when there is no type.
  const alternatives =
    branches.length > 0 && branches.every(({ types }) => types !== null)
      ? union(
          branches.flatMap(({ types }) => types ?? []),
          [],
        )
      : null
  const properties = new Map<string, unknown>()
  for (const part of parts)
    for (const [name, field] of part.properties) properties.set(name, field)
  if (isRecord(own.properties))
    for (const [name, field] of Object.entries(own.properties))
      properties.set(name, field)
  const { additionalProperties } = own
  const members = first(
    isRecord(additionalProperties) ? additionalProperties : null,
    ({ members }) => members,
  )
  const types = intOrString
    ? (["integer", "string"] as JsonType[])
    : (first(written, ({ types }) => types) ?? alternatives)
  const embedded = own["x-kubernetes-embedded-resource"] === true
  // An embedded resource with no fields described. Fields other than those added below can also be
  // written.
  const bare = embedded && properties.size === 0
  if (embedded)
    for (const name of EMBEDDED)
      if (!properties.has(name)) properties.set(name, {})
  return {
    description:
      (typeof own.description === "string" && own.description) ||
      (parts.find(({ description }) => description)?.description ?? ""),
    types,
    format:
      (typeof own.format === "string" && own.format) ||
      (parts.find(({ format }) => format)?.format ?? ""),
    values: first(
      Array.isArray(own.enum) ? own.enum : null,
      ({ values }) => values,
    ),
    fallback:
      "default" in own && !isEmpty(own.default)
        ? own.default
        : parts.find(({ fallback }) => fallback !== undefined)?.fallback,
    properties,
    required: union(
      parts.flatMap(({ required }) => required),
      texts(own.required),
    ),
    members,
    items: first(own.items ?? null, ({ items }) => items),
    open:
      own["x-kubernetes-preserve-unknown-fields"] === true ||
      additionalProperties === true ||
      [...parts, ...branches].some(({ open }) => open) ||
      bare,
  }
}

const isEmpty = (value: unknown) =>
  value === null ||
  value === undefined ||
  value === "" ||
  (Array.isArray(value) && value.length === 0) ||
  (isRecord(value) && Object.keys(value).length === 0)

// Makes a kind definition usable. null if there is no definition or the CRD describes no fields.
export function kindSchema(
  { group, version, kind }: { group: string; version: string; kind: string },
  { root, definitions }: KindDefinitions,
): KindSchema | null {
  if (root === null) return null
  const known = new Map<unknown, Field>()
  const resolve = (raw: unknown) => {
    const found = known.get(raw)
    if (found) return found
    const field = resolveWith(definitions, raw, MAX_REFERENCES)
    known.set(raw, field)
    return field
  }
  const field = resolve(definitions[root])
  const described = [...field.properties.keys()].some(
    (name) => !EMBEDDED.includes(name),
  )
  return described ? { group, version, kind, root: field, resolve } : null
}

// The child definition. null for unwritable fields, undefined for undecidable ones.
function childOf(
  { resolve }: KindSchema,
  field: Field,
  segment: string | number,
): Field | null | undefined {
  if (typeof segment === "number")
    return field.items ? resolve(field.items) : undefined
  const raw = field.properties.get(segment)
  if (raw !== undefined) return resolve(raw)
  if (field.members) return resolve(field.members)
  // A definition that describes no fields (RawExtension and the like) cannot decide what may be
  // written. Look at the definition after merging parts and branches. Condition-only branches (such
  // as a oneOf of only required) naturally describe no fields.
  const undescribed = field.properties.size === 0
  return field.open || undescribed || !mayBe(field, "object") ? undefined : null
}

const mayBe = ({ types }: Field, type: JsonType) =>
  types === null || types.includes(type)

// The definition at the end of the path. null if absent or undecidable. required says whether the
// parent marks it required.
function fieldAt(
  schema: KindSchema,
  path: FieldPath,
): { field: Field; required: boolean } | null {
  let field: Field = schema.root
  let required = false
  for (const segment of path) {
    const child = childOf(schema, field, segment)
    if (!child) return null
    required = field.required.includes(String(segment))
    field = child
  }
  return { field, required }
}

// Type names, following the kubectl explain notation.
export function typeLabel(schema: KindSchema, field: Field): string {
  const { types, items, members, properties, format } = field
  if (types === null) return "any value"
  return types
    .map((type) => {
      if (type === "array")
        return items ? `[]${typeLabel(schema, schema.resolve(items))}` : "list"
      if (type === "object" && properties.size === 0 && members)
        return `map[string]${typeLabel(schema, schema.resolve(members))}`
      return type === "string" && format === "date-time" ? "date-time" : type
    })
    .join(" or ")
}

const MAX_LISTED = 12
const shown = (value: unknown) =>
  typeof value === "string" ? value || '""' : JSON.stringify(value)
const valuesText = (values: readonly unknown[]) =>
  values.length > MAX_LISTED
    ? `${values.slice(0, MAX_LISTED).map(shown).join(", ")} and ${values.length - MAX_LISTED} more`
    : values.map(shown).join(", ")

// The field description, as one string per paragraph. null for fields not defined.
export function describeField(
  schema: KindSchema,
  path: FieldPath,
): string[] | null {
  if (path.length === 0) return null
  const found = fieldAt(schema, path)
  if (!found) return null
  const { field, required } = found
  return [
    `${pathLabel(path)}: ${typeLabel(schema, field)}${required ? ", required" : ""}`,
    ...(field.values ? [`One of: ${valuesText(field.values)}`] : []),
    ...(field.fallback === undefined
      ? []
      : [`Default: ${shown(field.fallback)}`]),
    ...(field.description
      ? [field.description]
      : ["The cluster gives no description for this field."]),
  ]
}

// One thing writable at that position.
export interface FieldOption {
  name: string
  type: string
  required: boolean
  description: string
  // How the value follows. list is an array, map is a block below, value is a value on the same
  // line.
  shape: "list" | "map" | "value"
}

const shapeOf = ({ types }: Field): FieldOption["shape"] =>
  types?.includes("array")
    ? "list"
    : types?.includes("object")
      ? "map"
      : "value"

// Fields writable in a map, required ones first. null if not a map.
export function fieldsAt(
  schema: KindSchema,
  path: FieldPath,
): FieldOption[] | null {
  const field = fieldAt(schema, path)?.field
  if (!field || field.properties.size === 0) return null
  return [...field.properties]
    .map(([name, raw]) => {
      const child = schema.resolve(raw)
      return {
        name,
        type: typeLabel(schema, child),
        required: field.required.includes(name),
        description: child.description,
        shape: shapeOf(child),
      }
    })
    .sort(
      (a, b) =>
        Number(b.required) - Number(a.required) || a.name.localeCompare(b.name),
    )
}

// Whether the field is a list.
export function isListAt(schema: KindSchema, path: FieldPath): boolean {
  const field = fieldAt(schema, path)?.field
  return field?.types?.includes("array") ?? false
}

// Allowed values. Empty if not restricted.
export function valuesAt(schema: KindSchema, path: FieldPath): unknown[] {
  const field = fieldAt(schema, path)?.field
  if (!field) return []
  if (field.values) return field.values
  return field.types?.length === 1 && field.types[0] === "boolean"
    ? [true, false]
    : []
}

export interface SchemaFinding {
  path: FieldPath
  severity: "warning"
  message: string
}

// The limit on findings for one body, so the list is not flooded when the kind is wrong.
const MAX_FINDINGS = 100
// Fields that other checks look at.
const IDENTITY = ["apiVersion", "kind"]

const typeOf = (value: unknown): JsonType =>
  Array.isArray(value)
    ? "array"
    : typeof value === "number"
      ? Number.isInteger(value)
        ? "integer"
        : "number"
      : typeof value === "boolean"
        ? "boolean"
        : typeof value === "string"
          ? "string"
          : "object"

const NOUN: Record<JsonType, string> = {
  string: "a string",
  integer: "an integer",
  number: "a number",
  boolean: "true or false",
  array: "a list",
  object: "a mapping",
}

// Checks the body against the definition. status is not something the user writes, so it is
// skipped. If blank, also reports required fields left empty (when creating from a template).
export function checkSchema(
  schema: KindSchema,
  value: unknown,
  { blank = false } = {},
): SchemaFinding[] {
  const found: SchemaFinding[] = []
  const add = (path: FieldPath, message: string) => {
    found.push({ path, severity: "warning", message })
  }
  const walk = (path: FieldPath, value: unknown, field: Field): void => {
    // null is the same as not written.
    if (value === null || value === undefined || found.length >= MAX_FINDINGS)
      return
    const type = typeOf(value)
    const { types } = field
    if (
      types !== null &&
      !types.includes(type) &&
      !(type === "integer" && types.includes("number"))
    ) {
      const expected = types.map((type) => NOUN[type]).join(" or ")
      add(
        path,
        `${pathLabel(path)} must be ${expected}, but this is ${NOUN[type]}`,
      )
      return
    }
    if (
      field.values &&
      !field.values.includes(value) &&
      typeof value !== "object"
    ) {
      add(path, `${pathLabel(path)} must be one of ${valuesText(field.values)}`)
      return
    }
    if (Array.isArray(value)) {
      if (field.items)
        value.forEach((item, index) => {
          walk([...path, index], item, schema.resolve(field.items))
        })
      return
    }
    if (!isRecord(value)) return
    const blanks = new Set<string>()
    for (const name of field.required) {
      const label = pathLabel([...path, name])
      const written = Object.getOwnPropertyDescriptor(value, name)?.value
      const raw = field.properties.get(name)
      // If there is a default, the API server fills it in.
      if (raw && schema.resolve(raw).fallback !== undefined) continue
      if (written === undefined) add([...path, name], `${label} is required`)
      // For existing objects, the API server may return null or empty values (Event eventTime).
      else if (
        blank &&
        (written === null ||
          written === "" ||
          (Array.isArray(written) && written.length === 0))
      ) {
        blanks.add(name)
        add([...path, name], `${label} is required and is still empty`)
      }
    }
    for (const [name, child] of Object.entries(value)) {
      // Do not also report a mismatch with writable values for fields already reported as empty.
      if (blanks.has(name)) continue
      const at = [...path, name]
      if (path.length === 0 && (IDENTITY.includes(name) || name === "status"))
        continue
      const next = childOf(schema, field, name)
      if (next === null)
        add(at, `${pathLabel(at)} is not a known field of ${schema.kind}`)
      else if (next) walk(at, child, next)
    }
  }
  walk([], value, schema.root)
  return found.slice(0, MAX_FINDINGS)
}

// The depth listed in templates. Stops even if definitions are cyclic.
const MAX_DEPTH = 8

// A template listing required fields nested. base is a body with only apiVersion, kind and
// metadata.
export function templateText(schema: KindSchema, base: unknown): string {
  const lines: string[] = []
  const comment = (field: Field) => {
    const values = field.values ? `, one of: ${valuesText(field.values)}` : ""
    // Fits in one comment line even if a value contains newlines.
    return `# ${typeLabel(schema, field)}${values}`.replace(/\s+/g, " ")
  }
  // Fields to list. Even in definitions that do not require spec (CRD top level, Pod templates),
  // list spec if it has required fields inside.
  const requiredIn = (field: Field, depth: number): string[] => {
    if (depth >= MAX_DEPTH) return []
    const required = field.required.filter((name) => field.properties.has(name))
    const spec = field.properties.get("spec")
    return spec !== undefined &&
      !required.includes("spec") &&
      requiredIn(schema.resolve(spec), depth + 1).length > 0
      ? [...required, "spec"]
      : required
  }
  // lead is the "- " added only to the first line of a list element.
  const write = (
    field: Field,
    names: string[],
    indent: string,
    lead: string,
    depth: number,
  ) => {
    let first = lead
    for (const name of names) {
      const child = schema.resolve(field.properties.get(name))
      const within = requiredIn(child, depth)
      const start = `${indent}${first}${keyText(name)}:`
      const below = `${indent}${" ".repeat(lead.length)}  `
      first = " ".repeat(lead.length)
      const shape = shapeOf(child)
      const items = child.items ? schema.resolve(child.items) : null
      const each = items ? requiredIn(items, depth) : []
      if (child.fallback !== undefined && shape === "value")
        lines.push(
          `${start} ${toYaml(child.fallback).trim()} ${comment(child)}`,
        )
      else if (shape === "list" && items && each.length > 0) {
        lines.push(`${start} ${comment(child)}`)
        write(items, each, below, "- ", depth + 1)
      } else if (shape === "list") lines.push(`${start} [] ${comment(child)}`)
      else if (shape === "map" && within.length > 0) {
        lines.push(start)
        write(child, within, below, "", depth + 1)
      } else if (shape === "map") lines.push(`${start} {} ${comment(child)}`)
      // A placeholder for numbers and booleans could be created as is, so leave them blank.
      else if (child.types?.includes("string"))
        lines.push(`${start} "" ${comment(child)}`)
      else lines.push(`${start} ${comment(child)}`)
    }
  }
  const { root } = schema
  const isKnown = (name: string) => [...EMBEDDED, "status"].includes(name)
  const names = requiredIn(root, 0).filter((name) => !isKnown(name))
  const spec = root.properties.get("spec")
  const specField = spec === undefined ? null : schema.resolve(spec)
  const specNames = specField ? requiredIn(specField, 1) : names
  if (specNames.length > 0) {
    lines.push(
      "# These are the required fields. Press Ctrl+Space (⌘I on macOS) for the others.",
    )
    write(root, names, "", "", 0)
  } else {
    // No required declarations. List only field names as comments.
    write(
      root,
      names.filter((name) => name !== "spec"),
      "",
      "",
      0,
    )
    if (specField) lines.push("spec:")
    const indent = specField ? "  " : ""
    lines.push(
      `${indent}# The definition does not say which of these fields are required.`,
    )
    for (const [name, raw] of (specField ?? root).properties)
      if (specField || !isKnown(name))
        lines.push(
          `${indent}# ${keyText(name)}: ${typeLabel(schema, schema.resolve(raw))}`,
        )
  }
  return `${toYaml(base)}${lines.join("\n")}\n`
}

// The form writable as a YAML key.
export const keyText = (name: string) => toYaml(name).trim()
