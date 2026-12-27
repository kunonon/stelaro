// Compares resources of the same kind in two clusters or namespaces.
import { isRecord } from "@/domain/json"
import { isSecretKind, maskSecretValues } from "@/domain/manifest"
import type { ResourceKind } from "@/domain/resource"
import { forCreate } from "@/domain/server-fields"

export type SecretKeyState =
  | "same"
  | "different"
  | "missing-here"
  | "missing-there"

export interface SecretKey {
  name: string
  state: SecretKeyState
}

// The two bodies to compare. Secret values are masked and only per-key results (keys) remain. keys
// is null if not a Secret.
export interface ComparedPair {
  own: unknown
  other: unknown
  keys: SecretKey[] | null
}

export function comparedPair(
  kind: ResourceKind,
  own: unknown,
  other: unknown,
): ComparedPair {
  if (!isSecretKind(kind)) return { own, other, keys: null }
  return {
    own: maskSecretValues(own).masked,
    other: maskSecretValues(other).masked,
    keys: secretKeys(own, other),
  }
}

// The body to put in the diff. Unless all, removes fields added by the cluster and returns the
// names of the removed fields.
export function comparable(
  object: unknown,
  all: boolean,
): { object: unknown; removed: string[] } {
  if (all) return { object, removed: [] }
  const { manifest, removed } = forCreate(object)
  return { object: manifest, removed }
}

// The pair of bodies to compare. Unless all, a namespace and name that differ because the user
// reselected them are not diffed either.
export function comparableSides(own: unknown, other: unknown, all: boolean) {
  const sides = [comparable(own, all), comparable(other, all)]
  const metadata = sides.map(({ object }) =>
    isRecord(object) && isRecord(object.metadata) ? object.metadata : {},
  )
  const moved = all
    ? []
    : ["namespace", "name"].filter(
        (field) => metadata[0][field] !== metadata[1][field],
      )
  const [before, after] = sides.map(({ object }, at) =>
    moved.length > 0 && isRecord(object)
      ? {
          ...object,
          metadata: Object.fromEntries(
            Object.entries(metadata[at]).filter(
              ([key]) => !moved.includes(key),
            ),
          ),
        }
      : object,
  )
  const removed = new Set([
    ...sides.flatMap(({ removed }) => removed),
    ...moved.map((field) => `metadata.${field}`),
  ])
  return { before, after, removed: [...removed].sort() }
}

function secretKeys(own: unknown, other: unknown): SecretKey[] {
  const here = valuesOf(own)
  const there = valuesOf(other)
  return [...new Set([...here.keys(), ...there.keys()])].sort().map((name) => ({
    name,
    state: !here.has(name)
      ? "missing-here"
      : !there.has(name)
        ? "missing-there"
        : here.get(name) === there.get(name)
          ? "same"
          : "different",
  }))
}

function valuesOf(secret: unknown): Map<string, unknown> {
  const data = isRecord(secret) ? secret.data : null
  // stringData is write-only and the API server does not return it.
  return new Map(isRecord(data) ? Object.entries(data) : [])
}
