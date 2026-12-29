import { conditionState } from "@/domain/conditions"
import { list, record, text, texts } from "@/domain/json"
import type { ResourceKind } from "@/domain/resource"

// How to read Gateway API (gateway.networking.k8s.io) Routes, Gateways and ListenerSets. Defaults
// for omitted group, kind and namespace are filled only here. The detail pane, the map and
// Published Hosts use the same thing.

export const GATEWAY_API_GROUP = "gateway.networking.k8s.io"

const gatewayKind = (name: string, plural: string): ResourceKind => ({
  group: GATEWAY_API_GROUP,
  version: "v1",
  plural,
  kind: name,
  namespaced: true,
  label: name,
})
export const HTTP_ROUTE_KIND = gatewayKind("HTTPRoute", "httproutes")
export const GATEWAY_KIND = gatewayKind("Gateway", "gateways")
export const LISTENER_SET_KIND = gatewayKind("ListenerSet", "listenersets")
// Kinds the map reads. The same as GATEWAY_KINDS in Rust's map.rs.
export const GATEWAY_KINDS: ResourceKind[] = [
  HTTP_ROUTE_KIND,
  gatewayKind("GRPCRoute", "grpcroutes"),
  GATEWAY_KIND,
  LISTENER_SET_KIND,
]

// The target of a reference. Omitted fields are filled with defaults.
export interface GatewayRef {
  group: string
  kind: string
  namespace: string
  name: string
}

// A parent that accepts a Route. section is the listener name; empty means every listener of the
// parent.
export interface ParentRef extends GatewayRef {
  section: string
  port: number | null
}

export interface GatewayCondition {
  type: string
  status: string
  reason: string
  message: string
  // Written about a generation older than the current spec.
  stale: boolean
}

const number = (value: unknown): number | null =>
  typeof value === "number" ? value : null

const refOf = (
  value: unknown,
  group: string,
  kind: string,
  namespace: string,
): GatewayRef => {
  const ref = record(value)
  return {
    // An empty group means the core group, so it is kept distinct from an omitted one.
    group: typeof ref.group === "string" ? ref.group : group,
    kind: text(ref.kind) || kind,
    namespace: text(ref.namespace) || namespace,
    name: text(ref.name),
  }
}
const backendRef = (value: unknown, namespace: string) =>
  refOf(value, "", "Service", namespace)
const parentRef = (value: unknown, namespace: string): ParentRef => ({
  ...refOf(value, GATEWAY_API_GROUP, "Gateway", namespace),
  section: text(record(value).sectionName),
  port: number(record(value).port),
})

const sameObject = (a: GatewayRef, b: GatewayRef) =>
  a.group === b.group &&
  a.kind === b.kind &&
  a.namespace === b.namespace &&
  a.name === b.name

const isService = ({ group, kind }: GatewayRef) =>
  group === "" && kind === "Service"

// A target in the same namespace is just its name, others are "namespace/name".
const placed = ({ namespace, name }: GatewayRef, from: string) =>
  namespace === from ? name : `${namespace}/${name}`

// The form that refers to a reference within a sentence. The kind is omitted for Gateway.
export const parentLabel = (ref: GatewayRef, from: string): string =>
  ref.group === GATEWAY_API_GROUP && ref.kind === GATEWAY_KIND.kind
    ? placed(ref, from)
    : `${ref.kind} ${placed(ref, from)}`
export const backendLabel = (ref: GatewayRef, from: string): string =>
  isService(ref) ? placed(ref, from) : `${ref.kind} ${placed(ref, from)}`

export function uniqueRefs<Ref extends GatewayRef>(refs: Ref[]): Ref[] {
  return refs.filter(
    (ref, at) => refs.findIndex((other) => sameObject(other, ref)) === at,
  )
}

const generationOf = (object: unknown) =>
  number(record(record(object).metadata).generation) ?? 0
const namespaceOf = (object: unknown) =>
  text(record(record(object).metadata).namespace)

