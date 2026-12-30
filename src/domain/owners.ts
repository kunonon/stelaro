import { isRecord, list, record, text } from "@/domain/json"
import { apiGroupOf } from "@/domain/resource"

// The controller that manages a resource.
export interface Controller {
  group: string
  kind: string
  name: string
  uid: string
}

// The managing owner (controller: true). Null if none. Used to decide what is under it, so it does
// not extend to non-managing owners (unlike overviewOf, which picks the first owner for display).
export function controllerOf(object: unknown): Controller | null {
  const owner = list(record(record(object).metadata).ownerReferences)
    .filter(isRecord)
    .find((entry) => entry.controller === true)
  return owner
    ? {
        group: apiGroupOf(text(owner.apiVersion)),
        kind: text(owner.kind),
        name: text(owner.name),
        uid: text(owner.uid),
      }
    : null
}

// Decided by owner uid, not name or labels. Things under an object recreated with the same name are
// not mixed in.
export const isControlledBy = (object: unknown, uid: string): boolean =>
  uid !== "" && controllerOf(object)?.uid === uid

// The owner used for grouping. If nothing manages it, the first owner.
export const mainOwner = <T extends { controller?: boolean | null }>(
  owners: readonly T[] | undefined,
): T | null => owners?.find((owner) => owner.controller) ?? owners?.[0] ?? null

// Follows owners and returns the top one. If parentOf returns null, stops at that owner. parentOf
// decides whether to climb to the names of unread owners or only through those read.
export function topOwner<T>(owner: T, parentOf: (owner: T) => T | null): T {
  let top = owner
  // ponytail: follows up to 5 levels. Stops even if owner references form a loop.
  for (let hop = 0; hop < 5; hop += 1) {
    const parent = parentOf(top)
    if (!parent) break
    top = parent
  }
  return top
}
