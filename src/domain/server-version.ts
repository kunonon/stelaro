// The API server's Kubernetes version. Values are as returned by the API server (minor may be like
// "33+").
export interface ServerVersion {
  gitVersion: string
  major: string
  minor: string
}

// The short form shown on the connection line (v1.33.4). Omits distributor suffixes (-gke.100,
// +k3s1).
export const shortVersion = ({ gitVersion, major, minor }: ServerVersion) =>
  /^v?\d+\.\d+(?:\.\d+)?/.exec(gitVersion)?.[0] ??
  (gitVersion || `v${major}.${minor}`)

// Whether 1.33 or later. null if unreadable. Kubernetes only has major 1.
export function isAtLeast(
  version: ServerVersion | null | undefined,
  minor: number,
): boolean | null {
  const found = Number.parseInt(version?.minor ?? "", 10)
  return Number.isNaN(found) ? null : found >= minor
}
