import {
  type CertificateSummary,
  coversHost,
  periodText,
  validityOf,
} from "@/domain/certificate"
import { DEFAULT_PORTS } from "@/domain/destination"
import {
  attachableListeners,
  backendLabel,
  conditionOf,
  conditionReasons,
  type FindParent,
  GATEWAY_API_GROUP,
  type GatewayRef,
  HTTP_ROUTE_KIND,
  isMeshRoute,
  type ListenerLine,
  listenerLines,
  NO_CONTROLLER_STATUS,
  NOT_EVALUATED,
  type ParentLine,
  parentLabel,
  routeOf,
  uniqueRefs,
} from "@/domain/gateway-api"
import { ingressCertificates } from "@/domain/ingress-routes"
import { normalIp } from "@/domain/ip-owner"
import { isRecord, list, record, text } from "@/domain/json"
import type { RelatedRef } from "@/domain/resource"
import type { StageResult } from "@/domain/service-stages"
import {
  chooseHttpRoute,
  chooseIngress,
  gatewayHostRank,
  type HttpRouteMatch,
  ingressPathsFor,
  type UrlTarget,
} from "@/domain/url-route"

// Routes per entry point that can receive the URL. An entry point is an IngressClass or a Gateway
// (and ListenerSet) listener.

export interface TraceUrl extends UrlTarget {
  // Empty if not written. Then check both, for whichever has an entry point.
  scheme: "http" | "https" | ""
  // null if not written.
  port: number | null
}

export interface TraceBackend {
  namespace: string
  name: string
  port: number | string | null
  // The weight deciding the share of weighted destinations. null if only one destination.
  weight: number | null
}

// The TLS stage: decided by reading secrets, or without reading.
export type TraceTls =
  // doubts are reasons it cannot be asserted that the Secret is used. Empty if none.
  | {
      kind: "secrets"
      secrets: { namespace: string; name: string }[]
      doubts: string[]
    }
  | { kind: "decided"; result: StageResult }

export interface TraceEntry {
  key: string
  title: string
  // The rule stage. Evidence is the chosen Ingress or HTTPRoute (the entry point if none).
  rule: StageResult
  target: RelatedRef | null
  // The IngressClass to match by name. Empty if none.
  ingressClass: string
  backends: TraceBackend[]
  // Why there is no further stage (redirect, non-Service destination, no rule). If present, do not
  // check further.
  end: string
  // null if not https.
  tls: TraceTls | null
}

const metaOf = (object: unknown) => {
  const { namespace, name } = record(record(object).metadata)
  return { namespace: text(namespace), name: text(name) }
}

// If there is a reason it cannot be decided, make the Rule stage "Cannot be determined".
const ruleResult = (rule: string, undecided: string[]): StageResult =>
  undecided.length > 0
    ? {
        state: "unknown",
        text: `Cannot be determined. The next steps follow ${rule}`,
        reasons: undecided,
      }
    : {
        state: "done",
        text: `${rule[0].toUpperCase()}${rule.slice(1)}`,
        reasons: [],
      }

const LEGACY_CLASS = "kubernetes.io/ingress.class"

const NO_CERTIFICATE: StageResult = {
  state: "unknown",
  text: "No Ingress that was read sets a Secret for this host",
  reasons: [
    "The controller may use a default certificate, or a Secret that is set elsewhere.",
  ],
}

