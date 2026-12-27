import { normalIp } from "@/domain/ip-owner"
import { TEMPORARY_LABEL, temporaryPodName } from "@/domain/temporary-pod"

// A relay to a host reachable from the cluster. A Pod run by a Job passes TCP through, and a local
// port is forwarded to that Pod. The required marker and deadline are also checked by relay.rs in
// Rust.

// A small, widely used socat image. The version is pinned.
export const RELAY_IMAGE = "alpine/socat:1.8.0.3"

// The port the relay Pod listens on. It is 1024 or higher, so it can listen without root.
export const RELAY_PORT = 10_000

export const RELAY_HOURS = [1, 4, 8] as const

// How long a finished Job remains before removal.
const TTL_SECONDS = 60

export interface RelayRequest {
  host: string
  port: number
  namespace: string
  image: string
  hours: number
}

// Why it cannot start with the given values. Empty if it can.
export function relayProblem(request: {
  host: string
  port: number | null
  namespace: string
  image: string
}): string {
  // The destination goes into a single socat argument. Mixing in the delimiters , : and ! would
  // make it a different option.
  if (
    normalIp(request.host) === null &&
    !/^[a-z0-9]([a-z0-9.-]*[a-z0-9])?$/i.test(request.host)
  )
    return "Enter one host name or IP address, such as db.internal."
  if (request.port === null) return "Enter a port from 1 to 65535."
  if (!/^[a-z0-9]([a-z0-9-]*[a-z0-9])?$/.test(request.namespace))
    return "Enter a namespace."
  if (request.image === "" || /\s/.test(request.image)) return "Enter an image."
  return ""
}

export function relayManifest(
  { host, port, namespace, image, hours }: RelayRequest,
  suffix: string,
): Record<string, unknown> {
  const ip = normalIp(host)
  const isV6 = ip?.includes(":") ?? false
  const labels = {
    [TEMPORARY_LABEL]: "relay",
    "app.kubernetes.io/managed-by": "stelaro",
  }
  const base = host
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "")
  return {
    apiVersion: "batch/v1",
    kind: "Job",
    metadata: {
      // 6 more characters are appended to the Pod name.
      name: temporaryPodName(base.slice(0, 40), "relay", suffix),
      namespace,
      labels,
    },
    spec: {
      activeDeadlineSeconds: hours * 60 * 60,
      ttlSecondsAfterFinished: TTL_SECONDS,
      backoffLimit: 0,
      template: {
        // Sharing the same value would put alias notation (&a1) in the YAML shown.
        metadata: { labels: { ...labels } },
        spec: {
          restartPolicy: "Never",
          automountServiceAccountToken: false,
          terminationGracePeriodSeconds: 1,
          securityContext: {
            runAsNonRoot: true,
            runAsUser: 65534,
            seccompProfile: { type: "RuntimeDefault" },
          },
          containers: [
            {
              name: "relay",
              image,
              command: [
                "socat",
                // The forward connects to the Pod's localhost. It does not listen on external IPs,
                // so other Pods cannot use it.
                `TCP-LISTEN:${RELAY_PORT},bind=127.0.0.1,fork,reuseaddr`,
                `TCP${isV6 ? "6" : ""}:${isV6 ? `[${ip}]` : (ip ?? host)}:${port},connect-timeout=10`,
              ],
              resources: {
                requests: { cpu: "10m", memory: "16Mi" },
                limits: { memory: "64Mi" },
              },
              securityContext: {
                allowPrivilegeEscalation: false,
                readOnlyRootFilesystem: true,
                capabilities: { drop: ["ALL"] },
              },
            },
          ],
        },
      },
    },
  }
}

// The time it stops at the deadline and disappears even if it cannot be deleted. Counted from
// creation time, so a late Pod start does not make much difference.
export const relayGoneAt = (createdAt: number, hours: number): number =>
  createdAt + (hours * 60 * 60 + TTL_SECONDS) * 1000
