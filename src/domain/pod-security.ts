// Permissions and mounts given to a Pod. All decided only from the body already read; no score or
// overall verdict is given.
import { isRecord, list, record, text } from "@/domain/json"
import { checkSecurity } from "@/domain/manifest"
import {
  podSpecOf,
  type ReferenceUse,
  referenceContainersOf,
  referencesOf,
} from "@/domain/references"

export interface PodToken {
  volume: string
  // If empty, for the API server.
  audience: string
  // Containers mounting it.
  containers: string[]
}

export interface PodSecurity {
  tokens: PodToken[]
  serviceAccount: string
  // Secrets whose values are passed. Pull-only ones cannot be read from containers, so they are not
  // included.
  secrets: { name: string; uses: ReferenceUse[] }[]
  // Same verdicts as the YAML tab findings. where is the name, if it is a container or volume
  // setting ("container app").
  settings: { message: string; where: string }[]
}

export function podSecurityOf(object: unknown): PodSecurity | null {
  const spec = podSpecOf(object)
  if (!spec) return null
  const containers = referenceContainersOf(spec)
  const tokens = list(spec.volumes)
    .filter(isRecord)
    .flatMap((volume) =>
      list(record(volume.projected).sources)
        .map((source) => record(source).serviceAccountToken)
        .filter(isRecord)
        .map(({ audience }) => ({
          volume: text(volume.name),
          audience: text(audience),
          containers: containers
            .filter(({ spec }) =>
              list(spec.volumeMounts).some(
                (mount) => record(mount).name === volume.name,
              ),
            )
            .map(({ name }) => name),
        })),
    )
    // Those for the API server come first.
    .sort((a, b) => Number(a.audience !== "") - Number(b.audience !== ""))
  const secrets = new Map<string, ReferenceUse[]>()
  for (const use of referencesOf(object))
    if (use.kind === "Secret" && use.delivery !== "pull")
      secrets.set(use.name, [...(secrets.get(use.name) ?? []), use])
  return {
    tokens,
    serviceAccount:
      text(spec.serviceAccountName) || text(spec.serviceAccount) || "default",
    secrets: [...secrets].map(([name, uses]) => ({ name, uses })),
    settings: checkSecurity(object)
      // Image versions and plaintext values are not settings about reach.
      .filter(({ path }) => !path.includes("image") && !path.includes("env"))
      .map(({ path, message }) => {
        // ["spec", "containers", 0, …]
        const [, group, index] = path
        const entry = record(list(spec[String(group)])[Number(index)])
        const name = text(entry.name)
        const where = /containers$/i.test(String(group))
          ? `container ${name}`
          : group === "volumes"
            ? `volume ${name}, path ${text(record(entry.hostPath).path)}`
            : ""
        return { message, where }
      }),
  }
}

// The summary shown in the heading of the closed section.
export function securitySummary({
  tokens,
  secrets,
  settings,
}: PodSecurity): string {
  const count = (size: number, noun: string) =>
    size > 0 ? [`${size} ${noun}${size === 1 ? "" : "s"}`] : []
  return [
    ...(tokens.some(
      ({ audience, containers }) => audience === "" && containers.length > 0,
    )
      ? ["API token"]
      : []),
    ...count(secrets.length, "Secret"),
    ...count(settings.length, "flagged setting"),
  ].join(", ")
}