// The Secret deciding the host's certificate. Controllers that combine certificates per host use
// one from another Ingress of the same entry point even if absent from the Ingress with the path
// rule. own are Ingresses of the same IngressClass.
function ingressTls(
  chosen: unknown,
  own: readonly unknown[],
  host: string,
): TraceTls {
  const secretsOf = (ingress: unknown, anyHost: boolean) =>
    ingressCertificates(ingress)
      .filter(
        ({ secret, hosts }) =>
          secret !== "" &&
          ((anyHost && hosts.length === 0) || coversHost(hosts, host)),
      )
      .map(({ secret }) => ({
        namespace: metaOf(ingress).namespace,
        name: secret,
      }))
  const secrets = secretsOf(chosen, true)
  if (secrets.length > 0) return { kind: "secrets", secrets, doubts: [] }
  const shared = own.flatMap((ingress) =>
    secretsOf(ingress, false).map((secret) => ({
      secret,
      from: `Ingress ${metaOf(ingress).namespace}/${metaOf(ingress).name}`,
    })),
  )
  if (shared.length === 0) return { kind: "decided", result: NO_CERTIFICATE }
  return {
    kind: "secrets",
    secrets: [
      ...new Map(
        shared.map(({ secret }) => [
          `${secret.namespace}/${secret.name}`,
          secret,
        ]),
      ).values(),
    ],
    doubts: [
      `The selected Ingress sets no Secret for this host. It was found in ${[...new Set(shared.map(({ from }) => from))].join(", ")}. Whether it is used for this path depends on the controller.`,
    ],
  }
}

export function ingressEntries(
  ingresses: readonly unknown[],
  url: TraceUrl,
): TraceEntry[] {
  const classes = new Map<string, unknown[]>()
  for (const ingress of ingresses) {
    const { metadata, spec } = record(ingress)
    const name =
      text(record(spec).ingressClassName) ||
      text(record(record(metadata).annotations)[LEGACY_CLASS])
    classes.set(name, [...(classes.get(name) ?? []), ingress])
  }
  return [...classes].flatMap(([name, own]): TraceEntry[] => {
    const { match, undecided } = chooseIngress(own, url)
    if (!match) return []
    const { namespace, name: ingressName } = metaOf(match.ingress)
    const tls = ingressTls(match.ingress, own, url.host)
    const result = ruleResult(
      `Ingress ${namespace}/${ingressName}, ${match.rule}`,
      [
        ...undecided,
        ...(name === ""
          ? [
              "No IngressClass is set. Whether a controller serves this Ingress depends on the controller.",
            ]
          : []),
      ],
    )
    return [
      {
        key: `ingress ${name}`,
        title: name ? `Ingress class ${name}` : "Ingress without a class",
        rule: match.hasBackend
          ? {
              ...result,
              reasons: [
                ...result.reasons,
                ...(url.port === null || url.port === 80 || url.port === 443
                  ? []
                  : [
                      `An Ingress does not say which ports its controller listens on, so port ${url.port} was not checked.`,
                    ]),
              ],
            }
          : {
              ...result,
              state: "failed",
              text: `${result.text}. It has no backend`,
            },
        target: {
          group: "networking.k8s.io",
          kind: "Ingress",
          namespace,
          name: ingressName,
        },
        ingressClass: text(record(record(match.ingress).spec).ingressClassName),
        backends: match.service
          ? [{ namespace, name: match.service, port: match.port, weight: null }]
          : [],
        end: !match.hasBackend
          ? "The rule has no backend"
          : match.resource
            ? `The backend is ${match.resource}, not a Service`
            : "",
        tls:
          url.scheme === "https" ||
          (url.scheme === "" && tls.kind === "secrets")
            ? tls
            : null,
      },
    ]
  })
}

interface ListenerChoice {
  listeners: ListenerLine[]
  undecided: string[]
  // Why there is no receiving listener. Non-empty if any.
  problem: string
}