const conditionsOf = (value: unknown, generation: number): GatewayCondition[] =>
  list(value)
    .map(record)
    .map((entry) => ({
      type: text(entry.type),
      status: text(entry.status),
      reason: text(entry.reason),
      message: text(entry.message),
      stale: (number(entry.observedGeneration) ?? generation) < generation,
    }))

// Whether it is an abnormal Condition. The Conditions of a Route parent and a listener are judged
// by the same type meanings as a Gateway.
export const isAbnormal = (condition: GatewayCondition): boolean =>
  conditionState(GATEWAY_API_GROUP, GATEWAY_KIND.kind, condition) === "abnormal"

export const conditionOf = (
  conditions: readonly GatewayCondition[],
  type: string,
): GatewayCondition | null =>
  conditions.find((condition) => condition.type === type) ?? null

// Reasons added to a status line. Only abnormal and undecided ones.
export const conditionReasons = (
  conditions: readonly GatewayCondition[],
): string[] =>
  conditions
    .filter(
      (condition) =>
        isAbnormal(condition) ||
        // A False of an unknown type is also shown if it has a reason.
        (condition.status !== "True" &&
          conditionState(GATEWAY_API_GROUP, GATEWAY_KIND.kind, condition) ===
            "unknown"),
    )
    .map(({ type, reason, message }) =>
      [reason || `${type} is not True`, message].filter(Boolean).join(": "),
    )
export const NOT_EVALUATED = "Not evaluated yet for the latest change"
export const NO_CONTROLLER_STATUS = "No controller has reported status"

// The status of one parent of a Route. When two controllers accept the same parent, there are two.
export interface ParentLine {
  ref: ParentRef
  conditions: GatewayCondition[]
  // status has this parent.
  reported: boolean
  // Whether the current spec points to this parent (right after removing a parent, only the old
  // status remains).
  current: boolean
}

export interface GatewayRoute {
  kind: string
  namespace: string
  name: string
  hostnames: string[]
  parents: ParentLine[]
  // Some controller wrote a status.
  reported: boolean
  // Backends. The same target is combined into one.
  backends: GatewayRef[]
  // Has a rule that only redirects.
  redirects: boolean
}

function parentLines(
  parents: ParentRef[],
  reports: { ref: ParentRef; conditions: GatewayCondition[] }[],
): ParentLine[] {
  const rest = new Set(reports)
  const take = (matches: (ref: ParentRef) => boolean) => {
    const found = [...rest].filter(({ ref }) => matches(ref))
    for (const entry of found) rest.delete(entry)
    return found
  }
  const exact = parents.map((ref) =>
    take(
      (other) =>
        sameObject(other, ref) &&
        other.section === ref.section &&
        other.port === ref.port,
    ),
  )
  const lines = parents.flatMap((ref, at): ParentLine[] => {
    // Some controllers return per-listener status for a reference that points to all listeners.
    const found =
      exact[at].length > 0 || ref.section !== "" || ref.port !== null
        ? exact[at]
        : take((other) => sameObject(other, ref))
    return found.length > 0
      ? found.map((entry) => ({ ...entry, reported: true, current: true }))
      : [{ ref, conditions: [], reported: false, current: true }]
  })
  return [
    ...lines,
    ...[...rest].map((entry) => ({ ...entry, reported: true, current: false })),
  ]
}

