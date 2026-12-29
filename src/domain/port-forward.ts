import { isRecord, record, text } from "@/domain/json"
import { type DeclaredPort, declaredPorts } from "@/domain/overview"
import { podSpecOf } from "@/domain/references"
import { POD_KIND, type ResourceKind, SERVICE_KIND } from "@/domain/resource"
import {
  type ClusterKey,
  clusterId,
  type SavedForward,
} from "@/domain/saved-cluster"
import { podPortsOf, servicePortsOf } from "@/domain/service-ports"

// A forward to start. Same shape as saved in settings.
export type ForwardRequest = SavedForward
export type ForwardTarget = SavedForward["target"]

// A running port forward. Connects this computer's localPort (127.0.0.1 and ::1) to port of target.
// pod is the Pod currently connected, null if none matches. If target is a Pod, it does not move to
// another even if replaced. connectionId is the cluster connection ID. tcpConnections is the number
// of open TCP connections accepted on localPort. error is the failure of the last finished
// connection (including accept failures), null if none; it is current status, so it clears when a
// later connection succeeds. failures counts failed connections and lastFailure is the last failure
// message, kept as past failures until Stop. Accept failures and connections closed by the local
// side are not counted in failures.
export interface PortForward {
  id: number
  connectionId: string
  namespace: string
  target: ForwardTarget
  pod: string | null
  port: number
  localPort: number
  tcpConnections: number
  error: string | null
  failures: number
  lastFailure: string | null
}

// The result of starting. portInUse means another forward or program uses that number on this
// computer.
export type StartOutcome =
  | { kind: "started"; forward: PortForward }
  | StartFailure
export type StartFailure =
  | { kind: "portInUse"; localPort: number }
  | { kind: "failed"; error: string }

// Kinds that can be targets, with kubectl short names.
const SHORT_KINDS = new Map([
  ["/Pod", "pod"],
  ["/Service", "svc"],
  ["apps/Deployment", "deploy"],
  ["apps/StatefulSet", "sts"],
  ["apps/DaemonSet", "ds"],
])

const kindId = ({ group, kind }: Pick<ResourceKind, "group" | "kind">) =>
  `${group}/${kind}`

export const canForward = (kind: Pick<ResourceKind, "group" | "kind">) =>
  SHORT_KINDS.has(kindId(kind))

export const forwardTargetOf = (
  kind: Pick<ResourceKind, "group" | "kind">,
  name: string,
): ForwardTarget => ({ kind: kindId(kind), name })

// Whether it is the same port of the same target. The local port is not considered (a saved number
// may be in use and started on another).
export const sameForward = (
  a: Omit<ForwardRequest, "localPort">,
  b: Omit<ForwardRequest, "localPort">,
): boolean =>
  a.namespace === b.namespace &&
  a.target.kind === b.target.kind &&
  a.target.name === b.target.name &&
  a.port === b.port

// "svc/api:80". An unknown kind written in the settings file is shown as is.
export const targetText = ({
  target,
  port,
}: Pick<ForwardRequest, "target" | "port">): string =>
  `${SHORT_KINDS.get(target.kind) ?? target.kind}/${target.name}:${port}`

// "svc/api:80 via api-7d9f-x2k". For a forward with a chosen Pod, the same name is not repeated.
export const forwardText = (forward: PortForward): string =>
  forward.target.kind === kindId(POD_KIND)
    ? targetText(forward)
    : `${targetText(forward)}${forward.pod === null ? ", no pod" : ` via ${forward.pod}`}`

const isService = (kind: Pick<ResourceKind, "group" | "kind">) =>
  kindId(kind) === kindId(SERVICE_KIND)

// For workloads, the template Pod. Pods and Services as they are.
const podOf = (kind: ResourceKind, object: unknown) =>
  kindId(kind) === kindId(POD_KIND) ? object : { spec: podSpecOf(object) }

// TCP ports that can be forwarded.
export const forwardPortsOf = (
  kind: ResourceKind,
  object: unknown,
): DeclaredPort[] =>
  isService(kind)
    ? servicePortsOf(record(object).spec)
        .filter(({ protocol }) => protocol === "TCP")
        .map(({ name, port }) => ({ container: "", name, port }))
    : declaredPorts(podOf(kind, object))

