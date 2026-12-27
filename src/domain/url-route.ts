import { coversHost } from "@/domain/certificate"
import { ingressRoutes } from "@/domain/ingress-routes"
import { list, record, text } from "@/domain/json"

// Picks Ingress and HTTPRoute rules from the URL host and path. Priority follows each API's rules.
// Rules that cannot be decided from the text alone put the reason in undecided and continue with
// the next decidable rule.

export interface UrlTarget {
  host: string
  // Starts with /.
  path: string
}

// maybe depends on the controller.
type Fit = "yes" | "no" | "maybe"

const named = (object: unknown) => {
  const { namespace, name } = record(record(object).metadata)
  return `${text(namespace)}/${text(name)}`
}

const trimmed = (path: string) => path.replace(/\/+$/, "")

// Prefix is compared element by element split by /. /foo matches /foo/bar, not /foobar.
export const prefixFits = (prefix: string, path: string): boolean => {
  const wanted = trimmed(prefix)
  return path === wanted || `${trimmed(path)}/`.startsWith(`${wanted}/`)
}

// Whether a path written as a regex can match that path. Decided only by the initial literal part.
function patternFits(pattern: string, path: string): Fit {
  const body = pattern.replace(/^\^/, "")
  const at = body.search(/[\\^$*()[\]{}|+?.]/)
  if (at < 0)
    return prefixFits(body, path) || path.startsWith(body) ? "maybe" : "no"
  // With syntax that can omit the preceding character or choose alternatives, even the initial part
  // is undetermined.
  const top = body.replace(/\([^()]*\)/g, "")
  if ("*?{|".includes(body[at]) || top.includes("|")) return "maybe"
  return path.startsWith(body.slice(0, at)) ? "maybe" : "no"
}

export interface IngressMatch {
  ingress: unknown
  // Text of the rule's host and path.
  rule: string
  service: string
  port: number | string | null
  // A destination that is not a Service. Empty if none.
  resource: string
  // The rule has a destination.
  hasBackend: boolean
}

export interface RouteChoice<Match> {
  // null if no rule matches.
  match: Match | null
  // Why the rule cannot be decided from the text alone.
  undecided: string[]
}

type IngressCandidate = {
  ingress: unknown
  route: ReturnType<typeof ingressRoutes>[number]
  hostRank: number
  fit: Fit
}

const hostRankOf = (rule: string, host: string): number | null =>
  rule === "*"
    ? 0
    : !coversHost([rule], host)
      ? null
      : rule.startsWith("*")
        ? 1
        : 2

function ingressPathFits(
  { pathType, path }: { pathType: string; path: string },
  wanted: string,
): Fit {
  // A rule without path applies to the whole host.
  if (pathType === "") return "yes"
  if (pathType === "Exact") return path === wanted ? "yes" : "no"
  if (pathType === "Prefix") return prefixFits(path, wanted) ? "yes" : "no"
  // The controller decides ImplementationSpecific matching.
  return patternFits(path, wanted)
}

const ruleText = ({ route }: IngressCandidate) =>
  `host ${route.host}, path ${route.path || "(all)"}${route.pathType && ` (${route.pathType})`}`

// Controller-specific annotations that can change routing.
const DECIDING = /regex|rewrite|redirect|canary|middleware|snippet/i

function decidingAnnotations(ingress: unknown): string[] {
  return Object.entries(record(record(record(ingress).metadata).annotations))
    .filter(([key, value]) => DECIDING.test(key) && value !== "false")
    .map(
      ([key]) =>
        `Ingress ${named(ingress)} has the annotation ${key}, which can change the route.`,
    )
}

// Picks among Ingresses of the same entry point (IngressClass). Priority: host match, longer path,
// then Exact.
export function chooseIngress(
  ingresses: readonly unknown[],
  { host, path }: UrlTarget,
): RouteChoice<IngressMatch> {
  const all = ingresses.flatMap((ingress) =>
    ingressRoutes(ingress).flatMap((route): IngressCandidate[] => {
      if (route.kind === "default") return []
      const hostRank = hostRankOf(route.host, host)
      return hostRank === null
        ? []
        : [{ ingress, route, hostRank, fit: ingressPathFits(route, path) }]
    }),
  )
  const candidates = all
    .filter(({ fit }) => fit !== "no")
    .sort(
      (a, b) =>
        b.hostRank - a.hostRank ||
        trimmed(b.route.path).length - trimmed(a.route.path).length ||
        Number(b.route.pathType === "Exact") -
          Number(a.route.pathType === "Exact"),
    )
  const sureAt = candidates.findIndex(({ fit }) => fit === "yes")
  const chosen = candidates[Math.max(sureAt, 0)] as IngressCandidate | undefined
  const undecided = candidates
    .slice(0, sureAt < 0 ? undefined : sureAt)
    .map(
      (candidate) =>
        `Ingress ${named(candidate.ingress)}: ${ruleText(candidate)} is matched in a way that the controller decides.`,
    )
  if (chosen) {
    const { route } = chosen
    const same = candidates.filter(
      (other) =>
        other !== chosen &&
        other.route.host === route.host &&
        trimmed(other.route.path) === trimmed(route.path) &&
        other.route.pathType === route.pathType,
    )
    undecided.push(
      ...same.map(
        ({ ingress }) =>
          `Ingress ${named(ingress)} has a rule for the same host and path.`,
      ),
      ...[chosen, ...same].flatMap(({ ingress }) =>
        decidingAnnotations(ingress),
      ),
    )
    const closer = all.find(({ hostRank }) => hostRank > chosen.hostRank)
    if (closer)
      undecided.push(
        `Host ${closer.route.host} is a closer match, but has no rule for this path. Whether the controller then uses host ${route.host} is up to it.`,
      )
    return {
      match: ingressMatch(chosen.ingress, route, ruleText(chosen)),
      undecided: [...new Set(undecided)],
    }
  }
  // Where requests matching no rule go.
  const fallbacks = ingresses.flatMap((ingress) =>
    ingressRoutes(ingress)
      .filter(({ kind }) => kind === "default")
      .map((route) => ({ ingress, route })),
  )
  const [first, ...others] = fallbacks
  return first
    ? {
        match: ingressMatch(first.ingress, first.route, "default backend"),
        undecided: others.map(
          ({ ingress }) =>
            `Ingress ${named(ingress)} also has a default backend.`,
        ),
      }
    : { match: null, undecided: [] }
}

