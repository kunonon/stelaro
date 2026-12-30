// Environment variables for running a workload locally. Values pointing to Services in the cluster
// are replaced with local forward numbers. Only the host position in known forms is replaced;
// values that cannot be decided are left unchanged with a reason.
import type { ResolvedRow, ResolvedValue } from "@/domain/environment"
import { record, text } from "@/domain/json"
import { forwardBlock } from "@/domain/port-forward"
import { SERVICE_KIND } from "@/domain/resource"
import { servicePortsOf } from "@/domain/service-ports"

export interface LocalService {
  namespace: string
  name: string
  // TCP ports.
  ports: number[]
  // Why it cannot be forwarded. null if it can.
  block: string | null
}

export const localServiceOf = (
  object: unknown,
  namespace: string,
): LocalService => ({
  namespace,
  name: text(record(record(object).metadata).name),
  ports: servicePortsOf(record(object).spec)
    .filter(({ protocol }) => protocol === "TCP")
    .map(({ port }) => port),
  block: forwardBlock(SERVICE_KIND, object),
})

export interface ServiceName {
  namespace: string
  name: string
}
export const serviceId = ({ namespace, name }: ServiceName) =>
  `${namespace}/${name}`

// The result of checking a Service. missing means there is no Service with that name (a host
// outside the cluster).
export type ServiceCheck =
  | { state: "found"; service: LocalService }
  | { state: "missing" }
  | { state: "unknown"; reason: string }

// The name if the host name has a form that points to a Service. The cluster domain is not assumed;
// it checks whether the third label is svc.
export function serviceNameOf(
  host: string,
  namespace: string,
): ServiceName | null {
  const [name, other, svc] = host.toLowerCase().replace(/\.$/, "").split(".")
  if (!name) return null
  if (other === undefined) return { namespace, name }
  return other && (svc === undefined || svc === "svc")
    ? { namespace: other, name }
    : null
}

// The host and port positions in a value.
interface Endpoint {
  at: number
  length: number
  host: string
  // null if not written and not determined by the scheme either.
  port: number | null
}

const URL_HEAD = /^(?:jdbc:)?([a-z][a-z0-9+.-]*):\/\//i
const HOST = "[a-z0-9](?:[a-z0-9.-]*[a-z0-9])?\\.?"
const HOST_PORT = new RegExp(`^(${HOST})(?::(\\d{1,5}))?$`, "i")
const BARE_HOST = new RegExp(`^${HOST}$`, "i")
// Only schemes where omitting the number is defined.
const DEFAULT_PORTS = new Map([
  ["http", 80],
  ["ws", 80],
  ["https", 443],
  ["wss", 443],
])

function hostsIn(
  hosts: string,
  start: number,
  fallback: number | null,
): Endpoint[] | null {
  const found: Endpoint[] = []
  let at = start
  for (const item of hosts.split(",")) {
    const match = HOST_PORT.exec(item)
    if (!match) return null
    const [, host, port] = match
    found.push({
      at,
      length: item.length,
      host,
      port: port ? Number(port) : fallback,
    })
    at += item.length + 1
  }
  return found
}