// The listener receiving the URL's scheme, host and port. Picks the most specific host.
function chooseListener(
  parent: unknown,
  label: string,
  scheme: "http" | "https",
  { host, port }: TraceUrl,
): ListenerChoice {
  const none = (problem: string) => ({ listeners: [], undecided: [], problem })
  const protocol = scheme.toUpperCase()
  const spoken = listenerLines(parent).filter(
    (listener) => listener.protocol === protocol,
  )
  if (spoken.length === 0) return none(`${label} has no ${protocol} listener`)
  const fitting = spoken.flatMap((listener) => {
    const rank = gatewayHostRank(listener.hostname, host)
    return rank ? [{ listener, rank }] : []
  })
  if (fitting.length === 0)
    return none(`${label} has no ${protocol} listener for host ${host}`)
  const wanted = port ?? DEFAULT_PORTS[scheme]
  const exact = fitting.filter(({ listener }) => listener.port === wanted)
  const open = exact.length > 0 ? exact : fitting
  const best = Math.max(
    ...open.map(({ rank: [kind, size] }) => kind * 1000 + size),
  )
  const listeners = open
    .filter(({ rank: [kind, size] }) => kind * 1000 + size === best)
    .map(({ listener }) => listener)
  return {
    listeners,
    undecided:
      exact.length > 0
        ? []
        : [
            `The listener is on port ${[...new Set(open.map(({ listener }) => listener.port))].join(", ")}, not ${wanted}. A load balancer in front can change the port.`,
          ],
    problem: "",
  }
}

const isParent = (line: ParentLine, ref: GatewayRef) =>
  line.current &&
  line.ref.group === ref.group &&
  line.ref.kind === ref.kind &&
  line.ref.namespace === ref.namespace &&
  line.ref.name === ref.name

// Whether the controller accepted it. If undecided, make it an unknown reason.
function acceptance(
  lines: readonly ParentLine[],
  crossNamespace: boolean,
): { failed: string[]; unknown: string[] } {
  const failed: string[] = []
  const unknown: string[] = []
  for (const { conditions, reported } of lines) {
    if (!reported) unknown.push(`${NO_CONTROLLER_STATUS}.`)
    for (const type of ["Accepted", "ResolvedRefs"]) {
      const condition = conditionOf(conditions, type)
      if (!condition) continue
      const reason = `${type} is ${condition.status}: ${[condition.reason, condition.message].filter(Boolean).join(": ")}`
      if (condition.stale) unknown.push(`${type}: ${NOT_EVALUATED}.`)
      else if (condition.status === "False")
        // A reference error may be for a destination other than the chosen rule's. Only the absence
        // of permission to another namespace is decided here.
        (type === "Accepted" ||
        (condition.reason === "RefNotPermitted" && crossNamespace)
          ? failed
          : unknown
        ).push(reason)
      else if (condition.status !== "True") unknown.push(reason)
    }
  }
  return { failed: [...new Set(failed)], unknown: [...new Set(unknown)] }
}

function redirectText(rule: Record<string, unknown>): string {
  const filter = list(rule.filters)
    .map(record)
    .find(({ type }) => type === "RequestRedirect")
  if (!filter) return ""
  const { scheme, hostname, port, path, statusCode } = record(
    filter.requestRedirect,
  )
  const to = [
    text(scheme) && `scheme ${text(scheme)}`,
    text(hostname) && `host ${text(hostname)}`,
    typeof port === "number" && `port ${port}`,
    isRecord(path) &&
      `path ${text(path.replaceFullPath) || text(path.replacePrefixMatch)}`,
  ].filter(Boolean)
  return `The rule answers with a redirect${typeof statusCode === "number" ? ` (${statusCode})` : ""}${to.length > 0 ? ` to ${to.join(", ")}` : ""}. It was not followed`
}

// Custom filters (ExtensionRef). Contents differ by implementation; they can change the route or
// respond directly.
function extensionDoubts(rule: Record<string, unknown>): string[] {
  const filters = [rule, ...list(rule.backendRefs).map(record)].flatMap(
    (entry) => list(entry.filters).map(record),
  )
  return [
    ...new Set(
      filters
        .filter(({ type }) => type === "ExtensionRef")
        .map(({ extensionRef }) => {
          const { kind, name } = record(extensionRef)
          return `The rule uses the extension filter ${text(kind)} ${text(name)}, which can change the route or answer the request itself.`
        }),
    ),
  ]
}