const ingressMatch = (
  ingress: unknown,
  { backend }: IngressCandidate["route"],
  rule: string,
): IngressMatch => ({
  ingress,
  rule,
  service: backend?.service ?? "",
  port: backend?.port ?? null,
  resource: backend?.resource ?? "",
  hasBackend: backend !== null,
})

// Written paths of Ingresses with rules for that host. A clue when no rule matches.
export const ingressPathsFor = (
  ingresses: readonly unknown[],
  host: string,
): string[] =>
  ingresses.flatMap((ingress) =>
    ingressRoutes(ingress)
      .filter(
        ({ kind, host: rule }) =>
          kind === "path" && rule !== "*" && coversHost([rule], host),
      )
      .map(
        ({ host, path, pathType }) =>
          `Ingress ${named(ingress)}: ${host}${path || " (all paths)"}${pathType && ` (${pathType})`}`,
      ),
  )

// Gateway API host matching. Wildcards match any number of levels. null if no match; otherwise a
// sequence where larger means higher priority. An empty name accepts any host.
export function gatewayHostRank(
  name: string,
  host: string,
): [number, number] | null {
  const wanted = name.toLowerCase()
  if (wanted === "") return [0, 0]
  if (wanted === host) return [2, wanted.length]
  return wanted.startsWith("*.") &&
    host.endsWith(wanted.slice(1)) &&
    host.length > wanted.length - 1
    ? [1, wanted.length]
    : null
}

const compare = (a: readonly number[], b: readonly number[]): number =>
  a.reduce((result, value, at) => result || b[at] - value, 0)

export interface HttpRouteMatch {
  route: unknown
  rule: Record<string, unknown>
  text: string
}

// Names of conditions not decided by the URL alone.
const conditionsOf = (match: Record<string, unknown>) => [
  ...(list(match.headers).length > 0 ? ["request headers"] : []),
  ...(list(match.queryParams).length > 0 ? ["query parameters"] : []),
  ...(text(match.method) ? [`the ${text(match.method)} method`] : []),
]

// Picks among HTTPRoutes on the same listener. Priority: host, Exact, longer PathPrefix, method,
// number of headers, number of queries, creation time, name, rule.
export function chooseHttpRoute(
  routes: readonly unknown[],
  { host, path }: UrlTarget,
): RouteChoice<HttpRouteMatch> {
  const candidates = routes.flatMap((route) => {
    const { metadata, spec } = record(route)
    const hostnames = list(record(spec).hostnames).map(text)
    const [hostRank] = (hostnames.length > 0 ? hostnames : [""])
      .flatMap((name) => {
        const rank = gatewayHostRank(name, host)
        return rank ? [rank] : []
      })
      .sort(compare)
    if (!hostRank) return []
    return list(record(spec).rules)
      .map(record)
      .flatMap((rule, at) => {
        const matches = list(rule.matches).map(record)
        return (matches.length > 0 ? matches : [{}]).flatMap(
          (match: Record<string, unknown>) => {
            const { type, value } = record(match.path)
            const kind = text(type) || "PathPrefix"
            const written = text(value) || "/"
            const fit: Fit =
              kind === "RegularExpression"
                ? patternFits(written, path)
                : (
                      kind === "Exact"
                        ? written === path
                        : prefixFits(written, path)
                    )
                  ? "yes"
                  : "no"
            if (fit === "no") return []
            const conditions = conditionsOf(match)
            return [
              {
                route,
                rule,
                text: `path ${written} (${kind})`,
                doubts: [
                  ...(fit === "maybe" ? ["a regular expression"] : []),
                  ...conditions,
                ],
                name: named(route),
                created:
                  Date.parse(text(record(metadata).creationTimestamp)) || 0,
                rank: [
                  ...hostRank,
                  // Regex priority is implementation-specific, so list them first and put them in
                  // "undecidable".
                  kind === "RegularExpression" ? 2 : kind === "Exact" ? 1 : 0,
                  written.length,
                  text(match.method) ? 1 : 0,
                  list(match.headers).length,
                  list(match.queryParams).length,
                ],
                at,
              },
            ]
          },
        )
      })
  })
  candidates.sort(
    (a, b) =>
      compare(a.rank, b.rank) ||
      a.created - b.created ||
      (a.name < b.name ? -1 : a.name > b.name ? 1 : 0) ||
      a.at - b.at,
  )
  const sureAt = candidates.findIndex(({ doubts }) => doubts.length === 0)
  const chosen = candidates[Math.max(sureAt, 0)] as
    | (typeof candidates)[number]
    | undefined
  return {
    match: chosen
      ? { route: chosen.route, rule: chosen.rule, text: chosen.text }
      : null,
    undecided: [
      ...new Set(
        candidates
          .slice(0, sureAt < 0 ? undefined : sureAt)
          .map(
            ({ name, text, doubts }) =>
              `HTTPRoute ${name}: ${text} depends on ${doubts.join(" and ")}.`,
          ),
      ),
    ],
  }
}
