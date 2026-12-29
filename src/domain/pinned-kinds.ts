import type { KindFailure, ResourceKind } from "@/domain/resource"

// The key of a kind pinned in the left list. Excludes the version, so clusters with different
// versions treat it as the same kind.
export const pinKey = ({ group, plural }: ResourceKind) => `${group}/${plural}`

// Kinds in pinned order. Those the connection lacks are not shown (not removed from settings).
export function pinnedOf(
  pinned: readonly string[],
  kinds: readonly ResourceKind[],
): ResourceKind[] {
  const known = new Map(kinds.map((kind) => [pinKey(kind), kind]))
  return pinned.flatMap((key) => known.get(key) ?? [])
}

export const togglePin = (pinned: readonly string[], key: string): string[] =>
  pinned.includes(key)
    ? pinned.filter((other) => other !== key)
    : [...pinned, key]

// Swaps a pinned kind with its visible neighbor. Hidden ones (kinds the connection lacks) keep
// their positions.
export function movePin(
  pinned: readonly string[],
  shown: readonly string[],
  key: string,
  by: -1 | 1,
): string[] {
  const other = shown[shown.indexOf(key) + by]
  if (!shown.includes(key) || other === undefined) return [...pinned]
  return pinned.map((entry) =>
    entry === key ? other : entry === other ? key : entry,
  )
}

// Of the pinned kinds, those that cannot be said to be absent from this connection (of groups whose
// kinds could not be read). unread is whether the whole kind list could not be read.
export function uncheckedPins(
  pinned: readonly string[],
  kinds: readonly ResourceKind[],
  failed: readonly KindFailure[],
  unread: boolean,
): string[] {
  const known = new Set(kinds.map(pinKey))
  // The groupVersion of the core group is "v1", with an empty group.
  const groups = new Set(
    failed.map(({ groupVersion }) =>
      groupVersion.includes("/") ? groupVersion.split("/")[0] : "",
    ),
  )
  return pinned.flatMap((key) => {
    const at = key.indexOf("/")
    const group = key.slice(0, at)
    if (known.has(key) || !(unread || groups.has(group))) return []
    const plural = key.slice(at + 1)
    return [group === "" ? plural : `${plural} (${group})`]
  })
}
