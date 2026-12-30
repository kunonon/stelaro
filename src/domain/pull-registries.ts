import { list, record, text } from "@/domain/json"
import {
  type Check,
  podSpecOf,
  type ReferenceRow,
  referenceContainersOf,
  referenceKey,
} from "@/domain/references"

// Whether pull Secrets have a credential entry matching the image's source. Decided only by entry
// names (host and path), not whether they work. Matching follows the kubelet rules (Add, URLsMatch,
// Lookup in kubernetes pkg/credentialprovider/keyring.go).

const DOCKER_HUB = "docker.io"
const DOCKER_HUB_INDEX = "index.docker.io"

// Makes the image name start with the host, without tag and digest. "nginx:1" is
// "docker.io/library/nginx".
export function repositoryOf(image: string): string {
  const [name] = image.split("@")
  const colon = name.lastIndexOf(":")
  const bare = colon > name.lastIndexOf("/") ? name.slice(0, colon) : name
  const slash = bare.indexOf("/")
  const first = bare.slice(0, Math.max(slash, 0))
  const hosted =
    /[.:]/.test(first) || first === "localhost" || first !== first.toLowerCase()
  const host = hosted && first !== DOCKER_HUB_INDEX ? first : DOCKER_HUB
  const path = hosted ? bare.slice(slash + 1) : bare
  return host === DOCKER_HUB && !path.includes("/")
    ? `${host}/library/${path}`
    : `${host}/${path}`
}

const partsOf = (address: string) => {
  const slash = address.indexOf("/")
  const host = slash < 0 ? address : address.slice(0, slash)
  const [, name, port] = /^(.*?)(?::(\d*))?$/.exec(host) ?? ["", host, ""]
  return {
    labels: name.split("."),
    port: port ?? "",
    path: slash < 0 ? "" : address.slice(slash),
  }
}

// * matches only within one dot-separated label of the host.
const isLabel = (glob: string, label: string) =>
  new RegExp(
    `^${glob
      .split("*")
      .map((part) => part.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"))
      .join(".*")}$`,
  ).test(label)

// entry is the registry written in the Secret (without https://), repository is the repositoryOf
// value.
export function coversRepository(entry: string, repository: string): boolean {
  const glob = partsOf(entry)
  // "/v1/" and "/v2/" are the same as writing only the host.
  const path = glob.path.replace(/^\/v[12]\//, "/")
  const target = partsOf(repository)
  if (
    glob.port === target.port &&
    glob.labels.length === target.labels.length &&
    // Path is a string prefix match, so "/team" also matches "/team-b/app".
    target.path.startsWith(path === "/" ? "" : path) &&
    glob.labels.every((label, at) => isLabel(label, target.labels[at]))
  )
    return true
  // Docker Hub also uses entries written with the name index.docker.io.
  const [host] = repository.split("/")
  return (
    (host === DOCKER_HUB || !/[.:]/.test(host)) &&
    (path === "" || path === "/") &&
    entry.split("/")[0] === DOCKER_HUB_INDEX
  )
}

// Secret types the kubelet uses for pulls.
const PULL_TYPES = ["kubernetes.io/dockerconfigjson", "kubernetes.io/dockercfg"]

export interface PullCoverage {
  // The sentence added to Secret rows (referenceKey).
  notes: Map<string, string>
  // The sentence shown under the table. Empty if Secrets are not yet checked.
  summary: string[]
}

// object is a workload or Pod, rows its references (including pull Secrets copied from the
// ServiceAccount).
export function pullCoverage(
  object: unknown,
  rows: readonly ReferenceRow[],
  checkOf: (row: ReferenceRow) => Check,
): PullCoverage {
  const notes = new Map<string, string>()
  const secrets = rows
    .filter(
      ({ podsOnly, uses }) =>
        !podsOnly && uses.some(({ delivery }) => delivery === "pull"),
    )
    .map((row) => ({ key: referenceKey(row), check: checkOf(row) }))
  const spec = podSpecOf(object)
  const repositories = [
    ...new Set(
      (spec ? referenceContainersOf(spec) : [])
        .map(({ spec }) => text(record(spec).image))
        .filter((image) => image !== "")
        .map(repositoryOf),
    ),
  ]
  const covered = new Set<string>()
  const unread: string[] = []
  for (const { key, check } of secrets) {
    if (check.state === "unknown") unread.push(key)
    if (check.state !== "found") continue
    const type = text(record(check.object).type)
    if (!PULL_TYPES.includes(type)) {
      notes.set(
        key,
        `Not used to pull images: the type is ${type || "not set"}`,
      )
      continue
    }
    if (!check.registries) {
      unread.push(key)
      continue
    }
    const matched = repositories.filter((repository) =>
      list(check.registries).some((entry) =>
        coversRepository(text(entry), repository),
      ),
    )
    for (const repository of matched) covered.add(repository)
    if (matched.length > 0)
      notes.set(key, `Has an entry for ${matched.join(", ")}`)
  }
  const rest = repositories.filter((repository) => !covered.has(repository))
  if (
    secrets.length === 0 ||
    rest.length === 0 ||
    secrets.some(({ check }) => ["unchecked", "checking"].includes(check.state))
  )
    return { notes, summary: [] }
  return {
    notes,
    summary: [
      unread.length > 0
        ? `Can't tell if the image pull secrets have an entry for ${rest.join(", ")}. Could not read the registries in ${unread.join(", ")}.`
        : `The image pull secrets have no entry for ${rest.join(", ")}. The image can still be pulled if it is public or if the node has its own credentials.`,
    ],
  }
}