export function routeOf(object: unknown): GatewayRoute {
  const { kind, metadata, spec: rawSpec, status } = record(object)
  const spec = record(rawSpec)
  const namespace = namespaceOf(object)
  const generation = generationOf(object)
  const rules = list(spec.rules).map(record)
  const reports = list(record(status).parents)
    .map(record)
    .map((entry) => ({
      ref: parentRef(entry.parentRef, namespace),
      conditions: conditionsOf(entry.conditions, generation),
    }))
  return {
    kind: text(kind),
    namespace,
    name: text(record(metadata).name),
    hostnames: texts(spec.hostnames),
    parents: parentLines(
      list(spec.parentRefs).map((ref) => parentRef(ref, namespace)),
      reports,
    ),
    reported: reports.length > 0,
    backends: uniqueRefs(
      rules.flatMap((rule) =>
        list(rule.backendRefs).map((ref) => backendRef(ref, namespace)),
      ),
    ),
    redirects: rules.some((rule) =>
      list(rule.filters).some(
        (filter) => record(filter).type === "RequestRedirect",
      ),
    ),
  }
}

// A Route whose parent is a Service (for a service mesh). It is not an external entry point.
export const isMeshRoute = ({ parents }: GatewayRoute): boolean => {
  const current = parents.filter((line) => line.current)
  return current.length > 0 && current.every(({ ref }) => isService(ref))
}

// Short sentences for not being accepted and for unresolved references. The detailed reasons are
// read under Parents in the detail pane.
export const routeProblems = ({ parents, namespace }: GatewayRoute): string[] =>
  parents
    .filter((line) => line.current)
    .flatMap(({ ref, conditions }) => {
      const failed = (type: string) => {
        const found = conditionOf(conditions, type)
        return found?.status === "False" ? found : null
      }
      // A False about a previous generation remains even after a fix. That is written first so it
      // can be read even when width runs short.
      const line = (what: string, { reason, stale }: GatewayCondition) =>
        `${stale ? "before the latest change, " : ""}${what}${reason && `: ${reason}`}`
      const accepted = failed("Accepted")
      const resolved = failed("ResolvedRefs")
      return [
        ...(accepted
          ? [line(`not accepted by ${parentLabel(ref, namespace)}`, accepted)]
          : []),
        ...(resolved ? [line("references not resolved", resolved)] : []),
      ]
    })
    .filter((problem, at, all) => all.indexOf(problem) === at)

export interface GatewayListener {
  name: string
  port: number | null
  protocol: string
  // Empty means it accepts any host.
  hostname: string
  // Namespaces of accepted Routes (Same, All, Selector, None). If omitted, only the parent's
  // namespace.
  from: string
  // Kinds of accepted Routes. Empty means every kind that fits the protocol.
  kinds: { group: string; kind: string }[]
}

// listeners of a Gateway or ListenerSet.
export const listenersOf = (object: unknown): GatewayListener[] =>
  list(record(record(object).spec).listeners)
    .map(record)
    .map((entry) => {
      const allowed = record(entry.allowedRoutes)
      return {
        name: text(entry.name),
        port: number(entry.port),
        protocol: text(entry.protocol),
        hostname: text(entry.hostname),
        from: text(record(allowed.namespaces).from) || "Same",
        kinds: list(allowed.kinds)
          .map(record)
          .map(({ group, kind }) => ({
            group: typeof group === "string" ? group : GATEWAY_API_GROUP,
            kind: text(kind),
          })),
      }
    })

export interface ListenerLine extends GatewayListener {
  // The number of attached routes. Null if not in status.
  attached: number | null
  conditions: GatewayCondition[]
  reported: boolean
}

export function listenerLines(object: unknown): ListenerLine[] {
  const generation = generationOf(object)
  const reports = new Map(
    list(record(record(object).status).listeners)
      .map(record)
      .map((entry) => [text(entry.name), entry]),
  )
  return listenersOf(object).map((listener) => {
    const report = reports.get(listener.name)
    return {
      ...listener,
      attached: number(report?.attachedRoutes),
      conditions: conditionsOf(report?.conditions, generation),
      reported: report !== undefined,
    }
  })
}

// Whether some controller wrote the status of a Gateway or ListenerSet. A newly created Gateway
// gets default Conditions (reason Pending) from the CRD, so those do not count.
export function listenersReported(object: unknown): boolean {
  const { listeners, conditions } = record(record(object).status)
  return (
    list(listeners).length > 0 ||
    list(conditions).some((entry) => record(entry).reason !== "Pending")
  )
}