function backendsOf({ route, rule }: HttpRouteMatch): {
  backends: TraceBackend[]
  others: string[]
} {
  const { namespace } = metaOf(route)
  const refs = list(rule.backendRefs)
    .map(record)
    .map((ref) => ({
      group: text(ref.group),
      kind: text(ref.kind) || "Service",
      namespace: text(ref.namespace) || namespace,
      name: text(ref.name),
      port: typeof ref.port === "number" ? ref.port : null,
      weight: typeof ref.weight === "number" ? ref.weight : 1,
    }))
    .filter(({ weight }) => weight > 0)
  const isService = ({ group, kind }: { group: string; kind: string }) =>
    group === "" && kind === "Service"
  return {
    backends: refs
      .filter(isService)
      .map(({ namespace, name, port, weight }) => ({
        namespace,
        name,
        port,
        weight: refs.length > 1 ? weight : null,
      })),
    others: refs
      .filter((ref) => !isService(ref))
      .map((ref) => backendLabel(ref, namespace)),
  }
}

function gatewayTls(
  parent: unknown,
  listeners: readonly ListenerLine[],
): TraceTls {
  const { namespace } = metaOf(parent)
  const names = new Set(listeners.map(({ name }) => name))
  const refs = list(record(record(parent).spec).listeners)
    .map(record)
    .filter(({ name }) => names.has(text(name)))
    .flatMap(({ tls }) => list(record(tls).certificateRefs).map(record))
  const secrets = refs
    .filter(
      ({ group, kind }) =>
        !text(group) && (text(kind) || "Secret") === "Secret",
    )
    .map((ref) => ({
      namespace: text(ref.namespace) || namespace,
      name: text(ref.name),
    }))
  const refused = listeners
    .map(({ conditions }) => conditionOf(conditions, "ResolvedRefs"))
    .find((condition) => condition?.status === "False" && !condition.stale)
  if (refused)
    return {
      kind: "decided",
      result: {
        state: "failed",
        text: "The listener could not use its certificate",
        reasons: [[refused.reason, refused.message].filter(Boolean).join(": ")],
      },
    }
  return secrets.length > 0
    ? { kind: "secrets", secrets, doubts: [] }
    : {
        kind: "decided",
        result: {
          state: "unknown",
          text: "The listener has no certificate in a Secret",
          reasons: [],
        },
      }
}

