import { isRecord } from "@/domain/json"

// Field-by-field differences between two objects. Shared by the confirmation before saving, the
// save forecast, and the comparison with the applied revision.

// The path to the value. Numbers are positions within arrays.
export type FieldPath = readonly (string | number)[]

export interface FieldChange {
  // Written the same way as Kubernetes field.Path. Arrays matched by name are written by name
  // (spec.template.spec.containers[app].image). Empty when the whole differs (values that are not
  // maps).
  label: string
  // The place in after. For a removed field, the place in before.
  path: FieldPath
  // undefined for a missing field.
  before: unknown
  after: unknown
  // The values of the same field in the values passed to others.
  others: unknown[]
}

// Keys without symbols are written as .key, others as [key] (data[app.yaml],
// annotations[example.com/a]).
export const keyLabel = (label: string, key: string) =>
  /^[\w-]+$/.test(key)
    ? label === ""
      ? key
      : `${label}.${key}`
    : `${label}[${key}]`

// How the whole path is written. Arrays are written by number.
export const pathLabel = (path: FieldPath) =>
  path.reduce<string>(
    (label, segment) =>
      typeof segment === "number"
        ? `${label}[${segment}]`
        : keyLabel(label, segment),
    "",
  )

// null is treated the same as a missing field.
export const present = (value: unknown) => (value === null ? undefined : value)

// The names of array elements. Returned only when every element has a unique string name.
export function namesOf(items: unknown[]): string[] | null {
  const names = items.map((item) => (isRecord(item) ? item.name : undefined))
  return names.every((name): name is string => typeof name === "string") &&
    new Set(names).size === names.length
    ? names
    : null
}

// Inherited values such as toString are not read.
export const entry = (value: unknown, key: string) =>
  isRecord(value)
    ? present(Object.getOwnPropertyDescriptor(value, key)?.value)
    : undefined

// Lists the fields that differ. If both are maps or arrays, it descends; if one side is missing or
// the shapes differ, the whole block is one change. Arrays are matched by name if all elements on
// both sides have unique names, and by position otherwise. When only the order of a name-matched
// array differs, the array is one change (because order can matter, as with environment variables).
// Differences in how quantities are written and empty blocks are also returned as differences.
// Callers narrow them to suit their purpose.
export function fieldChanges(
  before: unknown,
  after: unknown,
  ...others: unknown[]
): FieldChange[] {
  const found: FieldChange[] = []
  const walk = (
    label: string,
    path: FieldPath,
    before: unknown,
    after: unknown,
    others: unknown[],
  ): void => {
    if (isRecord(before) && isRecord(after)) {
      for (const key of new Set([
        ...Object.keys(before),
        ...Object.keys(after),
      ]))
        walk(
          keyLabel(label, key),
          [...path, key],
          entry(before, key),
          entry(after, key),
          others.map((other) => entry(other, key)),
        )
      return
    }
    if (Array.isArray(before) && Array.isArray(after)) {
      const from = namesOf(before)
      const to = namesOf(after)
      if (from && to) {
        const kept = to.filter((name) => from.includes(name))
        const order = from.filter((name) => to.includes(name))
        if (kept.join("\n") !== order.join("\n"))
          found.push({ label, path, before, after, others })
        const named = (items: unknown, name: string) =>
          Array.isArray(items)
            ? items.find((item) => isRecord(item) && item.name === name)
            : undefined
        for (const name of new Set([...from, ...to]))
          walk(
            `${label}[${name}]`,
            [...path, (to.includes(name) ? to : from).indexOf(name)],
            named(before, name),
            named(after, name),
            others.map((other) => named(other, name)),
          )
        return
      }
      for (let at = 0; at < Math.max(before.length, after.length); at++)
        walk(
          `${label}[${at}]`,
          [...path, at],
          present(before[at]),
          present(after[at]),
          others.map((other) =>
            Array.isArray(other) ? present(other[at]) : undefined,
          ),
        )
      return
    }
    if (before !== after) found.push({ label, path, before, after, others })
  }
  walk("", [], present(before), present(after), others.map(present))
  return found
}

// Whether there is no difference. null and a missing field, and the order of map keys, are not
// distinguished.
export const isSameValue = (a: unknown, b: unknown) =>
  fieldChanges(a, b).length === 0