// Collects references in spec that point to another namespace. They need a ReferenceGrant on the
// target side.
export function crossNamespaceRefs(object: unknown): GatewayRef[] {
  const spec = record(record(object).spec)
  const from = namespaceOf(object)
  const backends = (value: unknown): GatewayRef[] =>
    list(value).map((ref) => backendRef(ref, from))
  // Filters such as requestMirror also contain targets.
  const filters = (value: unknown): GatewayRef[] =>
    list(value).flatMap((filter) =>
      Object.values(record(filter)).flatMap((entry) => {
        const { backendRef: ref } = record(entry)
        return ref === undefined ? [] : [backendRef(ref, from)]
      }),
    )
  const rules = list(spec.rules).map(record)
  const listeners = list(spec.listeners).map(record)
  return uniqueRefs([
    ...rules.flatMap((rule) => [
      ...backends(rule.backendRefs),
      ...filters(rule.filters),
      ...list(rule.backendRefs).flatMap((ref) => filters(record(ref).filters)),
    ]),
    ...listeners.flatMap(({ tls }) =>
      list(record(tls).certificateRefs).map((ref) =>
        refOf(ref, "", "Secret", from),
      ),
    ),
  ]).filter(({ namespace }) => namespace !== from)
}

// Whether the status shows that a reference was not permitted.
export const isRefNotPermitted = (
  conditions: readonly GatewayCondition[],
): boolean => conditions.some(({ reason }) => reason === "RefNotPermitted")

// The result of looking up a parent Gateway or ListenerSet. missing is not in the range that was
// read, unread is not read, unreadable or of a kind it does not know how to read, and other is a
// Service without listeners.
export type ParentRead =
  | { state: "read"; object: unknown }
  | { state: "missing" | "unread" | "other" }
export type FindParent = (ref: GatewayRef) => ParentRead

// unread takes a function that answers whether that kind in that namespace has not been fully read.
export function parentFinder(
  read: { gateways: readonly unknown[]; listenerSets: readonly unknown[] },
  unread: (kind: string, namespace: string) => boolean,
): FindParent {
  const keyOf = (kind: string, namespace: string, name: string) =>
    `${kind}/${namespace}/${name}`
  const objects = new Map(
    (
      [
        [GATEWAY_KIND.kind, read.gateways],
        [LISTENER_SET_KIND.kind, read.listenerSets],
      ] as const
    ).flatMap(([kind, items]) =>
      items.map((object): [string, unknown] => [
        keyOf(
          kind,
          namespaceOf(object),
          text(record(record(object).metadata).name),
        ),
        object,
      ]),
    ),
  )
  return (ref) => {
    const { group, kind, namespace, name } = ref
    if (isService(ref)) return { state: "other" }
    if (
      group !== GATEWAY_API_GROUP ||
      (kind !== GATEWAY_KIND.kind && kind !== LISTENER_SET_KIND.kind)
    )
      return { state: "unread" }
    const object = objects.get(keyOf(kind, namespace, name))
    if (object !== undefined) return { state: "read", object }
    return { state: unread(kind, namespace) ? "unread" : "missing" }
  }
}