// Traces HTTPRoute per parent Gateway (or ListenerSet) and scheme. dropped means a Route omitting
// hostnames does not accept this URL for a parent-side reason. Used as the reason when there is no
// entry point. whole says whether HTTPRoutes were read completely. ponytail: ListenerSet is treated
// as an entry point separate from its Gateway. If overlapping hosts become a problem, compare
// listeners together.
export function gatewayEntries(
  routes: readonly unknown[],
  find: FindParent,
  url: TraceUrl,
  whole: boolean,
): { entries: TraceEntry[]; dropped: string[] } {
  const dropped: string[] = []
  const parsed = routes
    // Objects read with selected fields may lack kind.
    .map((object) => ({
      object,
      route: { ...routeOf(object), kind: HTTP_ROUTE_KIND.kind },
    }))
    .filter(
      ({ route }) =>
        !isMeshRoute(route) &&
        (route.hostnames.length === 0 ||
          route.hostnames.some((name) => gatewayHostRank(name, url.host))),
    )
  const parents = uniqueRefs<GatewayRef>(
    parsed.flatMap(({ route }) =>
      route.parents.filter(({ current }) => current).map(({ ref }) => ref),
    ),
  ).filter(({ group }) => group === GATEWAY_API_GROUP)
  const entries = parents.flatMap((ref): TraceEntry[] => {
    const own = parsed.filter(({ route }) =>
      route.parents.some((line) => isParent(line, ref)),
    )
    const label = `Gateway ${parentLabel(ref, "")}`.replace(
      /^Gateway (?=ListenerSet )/,
      "",
    )
    const target = {
      group: ref.group,
      kind: ref.kind,
      namespace: ref.namespace,
      name: ref.name,
    }
    const base = {
      key: `${ref.kind} ${ref.namespace}/${ref.name}`,
      title: label,
      target,
      ingressClass: "",
      backends: [],
      tls: null,
    }
    // With only Routes omitting hostnames, the parent listener decides whether this URL is
    // accepted.
    const named = own.some(({ route }) => route.hostnames.length > 0)
    const drop = (problem: string): TraceEntry[] => {
      dropped.push(
        ...own.map(
          ({ route }) =>
            `HTTPRoute ${route.namespace}/${route.name} sets no hostname, but ${problem}.`,
        ),
      )
      return []
    }
    const found = find(ref)
    if (found.state !== "read") {
      const missing = found.state === "missing"
      if (missing && !named) return drop(`its parent ${label} does not exist`)
      return [
        {
          ...base,
          rule: {
            state: missing ? "failed" : "unknown",
            text: `${label} ${missing ? "does not exist" : "could not be read"}`,
            reasons: own.map(
              ({ route }) =>
                `HTTPRoute ${route.namespace}/${route.name} names it as its parent${
                  route.hostnames.length > 0
                    ? ""
                    : " and sets no hostname, so the listeners decide whether it receives this host"
                }.`,
            ),
          },
          end: "Depends on the listener",
        },
      ]
    }
    const parent = found.object
    const choices = (
      url.scheme === "" ? (["https", "http"] as const) : [url.scheme]
    ).map((scheme) => ({
      scheme,
      ...chooseListener(parent, label, scheme, url),
    }))
    const usable = choices.filter(({ problem }) => problem === "")
    if (usable.length === 0) {
      const problems = [...new Set(choices.map(({ problem }) => problem))]
      if (!named) return drop(problems.join(" and "))
      return [
        {
          ...base,
          rule: { state: "failed", text: problems.join(". "), reasons: [] },
          end: "Depends on the listener",
        },
      ]
    }
    return usable.map(({ scheme, listeners, undecided }): TraceEntry => {
      const names = new Set(listeners.map(({ name }) => name))
      const takes = (listener: { name: string }) => names.has(listener.name)
      const attached = own.map(({ object, route }) => {
        const lines = route.parents.filter((line) => isParent(line, ref))
        const found = lines.map((line) => ({
          line,
          ...attachableListeners(route, line, parent),
        }))
        return {
          object,
          lines: found
            .filter(({ sure, undecided }) =>
              [...sure, ...undecided].some(takes),
            )
            .map(({ line }) => line),
          sure: found.some(({ sure }) => sure.some(takes)),
        }
      })
      const { match, undecided: open } = chooseHttpRoute(
        attached
          .filter(({ lines }) => lines.length > 0)
          .map(({ object }) => object),
        url,
      )
      const listenerText = `${scheme.toUpperCase()} listener ${[...names].join(", ")}`
      const entry = {
        ...base,
        key: `${base.key} ${scheme}`,
        title: `${label}, ${listenerText}`,
        tls: scheme === "https" ? gatewayTls(parent, listeners) : null,
      }
      // Whether it works is decided by Programmed. For controllers that do not write it, by
      // Accepted.
      const down = listeners.every(({ conditions }) => {
        const decisive =
          conditionOf(conditions, "Programmed") ??
          conditionOf(conditions, "Accepted")
        return decisive?.status === "False" && !decisive.stale
      })
      if (!match)
        return {
          ...entry,
          rule: {
            state: undecided.length > 0 || !whole ? "unknown" : "failed",
            text: `No HTTPRoute ${whole ? "" : "that was read "}on this listener matches host ${url.host} and path ${url.path}`,
            reasons: [
              ...undecided,
              ...attached
                .filter(({ lines }) => lines.length === 0)
                .map(({ object }) => {
                  const { namespace, name } = metaOf(object)
                  return `HTTPRoute ${namespace}/${name} is not attached to this listener.`
                }),
            ],
          },
          end: "Depends on the rule",
        }
      const chosen = attached.find(({ object }) => object === match.route)
      const { namespace, name } = metaOf(match.route)
      const { backends, others } = backendsOf(match)
      const redirect = redirectText(match.rule)
      const accepted = acceptance(
        chosen?.lines ?? [],
        backends.some((backend) => backend.namespace !== namespace),
      )
      const extensions = extensionDoubts(match.rule)
      const doubts = [
        ...undecided,
        ...extensions,
        ...open,
        ...(chosen?.sure
          ? []
          : [
              "Whether the listener accepts this HTTPRoute depends on namespace labels.",
            ]),
        ...accepted.unknown,
      ]
      const failures = [
        ...(down
          ? [
              `The listener is not ready: ${listeners.flatMap(({ conditions }) => conditionReasons(conditions)).join("; ")}`,
            ]
          : []),
        ...accepted.failed,
      ]
      const empty = backends.length === 0 && others.length === 0 && !redirect
      const chosenText = `HTTPRoute ${namespace}/${name}, ${match.text}${empty ? ". It has no backend" : ""}`
      return {
        ...entry,
        target: {
          group: GATEWAY_API_GROUP,
          kind: HTTP_ROUTE_KIND.kind,
          namespace,
          name,
        },
        rule:
          failures.length > 0 || (empty && extensions.length === 0)
            ? {
                state: "failed",
                text: chosenText,
                reasons: [...failures, ...doubts],
              }
            : ruleResult(chosenText, doubts),
        backends: redirect ? [] : backends,
        end:
          redirect ||
          (empty
            ? "The rule has no backend"
            : backends.length === 0
              ? `The backend is ${others.join(", ")}, not a Service`
              : ""),
      }
    })
  })
  return { entries, dropped }
}

