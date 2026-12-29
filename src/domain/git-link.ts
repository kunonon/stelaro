// Builds commit and folder page URLs from a Git repository URL. Only for github.com and gitlab.com,
// whose page URL shapes are fixed, and not for other hosts.

// Per host, the part that goes between the repository and commit or tree.
const HOSTS = new Map([
  ["github.com", ""],
  ["gitlab.com", "/-"],
])

// A commit ID. No link is built for branches, tags or chart versions.
const COMMIT = /^([0-9a-f]{40}|[0-9a-f]{64})$/i

// Reads the three forms https, ssh:// and git@host:path. Null if none matches.
function partsOf(repoURL: string): { host: string; path: string } | null {
  if (!repoURL.includes("://")) {
    const scp = /^[\w.-]+@([\w.-]+):(.+)$/.exec(repoURL)
    return scp ? { host: scp[1].toLowerCase(), path: scp[2] } : null
  }
  let url: URL
  try {
    url = new URL(repoURL)
  } catch {
    return null
  }
  if (!["https:", "http:", "ssh:"].includes(url.protocol)) return null
  // An http URL with a port may be a different server even with the same name.
  if (url.protocol !== "ssh:" && url.port !== "") return null
  return { host: url.hostname.toLowerCase(), path: url.pathname }
}

function repositoryOf(repoURL: string) {
  const parts = partsOf(repoURL)
  const infix = parts && HOSTS.get(parts.host)
  if (!parts || infix === undefined || infix === null) return null
  const names = parts.path.split("/").filter(Boolean)
  const last = names.pop()?.replace(/\.git$/, "")
  if (last) names.push(last)
  // GitHub is two levels, owner/repo. GitLab nests groups to any depth.
  if (parts.host === "github.com" ? names.length !== 2 : names.length < 2)
    return null
  if (names.some((name) => !/^[\w.-]+$/.test(name) || /^\.+$/.test(name)))
    return null
  return { base: `https://${parts.host}/${names.join("/")}`, infix }
}

// Whether the repository is on a host for which commit pages can be built. If not, the UI offers
// only copying.
export const hasCommitPages = (repoURL: string): boolean =>
  repositoryOf(repoURL) !== null

export function commitUrl(repoURL: string, revision: string): string | null {
  const repository = repositoryOf(repoURL)
  if (!repository || !COMMIT.test(revision)) return null
  return `${repository.base}${repository.infix}/commit/${revision}`
}

export function folderUrl(
  repoURL: string,
  revision: string,
  path: string,
): string | null {
  const repository = repositoryOf(repoURL)
  if (!repository || !COMMIT.test(revision) || !path) return null
  const folders = path.split("/").filter((name) => name && name !== ".")
  // A path containing .. points elsewhere when the URL is normalized, so it is not built.
  if (folders.includes("..")) return null
  return [
    `${repository.base}${repository.infix}/tree/${revision}`,
    ...folders.map(encodeURIComponent),
  ].join("/")
}