// Declared but unforwardable ports (53/UDP).
export const skippedPortsOf = (
  kind: ResourceKind,
  object: unknown,
): string[] => {
  const ports = isService(kind)
    ? servicePortsOf(record(object).spec)
    : podPortsOf(podOf(kind, object))
  return [
    ...new Set(
      ports
        .filter(({ protocol }) => protocol !== "TCP")
        .map(({ port, protocol }) => `${port}/${protocol}`),
    ),
  ]
}

// Why a Service whose Pod cannot be decided cannot be forwarded. Null if it can.
export function forwardBlock(
  kind: ResourceKind,
  object: unknown,
): string | null {
  if (!isService(kind) || object === null) return null
  const spec = record(record(object).spec)
  if (text(spec.type) === "ExternalName")
    return "This ExternalName Service has no pods to forward to."
  return isRecord(spec.selector) && Object.keys(spec.selector).length > 0
    ? null
    : "This Service has no selector, so its pods are not known."
}

// The sentence that a local port is in use. If no stelaro forward uses it, the program is not
// guessed.
export const portInUseText = (
  localPort: number,
  other: { forward: PortForward; cluster: string } | null,
): string =>
  `Local port ${localPort} is used by ${
    other
      ? `the forward to ${targetText(other.forward)} in ${other.cluster}`
      : "another program"
  }.`

// The typed port number. Null if not an integer from 1 to 65535.
export function parsePort(text: string): number | null {
  const trimmed = text.trim()
  if (!/^\d+$/.test(trimmed)) return null
  const port = Number(trimmed)
  return port >= 1 && port <= 65535 ? port : null
}

// The default local port. The same number as the target if 1024 or higher, null if smaller (lets a
// free one be picked), since listening below 1024 needs administrator rights on many OSes.
export function defaultLocalPort(port: number): number | null {
  return port >= 1024 ? port : null
}

// The scheme when opening in a browser. Cannot be reliably decided from port name or number, so the
// user chooses.
export type UrlScheme = "http" | "https"

// The URL opened in the browser.
export function forwardUrl(
  forward: Pick<PortForward, "localPort">,
  scheme: UrlScheme,
  host = "127.0.0.1",
): string {
  return `${scheme}://${host}:${forward.localPort}`
}

// The length limit of one DNS label.
const LABEL_LENGTH = 63

// A short string to tell names apart (FNV-1a). The same input gives the same result on the next
// launch.
function shortHash(value: string): string {
  let hash = 0x811c9dc5
  for (const character of value)
    hash = Math.imul(hash ^ (character.codePointAt(0) ?? 0), 0x01000193)
  return (hash >>> 0).toString(36)
}

// Converts to characters usable in one label. If changed or salted, adds a mark made from the
// original so it does not collide with a different original.
function hostLabel(value: string, salt = ""): string {
  const label = value
    .toLowerCase()
    .replace(/[^a-z0-9-]/g, "-")
    .replace(/^-+|-+$/g, "")
  if (label === value && salt === "" && label.length <= LABEL_LENGTH)
    return label
  const mark = shortHash(`${value}\n${salt}`)
  const kept = label.slice(0, LABEL_LENGTH - mark.length - 1).replace(/-+$/, "")
  return kept ? `${kept}-${mark}` : `x-${mark}`
}

// A per-environment host name for opening a forward (grafana.staging.localhost). Cookies are not
// separated by port, so this keeps logins from mixing when the same app is opened in two
// environments. Every name points to this computer. For namespaces other than default, the
// namespace name is inserted too. Including it only on collision would let the same name point
// elsewhere after the other one stops.
// known is the known connections. If one has the same context name but another API server, a mark
// is added.
export function forwardHost(
  { target, namespace }: Pick<PortForward, "target" | "namespace">,
  cluster: ClusterKey,
  known: readonly ClusterKey[],
): string {
  const clash = known.some(
    (other) =>
      other.context === cluster.context &&
      clusterId(other) !== clusterId(cluster),
  )
  return [
    hostLabel(target.name),
    ...(namespace === "default" ? [] : [hostLabel(namespace)]),
    hostLabel(cluster.context, clash ? cluster.server : ""),
    "localhost",
  ].join(".")
}
