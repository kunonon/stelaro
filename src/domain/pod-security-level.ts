// Matches Pod and container settings against the Pod Security Standards level a Namespace enforces.
// Only reports; rejection is left to the API server.
import { isRecord, list, record, text, texts } from "@/domain/json"
import { BASELINE_CAPABILITIES } from "@/domain/manifest"

export type PodSecurityLevel = "privileged" | "baseline" | "restricted"

const ENFORCE_LABEL = "pod-security.kubernetes.io/enforce"

// Null if there is no label or the value is unknown. The cluster default level cannot be known from
// labels.
export function enforcedLevel(labels: unknown): PodSecurityLevel | null {
  const level = record(labels)[ENFORCE_LABEL]
  return level === "privileged" ||
    level === "baseline" ||
    level === "restricted"
    ? level
    : null
}

// The points where one container's settings do not meet the level. For fields not written on the
// container, the Pod setting applies. With written, limited to what can be said to fail from
// written values alone (admission webhooks may add unwritten fields).
export function containerViolations(
  level: PodSecurityLevel,
  securityContext: unknown,
  podSecurityContext: unknown,
  written = false,
): string[] {
  if (level === "privileged") return []
  const own = record(securityContext)
  const pod = record(podSecurityContext)
  const capabilities = record(own.capabilities)
  const added = texts(capabilities.add).map((name) => name.toUpperCase())
  const seccomp = text(record(own.seccompProfile ?? pod.seccompProfile).type)
  const refused = added.filter((name) =>
    level === "restricted"
      ? name !== "NET_BIND_SERVICE"
      : !BASELINE_CAPABILITIES.has(name),
  )
  const problems = [
    ...(own.privileged === true ? ["it is privileged"] : []),
    ...(refused.length > 0
      ? [`it adds the capabilities ${refused.join(", ")}`]
      : []),
    ...(seccomp === "Unconfined" ? ["its seccomp profile is Unconfined"] : []),
  ]
  if (level === "baseline") return problems
  const drops = texts(capabilities.drop).map((name) => name.toUpperCase())
  return [
    ...problems,
    ...(own.allowPrivilegeEscalation === false ||
    (written && own.allowPrivilegeEscalation === undefined)
      ? []
      : ["allowPrivilegeEscalation is not false"]),
    ...(drops.includes("ALL") || (written && drops.length === 0)
      ? []
      : ["it does not drop all capabilities"]),
    ...((own.runAsNonRoot ?? pod.runAsNonRoot) === true ||
    (written && (own.runAsNonRoot ?? pod.runAsNonRoot) === undefined)
      ? []
      : ["runAsNonRoot is not true"]),
    ...((own.runAsUser ?? pod.runAsUser) === 0 ? ["it runs as user ID 0"] : []),
    ...(seccomp === "" && !written ? ["it sets no seccomp profile"] : []),
  ]
}

const HOST_NAMESPACES = ["hostNetwork", "hostPID", "hostIPC"] as const
// Volume types allowed by restricted.
const RESTRICTED_VOLUMES = new Set([
  "configMap",
  "csi",
  "downwardAPI",
  "emptyDir",
  "ephemeral",
  "image",
  "persistentVolumeClaim",
  "projected",
  "secret",
])

// The points where the current Pod definition does not meet the level. Only what could be read, so
// even empty does not mean "meets" (sysctl, AppArmor and so on are not checked).
export function podViolations(
  level: PodSecurityLevel,
  spec: unknown,
  written = false,
): string[] {
  if (level === "privileged") return []
  const pod = record(spec)
  const containers = [
    ...list(pod.initContainers),
    ...list(pod.containers),
    ...list(pod.ephemeralContainers),
  ].filter(isRecord)
  const volumes = list(pod.volumes).filter(isRecord)
  return [
    ...HOST_NAMESPACES.filter((name) => pod[name] === true).map(
      (name) => `${name} is true`,
    ),
    ...volumes
      .filter((volume) =>
        level === "baseline"
          ? isRecord(volume.hostPath)
          : !Object.keys(volume).some((key) => RESTRICTED_VOLUMES.has(key)),
      )
      .map(({ name }) => `volume ${text(name)} is not an allowed type`),
    ...containers.flatMap((container) => [
      ...(list(container.ports).some(
        (port) => Number(record(port).hostPort ?? 0) > 0,
      )
        ? [`container ${text(container.name)}: it uses a host port`]
        : []),
      ...containerViolations(
        level,
        container.securityContext,
        pod.securityContext,
        written,
      ).map((problem) => `container ${text(container.name)}: ${problem}`),
    ]),
  ]
}

export interface SecurityNotice {
  warning: boolean
  text: string
}

// The notice shown before starting. added is the securityContext of the container to add, undefined
// when making a copy (spec is the copy's definition).
export function securityNotice({
  namespace,
  labels,
  error,
  spec,
  added,
  subject = "copy",
}: {
  namespace: string
  // Null if unreadable.
  labels: unknown
  // Why labels could not be read.
  error: string
  spec: unknown
  added?: unknown
  // What to call the Pod being created (when added is not passed).
  subject?: string
}): SecurityNotice {
  const copying = added === undefined
  if (error)
    return {
      warning: false,
      text: `Whether namespace ${namespace} allows this cannot be determined: could not read its labels: ${error}`,
    }
  const level = enforcedLevel(labels)
  if (level === null)
    return {
      warning: false,
      text: `Whether namespace ${namespace} allows this cannot be determined: its labels set no Pod Security level to enforce, and the cluster can still have a default or other admission rules.`,
    }
  const enforces = `Namespace ${namespace} enforces the ${level} Pod Security level.`
  const own = copying
    ? []
    : containerViolations(level, added, record(spec).securityContext)
  if (own.length > 0)
    return {
      warning: true,
      text: `${enforces} The debug container does not meet it, so the cluster is likely to refuse it: ${own.join("; ")}.`,
    }
  // The Pod Security check applies to the whole Pod, not only the added container.
  const rest = podViolations(level, spec)
  if (rest.length > 0)
    return {
      warning: true,
      text: `${enforces} ${copying ? `The ${subject}` : "The pod itself"} does not meet it, so the cluster is likely to refuse ${
        copying ? "it" : "any debug container, whichever profile you choose"
      }: ${rest.join("; ")}.`,
    }
  return {
    warning: false,
    text: copying
      ? `${enforces} No setting that breaks it was found in the ${subject}, but other admission rules can still refuse it.`
      : `${enforces} The debug container meets it, but other admission rules can still refuse it.`,
  }
}