// listeners that accept the Route. Excludes protocols that do not accept HTTP routes (TCP, UDP,
// TLS) and listeners whose allowedRoutes reject it. Listeners with from Selector cannot be decided
// without reading namespace labels, so they are split into undecided.
// ponytail: Labels are not matched. If undecidable listeners become a problem, pass the Namespace
// labels and match them.
export function attachableListeners(
  { namespace, kind }: Pick<GatewayRoute, "namespace" | "kind">,
  { ref: { section, port }, conditions }: ParentLine,
  parent: unknown,
): { sure: GatewayListener[]; undecided: GatewayListener[] } {
  const candidates = listenersOf(parent).filter(
    ({ name, port: own, protocol, from, kinds }) =>
      (section === "" || name === section) &&
      (port === null || own === port) &&
      !["TCP", "UDP", "TLS"].includes(protocol) &&
      from !== "None" &&
      (from !== "Same" || namespaceOf(parent) === namespace) &&
      (kinds.length === 0 ||
        kinds.some(
          (allowed) =>
            allowed.group === GATEWAY_API_GROUP && allowed.kind === kind,
        )),
  )
  // If it is accepted and only one listener can accept it, that one accepts it.
  const accepted = conditionOf(conditions, "Accepted")
  if (candidates.length === 1 && accepted?.status === "True" && !accepted.stale)
    return { sure: candidates, undecided: [] }
  const isSure = ({ from }: GatewayListener) =>
    from === "Same" || from === "All"
  return {
    sure: candidates.filter(isSure),
    undecided: candidates.filter((listener) => !isSure(listener)),
  }
}

export interface RouteHosts {
  // * accepts any host.
  hosts: string[]
  // A short sentence on why there are undecidable hosts besides hosts. Empty if none.
  gaps: string[]
}

export const HOST_NOT_READ = "host not read"
export const HOST_BY_LABELS = "host depends on namespace labels"

// Hosts the Route accepts. A Route without hostnames uses the hosts of the parent's listeners.
export function hostsOf(route: GatewayRoute, find: FindParent): RouteHosts {
  if (route.hostnames.length > 0) return { hosts: route.hostnames, gaps: [] }
  const hosts = new Set<string>()
  const gaps = new Set<string>()
  for (const line of route.parents) {
    if (!line.current) continue
    const parent = find(line.ref)
    if (parent.state === "unread") gaps.add(HOST_NOT_READ)
    if (parent.state !== "read") continue
    const { sure, undecided } = attachableListeners(route, line, parent.object)
    for (const { hostname } of sure) hosts.add(hostname || "*")
    if (undecided.length > 0) gaps.add(HOST_BY_LABELS)
  }
  return { hosts: [...hosts], gaps: [...gaps] }
}

export const hostsText = ({ hosts, gaps }: RouteHosts): string =>
  [...hosts, ...gaps].join(", ") || "no host"

export interface RouteTarget {
  // Decided by the listener protocol. It is unknown without reading the Gateway, so null when built
  // from the object alone.
  scheme: "http" | "https" | null
  host: string
  path: string
}

// The path of a rule. If omitted, it matches every path.
export interface RoutePath {
  value: string
  // A regular expression (a controller-specific extension). It cannot be used as a URL as is.
  pattern: boolean
}
export function pathsOf(route: unknown): RoutePath[] {
  const paths = list(record(record(route).spec).rules)
    .map(record)
    .flatMap((rule) => {
      const matches = list(rule.matches)
      return matches.length > 0 ? matches : [{}]
    })
    .map((match) => {
      const path = record(record(match).path)
      return {
        value: text(path.value) || "/",
        pattern: path.type === "RegularExpression",
      }
    })
  return paths.filter(
    (path, at) => paths.findIndex(({ value }) => value === path.value) === at,
  )
}

// The path of the URL to open. A / that matches everything if there is one, otherwise the first.
export const openablePath = (paths: readonly RoutePath[]): string => {
  const plain = paths.filter(({ pattern }) => !pattern)
  return (plain.find(({ value }) => value === "/") ?? plain[0])?.value ?? "/"
}

// The base of a URL to send to an HTTPRoute. Uses the first non-wildcard host in hostnames. Null if
// no host can be decided.
export function routeTarget(route: unknown): RouteTarget | null {
  if (text(record(route).kind) !== HTTP_ROUTE_KIND.kind) return null
  const host = texts(record(record(route).spec).hostnames).find(
    (name) => !name.startsWith("*"),
  )
  return host
    ? { scheme: null, host, path: openablePath(pathsOf(route)) }
    : null
}
