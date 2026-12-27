// Permissions and mounts of a container added by Debug. profile means the same as kubectl debug
// --profile.
import { isRecord, list, record, text } from "@/domain/json"

export const DEFAULT_DEBUG_IMAGE = "busybox"

export const DEBUG_PROFILES = [
  "general",
  "baseline",
  "restricted",
  "netadmin",
  "sysadmin",
] as const
export type DebugProfile = (typeof DEBUG_PROFILES)[number]

// The fields of Kubernetes SecurityContext and VolumeMount that Debug writes.
export interface SecurityContext {
  privileged?: boolean
  allowPrivilegeEscalation?: boolean
  capabilities?: { add?: string[]; drop?: string[] }
  runAsNonRoot?: boolean
  runAsUser?: number
  seccompProfile?: { type: string }
}

export interface VolumeMount {
  name: string
  mountPath: string
  readOnly?: boolean
  recursiveReadOnly?: string
}

const CONTEXTS: Record<DebugProfile, SecurityContext> = {
  general: { capabilities: { add: ["SYS_PTRACE"] } },
  baseline: {},
  restricted: {
    allowPrivilegeEscalation: false,
    capabilities: { drop: ["ALL"] },
    runAsNonRoot: true,
    seccompProfile: { type: "RuntimeDefault" },
  },
  netadmin: { capabilities: { add: ["NET_ADMIN", "NET_RAW"] } },
  sysadmin: { privileged: true },
}

// The securityContext of the added container. null if nothing is specified (the Pod setting applies
// as is).
export function securityContextOf(
  profile: DebugProfile,
  userId: number | null,
): SecurityContext | null {
  const context: SecurityContext = {
    ...CONTEXTS[profile],
    ...(userId === null ? {} : { runAsUser: userId }),
  }
  return Object.keys(context).length > 0 ? context : null
}

const MAX_USER_ID = 2 ** 31 - 1

// Reads the user ID field. Empty means unspecified.
export function parseUserId(
  written: string,
  profile: DebugProfile,
): { userId: number | null; error: string } {
  const trimmed = written.trim()
  if (trimmed === "") return { userId: null, error: "" }
  const userId = Number(trimmed)
  if (!/^\d+$/.test(trimmed) || userId > MAX_USER_ID)
    return {
      userId: null,
      error: `Enter a user ID from 0 to ${MAX_USER_ID}, or leave it empty.`,
    }
  if (userId === 0 && profile === "restricted")
    return {
      userId: null,
      error: "The restricted profile cannot run as root (user ID 0).",
    }
  return { userId, error: "" }
}

const containerNamed = (pod: unknown, name: string) =>
  record(
    list(record(record(pod).spec).containers)
      .filter(isRecord)
      .find((container) => container.name === name),
  )

// The user ID of the target container as written in the definition. The image's default user cannot
// be known from the definition.
export function definedUser(pod: unknown, container: string): number | null {
  const contexts = [
    containerNamed(pod, container).securityContext,
    record(record(pod).spec).securityContext,
  ]
  for (const context of contexts) {
    const { runAsUser } = record(context)
    if (typeof runAsUser === "number") return runAsUser
  }
  return null
}

// Mounts at the same paths as the target. Ephemeral containers cannot have subPath mounts, so those
// go into skipped.
// Mount propagation is not set (Bidirectional is allowed only for privileged containers).
export function volumeMountsOf(
  pod: unknown,
  container: string,
): { mounts: VolumeMount[]; skipped: VolumeMount[] } {
  const mounts: VolumeMount[] = []
  const skipped: VolumeMount[] = []
  for (const mount of list(containerNamed(pod, container).volumeMounts).filter(
    isRecord,
  )) {
    const bySubPath =
      text(mount.subPath) !== "" || text(mount.subPathExpr) !== ""
    ;(bySubPath ? skipped : mounts).push({
      name: text(mount.name),
      mountPath: text(mount.mountPath),
      ...(mount.readOnly === true ? { readOnly: true } : {}),
      ...(text(mount.recursiveReadOnly)
        ? { recursiveReadOnly: text(mount.recursiveReadOnly) }
        : {}),
    })
  }
  return { mounts, skipped }
}

// Whether the container is running now.
export function isRunning(pod: unknown, container: string): boolean {
  return list(record(record(pod).status).containerStatuses)
    .filter(isRecord)
    .some(
      (status) =>
        status.name === container && isRecord(record(status.state).running),
    )
}