// The Rule stage when no rule matches. whole says whether all namespaces were read. dropped is that
// an HTTPRoute matching any host is not accepted for a parent-side reason.
export function noEntryResult(
  ingresses: readonly unknown[],
  { host, path }: UrlTarget,
  whole: boolean,
  dropped: readonly string[],
): StageResult {
  const read = whole ? "" : "that was read "
  return {
    state: whole ? "failed" : "unknown",
    text:
      dropped.length > 0
        ? `No Ingress ${read}matches host ${host} and path ${path}, and no Gateway listener ${read}receives it`
        : `No Ingress or HTTPRoute ${read}matches host ${host} and path ${path}`,
    reasons: [...ingressPathsFor(ingresses, host), ...dropped],
  }
}

// Whether the Secret's certificate can be used for the host.
export function certificateResult(
  { certificates: [first], key }: CertificateSummary,
  host: string,
  now: number,
): StageResult {
  const validity = validityOf(first, now)
  const covered = normalIp(host)
    ? first.ipAddresses.some((ip) => normalIp(ip) === host)
    : coversHost(first.dnsNames, host)
  const problems = [
    ...(validity === "expired" || validity === "notYet"
      ? [periodText(first, now)]
      : []),
    ...(covered
      ? []
      : [
          `It does not cover ${host}. Its names: ${[...first.dnsNames, ...first.ipAddresses].join(", ") || "none"}`,
        ]),
    ...(key.kind === "mismatch"
      ? ["The private key does not match the certificate"]
      : key.kind === "missing"
        ? ["The Secret has no private key"]
        : []),
  ]
  if (problems.length > 0)
    return { state: "failed", text: problems.join(". "), reasons: [] }
  return {
    state: key.kind === "unknown" ? "unknown" : "done",
    text: periodText(first, now),
    reasons: key.kind === "unknown" ? [key.reason] : [],
  }
}
