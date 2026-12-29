export type VersionOrder = "older" | "equal" | "newer"

// Whether it is a version of only dot-separated numbers (such as 0.1.0).
export function isVersion(value: string): boolean {
  return /^\d+(\.\d+)*$/.test(value)
}

// Returns whether a is older than, the same as, or newer than b. Missing groups compare as 0 (0.2
// and 0.2.0 are the same).
// What cannot be read as a numeric version is "older", so that it does not pass a "passes if not
// older" check.
export function compareVersions(a: string, b: string): VersionOrder {
  if (!isVersion(a) || !isVersion(b)) return "older"
  const partsA = a.split(".").map(Number)
  const partsB = b.split(".").map(Number)
  const length = Math.max(partsA.length, partsB.length)
  for (let index = 0; index < length; index++) {
    const numberA = partsA[index] ?? 0
    const numberB = partsB[index] ?? 0
    if (numberA !== numberB) return numberA < numberB ? "older" : "newer"
  }
  return "equal"
}

// Whether the version of a Release tag is newer than the current version. The tag may start with v.
// unknown if unreadable as a version.
export function releaseOrder(
  tag: string,
  current: string,
): VersionOrder | "unknown" {
  const version = tag.replace(/^v/, "")
  return isVersion(version) && isVersion(current)
    ? compareVersions(version, current)
    : "unknown"
}
