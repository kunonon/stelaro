// How to read metadata.managedFields, the API server's record of who wrote which field.
import { type FieldPath, keyLabel } from "@/domain/field-changes"
import { isRecord, list, record, text } from "@/domain/json"

// The record of one writer.
export interface FieldManager {
  // The name the client gave (fieldManager or User-Agent).
  manager: string
  // Apply (server-side apply) or Update (other writes).
  operation: string
  // The name, only for writes through status or scale.
  subresource: string
  apiVersion: string
  // When this writer last wrote. Not a per-field time. Empty if none.
  time: string
  // The owned fields (fieldsV1). Read them with ownedFields or managersOf.
  fields: unknown
}

// The list of writers, newest last write first, with untimed ones last.
export function fieldManagersOf(object: unknown): FieldManager[] {
  return list(record(record(object).metadata).managedFields)
    .filter(isRecord)
    .map((entry) => ({
      manager: text(entry.manager),
      operation: text(entry.operation),
      subresource: text(entry.subresource),
      apiVersion: text(entry.apiVersion),
      time: text(entry.time),
      fields: entry.fieldsV1,
    }))
    .sort((a, b) => (Date.parse(b.time) || 0) - (Date.parse(a.time) || 0))
}

export interface LastWrite {
  // API time.
  time: string
  // The name the writer gave. Empty if unknown.
  manager: string
  // Whether there is a record of value writes (managedFields). If not, time is the creation time.
  recorded: boolean
}

// stringData remains in the records instead of data when written with server-side apply.
const VALUE_FIELDS = ["f:data", "f:binaryData", "f:stringData"]

// The last write: the later of the newest time of writers holding values and the creation time.
// Null if neither exists.
export function lastWriteOf(object: unknown): LastWrite | null {
  const created = text(record(record(object).metadata).creationTimestamp)
  const written = fieldManagersOf(object).find(
    ({ time, fields }) =>
      time !== "" && VALUE_FIELDS.some((field) => field in record(fields)),
  )
  if (written && !(Date.parse(created) > Date.parse(written.time)))
    return { time: written.time, manager: written.manager, recorded: true }
  return created
    ? { time: created, manager: "", recorded: written !== undefined }
    : null
}

// fieldsV1 keys. f:name is a field, k:{…} an array element determined by key values, v:value an
// element of an array of plain values, i:number a position in an array. "." (the block itself) and
// unreadable forms are null.
type Step =
  | { kind: "field"; name: string }
  | { kind: "item"; keys: Record<string, unknown> }
  | { kind: "value"; value: unknown }
  | { kind: "index"; at: number }

function stepOf(key: string): Step | null {
  const rest = key.slice(2)
  if (key.startsWith("f:")) return { kind: "field", name: rest }
  if (key.startsWith("i:") && /^\d+$/.test(rest))
    return { kind: "index", at: Number(rest) }
  if (!key.startsWith("k:") && !key.startsWith("v:")) return null
  try {
    const value: unknown = JSON.parse(rest)
    if (key.startsWith("v:")) return { kind: "value", value }
    return isRecord(value) ? { kind: "item", keys: value } : null
  } catch {
    return null
  }
}

function stepLabel(label: string, step: Step): string {
  switch (step.kind) {
    case "field":
      return keyLabel(label, step.name)
    case "index":
      return `${label}[${step.at}]`
    case "value":
      return `${label}[${JSON.stringify(step.value)}]`
    case "item": {
      const keys = Object.entries(step.keys)
      // An element determined by name alone is written with just the name, as in other screens.
      return keys.length === 1 && keys[0][0] === "name"
        ? `${label}[${keys[0][1]}]`
        : `${label}[${keys.map(([key, value]) => `${key}=${value}`).join(",")}]`
    }
  }
}

// The paths of the owned fields. Only leaves are listed.
export function ownedFields({ fields }: Pick<FieldManager, "fields">) {
  const found: string[] = []
  const walk = (label: string, node: unknown) => {
    const children = Object.entries(record(node)).flatMap(([key, child]) => {
      const step = stepOf(key)
      return step ? [{ step, child }] : []
    })
    if (children.length === 0 && label !== "") found.push(label)
    for (const { step, child } of children) walk(stepLabel(label, step), child)
  }
  walk("", fields)
  return found
}

const isAt = (step: Step, key: string | number, value: unknown): boolean => {
  switch (step.kind) {
    case "field":
      return step.name === key
    case "index":
      return step.at === key
    case "value":
      return (
        typeof key === "number" &&
        JSON.stringify(step.value) === JSON.stringify(value)
      )
    case "item":
      return (
        typeof key === "number" &&
        isRecord(value) &&
        Object.entries(step.keys).every(([name, part]) => value[name] === part)
      )
  }
}

// The writers that own the field at path. path is a location within object (such as the path of
// fieldChanges). The keys of array elements differ by kind (ports uses containerPort and protocol),
// so they are matched with the current element values. A record holding a block as a whole (with
// empty contents) is considered to hold every field inside it.
export function managersOf(object: unknown, path: FieldPath): FieldManager[] {
  return fieldManagersOf(object).filter(({ fields }) => {
    let node = fields
    let value = object
    for (const key of path) {
      value = Array.isArray(value)
        ? value[Number(key)]
        : isRecord(value)
          ? value[key]
          : undefined
      const entry = Object.entries(record(node)).find(([name]) => {
        const step = stepOf(name)
        return step !== null && isAt(step, key, value)
      })
      if (!entry) return false
      node = entry[1]
      if (Object.keys(record(node)).length === 0) return true
    }
    return true
  })
}