// The host positions if the value is "scheme://[user:password@]host[:port]…" or "host:port" (both
// including comma-separated lists). The same word in the user name, password or path is not
// included. null for other forms.
function endpointsOf(value: string): Endpoint[] | null {
  const head = URL_HEAD.exec(value)
  if (!head) {
    const hosts = hostsIn(value, 0, null)
    return hosts?.every(({ port }) => port !== null) ? hosts : null
  }
  const start = head[0].length
  const [authority] = value.slice(start).split(/[/?#;]/, 1)
  const user = authority.lastIndexOf("@") + 1
  return hostsIn(
    authority.slice(user),
    start + user,
    DEFAULT_PORTS.get(head[1].toLowerCase()) ?? null,
  )
}

// The DB_PORT paired with DB_HOST. null if the name has no pair.
const partnerOf = (name: string): string | null =>
  /._HOST$/.test(name) ? name.replace(/HOST$/, "PORT") : null

// The text to examine. While the value is undecided, use it as written in the manifest or ConfigMap
// (Secret values are not included).
const shownValue = ({ value, resolved }: ResolvedRow) => resolved.value ?? value

// Services in other namespaces whose names are checked with the API server. Not taken from values
// from Secrets or values containing them, to keep part of a secret out of request URLs and the
// cluster's audit log.
export function servicesToRead(
  rows: readonly ResolvedRow[],
  namespace: string,
): ServiceName[] {
  const found = new Map<string, ServiceName>()
  for (const { name, value, resolved } of rows)
    for (const text of [value, resolved.secret ? null : resolved.value]) {
      if (text === null) continue
      const hosts =
        endpointsOf(text)?.map(({ host }) => host) ??
        (partnerOf(name) && BARE_HOST.test(text) ? [text] : [])
      for (const host of hosts) {
        const service = serviceNameOf(host, namespace)
        if (service && service.namespace !== namespace)
          found.set(serviceId(service), service)
      }
    }
  return [...found.values()]
}

// The value to use locally for one variable.
export interface LocalVariable {
  name: string
  // The value the container receives. null if unknown.
  original: string | null
  // The value to use locally. null if unknown.
  value: string | null
  // Why the value is unknown.
  reason: string
  secretKey: ResolvedValue["secretKey"]
  // Name of an envFrom Secret whose key names have not been read yet.
  unlisted: string | null
  changed: boolean
  // Targets still pointing into the cluster because there is no forward yet.
  waiting: string[]
  // Why it was not replaced.
  notes: string[]
}

export interface NeededForward extends ServiceName {
  port: number
  // The local number of a running forward. null if none.
  localPort: number | null
  // Names of the variables that use it.
  variables: string[]
}

export function runLocally(
  rows: readonly ResolvedRow[],
  {
    namespace,
    check,
    localPortOf,
  }: {
    namespace: string
    // secret says whether the name came from a Secret value.
    check: (service: ServiceName, secret: boolean) => ServiceCheck
    localPortOf: (service: ServiceName, port: number) => number | null
  },
): {
  variables: LocalVariable[]
  forwards: NeededForward[]
  // The first reason when some variable could not be checked for pointing to a Service. Empty if
  // none.
  unchecked: string
} {
  let unchecked = ""
  const forwards = new Map<string, NeededForward>()
  const values = new Map(rows.map((row) => [row.name, shownValue(row)]))
  // The value where one of the pair (DB_PORT) was replaced together with the other.
  const paired = new Map<string, string>()

  // The local number for that host and port. The reason if it cannot be used.
  const local = (
    host: string,
    port: number | null,
    row: ResolvedRow,
  ): { port: number } | { waiting: string } | { note: string } | null => {
    const name = serviceNameOf(host, namespace)
    const labels = host.split(".")
    // A name that points to one Pod of a StatefulSet, such as db-0.db.
    const isPod =
      labels[3] === "svc" ||
      (labels.length === 2 &&
        check({ namespace, name: labels[1] }, true).state === "found")
    const found = name && check(name, row.resolved.secret)
    if (!found || found.state === "missing") {
      if (isPod)
        return { note: `Not rewritten: ${host} is one pod of a Service` }
      // Written in Service form but absent. Silently treating it like an outside host would make it
      // be mistaken for a replaced value.
      return name && labels[2] === "svc"
        ? {
            note: `Not rewritten: there is no Service ${name.name} in ${name.namespace}`,
          }
        : null
    }
    if (found.state === "unknown") {
      unchecked ||= found.reason
      return { note: `Can't check ${host}: ${found.reason}` }
    }
    const { service } = found
    if (service.block)
      return { note: `Not rewritten: ${service.block.replace(/\.$/, "")}` }
    if (port === null)
      return { note: `Not rewritten: the port of ${host} is not given` }
    if (!service.ports.includes(port))
      return {
        note: `Not rewritten: Service ${service.name} has no TCP port ${port}`,
      }
    const key = `${serviceId(service)}:${port}`
    const known = forwards.get(key) ?? {
      namespace: service.namespace,
      name: service.name,
      port,
      localPort: localPortOf(service, port),
      variables: [],
    }
    if (!known.variables.includes(row.name)) known.variables.push(row.name)
    forwards.set(key, known)
    return known.localPort === null
      ? { waiting: `svc/${service.name}:${port}` }
      : { port: known.localPort }
  }

  const variables = rows.map((row): LocalVariable => {
    const { resolved } = row
    const shown = shownValue(row)
    const waiting: string[] = []
    const notes: string[] = []
    let value = shown
    // Returns the local number if decided. If not, leaves a reason.
    const portFor = (host: string, port: number | null) => {
      const found = local(host, port, row)
      if (found && "note" in found) notes.push(found.note)
      if (found && "waiting" in found) waiting.push(found.waiting)
      return found && "port" in found ? found.port : null
    }
    const partner = partnerOf(row.name)
    const endpoints = shown === null ? null : endpointsOf(shown)
    if (shown !== null && endpoints) {
      const ports = endpoints.map(({ host, port }) => portFor(host, port))
      let from = 0
      value = ""
      endpoints.forEach(({ at, length }, index) => {
        const port = ports[index]
        value += shown.slice(from, at)
        value +=
          port === null ? shown.slice(at, at + length) : `127.0.0.1:${port}`
        from = at + length
      })
      value += shown.slice(from)
    } else if (shown !== null && partner && BARE_HOST.test(shown)) {
      const given = values.get(partner) ?? ""
      const port = portFor(
        shown,
        /^\d{1,5}$/.test(given) ? Number(given) : null,
      )
      if (port !== null) {
        value = "127.0.0.1"
        paired.set(partner, String(port))
      }
    } else if (shown !== null) {
      // Not a known form, but contains a Service name.
      const named = shown
        .split(/[^a-z0-9.-]+/i)
        .map((word) => serviceNameOf(word, namespace))
        .find((name) => name && check(name, true).state === "found")
      if (named)
        notes.push(
          `Not rewritten: contains the name of Service ${named.name}, but not as host:port or a URL`,
        )
    }
    return {
      name: row.name,
      original: shown,
      value: resolved.value === null ? null : value,
      reason: resolved.reason,
      secretKey: resolved.secretKey,
      unlisted:
        resolved.secret &&
        row.name === `All keys of ${row.source}` &&
        !resolved.reason.startsWith("Missing")
          ? row.source.replace(/^Secret\//, "")
          : null,
      changed: resolved.value !== null && value !== resolved.value,
      waiting,
      notes,
    }
  })
  return {
    variables: variables.map((variable) => {
      const port = paired.get(variable.name)
      return port === undefined || variable.value === null
        ? variable
        : { ...variable, value: port, changed: port !== variable.original }
    }),
    forwards: [...forwards.values()],
    unchecked,
  }
}

const SAFE_VALUE = /^[A-Za-z0-9_@%+=:,./-]*$/
const WRITABLE_NAME = /^[A-Za-z_][A-Za-z0-9_.-]*$/

// One .env value. Quoted if it has symbols, with newlines written as is. Values with single quotes
// use double quotes, escaping characters that shells and dotenv reinterpret.
function quoted(value: string): string {
  if (SAFE_VALUE.test(value)) return value
  return value.includes("'")
    ? `"${value.replace(/[\\"$`]/g, "\\$&")}"`
    : `'${value}'`
}

const comment = (value: string) => `# ${value.replace(/\s+/g, " ")}`

// The .env format. Variables with unknown values become comments with reasons. ambiguous lists the
// names of variables that contain both quote kinds and are interpreted differently by different
// tools.
export function envFileOf(variables: readonly LocalVariable[]): {
  text: string
  ambiguous: string[]
} {
  const lines = variables.map(({ name, value, reason, secretKey }) => {
    if (value === null)
      return comment(
        secretKey
          ? `${name}: from Secret/${secretKey.name}, key ${secretKey.key} (${reason})`
          : `${name}: ${reason}`,
      )
    return WRITABLE_NAME.test(name)
      ? `${name}=${quoted(value)}`
      : comment(`${name}: this name cannot be written in a .env file`)
  })
  return {
    text: lines.map((line) => `${line}\n`).join(""),
    ambiguous: variables
      .filter(
        ({ value }) =>
          value !== null && /'/.test(value) && /["\\$`]/.test(value),
      )
      .map(({ name }) => name),
  }
}
