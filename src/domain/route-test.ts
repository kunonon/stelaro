import type { CertificateInfo } from "@/domain/certificate"
import { isRecord, list, record, text } from "@/domain/json"
import type { TestResult } from "@/domain/test-row"

// A test sending one GET to an Ingress or HTTPRoute route. Same shape as route_test.rs in Rust.

export type RouteScheme = "http" | "https"

export interface RouteRequest {
  scheme: RouteScheme
  host: string
  path: string
}

export type RouteVia =
  | { kind: "entry"; address: string; port: number }
  | { kind: "pod"; namespace: string; pod: string; uid: string; port: number }

export interface EntryCertificate {
  // null if the certificate cannot be read.
  info: CertificateInfo | null
  // Why this computer does not trust it. null if it does.
  problem: { cause: { kind: string } | null; message: string } | null
}

export type RouteOutcome =
  | {
      kind: "answered"
      status: number
      answerMs: number
      // The IP resolved by this computer's DNS. null if not resolved.
      resolved: string | null
      // Masked values are null.
      headers: { name: string; value: string | null }[]
      redirect: string | null
      certificate: EntryCertificate | null
    }
  | { kind: "unreachable" }
  | { kind: "failed"; error: string }

export const NOT_REACHABLE = "Not reachable from this computer"

export const DEFAULT_ROUTE_PORTS: Record<RouteScheme, number> = {
  http: 80,
  https: 443,
}

const STATUS_NAMES: Record<number, string> = {
  200: "OK",
  201: "Created",
  204: "No Content",
  301: "Moved Permanently",
  302: "Found",
  303: "See Other",
  304: "Not Modified",
  307: "Temporary Redirect",
  308: "Permanent Redirect",
  400: "Bad Request",
  401: "Unauthorized",
  403: "Forbidden",
  404: "Not Found",
  405: "Method Not Allowed",
  421: "Misdirected Request",
  429: "Too Many Requests",
  500: "Internal Server Error",
  502: "Bad Gateway",
  503: "Service Unavailable",
  504: "Gateway Timeout",
}

export function routeResult(outcome: RouteOutcome): TestResult {
  if (outcome.kind === "unreachable")
    return { state: "failed", result: NOT_REACHABLE, ms: null, evidence: [] }
  if (outcome.kind === "failed")
    return {
      state: "failed",
      result: "No HTTP response",
      ms: null,
      evidence: [outcome.error],
    }
  const { status, answerMs, resolved, redirect } = outcome
  const name = STATUS_NAMES[status]
  return {
    state: status < 400 ? "ok" : status < 500 ? "answered" : "failed",
    result: name ? `${status} ${name}` : String(status),
    ms: answerMs,
    evidence: [
      ...(redirect ? [`Redirects to ${redirect}. Not followed.`] : []),
      ...(resolved
        ? [`This computer's DNS resolved the address to ${resolved}.`]
        : []),
    ],
  }
}

const DISTRUST: Record<string, string> = {
  unknownIssuer: "It is self-signed or signed by an unknown issuer.",
  serverCertificateExpired: "It has expired.",
  nameMismatch: "It is not valid for this host.",
}

// Whether this computer trusts the certificate.
export const trustText = ({ problem }: EntryCertificate): string =>
  problem === null
    ? "Trusted by this computer."
    : `Not trusted by this computer. ${(problem.cause && DISTRUST[problem.cause.kind]) ?? `${problem.message}.`}`

// The single line shown before sending.
export const requestText = (
  { scheme, host, path }: RouteRequest,
  port: number,
): string =>
  `GET ${scheme}://${host}${port === DEFAULT_ROUTE_PORTS[scheme] ? "" : `:${port}`}${path}`

// Why the written destination cannot be sent to. Empty if it can.
export function routeProblem(
  { host, path }: Pick<RouteRequest, "host" | "path">,
  address: string,
  port: number | null,
): string {
  if (!/^[a-z0-9_]([a-z0-9._-]*[a-z0-9_.])?$/i.test(host))
    return "Enter one host name, such as shop.example.com."
  if (!path.startsWith("/") || /[\s#]/.test(path))
    return "Enter a path that starts with /."
  if (address !== "" && !/^[a-z0-9._:-]+$/i.test(address))
    return "Enter an IP address or a host name as the entry point."
  if (address !== "" && port === null)
    return "Enter a port from 1 to 65535 for the entry point."
  return ""
}

// The Service and port a route points to.
export interface RouteBackend {
  namespace: string
  service: string
  // A number or the name of a Service port.
  port: number | string | null
}

// Entry addresses written in Ingress and Gateway status. IP and hostname.
export function entryAddresses(object: unknown): string[] {
  const { loadBalancer, addresses } = record(record(object).status)
  return [
    ...new Set(
      [
        ...list(record(loadBalancer).ingress)
          .map(record)
          .map(({ ip, hostname }) => text(ip) || text(hostname)),
        ...list(addresses).map((entry) => text(record(entry).value)),
      ].filter((address) => address !== ""),
    ),
  ]
}

const pathOf = (match: unknown) => {
  const { type, value } = record(record(match).path)
  return { type: text(type) || "PathPrefix", value: text(value) || "/" }
}

const covers = (match: unknown, path: string): boolean => {
  const { type, value } = pathOf(match)
  if (type === "Exact") return path === value
  if (type !== "PathPrefix") return false
  const prefix = value.replace(/\/$/, "")
  return path === prefix || path.startsWith(`${prefix}/`)
}

// Backends of HTTPRoute rules that could match the path. Header and method conditions are not
// considered, so this is not necessarily the rule the controller picks.
export function routeBackends(route: unknown, path: string): RouteBackend[] {
  const { metadata, spec } = record(route)
  const own = text(record(metadata).namespace)
  const [plain] = path.split("?", 1)
  const found = list(record(spec).rules)
    .map(record)
    .filter((rule) => {
      const matches = list(rule.matches)
      return matches.length === 0 || matches.some((one) => covers(one, plain))
    })
    .flatMap((rule) => list(rule.backendRefs))
    .filter(isRecord)
    .filter(
      ({ group, kind }) =>
        text(group) === "" && (kind === undefined || kind === "Service"),
    )
    .map(({ name, namespace, port }) => ({
      namespace: text(namespace) || own,
      service: text(name),
      port: typeof port === "number" ? port : null,
    }))
  const key = (one: RouteBackend) => JSON.stringify(Object.values(one))
  return found.filter(
    (one, at) => found.findIndex((other) => key(other) === key(one)) === at,
  )
}

// Names and IPs written in the certificate.
export const certificateNames = (info: CertificateInfo): string[] => [
  ...info.dnsNames,
  ...info.ipAddresses,
]
